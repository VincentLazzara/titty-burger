import Foundation
import GRDB

/// The blob cache of one account. Equal bytes share one file (`blobs/<sha256>`), so a file counts
/// once and goes only when no entry that needs it is left.
public struct CacheUsage: Sendable, Equatable {
    public var bytes: Int64
    /// Bytes eviction never removes: pinned, unsynced, kept for "Keep as new item", thumbnails.
    public var protectedBytes: Int64
    public var files: Int
    public var budget: Int64
}

extension SyncEngine {
    public static let defaultCacheBudget: Int64 = 2 << 30

    public func setCacheBudget(_ bytes: Int64) {
        cacheBudget = bytes
    }

    public func cacheUsage() throws -> CacheUsage {
        try dbRead { db in
            let files = Self.files(try Self.cacheRows(db))
            return CacheUsage(
                bytes: files.reduce(0) { $0 + $1.bytes },
                protectedBytes: files.filter(\.protected).reduce(0) { $0 + $1.bytes }, files: files.count,
                budget: cacheBudget)
        }
    }

    /// The file holding an asset's bytes on this device, or nil. Marks it used, for eviction.
    public func localFile(assetID: EntityID) throws -> URL? {
        try dbWrite { db in
            guard try hasBytes(assetID, db: db), let entry = try SyncDatabase.cacheEntry(db, assetID: assetID) else {
                return nil
            }
            try db.execute(
                sql: "UPDATE local_asset_cache SET last_used_at = ? WHERE asset_id = ?",
                arguments: [StoreDate.text(clock()), assetID])
            return store.directoryURL.appendingPathComponent(entry.path)
        }
    }

    /// Drops cache entries of assets that no longer exist here (not those kept for "Keep as new
    /// item"), then removes least recently used files until the cache fits `budget` (default:
    /// the engine's budget). Files of pinned items, of unsynced assets (not `uploaded`, queued
    /// for upload, or with an outbox op), of kept rows and thumbnails stay. Returns bytes freed.
    @discardableResult
    public func evict(toFit budget: Int64? = nil) throws -> Int64 {
        let limit = budget ?? cacheBudget
        return try dbWrite { db in
            let rows = try Self.cacheRows(db)
            var removed = Set(rows.filter { $0.orphan && !$0.protected }.map(\.assetID))
            var files = Self.files(rows.filter { !removed.contains($0.assetID) })
            var usage = files.reduce(0) { $0 + $1.bytes }
            files.sort { ($0.lastUsed, $0.path) < ($1.lastUsed, $1.path) }
            for file in files where usage > limit && !file.protected {
                removed.formUnion(file.assetIDs)
                usage -= file.bytes
            }
            guard !removed.isEmpty else { return 0 }
            let before = Self.files(rows).reduce(0) { $0 + $1.bytes }
            for id in removed {
                try db.execute(sql: "DELETE FROM local_asset_cache WHERE asset_id = ?", arguments: [id])
            }
            // A file goes when no entry refers to it any more. Deleting inside the transaction keeps
            // a concurrent `attachAsset` of the same bytes from recording a file that is gone.
            let kept = Set(rows.filter { !removed.contains($0.assetID) }.map(\.path))
            for path in Set(rows.map(\.path)).subtracting(kept) {
                try? FileManager.default.removeItem(at: store.directoryURL.appendingPathComponent(path))
            }
            SaverLog.log(.info, .blobs, "evicted", ["entries": .int(removed.count), "bytes": .int(Int(before - usage))])
            return before - usage
        }
    }

    struct CacheRow {
        let assetID: EntityID
        let path: String
        let bytes: Int64
        let lastUsed: String
        let orphan: Bool
        let protected: Bool
    }

    struct CacheFile {
        let path: String
        let bytes: Int64
        let lastUsed: String
        let protected: Bool
        let assetIDs: [EntityID]
    }

    static func cacheRows(_ db: Database) throws -> [CacheRow] {
        try Row.fetchAll(
            db,
            sql: """
                SELECT c.asset_id, c.path, c.bytes, c.last_used_at, a.id IS NULL AS orphan,
                    (a.state IS NOT NULL AND a.state != 'uploaded') OR a.role = 'thumbnail'
                    OR c.asset_id IN (\(shownPolishedSQL))
                    OR c.asset_id IN (SELECT asset_id FROM upload_queue)
                    OR c.asset_id IN (SELECT entity_id FROM outbox WHERE entity = 'assets')
                    OR c.asset_id IN (SELECT id FROM sync_kept WHERE entity = 'assets')
                    OR a.item_id IN (\(pinnedItemsSQL)) AS protected
                FROM local_asset_cache c LEFT JOIN assets a ON a.id = c.asset_id
                """
        ).map {
            CacheRow(
                assetID: $0["asset_id"], path: $0["path"], bytes: $0["bytes"], lastUsed: $0["last_used_at"],
                orphan: $0["orphan"], protected: $0["protected"] ?? false)
        }
    }

    /// One file per path: the largest recorded size, the latest use, protected when any entry is.
    static func files(_ rows: [CacheRow]) -> [CacheFile] {
        Dictionary(grouping: rows, by: \.path).map { path, entries in
            CacheFile(
                path: path, bytes: entries.map(\.bytes).max() ?? 0, lastUsed: entries.map(\.lastUsed).max() ?? "",
                protected: entries.contains(where: \.protected), assetIDs: entries.map(\.assetID))
        }
    }
}
