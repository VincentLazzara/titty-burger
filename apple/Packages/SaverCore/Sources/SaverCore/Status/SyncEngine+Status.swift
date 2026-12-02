import Foundation
import GRDB

extension SyncEngine {
    /// The item's status from this device's local state (`02` §12).
    public func status(of itemID: EntityID) throws -> StatusDerivation.Output {
        try dbRead { db in StatusDerivation.derive(try statusInput(of: itemID, db: db)) }
    }

    /// The derivation input: the item's outbox ops, network and session on top of `contentInput`.
    func statusInput(of itemID: EntityID, db: Database) throws -> StatusDerivation.Input {
        var input = try contentInput(of: itemID, db: db)
        for op in try SyncDatabase.ops(db) where try opItem(op, db: db) == itemID.string {
            if let paused = op.paused {
                input.pausedError = input.pausedError ?? paused
            } else if inFlight.contains(op.clientChangeId) {
                input.inFlight += 1
            } else {
                input.pending += 1
            }
        }
        input.network = online ? .online : .offline
        input.session = transport.sessionState()
        return input
    }

    /// The item's type, cover, asset rows and reading state: enough for its required assets.
    func contentInput(of itemID: EntityID, db: Database) throws -> StatusDerivation.Input {
        let item = try RowCodec.load(.items, id: itemID, in: db) ?? [:]
        let type = ItemType(rawValue: item["type"]?.stringValue ?? ItemType.note.rawValue)
        let detail: SyncEntity = type == .video ? .transcripts : .readingContent
        let reading = try RowCodec.load(detail, id: itemID, in: db)?["state"]?.stringValue
        let assets = try Asset.filter(Column("item_id") == itemID).fetchAll(db).map { asset in
            StatusDerivation.AssetInput(
                id: asset.id, role: asset.role, serverState: asset.state, originHere: asset.originDeviceId == deviceID,
                local: try hasBytes(asset.id, db: db), uploading: uploading.contains(asset.id), mime: asset.mime,
                deleted: asset.deletedAt != nil)
        }
        return StatusDerivation.Input(
            type: type, coverAssetId: item["cover_asset_id"]?.stringValue.flatMap(EntityID.init), assets: assets,
            reading: reading)
    }
}
