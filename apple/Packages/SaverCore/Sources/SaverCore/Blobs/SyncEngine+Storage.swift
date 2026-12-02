import Foundation
import GRDB

/// What this device keeps available offline (`offline_pins`).
public struct OfflinePins: Sendable, Equatable {
    public var library: Bool
    public var items: Set<EntityID>
    public var collections: Set<EntityID>

    public init(library: Bool = false, items: Set<EntityID> = [], collections: Set<EntityID> = []) {
        self.library = library
        self.items = items
        self.collections = collections
    }

    public var isEmpty: Bool { !library && items.isEmpty && collections.isEmpty }

    /// A read that does not wait for the engine, for menus that need the state when they open.
    public static func read(in store: LocalStore) throws -> OfflinePins {
        try store.pool.read { db in
            var pins = OfflinePins()
            for pin in try OfflinePin.fetchAll(db) {
                switch pin.targetKind {
                case .library: pins.library = true
                case .collection: pins.collections.insert(pin.targetId)
                default: pins.items.insert(pin.targetId)
                }
            }
            return pins
        }
    }
}

/// The bytes of the blob cache by what holds them. A file counts once in the totals, whatever the
/// number of assets that share it. The four groups are exclusive and add up to `bytes`, in this
/// order: a file that an item of a pin needs is `pinned`; else one that is not uploaded yet is
/// `unsynced`; else a thumbnail; else it is `cache`, which is what "Clear cache" removes.
public struct CacheBreakdown: Sendable, Equatable {
    /// Bytes of the files that an item in a collection needs. A file used by items in two
    /// collections counts in both rows, so the rows can add up to more than `bytes`.
    public struct CollectionBytes: Sendable, Equatable, Identifiable {
        public var id: EntityID
        public var bytes: Int64
        public var pinnedBytes: Int64
    }

    public var files: Int
    public var bytes: Int64
    public var pinnedBytes: Int64
    public var unsyncedBytes: Int64
    public var thumbnailBytes: Int64
    public var cacheBytes: Int64
    /// Live collections with at least one file, largest first.
    public var collections: [CollectionBytes]
    /// Files that no item in a collection needs.
    public var uncollectedBytes: Int64

    public static let empty = CacheBreakdown(
        files: 0, bytes: 0, pinnedBytes: 0, unsyncedBytes: 0, thumbnailBytes: 0, cacheBytes: 0, collections: [],
        uncollectedBytes: 0)
}

extension SyncEngine {
    /// The pins of this device.
    public func pins() throws -> OfflinePins {
        try OfflinePins.read(in: store)
    }

    /// "Clear cache": removes every file that no pin, upload, outbox op or kept row needs.
    /// Thumbnails stay. Returns the bytes freed. The same rule as `evict`, with no budget.
    @discardableResult
    public func clearCache() throws -> Int64 {
        try evict(toFit: 0)
    }

    public func cacheBreakdown() throws -> CacheBreakdown {
        try dbRead { db in
            let entries = try Self.breakdownRows(db)
            let memberships = try Self.collectionMemberships(db)
            return Self.breakdown(entries, memberships: memberships)
        }
    }

    struct BreakdownRow {
        let path: String
        let bytes: Int64
        let itemID: EntityID?
        let pinned: Bool
        let unsynced: Bool
        let thumbnail: Bool
    }

    /// The flags are the ones `cacheRows` joins into `protected`, kept apart.
    static func breakdownRows(_ db: Database) throws -> [BreakdownRow] {
        try Row.fetchAll(
            db,
            sql: """
                SELECT c.path, c.bytes, a.item_id,
                    COALESCE(a.item_id IN (\(pinnedItemsSQL)), 0) AS pinned,
                    (a.state IS NOT NULL AND a.state != 'uploaded')
                    OR c.asset_id IN (SELECT asset_id FROM upload_queue)
                    OR c.asset_id IN (SELECT entity_id FROM outbox WHERE entity = 'assets')
                    OR c.asset_id IN (SELECT id FROM sync_kept WHERE entity = 'assets') AS unsynced,
                    COALESCE(a.role = 'thumbnail', 0) AS thumbnail
                FROM local_asset_cache c LEFT JOIN assets a ON a.id = c.asset_id
                """
        ).map {
            BreakdownRow(
                path: $0["path"], bytes: $0["bytes"], itemID: $0["item_id"], pinned: $0["pinned"],
                unsynced: $0["unsynced"], thumbnail: $0["thumbnail"])
        }
    }

    /// Live collections by item: live memberships in live collections.
    static func collectionMemberships(_ db: Database) throws -> [EntityID: Set<EntityID>] {
        var result: [EntityID: Set<EntityID>] = [:]
        let rows = try Row.fetchAll(
            db,
            sql: """
                SELECT ic.item_id, ic.collection_id FROM item_collections ic
                JOIN collections c ON c.id = ic.collection_id
                WHERE ic.deleted_at IS NULL AND c.deleted_at IS NULL
                """)
        for row in rows {
            let item: EntityID = row["item_id"]
            let collection: EntityID = row["collection_id"]
            result[item, default: []].insert(collection)
        }
        return result
    }

    static func breakdown(_ rows: [BreakdownRow], memberships: [EntityID: Set<EntityID>]) -> CacheBreakdown {
        struct File {
            var bytes: Int64 = 0
            var pinned = false
            var unsynced = false
            var thumbnail = false
            var collections = Set<EntityID>()
        }
        var files: [String: File] = [:]
        for row in rows {
            var file = files[row.path] ?? File()
            file.bytes = max(file.bytes, row.bytes)
            file.pinned = file.pinned || row.pinned
            file.unsynced = file.unsynced || row.unsynced
            file.thumbnail = file.thumbnail || row.thumbnail
            if let item = row.itemID, let collections = memberships[item] { file.collections.formUnion(collections) }
            files[row.path] = file
        }
        var result = CacheBreakdown.empty
        var perCollection: [EntityID: (bytes: Int64, pinned: Int64)] = [:]
        for file in files.values {
            result.files += 1
            result.bytes += file.bytes
            if file.pinned {
                result.pinnedBytes += file.bytes
            } else if file.unsynced {
                result.unsyncedBytes += file.bytes
            } else if file.thumbnail {
                result.thumbnailBytes += file.bytes
            } else {
                result.cacheBytes += file.bytes
            }
            if file.collections.isEmpty { result.uncollectedBytes += file.bytes }
            for collection in file.collections {
                var entry = perCollection[collection] ?? (0, 0)
                entry.bytes += file.bytes
                if file.pinned { entry.pinned += file.bytes }
                perCollection[collection] = entry
            }
        }
        result.collections = perCollection.map {
            CacheBreakdown.CollectionBytes(id: $0.key, bytes: $0.value.bytes, pinnedBytes: $0.value.pinned)
        }.sorted { ($1.bytes, $1.id.string) < ($0.bytes, $0.id.string) }
        return result
    }
}
