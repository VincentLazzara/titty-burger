import Foundation
import GRDB

extension SyncEngine {
    /// `status(of:)` for many items in one read, for the library grid (WP-2.1). Nil `itemIDs`
    /// means every item row. The inputs are the ones `statusInput(of:db:)` builds, read in bulk:
    /// every asset row of the item, the reading or transcript state, and the outbox ops.
    public func statuses(of itemIDs: Set<EntityID>? = nil) throws -> [EntityID: StatusDerivation.Output] {
        let network: StatusDerivation.Network = online ? .online : .offline
        let session = transport.sessionState()
        let inFlight = self.inFlight
        let uploading = self.uploading
        let deviceID = self.deviceID
        let accountDirectory = store.directoryURL
        // One directory listing instead of one `fileExists` per cached asset.
        let blobFolder = store.blobsDirectory.lastPathComponent
        let blobs = Set((try? FileManager.default.contentsOfDirectory(atPath: store.blobsDirectory.path)) ?? [])
        func exists(_ path: String) -> Bool {
            let parts = path.split(separator: "/", omittingEmptySubsequences: false)
            if parts.count == 2, parts[0] == blobFolder { return blobs.contains(String(parts[1])) }
            return FileManager.default.fileExists(atPath: accountDirectory.appendingPathComponent(path).path)
        }

        return try dbRead { db in
            var inputs: [EntityID: StatusDerivation.Input] = [:]
            try RawRow.forEach(db, "SELECT id, type, cover_asset_id FROM items") { row in
                guard let id = row.id(0) else { return }
                if let itemIDs, !itemIDs.contains(id) { return }
                inputs[id] = StatusDerivation.Input(
                    type: row.value(1) ?? .note, coverAssetId: row.id(2), network: network, session: session)
            }
            var cached: [EntityID: String] = [:]
            let rows2 = try Row.fetchCursor(db, sql: "SELECT asset_id, path FROM local_asset_cache")
            while let row = try rows2.next() {
                cached[row["asset_id"]] = row["path"]
            }
            let sql =
                "SELECT id, item_id, role, state, origin_device_id, mime, deleted_at FROM assets ORDER BY item_id, id"
            try RawRow.forEach(db, sql) { row in
                guard let itemID = row.id(1), inputs[itemID] != nil, let id = row.id(0) else { return }
                inputs[itemID]?.assets.append(
                    StatusDerivation.AssetInput(
                        id: id, role: row.value(2) ?? .original, serverState: row.value(3) ?? .pendingUpload,
                        originHere: row.id(4) == deviceID, local: cached[id].map(exists) ?? false,
                        uploading: uploading.contains(id), mime: row.string(5), deleted: !row.isNull(6)))
            }
            for (table, video) in [("reading_content", false), ("transcripts", true)] {
                let rows4 = try Row.fetchCursor(db, sql: "SELECT id, state FROM \(table)")
                while let row = try rows4.next() {
                    let id: EntityID = row["id"]
                    guard let type = inputs[id]?.type, (type == .video) == video else { continue }
                    inputs[id]?.reading = row["state"]
                }
            }
            for op in try SyncDatabase.ops(db) {
                guard let item = try opItem(op, db: db).flatMap(EntityID.init), inputs[item] != nil else { continue }
                var input = inputs[item]!
                if let paused = op.paused {
                    input.pausedError = input.pausedError ?? paused
                } else if inFlight.contains(op.clientChangeId) {
                    input.inFlight += 1
                } else {
                    input.pending += 1
                }
                inputs[item] = input
            }
            return inputs.mapValues(StatusDerivation.derive)
        }
    }
}
