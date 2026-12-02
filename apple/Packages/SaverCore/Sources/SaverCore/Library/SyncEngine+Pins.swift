import Foundation
import GRDB

/// The pinned strip (WP-9.1, LIB-12): `items.pin_key` is a fractional index like
/// `collections.sort_key`, last-writer-wins, compared bytewise with ties by id, so every device
/// shows the same order. Trash keeps the key; the strip shows live items only.
extension SyncEngine {
    /// The server's limit on `pin_key` (`0020_pins.sql`). A key that would pass it renumbers the
    /// whole strip with short keys.
    static let maxPinKeyLength = 64

    /// Live pinned items, in strip order.
    public func pinnedItemIDs() throws -> [EntityID] {
        try dbRead { db in try Self.pinned(db).map(\.id) }
    }

    /// Pins the items after the last pin, in the order given. Items already pinned stay where they
    /// are; items that are not live here (trashed, purged, never pulled) are skipped.
    public func pin(itemIDs: [EntityID]) throws {
        try dbWrite { db in
            let pinned = try Self.pinned(db)
            let already = Set(pinned.map(\.id))
            let new = try Self.existing(itemIDs.filter { !already.contains($0) }, live: true, db: db)
            let keys = SortKey.sequence(after: pinned.last?.key, count: new.count)
            if let last = keys.last, last.count > Self.maxPinKeyLength {
                try renumber(pinned.map(\.id) + new, db: db)
                return
            }
            for (id, key) in zip(new, keys) {
                try write(.items, id: id, fields: ["pin_key": .string(key)], db: db)
            }
        }
        trigger(.localChange)
    }

    /// Unpins the items. A purged item keeps its tombstone as it is.
    public func unpin(itemIDs: [EntityID]) throws {
        try dbWrite { db in
            for id in try Self.existing(itemIDs, live: false, db: db) {
                try write(.items, id: id, fields: ["pin_key": .null], db: db)
            }
        }
        trigger(.localChange)
    }

    /// Moves a pinned item so that it sits at `index` of the strip without it (a drop position).
    /// Pins an unpinned item there. Does nothing for an item that is not live here.
    public func movePin(_ id: EntityID, toIndex index: Int) throws {
        try dbWrite { db in
            guard try !Self.existing([id], live: true, db: db).isEmpty else { return }
            let others = try Self.pinned(db).filter { $0.id != id }
            let position = min(max(index, 0), others.count)
            let lower = position > 0 ? others[position - 1].key : nil
            let upper = position < others.count ? others[position].key : nil
            // Equal neighbors (two devices picked the same key) have no key between them: this one
            // sorts after both and before the next pin.
            let key = SortKey.between(lower, upper)
            if key.count > Self.maxPinKeyLength {
                var order = others.map(\.id)
                order.insert(id, at: position)
                try renumber(order, db: db)
                return
            }
            try write(.items, id: id, fields: ["pin_key": .string(key)], db: db)
        }
        trigger(.localChange)
    }

    /// Gives the pins in `order` evenly spaced short keys, writing only the keys that change.
    private func renumber(_ order: [EntityID], db: Database) throws {
        let current = Dictionary(try Self.pinned(db).map { ($0.id, $0.key) }, uniquingKeysWith: { first, _ in first })
        for (id, key) in zip(order, SortKey.spread(count: order.count)) where current[id] != key {
            try write(.items, id: id, fields: ["pin_key": .string(key)], db: db)
        }
    }

    /// The ids of `ids` with an item row here that is not purged (and, with `live`, not in Trash),
    /// in the order given. Writing a field of any other id would make a row with no type.
    private static func existing(_ ids: [EntityID], live: Bool, db: Database) throws -> [EntityID] {
        guard !ids.isEmpty else { return [] }
        let found = try EntityID.fetchSet(
            db,
            sql: """
                SELECT id FROM items
                WHERE id IN (SELECT value FROM json_each(?)) AND purged_at IS NULL
                  AND (? = 0 OR deleted_at IS NULL)
                """,
            arguments: [String(decoding: try JSONEncoder().encode(ids.map(\.string)), as: UTF8.self), live])
        return ids.filter(found.contains)
    }

    private static func pinned(_ db: Database) throws -> [(id: EntityID, key: String)] {
        try Row.fetchAll(
            db,
            sql: """
                SELECT id, pin_key FROM items
                WHERE pin_key IS NOT NULL AND deleted_at IS NULL AND purged_at IS NULL
                ORDER BY pin_key, id
                """
        ).map { (id: $0["id"], key: $0["pin_key"]) }
    }
}
