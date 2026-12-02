import Foundation
import GRDB

// The upload queue (`02` §8). Bytes go up only after the server acknowledged the asset row, and
// only `asset_mark_uploaded` sets `uploaded`, after it checked the object. A failed or
// interrupted transfer keeps its queue entry, so a later run finishes the same asset id and path.
extension SyncEngine {
    /// Uploads queued bytes whose asset row the server already has (or only `assetID`), then calls
    /// `asset_mark_uploaded` for each.
    @discardableResult
    public func upload(assetID: EntityID? = nil) async throws -> SyncOutcome {
        try await run { try await self.runUpload(only: assetID) }
    }

    func runUpload(only assetID: EntityID?) async throws {
        let (queue, unacked) = try dbRead { db in
            (try SyncDatabase.uploads(db),
             Set(try EntityID.fetchAll(db, sql: "SELECT entity_id FROM outbox WHERE entity = 'assets'")))
        }
        for id in queue where (assetID == nil || id == assetID) && !unacked.contains(id) {
            guard let asset = try dbRead({ db in try Asset.fetchOne(db, key: id) }),
                asset.state == .pendingUpload
            else {
                try dbWrite { db in try SyncDatabase.uploadDone(db, assetID: id) }
                continue
            }
            let file = try store.blobURL(sha256: asset.sha256)
            guard try Self.fileMatches(file, asset: asset) else {
                try await verify(id, bytesMissing: true)
                continue
            }
            uploading.insert(id)
            defer { uploading.remove(id) }
            do {
                try await transport.upload(fileURL: file, bucket: asset.bucket, sha256: asset.sha256, mime: asset.mime)
            } catch let error as URLError {
                SaverLog.failure(.blobs, "upload_failed", error, ["asset": .string(id.string)])
                try dbWrite { db in try SyncDatabase.uploadFailed(db, assetID: id, error: error.localizedDescription) }
                continue
            } catch let error as SyncTransferError {
                SaverLog.failure(.blobs, "upload_failed", error, ["asset": .string(id.string)])
                try dbWrite { db in try SyncDatabase.uploadFailed(db, assetID: id, error: "\(error)") }
                continue
            } catch {
                try interrupt(error)
            }
            try await verify(id, bytesMissing: false)
        }
    }

    /// `asset_mark_uploaded`. With `bytesMissing` (this device lost the bytes), `object_missing`
    /// means nobody has them: the asset becomes `failed` and shows under Needs attention.
    private func verify(_ id: EntityID, bytesMissing: Bool) async throws {
        let response = try await call({ try await self.transport.markUploaded(assetID: id) }, serverTime: \.serverTime)
        SaverLog.log(
            response.status == "applied" ? .info : .warn, .blobs, "upload_checked",
            ["asset": .string(id.string), "status": .string(response.status), "bytes_missing": .bool(bytesMissing)])
        try dbWrite { db in
            switch response.status {
            case "applied":
                try SyncDatabase.uploadDone(db, assetID: id)
                if let asset = response.asset { try applyIncoming(.assets, row: asset, db: db) }
            case AckStatus.targetDeleted.rawValue, AckStatus.forbiddenReference.rawValue:
                try SyncDatabase.uploadDone(db, assetID: id)
            case "object_missing" where bytesMissing:
                try SyncDatabase.uploadDone(db, assetID: id)
                try write(.assets, id: id, fields: ["state": .string(AssetState.failed.rawValue)], db: db)
            default:
                try SyncDatabase.uploadFailed(db, assetID: id, error: response.status)
            }
        }
        if bytesMissing { trigger(.localChange) }
    }

    /// The local file has the asset's size and sha256.
    static func fileMatches(_ file: URL, asset: Asset) throws -> Bool {
        let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.int64Value
        guard size == asset.bytes else { return false }
        return try BlobStore.sha256(of: file) == asset.sha256
    }
}
