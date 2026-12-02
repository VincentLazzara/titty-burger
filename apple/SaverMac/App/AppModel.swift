import AppKit
import Foundation
import Network
import Observation
import SaverCore

/// Accounts, the open account's library and the app lifecycle. The engine syncs on its own
/// (`SyncEngine.start`: launch, timer, Realtime); activation checks the session and syncs.
@MainActor
@Observable
final class AppModel {
    enum Phase: Equatable {
        case starting, signedOut, signedIn, failed
    }

    private(set) var phase: Phase = .starting
    private(set) var library: LibraryModel?
    private(set) var session: SessionState = .none
    private(set) var accounts: [LocalAccount] = []
    private(set) var currentAccount: LocalAccount?
    private(set) var online = true
    private(set) var busy = false
    /// The sign-in sheet: sign in again after expiry, or add or switch to an account.
    var signInPresented = false
    var errorMessage: String?

    let environment: AppEnvironment?
    /// APNs registration (WP-2.28); nil in tests that do not set it.
    var push: PushRegistrar?
    let auth: AccountAuth?
    let switcher: AccountSwitcher?
    /// Settings of this Mac that do not sync (WP-2.11).
    let localSettings: LocalSettingsStore?
    /// The open account's settings (WP-2.11); nil when signed out.
    private(set) var settings: SettingsModel?
    /// First run: no account on this Mac and onboarding not done (WP-2.11).
    var onboardingPending = false
    /// A switch that waits for the user to accept the unsynced-work warning.
    var pendingSwitch: PendingSwitch?
    /// The sign-out sheet of the main window.
    var signOutPresented = false
    private var sessionTask: Task<Void, Never>?
    private var lastSessionCheck: Date?
    private var pathMonitor: NWPathMonitor?

    init(environment: AppEnvironment?) {
        self.environment = environment
        guard let environment else {
            auth = nil
            switcher = nil
            localSettings = nil
            phase = .failed
            return
        }
        let auth = AccountAuth(
            configuration: environment.remote, registry: AccountRegistry(container: environment.container),
            role: .standalone, sessionStorage: environment.inMemorySessions ? InMemorySessionStorage() : nil)
        self.auth = auth
        localSettings = LocalSettingsStore(container: environment.container)
        switcher = AccountSwitcher(
            auth: auth, platform: .mac, deviceName: environment.deviceName,
            makeTransport: { RemoteSyncTransport(account: $0, transfers: .forCurrentProcess()) })
    }

    /// The app's model; idle while hosted unit tests run.
    static func launch() -> AppModel {
        guard !AppEnvironment.isHostingUnitTests else { return AppModel(environment: nil) }
        do {
            let model = AppModel(environment: try AppEnvironment.load())
            model.push = PushRegistrar.live
            Task { await model.start() }
            return model
        } catch {
            SaverLog.failure(.store, "configuration_failed", error)
            return AppModel(environment: nil)
        }
    }

    // MARK: - Lifecycle

    /// Opens the current account, if any. Its session may be expired: the library still opens
    /// and keeps local work until sign-in.
    func start() async {
        guard let switcher else { return }
        startNetworkMonitor()
        do {
            if let engine = try await switcher.restore() {
                await open(engine)
            } else {
                evaluateOnboarding()
                phase = .signedOut
            }
        } catch {
            fail(error, event: "restore_failed")
            evaluateOnboarding()
            phase = .signedOut
        }
        refreshAccounts()
    }

    func appBecameActive() async {
        push?.appBecameActive()
        await checkSession()
        await library?.engine.foreground()
    }

    /// A refresh is how a revoked session shows up: the access token alone stays valid for an
    /// hour. At most once per `sessionCheckInterval`; network errors leave the session as is.
    func checkSession(force: Bool = false) async {
        guard let library, let interval = environment?.sessionCheckInterval else { return }
        let remote = library.remote
        guard remote.sessionState() == .valid else { return }
        if !force, let last = lastSessionCheck, Date().timeIntervalSince(last) < interval { return }
        lastSessionCheck = Date()
        try? await remote.refreshSession()
        session = remote.sessionState()
    }

    func shutDown() async {
        sessionTask?.cancel()
        pathMonitor?.cancel()
        settings?.stop()
        settings = nil
        await library?.stop()
        library = nil
        try? await switcher?.close()
    }

    // MARK: - Accounts

    func signInWithGoogle() async {
        guard let anchor = NSApp.keyWindow ?? NSApp.windows.first else { return }
        await signIn { auth in try await auth.signInWithGoogle(anchor: anchor) }
    }

    #if DEBUG || SAVER_EMAIL_SIGN_IN
        /// Email and password (local stack test users; Release only with `SAVER_EMAIL_SIGN_IN`).
        func signIn(email: String, password: String) async {
            await signIn { auth in try await auth.signIn(email: email, password: password) }
        }
    #endif

    /// Opens another account that signed in on this Mac. Without a valid session the sign-in
    /// sheet opens; Google then picks the account.
    func switchTo(_ account: LocalAccount) async {
        guard let auth, let switcher, account.userID != currentAccount?.userID else { return }
        guard auth.state(of: account.userID) == .valid else {
            signInPresented = true
            return
        }
        do {
            try auth.registry.activate(userID: account.userID)
            await closeLibrary()
            await open(try await switcher.activate(auth.account(for: account.userID)))
        } catch {
            fail(error, event: "switch_failed")
        }
        refreshAccounts()
    }

    /// Signs this Mac out of the current account. Its database and pending work stay on disk.
    /// `removingDownloadedContent` also deletes the downloaded files that the server holds
    /// (`AccountDeparture.removeDownloadedContent`); files of unsynced work stay.
    func signOut(removingDownloadedContent: Bool = false) async {
        guard let switcher else { return }
        let engine = library?.engine
        await closeLibrary()
        if removingDownloadedContent, let engine {
            do {
                try await AccountDeparture.removeDownloadedContent(from: engine)
            } catch {
                fail(error, event: "remove_downloads_failed")
            }
        }
        do {
            try await switcher.signOut()
        } catch {
            fail(error, event: "sign_out_failed")
        }
        setSignedOut()
    }

    /// No account is open: the sign-in screen shows.
    func setSignedOut() {
        session = .none
        phase = .signedOut
        refreshAccounts()
    }

    private func signIn(_ flow: @MainActor (AccountAuth) async throws -> RemoteAccount) async {
        guard let auth, let switcher else { return }
        busy = true
        defer { busy = false }
        errorMessage = nil
        do {
            let remote = try await flow(auth)
            signInPresented = false
            completeOnboarding()
            if let library, library.engine.userID == remote.userID {
                // The same account signed in again (after expiry): its engine resumes.
                session = remote.sessionState()
                lastSessionCheck = Date()
                push?.sessionResumed()
                await library.engine.foreground()
            } else {
                await closeLibrary()
                await open(try await switcher.activate(remote))
                lastSessionCheck = Date()
            }
        } catch {
            fail(error, event: "sign_in_failed")
            errorMessage = String(localized: "Sign-in failed. Check the connection and try again.")
        }
        refreshAccounts()
    }

    private func open(_ engine: SyncEngine) async {
        guard let auth else { return }
        let remote = auth.account(for: engine.userID)
        let library = LibraryModel(engine: engine, remote: remote)
        self.library = library
        if let localSettings {
            let settings = SettingsModel(engine: engine, local: localSettings)
            self.settings = settings
            await settings.start()
        }
        session = remote.sessionState()
        phase = .signedIn
        watchSession(remote)
        let deviceName = environment?.deviceName ?? "Mac"
        push?.accountOpened(PushRegistrar.Account(engine: engine, remote: remote, deviceName: deviceName))
        await library.start()
    }

    func closeLibrary() async {
        push?.accountClosed()
        sessionTask?.cancel()
        sessionTask = nil
        settings?.stop()
        settings = nil
        await library?.stop()
        library = nil
    }

    private func watchSession(_ remote: RemoteAccount) {
        sessionTask?.cancel()
        sessionTask = Task { [weak self] in
            for await state in remote.stateUpdates() {
                guard let self, !Task.isCancelled else { return }
                let resumed = state == .valid && self.session != .valid
                self.session = state
                await self.library?.reload()
                if resumed {
                    self.push?.sessionResumed()
                    await self.library?.engine.foreground()
                }
            }
        }
    }

    func refreshAccounts() {
        guard let auth else { return }
        accounts = (try? auth.registry.accounts()) ?? []
        let current = try? auth.registry.currentAccount()
        currentAccount = current ?? nil
    }

    private func startNetworkMonitor() {
        guard pathMonitor == nil else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied
            Task { @MainActor in await self?.setOnline(online) }
        }
        monitor.start(queue: DispatchQueue(label: "saver.network"))
        pathMonitor = monitor
    }

    private func setOnline(_ value: Bool) async {
        guard value != online else { return }
        online = value
        await switcher?.setOnline(value)
        await library?.reload()
    }

    func fail(_ error: any Error, event: String) {
        SaverLog.failure(.auth, event, error)
    }
}
