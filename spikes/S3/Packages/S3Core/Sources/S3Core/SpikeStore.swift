import Foundation
@_exported import GRDB

public struct ItemRow: Codable, FetchableRecord, PersistableRecord, Sendable {
    public static let databaseTableName = "items"
    public var id: String
    public var kind: String
    public var title: String
    public var createdAt: Double
}

public struct AssetRow: Codable, FetchableRecord, PersistableRecord, Sendable {
    public static let databaseTableName = "assets"
    public var id: String
    public var itemID: String
    public var path: String
    public var thumbPath: String?
    public var sha256: String
    public var bytes: Int64
    public var width: Int?
    public var height: Int?
}

public struct OutboxRow: Codable, FetchableRecord, PersistableRecord, Sendable {
    public static let databaseTableName = "outbox"
    public var id: String
    public var assetID: String
    public var op: String
    public var state: String
    public var attempts: Int
}

/// One GRDB DatabasePool in the App Group container, shared by the app and the share extension.
public final class SpikeStore {
    public let pool: DatabasePool
    public let directory: URL

    public init(groupURL: URL, accountID: String) throws {
        directory = groupURL.appendingPathComponent("accounts/\(accountID)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory.appendingPathComponent("blobs"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: directory.appendingPathComponent("thumbs"), withIntermediateDirectories: true)
        var config = Configuration()
        config.busyMode = .timeout(5)
        config.observesSuspensionNotifications = true
        pool = try DatabasePool(path: directory.appendingPathComponent("spike.sqlite").path, configuration: config)
        try migrate()
    }

    private func migrate() throws {
        var migrator = DatabaseMigrator()
        migrator.registerMigration("v1") { db in
            try db.create(table: "items") { t in
                t.primaryKey("id", .text)
                t.column("kind", .text).notNull()
                t.column("title", .text).notNull()
                t.column("createdAt", .double).notNull()
            }
            try db.create(table: "assets") { t in
                t.primaryKey("id", .text)
                t.column("itemID", .text).notNull().references("items")
                t.column("path", .text).notNull()
                t.column("thumbPath", .text)
                t.column("sha256", .text).notNull()
                t.column("bytes", .integer).notNull()
                t.column("width", .integer)
                t.column("height", .integer)
            }
            try db.create(table: "outbox") { t in
                t.primaryKey("id", .text)
                t.column("assetID", .text).notNull().references("assets")
                t.column("op", .text).notNull()
                t.column("state", .text).notNull()
                t.column("attempts", .integer).notNull().defaults(to: 0)
            }
        }
        try migrator.migrate(pool)
    }

    /// The item, its asset and the upload row are committed together or not at all.
    public func commit(item: ItemRow, asset: AssetRow) throws {
        try pool.write { db in
            try item.insert(db)
            try asset.insert(db)
            try OutboxRow(id: UUID().uuidString, assetID: asset.id, op: "upload", state: "pending", attempts: 0).insert(db)
        }
    }

    public func counts() throws -> (items: Int, assets: Int, outbox: Int) {
        try pool.read { db in
            (try ItemRow.fetchCount(db), try AssetRow.fetchCount(db), try OutboxRow.fetchCount(db))
        }
    }

    public func outbox() throws -> [OutboxRow] {
        try pool.read { try OutboxRow.fetchAll($0) }
    }

    public func asset(id: String) throws -> AssetRow? {
        try pool.read { try AssetRow.fetchOne($0, key: id) }
    }

    public func setOutboxState(assetID: String, state: String, bumpAttempts: Bool = false) throws {
        try pool.write { db in
            try db.execute(
                sql: "UPDATE outbox SET state = ?, attempts = attempts + ? WHERE assetID = ?",
                arguments: [state, bumpAttempts ? 1 : 0, assetID]
            )
        }
    }
}
