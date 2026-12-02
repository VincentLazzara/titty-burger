import Foundation
import GRDB

// Needs attention actions on single entries (WP-2.9). `retry()` and `discard(kind:)` act on every
// paused op; the list the user sees acts on the ops of one entry.
extension SyncEngine {
    /// Retry: the ops go with the next push.
    public func retry(clientChangeIDs: [EntityID]) throws {
        try dbWrite { db in
            for id in clientChangeIDs {
                try db.execute(
                    sql: "UPDATE outbox SET paused = NULL, detail = NULL WHERE client_change_id = ? AND paused IS NOT NULL",
                    arguments: [id])
            }
        }
        trigger(.localChange)
    }

    /// Discard: drops the paused ops. Each affected row returns to the server's last row with the
    /// remaining pending ops on top; a row the server never had goes.
    public func discard(clientChangeIDs: [EntityID]) throws {
        let ids = Set(clientChangeIDs)
        try dbWrite { db in
            let dropped = try SyncDatabase.ops(db, paused: true).filter { ids.contains($0.clientChangeId) }
            try discard(dropped, db: db)
            try SyncDatabase.dropUnusedKept(db)
        }
    }

    /// Removes the notice of `kind` for one row, for example a restore that the server refused
    /// because the item was purged.
    public func dismissNotice(kind: String, entityID: EntityID?) throws {
        try dbWrite { db in
            if let entityID {
                try db.execute(
                    sql: "DELETE FROM sync_notices WHERE kind = ? AND entity_id = ?", arguments: [kind, entityID])
            } else {
                try SyncDatabase.clearNotices(db, kind: kind)
            }
        }
    }

    /// The item that an entry is about: the item of a paused op, the item of a failed asset or
    /// the row of a notice. Nil for rows that belong to no item (settings).
    public func itemID(of entry: AttentionEntry) throws -> EntityID? {
        try dbRead { db in
            if let change = entry.clientChangeID, let op = try OutboxEntry.filter(Column("client_change_id") == change).fetchOne(db) {
                return try opItem(op, db: db).flatMap(EntityID.init)
            }
            guard let entity = entry.entity, let id = entry.entityID else { return nil }
            if entity == .items { return id }
            if entity == .assets {
                return try EntityID.fetchOne(db, sql: "SELECT item_id FROM assets WHERE id = ?", arguments: [id])
            }
            return nil
        }
    }

    /// A name for each item that an entry is about: its title, source title or source domain. An
    /// item that the server purged has no title left; the row kept for "Keep as new item" has.
    public func itemTitles(_ ids: Set<EntityID>) throws -> [EntityID: String] {
        try dbRead { db in
            var titles: [EntityID: String] = [:]
            for id in ids {
                let live = try Row.fetchOne(
                    db, sql: "SELECT title, source_title, source_domain FROM items WHERE id = ?", arguments: [id])
                let kept = try SyncDatabase.kept(db, entity: .items, itemID: id.string).first
                let candidates: [String?] =
                    [live?["title"], live?["source_title"], live?["source_domain"]]
                    + ["title", "source_title", "source_domain"].map { kept?[$0]?.stringValue }
                if let title = candidates.lazy.compactMap({ $0 }).first(where: { !$0.isEmpty }) { titles[id] = title }
            }
            return titles
        }
    }
}
