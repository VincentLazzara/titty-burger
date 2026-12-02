import Foundation
import GRDB
import SQLite3

public enum LocalStoreError: Error, Equatable {
    /// The file was migrated by a newer build (for example the app updated before the extension).
    case databaseTooNew
    /// The file at this account's path belongs to another user id.
    case ownerMismatch(expected: EntityID, found: EntityID)
    case invalidSHA256(String)
    case containerUnavailable(String)
    case unknownAccount(EntityID)
}

/// Which process opens the store. It decides the cross-process change signal.
public enum StoreRole: Sendable {
    /// The iPhone app: refreshes its GRDB observations when the share extension signals a write.
    case app
    /// The share extension: posts `com.saver.db-changed.<uid>` after each committed write.
    case shareExtension
    /// No signal (the Mac app, tools, tests).
    case standalone
}

/// One account's local database and blob directory. One instance holds one `DatabasePool` on
/// one file, `accounts/<uid>/library.sqlite`, and never attaches another account's database.
/// Switching accounts means closing this store and opening another.
public final class LocalStore: Sendable {
    public let userID: EntityID
    public let container: StoreContainer
    public let role: StoreRole
    /// WAL-mode pool. Reads and writes for this account go through it.
    public let pool: DatabasePool
    private let hooks = Hooks()

    private init(userID: EntityID, container: StoreContainer, role: StoreRole, pool: DatabasePool) {
        self.userID = userID
        self.container = container
        self.role = role
        self.pool = pool
    }

    /// Opens (creating and migrating if needed) the database of `userID` in `container`.
    public static func open(
        container: StoreContainer, userID: EntityID, role: StoreRole = .standalone
    ) throws -> LocalStore {
        let fileManager = FileManager.default
        try fileManager.createDirectory(at: container.blobsDirectory(for: userID), withIntermediateDirectories: true)
        let pool = try coordinatedOpen(at: container.databaseURL(for: userID), userID: userID)
        let store = LocalStore(userID: userID, container: container, role: role, pool: pool)
        store.startSignal()
        return store
    }

    public var directoryURL: URL { container.accountDirectory(for: userID) }
    public var databaseURL: URL { container.databaseURL(for: userID) }
    public var blobsDirectory: URL { container.blobsDirectory(for: userID) }

    /// `accounts/<uid>/blobs/<sha256>`. `sha256` must be 64 lowercase hex digits.
    public func blobURL(sha256: String) throws -> URL {
        guard sha256.count == 64, sha256.allSatisfy({ ("0"..."9").contains($0) || ("a"..."f").contains($0) }) else {
            throw LocalStoreError.invalidSHA256(sha256)
        }
        return blobsDirectory.appendingPathComponent(sha256, isDirectory: false)
    }

    /// Stops the change signal and closes every connection. The store is unusable afterwards.
    public func close() throws {
        hooks.cancel()
        try pool.close()
    }

    // MARK: - Search

    /// Item ids whose title, notes, source, tags, article text or transcript text contain every
    /// word of `query` as a prefix, best match first. Items in Trash are excluded unless asked.
    public func searchItemIDs(matching query: String, limit: Int = 200, includeDeleted: Bool = false) throws
        -> [EntityID]
    {
        guard let pattern = FTS5Pattern(matchingAllPrefixesIn: query) else { return [] }
        return try pool.read { db in
            try EntityID.fetchAll(
                db,
                sql: """
                    SELECT d.item_id FROM item_search
                    JOIN search_docs d ON d.doc = item_search.rowid
                    JOIN items i ON i.id = d.item_id
                    WHERE item_search MATCH ? AND (? OR i.deleted_at IS NULL)
                    ORDER BY item_search.rank
                    LIMIT ?
                    """,
                arguments: [pattern, includeDeleted, limit])
        }
    }

    // MARK: - Opening

    /// Opens the pool inside an `NSFileCoordinator` write so two processes never set up or
    /// migrate the same file at once (GRDB "Sharing a Database").
    private static func coordinatedOpen(at url: URL, userID: EntityID) throws -> DatabasePool {
        var coordinatorError: NSError?
        var result: Result<DatabasePool, any Error>?
        NSFileCoordinator(filePresenter: nil).coordinate(
            writingItemAt: url, options: .forMerging, error: &coordinatorError
        ) { url in
            result = Result { try openAndMigrate(at: url, userID: userID) }
        }
        if let coordinatorError { throw coordinatorError }
        guard let result else { throw CocoaError(.fileWriteUnknown) }
        return try result.get()
    }

    private static func openAndMigrate(at url: URL, userID: EntityID) throws -> DatabasePool {
        var configuration = Configuration()
        configuration.label = "saver.\(userID.string)"
        // The other process may hold the write lock; wait for it instead of failing.
        configuration.busyMode = .timeout(10)
        // The host app posts Database.suspendNotification before suspension (avoids 0xdead10cc).
        configuration.observesSuspensionNotifications = true
        configuration.prepareDatabase { db in
            // Persistent WAL keeps -wal and -shm on disk so read-only connections in another
            // process can always open the file.
            if !db.configuration.readonly {
                var flag: CInt = 1
                let code = withUnsafeMutablePointer(to: &flag) { pointer in
                    sqlite3_file_control(db.sqliteConnection, nil, SQLITE_FCNTL_PERSIST_WAL, pointer)
                }
                guard code == SQLITE_OK else { throw DatabaseError(resultCode: ResultCode(rawValue: code)) }
            }
        }
        let pool = try DatabasePool(path: url.path, configuration: configuration)
        let migrator = Schema.migrator
        let (owner, superseded) = try pool.read { db in
            (try db.tableExists("store_owner") ? Self.owner(db) : nil, try migrator.hasBeenSuperseded(db))
        }
        if let owner, owner != userID {
            throw LocalStoreError.ownerMismatch(expected: userID, found: owner)
        }
        if superseded { throw LocalStoreError.databaseTooNew }
        try migrator.migrate(pool)
        try pool.write { db in
            if try Self.owner(db) == nil {
                try db.execute(
                    sql: "INSERT INTO store_owner (id, user_id, created_at) VALUES (1, ?, ?)",
                    arguments: [userID, StoreDate.text(Date())])
            }
        }
        return pool
    }

    private static func owner(_ db: Database) throws -> EntityID? {
        try EntityID.fetchOne(db, sql: "SELECT user_id FROM store_owner WHERE id = 1")
    }

    // MARK: - Cross-process change signal

    private func startSignal() {
        switch role {
        case .standalone:
            return
        case .shareExtension:
            let userID = userID
            let cancellable = DatabaseRegionObservation(tracking: .fullDatabase).start(
                in: pool, onError: { _ in }, onChange: { _ in DatabaseChangeSignal.post(for: userID) })
            hooks.set(cancellable)
        case .app:
            let pool = pool
            let observation = DatabaseChangeSignal.observe(userID) {
                // GRDB observations do not see other processes' commits; tell them to refetch.
                pool.asyncWrite({ db in try db.notifyChanges(in: .fullDatabase) }, completion: { _, _ in })
            }
            hooks.set(observation)
        }
    }

    /// Holds whichever signal handle the role uses, so `close()` and `deinit` can stop it.
    private final class Hooks: @unchecked Sendable {
        private let lock = NSLock()
        private var regionObservation: AnyDatabaseCancellable?
        private var darwinObservation: DatabaseChangeObservation?

        func set(_ cancellable: AnyDatabaseCancellable) {
            lock.withLock { regionObservation = cancellable }
        }

        func set(_ observation: DatabaseChangeObservation) {
            lock.withLock { darwinObservation = observation }
        }

        func cancel() {
            let (region, darwin) = lock.withLock {
                defer {
                    regionObservation = nil
                    darwinObservation = nil
                }
                return (regionObservation, darwinObservation)
            }
            region?.cancel()
            darwin?.cancel()
        }
    }
}
