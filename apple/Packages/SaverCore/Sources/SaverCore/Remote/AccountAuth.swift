import Foundation
import Supabase

#if canImport(AuthenticationServices)
    import AuthenticationServices
#endif

/// Sign-in, sign-out and per-account sessions (SYS-02).
///
/// Each account's session is a Keychain item under `sessionKey(for:)`. Signing in records the
/// account in the `AccountRegistry` and makes it current. One `RemoteAccount` exists per user id;
/// signing in again to an expired account revives the same instance, so its sync engine resumes.
public final class AccountAuth: Sendable {
    public let configuration: RemoteConfiguration
    public let registry: AccountRegistry
    public let role: StoreRole
    let sessionStorage: any AuthLocalStorage
    private let accounts = Locked<[EntityID: RemoteAccount]>([:])

    public init(
        configuration: RemoteConfiguration, registry: AccountRegistry, role: StoreRole,
        sessionStorage: (any AuthLocalStorage)? = nil
    ) {
        self.configuration = configuration
        self.registry = registry
        self.role = role
        self.sessionStorage =
            sessionStorage
            ?? KeychainSessionStorage(
                service: configuration.keychainService, accessGroup: configuration.keychainAccessGroup)
    }

    public static func sessionKey(for userID: EntityID) -> String { "session.\(userID.string)" }

    /// The client of `userID`. Makes no network call; the account can be in any state.
    public func account(for userID: EntityID) -> RemoteAccount {
        accounts.withLock { cache in
            if let account = cache[userID] { return account }
            let account = RemoteAccount(
                userID: userID, configuration: configuration, role: role, sessionStorage: sessionStorage,
                registry: registry)
            cache[userID] = account
            return account
        }
    }

    /// The client of the registry's current account, if there is one.
    public func currentAccount() throws -> RemoteAccount? {
        try registry.currentAccount().map { account(for: $0.userID) }
    }

    /// Creates no client, so listing accounts starts no refresh timers.
    public func state(of userID: EntityID) -> SessionState {
        if let account = accounts.withLock({ $0[userID] }) { return account.sessionState() }
        if (try? sessionStorage.retrieve(key: Self.sessionKey(for: userID))) != nil { return .valid }
        return (try? registry.currentAccount()?.userID) == userID ? .expired : .none
    }

    // MARK: - Sign-in

    #if canImport(AuthenticationServices)
        /// Google sign-in through `ASWebAuthenticationSession` and the PKCE flow, returning to
        /// `saver://auth-callback`. `anchor` is the window that presents the sheet.
        @MainActor
        public func signInWithGoogle(anchor: ASPresentationAnchor) async throws -> RemoteAccount {
            // The session holds its context provider weakly; keep it alive for the whole flow.
            let provider = PresentationAnchorProvider(anchor: anchor)
            defer { withExtendedLifetime(provider) {} }
            let redirectURL = configuration.redirectURL
            let callbackScheme = redirectURL.scheme ?? "saver"
            return try await signIn { auth in
                try await auth.signInWithOAuth(provider: .google, redirectTo: redirectURL) { url in
                    try await WebAuthenticationFlow.run(
                        url: url, callbackScheme: callbackScheme, provider: provider)
                }
            }
        }
    #endif

    /// Email and password sign-in (test users on the local stack). The apps decide whether a build
    /// shows the form (`DEBUG` or `SAVER_EMAIL_SIGN_IN`); the package has no build condition.
    public func signIn(email: String, password: String) async throws -> RemoteAccount {
        try await signIn { auth in try await auth.signIn(email: email, password: password) }
    }

    /// Runs `flow` on a client with a temporary in-memory session, because the user id (and so
    /// the Keychain key) is known only afterwards. The stored bytes are then copied unchanged
    /// into the account's Keychain item.
    func signIn(_ flow: @Sendable (AuthClient) async throws -> Session) async throws -> RemoteAccount {
        guard role.refreshesSessions else { throw RemoteError.unsupportedInShareExtension }
        let pendingKey = "pending"
        let pending = InMemorySessionStorage()
        let client = SupabaseClient(
            supabaseURL: configuration.url, supabaseKey: configuration.apiKey,
            options: SupabaseClientOptions(
                auth: .init(
                    storage: pending, redirectToURL: configuration.redirectURL, storageKey: pendingKey,
                    flowType: .pkce, autoRefreshToken: false, emitLocalSessionAsInitialSession: true)))
        let session = try await flow(client.auth)
        guard let data = try pending.retrieve(key: pendingKey) else {
            throw RemoteError.unexpectedResponse("sign-in returned no stored session")
        }
        let userID = EntityID(session.user.id)
        try sessionStorage.store(key: Self.sessionKey(for: userID), value: data)
        try registry.activate(userID: userID, email: session.user.email)
        let account = account(for: userID)
        await account.sessionDidChange()
        return account
    }

    // MARK: - Sign-out

    /// Signs this device out of the account. Its database, blobs and pending work stay on disk
    /// and resume when the account signs in again (`02` §11).
    public func signOut(_ account: RemoteAccount) async throws {
        if try registry.currentAccount()?.userID == account.userID {
            try registry.signOut()
        }
        await account.signOutLocally()
    }

    /// Forgets the account on this device: its client, its Keychain session and its files
    /// (`AccountRegistry.remove`). Close its `LocalStore` first.
    public func removeAccount(_ userID: EntityID) async throws {
        if let account = accounts.withLock({ $0.removeValue(forKey: userID) }) {
            await account.signOutLocally()
            await account.close()
        }
        try sessionStorage.remove(key: Self.sessionKey(for: userID))
        try registry.remove(userID: userID)
    }
}

#if canImport(AuthenticationServices)
    @MainActor
    final class PresentationAnchorProvider: NSObject, ASWebAuthenticationPresentationContextProviding {
        let anchor: ASPresentationAnchor

        init(anchor: ASPresentationAnchor) {
            self.anchor = anchor
        }

        func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor { anchor }
    }

    /// Runs one `ASWebAuthenticationSession` and returns its callback URL.
    ///
    /// The session may call its completion handler off the main thread (macOS 27 calls it on an
    /// XPC queue). supabase-swift's `signInWithOAuth(configure:)` builds that handler inside a
    /// `@MainActor` closure, so the handler inherits main-actor isolation and the runtime traps in
    /// its executor check. Here the handler is built in a nonisolated function and is `@Sendable`.
    enum WebAuthenticationFlow {
        @MainActor
        static func run(
            url: URL, callbackScheme: String, provider: PresentationAnchorProvider
        ) async throws -> URL {
            try await withCheckedThrowingContinuation { continuation in
                let session = makeSession(url: url, callbackScheme: callbackScheme) { result in
                    continuation.resume(with: result)
                }
                session.presentationContextProvider = provider
                if !session.start() {
                    continuation.resume(
                        throwing: RemoteError.unexpectedResponse("the sign-in sheet could not start"))
                }
            }
        }

        nonisolated static func makeSession(
            url: URL, callbackScheme: String,
            completion: @escaping @Sendable (Result<URL, any Error>) -> Void
        ) -> ASWebAuthenticationSession {
            ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme) {
                @Sendable callbackURL, error in
                if let callbackURL {
                    // Names of the query and fragment keys only: their values are codes and tokens.
                    let keys = (URLComponents(url: callbackURL, resolvingAgainstBaseURL: false)?.queryItems ?? [])
                        .map(\.name) + (callbackURL.fragment ?? "").split(separator: "&")
                        .compactMap { $0.split(separator: "=").first.map(String.init) }
                    SaverLog.log(
                        .info, .auth, "oauth_callback",
                        ["scheme": .string(callbackURL.scheme ?? ""), "keys": .string(keys.sorted().joined(separator: ","))])
                    completion(.success(callbackURL))
                } else {
                    if let error { SaverLog.failure(.auth, "oauth_session_ended", error) }
                    completion(
                        .failure(
                            error ?? RemoteError.unexpectedResponse("sign-in returned neither a URL nor an error")))
                }
            }
        }
    }
#endif

/// A value behind a lock, for state shared across tasks.
final class Locked<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var value: Value

    init(_ value: Value) {
        self.value = value
    }

    func withLock<T>(_ body: (inout Value) throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body(&value)
    }
}
