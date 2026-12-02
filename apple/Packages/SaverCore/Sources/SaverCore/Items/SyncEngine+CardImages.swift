import Foundation
import GRDB

extension SyncEngine {
    /// Ids of the polished images that cards show: the newest uploaded `polished` asset of each
    /// item whose `polish_state` is `ready` and whose `polish_params.use_original` is not true.
    static let shownPolishedSQL = """
        SELECT a.id FROM assets a
        JOIN product_details p ON p.id = a.item_id
        JOIN items i ON i.id = a.item_id
        WHERE a.role = 'polished' AND a.state = 'uploaded' AND a.deleted_at IS NULL
            AND p.deleted_at IS NULL AND p.polish_state = 'ready'
            AND coalesce(json_extract(p.polish_params, '$.use_original'), 0) != 1
            AND i.purged_at IS NULL
            AND NOT EXISTS (
                SELECT 1 FROM assets b WHERE b.item_id = a.item_id AND b.role = 'polished'
                    AND b.deleted_at IS NULL AND b.state != 'failed'
                    AND (b.created_at > a.created_at OR (b.created_at = a.created_at AND b.id > a.id)))
        """

    /// The polished image is a card image, so it downloads eagerly like a thumbnail (WP-3.6) and
    /// eviction keeps it (`cacheRows`). Called from `refreshDownloads`.
    func enqueuePolishedImages(_ db: Database) throws {
        let ids = try EntityID.fetchAll(
            db, sql: "SELECT id FROM (\(Self.shownPolishedSQL)) WHERE id NOT IN (SELECT asset_id FROM local_asset_cache)")
        for id in ids where try !hasBytes(id, db: db) {
            try enqueueDownload(id, priority: .thumbnail, db: db)
        }
    }
}
