import Foundation
import GRDB

/// Why `fetchNow` returned no file.
public enum FetchNowError: Error, Equatable, Sendable {
    /// The server does not have the bytes: still arriving from another device, failed, or gone.
    case notOnServer
    /// The download did not run or stopped: offline, no session, sync stopped, network error.
    case interrupted(SyncOutcome)
}

extension SyncEngine {
    /// The file of one asset, downloaded now when it is not here: ahead of the download queue,
    /// with progress on `downloadProgress` (one run for one asset), checked against its sha256.
    /// For a drag-out, Copy or Quick Look of an original that waits for the user (WP-2.2).
    public func fetchNow(assetID: EntityID) async throws -> URL {
        if let file = try localFile(assetID: assetID) { return file }
        let outcome = try await run {
            guard try !self.hasLocalBytes(assetID: assetID) else { return }
            guard let asset = try self.dbRead({ db in try Asset.fetchOne(db, key: assetID) }),
                asset.state == .uploaded
            else { throw FetchNowError.notOnServer }
            let feed = self.downloadProgress
            let report: TransferProgressHandler = { done, total in
                feed.send(
                    DownloadProgress(
                        assetID: assetID, bytesReceived: done, bytesExpected: total, remaining: 1, completed: 0,
                        failed: 0))
            }
            report(0, asset.bytes)
            do {
                try await self.fetch(asset, progress: report)
            } catch {
                feed.send(DownloadProgress(assetID: nil, remaining: 0, completed: 0, failed: 1))
                throw error
            }
            try self.dbWrite { db in _ = try DownloadQueueEntry.deleteOne(db, key: assetID) }
            feed.send(DownloadProgress(assetID: nil, remaining: 0, completed: 1, failed: 0))
        }
        guard outcome == .completed else { throw FetchNowError.interrupted(outcome) }
        guard let file = try localFile(assetID: assetID) else { throw FetchNowError.notOnServer }
        return file
    }
}
