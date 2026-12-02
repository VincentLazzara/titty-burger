import Foundation

/// One install's accounts (`02` §11): the current account's store and sync engine are open;
/// every other account's database, outbox, upload queue and blobs stay on disk, untouched, and
/// resume when that account signs in again. Outboxes never merge.
public actor AccountSwitcher {
    public nonisolated let auth: AccountAuth
    public nonisolated let container: StoreContainer
    let platform: DevicePlatform
    let deviceName: String
    let clock: @Sendable () -> Date
    let makeTransport: @Sendable (RemoteAccount) -> any SyncTransport
    public private(set) var current: SyncEngine?
    private var online = true

    public init(
        auth: AccountAuth, platform: DevicePlatform, deviceName: String,
        clock: @escaping @Sendable () -> Date = { Date() },
        makeTransport: @escaping @Sendable (RemoteAccount) -> any SyncTransport = { RemoteSyncTransport(account: $0) }
    ) {
        self.auth = auth
        self.container = auth.registry.container
        self.platform = platform
        self.deviceName = deviceName
        self.clock = clock
        self.makeTransport = makeTransport
    }

    /// At launch: opens the registry's current account, if any. Its session may be expired;
    /// the engine then keeps local work until sign-in.
    @discardableResult
    public func restore() async throws -> SyncEngine? {
        guard let remote = try auth.currentAccount() else { return nil }
        return try await open(remote)
    }

    /// After a sign-in (`AccountAuth` made the account current): closes the previous account's
    /// engine and store, and opens this account's. A new account starts with an empty database.
    @discardableResult
    public func activate(_ remote: RemoteAccount) async throws -> SyncEngine {
        if let current, current.userID == remote.userID { return current }
        return try await open(remote)
    }

    /// Signs the current account out. Its files and pending work stay (`02` §11).
    public func signOut() async throws {
        guard let engine = current else { return }
        try await close()
        try await auth.signOut(auth.account(for: engine.userID))
    }

    /// Stops and closes the current engine without signing out (app quit, tests).
    public func close() async throws {
        guard let engine = current else { return }
        current = nil
        await engine.stop()
        try engine.store.close()
    }

    /// Network reachability for this install; applies to whichever account is current.
    public func setOnline(_ value: Bool) async {
        online = value
        await current?.setOnline(value)
    }

    private func open(_ remote: RemoteAccount) async throws -> SyncEngine {
        try await close()
        let store = try LocalStore.open(container: container, userID: remote.userID, role: remote.role)
        let engine = try SyncEngine(
            store: store, transport: makeTransport(remote), platform: platform, deviceName: deviceName, clock: clock)
        await engine.setOnline(online)
        // account_deleted: stop sync and sign out (`02` Acknowledgements).
        await engine.setStopHandler { [weak self, weak engine] _ in
            guard let self, let engine, await self.current === engine else { return }
            try? await self.signOut()
        }
        current = engine
        return engine
    }
}
