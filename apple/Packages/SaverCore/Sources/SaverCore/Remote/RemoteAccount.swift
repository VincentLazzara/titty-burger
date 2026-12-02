import Foundation
import Supabase

/// One account's Supabase client: session, typed RPCs (`rpc`), Storage (`blobs`) and Realtime
/// (`subscribeToChanges()`). Get it from `AccountAuth.account(for:)`.
///
/// In the app the client refreshes the session. In the share extension it never does: it uses
/// the stored access token while it is valid, otherwise calls fail with `accessTokenUnavailable`
/// and saves wait for the app (`01` trust boundaries).
public final class RemoteAccount: Sendable {
    public let userID: EntityID
    public let role: StoreRole
    let configuration: RemoteConfiguration
    let client: SupabaseClient
    private let registry: AccountRegistry
    /// Reads the stored session without refreshing it. In the app this is `client.auth`.
    private let sessionReader: AuthClient
    private let observers = Locked(StateObservers())
    private let listener = Locked<Task<Void, Never>?>(nil)

    init(
        userID: EntityID, configuration: RemoteConfiguration, role: StoreRole, sessionStorage: any AuthLocalStorage,
        registry: AccountRegistry
    ) {
        self.userID = userID
        self.role = role
        self.configuration = configuration
        self.registry = registry
        let key = AccountAuth.sessionKey(for: userID)
        if role.refreshesSessions {
            client = SupabaseClient(
                supabaseURL: configuration.url, supabaseKey: configuration.apiKey,
                options: SupabaseClientOptions(
                    auth: .init(
                        storage: sessionStorage, redirectToURL: configuration.redirectURL, storageKey: key,
                        flowType: .pkce, autoRefreshToken: true, emitLocalSessionAsInitialSession: true)))
            sessionReader = client.auth
        } else {
            let reader = AuthClient(
                configuration: .init(
                    url: configuration.authURL,
                    headers: ["apikey": configuration.apiKey, "Authorization": "Bearer \(configuration.apiKey)"],
                    flowType: .pkce, storageKey: key, localStorage: sessionStorage, autoRefreshToken: false))
            sessionReader = reader
            client = SupabaseClient(
                supabaseURL: configuration.url, supabaseKey: configuration.apiKey,
                options: SupabaseClientOptions(
                    auth: .init(
                        storage: InMemorySessionStorage(), storageKey: "unused", autoRefreshToken: false,
                        accessToken: { try Self.validStoredToken(reader) })))
        }
        if role.refreshesSessions { startListening() }
    }

    deinit {
        listener.withLock { $0?.cancel() }
    }

    public var rpc: SyncRPC { SyncRPC(account: self) }

    public var blobs: BlobTransfer { BlobTransfer(account: self) }

    // MARK: - Session state

    /// `valid` while a session is stored; `expired` when it is gone but the account is still
    /// current (the server rejected the refresh token); `none` after sign-out.
    public func sessionState() -> SessionState {
        if sessionReader.currentSession != nil { return .valid }
        let current = try? registry.currentAccount()?.userID
        return current == userID ? .expired : .none
    }

    /// The current state, then every change.
    public func stateUpdates() -> AsyncStream<SessionState> {
        let (stream, continuation) = AsyncStream<SessionState>.makeStream()
        let id = UUID()
        let state = sessionState()
        observers.withLock {
            $0.continuations[id] = continuation
            $0.last = state
        }
        continuation.yield(state)
        continuation.onTermination = { [weak self] _ in
            _ = self?.observers.withLock { $0.continuations.removeValue(forKey: id) }
        }
        return stream
    }

    /// A valid access token. The app refreshes an expired one; the share extension throws
    /// `accessTokenUnavailable` instead.
    public func accessToken() async throws -> String {
        guard role.refreshesSessions else { return try Self.validStoredToken(sessionReader) }
        do {
            return try await client.auth.session.accessToken
        } catch AuthError.sessionMissing {
            publishState()
            throw sessionState() == .none ? RemoteError.signedOut : RemoteError.sessionExpired
        }
    }

    /// Exchanges the refresh token now. A rejected token moves the account to `expired` and
    /// throws `sessionExpired`; network errors are rethrown and leave the session in place.
    public func refreshSession() async throws {
        guard role.refreshesSessions else { throw RemoteError.unsupportedInShareExtension }
        guard sessionReader.currentSession != nil else {
            throw sessionState() == .none ? RemoteError.signedOut : RemoteError.sessionExpired
        }
        do {
            try await client.auth.refreshSession()
        } catch AuthError.sessionMissing {
            publishState()
            throw RemoteError.sessionExpired
        }
    }

    /// Stops auto-refresh and Realtime. The stored session stays.
    public func close() async {
        listener.withLock { $0?.cancel() }
        if role.refreshesSessions { await client.auth.stopAutoRefresh() }
        await client.removeAllChannels()
    }

    // MARK: - Internal

    private static func validStoredToken(_ reader: AuthClient) throws -> String {
        guard let session = reader.currentSession else { throw RemoteError.sessionExpired }
        guard !session.isExpired else { throw RemoteError.accessTokenUnavailable }
        return session.accessToken
    }

    /// Called after `AccountAuth` stored a new session for this account.
    func sessionDidChange() async {
        publishState()
        if role.refreshesSessions {
            await client.realtimeV2.setAuth()
        }
    }

    func signOutLocally() async {
        if role.refreshesSessions, sessionReader.currentSession != nil {
            try? await client.auth.signOut(scope: .local)
        }
        await client.removeAllChannels()
        publishState()
    }

    private func startListening() {
        let task = Task { [weak self, changes = client.auth.authStateChanges] in
            for await _ in changes {
                guard let self else { return }
                self.publishState()
            }
        }
        listener.withLock { $0 = task }
    }

    private func publishState() {
        let state = sessionState()
        let targets: [AsyncStream<SessionState>.Continuation] = observers.withLock {
            guard $0.last != state else { return [] }
            $0.last = state
            return Array($0.continuations.values)
        }
        for continuation in targets { continuation.yield(state) }
    }

    private struct StateObservers {
        var continuations: [UUID: AsyncStream<SessionState>.Continuation] = [:]
        var last: SessionState?
    }
}
