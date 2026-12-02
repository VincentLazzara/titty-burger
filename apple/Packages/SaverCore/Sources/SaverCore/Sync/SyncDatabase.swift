import Foundation
import GRDB

/// SQL for the sync engine's client-only tables (`02` "Client-only tables", schema `v2`).
enum SyncDatabase {
    static func state(_ db: Database) throws -> SyncState {
        try SyncState.fetchOne(db, key: 1) ?? SyncState()
    }

    static func ops(_ db: Database, paused: Bool? = nil) throws -> [OutboxEntry] {
        var request = OutboxEntry.order(Column("position"))
        if let paused {
            request = request.filter(paused ? Column("paused") != nil : Column("paused") == nil)
        }
        return try request.fetchAll(db)
    }

    static func ops(_ db: Database, entity: SyncEntity, id: EntityID) throws -> [OutboxEntry] {
        try OutboxEntry.filter(Column("entity") == entity && Column("entity_id") == id)
            .order(Column("position")).fetchAll(db)
    }

    static func hasOps(_ db: Database, entity: SyncEntity, id: EntityID) throws -> Bool {
        try OutboxEntry.filter(Column("entity") == entity && Column("entity_id") == id).fetchCount(db) > 0
    }

    // MARK: - Server rows

    static func base(_ db: Database, entity: SyncEntity, id: EntityID) throws -> JSONMap? {
        let value = try JSONValue.fetchOne(
            db, sql: "SELECT row FROM sync_base WHERE entity = ? AND id = ?", arguments: [entity, id])
        if case let .object(row)? = value { return row }
        return nil
    }

    static func saveBase(_ db: Database, entity: SyncEntity, id: EntityID, row: JSONMap) throws {
        try db.execute(
            sql: """
                INSERT INTO sync_base (entity, id, row) VALUES (?, ?, ?)
                ON CONFLICT (entity, id) DO UPDATE SET row = excluded.row
                """,
            arguments: [entity, id, JSONValue.object(row)])
    }

    static func deleteBase(_ db: Database, entity: SyncEntity, id: EntityID) throws {
        try db.execute(sql: "DELETE FROM sync_base WHERE entity = ? AND id = ?", arguments: [entity, id])
    }

    // MARK: - Rows kept for "Keep as new item"

    /// True when the outbox holds an op (other than `purge`) of the item or of a row created for it.
    static func hasWork(_ db: Database, itemID: String) throws -> Bool {
        try Bool.fetchOne(
            db,
            sql: """
                SELECT EXISTS (SELECT 1 FROM outbox WHERE op != 'purge'
                    AND (entity_id = ?1 OR json_extract(fields, '$.item_id') = ?1))
                """,
            arguments: [itemID]) ?? false
    }

    /// Keeps the first copy: the row as it was before the server purge removed it.
    static func keep(_ db: Database, entity: SyncEntity, itemID: String, row: JSONMap) throws {
        guard let id = row["id"]?.stringValue else { return }
        try db.execute(
            sql: "INSERT OR IGNORE INTO sync_kept (entity, id, item_id, row) VALUES (?, ?, ?, ?)",
            arguments: [entity, id, itemID, JSONValue.object(row)])
    }

    static func kept(_ db: Database, entity: SyncEntity, itemID: String) throws -> [JSONMap] {
        try JSONValue.fetchAll(
            db, sql: "SELECT row FROM sync_kept WHERE entity = ? AND item_id = ? ORDER BY id",
            arguments: [entity, itemID]
        ).compactMap { if case let .object(row) = $0 { row } else { nil } }
    }

    /// Drops kept rows of items that have no pending work left.
    static func dropUnusedKept(_ db: Database) throws {
        try db.execute(
            sql: """
                DELETE FROM sync_kept WHERE NOT EXISTS (SELECT 1 FROM outbox WHERE op != 'purge'
                    AND (entity_id = sync_kept.item_id OR json_extract(fields, '$.item_id') = sync_kept.item_id))
                """)
    }

    // MARK: - Notices

    static func addNotice(_ db: Database, kind: String, entity: SyncEntity?, id: EntityID?, detail: JSONMap, at: Date)
        throws
    {
        try db.execute(
            sql: "INSERT INTO sync_notices (kind, entity, entity_id, detail, created_at) VALUES (?, ?, ?, ?, ?)",
            arguments: [kind, entity, id, JSONValue.object(detail), StoreDate.text(at)])
    }

    static func notices(_ db: Database) throws -> [AttentionEntry] {
        try Row.fetchAll(db, sql: "SELECT * FROM sync_notices ORDER BY position").map { row in
            let detail: JSONValue? = row["detail"]
            return AttentionEntry(
                kind: row["kind"], entity: row["entity"], entityID: row["entity_id"], clientChangeID: nil,
                detail: { if case let .object(map)? = detail { map } else { nil } }())
        }
    }

    static func clearNotices(_ db: Database, kind: String?) throws {
        if let kind {
            try db.execute(sql: "DELETE FROM sync_notices WHERE kind = ?", arguments: [kind])
        } else {
            try db.execute(sql: "DELETE FROM sync_notices")
        }
    }

    // MARK: - Upload queue

    static func queueUpload(_ db: Database, assetID: EntityID, at: Date) throws {
        try db.execute(
            sql: "INSERT OR IGNORE INTO upload_queue (asset_id, enqueued_at) VALUES (?, ?)",
            arguments: [assetID, StoreDate.text(at)])
    }

    static func uploads(_ db: Database) throws -> [EntityID] {
        try EntityID.fetchAll(db, sql: "SELECT asset_id FROM upload_queue ORDER BY enqueued_at, rowid")
    }

    static func uploadFailed(_ db: Database, assetID: EntityID, error: String) throws {
        try db.execute(
            sql: "UPDATE upload_queue SET attempts = attempts + 1, last_error = ? WHERE asset_id = ?",
            arguments: [error, assetID])
    }

    static func uploadDone(_ db: Database, assetID: EntityID) throws {
        try db.execute(sql: "DELETE FROM upload_queue WHERE asset_id = ?", arguments: [assetID])
    }

    // MARK: - Local bytes

    static func cacheEntry(_ db: Database, assetID: EntityID) throws -> LocalAssetCacheEntry? {
        try LocalAssetCacheEntry.fetchOne(db, key: assetID)
    }
}

/// A Needs attention entry: a paused op (its ack status), a dropped restore (`purged`), or an
/// asset that could not be uploaded (`asset_failed`).
public struct AttentionEntry: Sendable, Equatable {
    public var kind: String
    public var entity: SyncEntity?
    public var entityID: EntityID?
    /// The paused op, when the entry is one.
    public var clientChangeID: EntityID?
    /// The server's answer: `field` for `forbidden_*`, `detail` for `invalid`, dates for deletes.
    public var detail: JSONMap?
}
