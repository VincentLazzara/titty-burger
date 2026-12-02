import Foundation
import GRDB
import SaverCore

/// The `shelf` table: this Mac's ordered list of library items (DEC-04). Client-only: it never
/// goes through the outbox and never syncs. The order is the position column.
struct ShelfStore: Sendable {
    let store: LocalStore

    /// The shelf in order. Rows of items that are purged or unknown here are removed in the same
    /// transaction, so the list never holds an item that cannot come back.
    func load() async throws -> [EntityID] {
        try await store.pool.write { db in
            try db.execute(
                sql: """
                    DELETE FROM shelf WHERE item_id NOT IN (
                        SELECT id FROM items WHERE purged_at IS NULL AND type <> '')
                    """)
            return try EntityID.fetchAll(db, sql: "SELECT item_id FROM shelf ORDER BY position")
        }
    }

    /// Stores `ids` as the whole shelf, in this order.
    func replace(_ ids: [EntityID]) async throws {
        try await store.pool.write { db in
            try db.execute(sql: "DELETE FROM shelf")
            for (position, id) in ids.enumerated() {
                try ShelfEntry(itemId: id, position: Int64(position)).insert(db)
            }
        }
    }
}
