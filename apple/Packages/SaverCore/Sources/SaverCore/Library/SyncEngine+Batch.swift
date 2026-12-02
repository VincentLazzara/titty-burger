import Foundation
import GRDB

/// Tag edits of many items at once (WP-2.2, LIB-08). One local transaction, so its outbox ops
/// are contiguous and push together, in order (`02`: changes in a batch apply in order).
/// `setFavorite`, `setArchived` and `setMembership` (WP-2.4) already take many items.
extension SyncEngine {
    /// Adds each tag in `add` to every item that has no live row of it yet (`tag_norm`), then
    /// tombstones every live row of each tag in `remove`, rule rows included.
    public func updateTags(itemIDs: [EntityID], add: [String], remove: [String]) throws {
        let adds = Self.uniqueTags(add)
        let removes = Set(remove.map(TagNormalization.normalize).filter { !$0.isEmpty })
        try dbWrite { db in
            for itemID in itemIDs {
                let live = try Set(
                    String.fetchAll(
                        db, sql: "SELECT tag_norm FROM item_tags WHERE item_id = ? AND deleted_at IS NULL",
                        arguments: [itemID]))
                for (tag, norm) in adds where !live.contains(norm) && !removes.contains(norm) {
                    try write(
                        .itemTags, id: EntityID(),
                        fields: [
                            "item_id": .string(itemID.string), "tag": .string(tag),
                            "source": .string(TagSource.user.rawValue),
                        ], db: db)
                }
                for norm in removes where live.contains(norm) {
                    let ids = try EntityID.fetchAll(
                        db, sql: "SELECT id FROM item_tags WHERE item_id = ? AND tag_norm = ? AND deleted_at IS NULL",
                        arguments: [itemID, norm])
                    for id in ids { try record(.itemTags, id: id, op: .delete, db: db) }
                }
            }
        }
        trigger(.localChange)
    }

    /// Trimmed tags, one per `tag_norm` (the first spelling), without empty ones.
    static func uniqueTags(_ tags: [String]) -> [(tag: String, norm: String)] {
        var seen: Set<String> = []
        var result: [(String, String)] = []
        for raw in tags {
            let tag = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            let norm = TagNormalization.normalize(tag)
            guard !norm.isEmpty, seen.insert(norm).inserted else { continue }
            result.append((tag, norm))
        }
        return result
    }
}
