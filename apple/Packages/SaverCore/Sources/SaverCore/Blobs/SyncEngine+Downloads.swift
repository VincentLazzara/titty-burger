import Foundation
import GRDB

/// `download_queue.priority`: thumbnails first, then the assets of pinned items, then the ones
/// the user asked for (`03`: thumbnails download eagerly; originals on demand or when pinned).
public enum DownloadPriority: Int, Sendable, Comparable {
    case thumbnail = 0, pinned = 1, onDemand = 2

    public static func < (lhs: Self, rhs: Self) -> Bool { lhs.rawValue < rhs.rawValue }
}

/// Where the download queue stands. `remaining` counts queued entries, the current one included.
public struct DownloadProgress: Sendable, Equatable {
    /// The asset downloading now; nil when the run ended.
    public var assetID: EntityID?
    public var bytesReceived: Int64
    /// -1 when the server sent no length.
    public var bytesExpected: Int64
    public var remaining: Int
    /// Downloads that finished and that failed in this run.
    public var completed: Int
    public var failed: Int

    public init(
        assetID: EntityID?, bytesReceived: Int64 = 0, bytesExpected: Int64 = -1, remaining: Int, completed: Int,
        failed: Int
    ) {
        self.assetID = assetID
        self.bytesReceived = bytesReceived
        self.bytesExpected = bytesExpected
        self.remaining = remaining
        self.completed = completed
        self.failed = failed
    }
}

/// Fans download progress out to any number of `AsyncStream` readers; callable from any thread.
public final class DownloadProgressFeed: @unchecked Sendable {
    private let lock = NSLock()
    private var readers: [UUID: AsyncStream<DownloadProgress>.Continuation] = [:]
    private var last: DownloadProgress?

    /// Progress updates from now on, starting with the latest one.
    public func updates() -> AsyncStream<DownloadProgress> {
        let (stream, continuation) = AsyncStream<DownloadProgress>.makeStream(bufferingPolicy: .bufferingNewest(64))
        let id = UUID()
        let latest = lock.withLock { () -> DownloadProgress? in
            readers[id] = continuation
            return last
        }
        if let latest { continuation.yield(latest) }
        continuation.onTermination = { [weak self] _ in
            guard let self else { return }
            _ = self.lock.withLock { self.readers.removeValue(forKey: id) }
        }
        return stream
    }

    public var latest: DownloadProgress? { lock.withLock { last } }

    func send(_ progress: DownloadProgress) {
        let targets = lock.withLock { () -> [AsyncStream<DownloadProgress>.Continuation] in
            last = progress
            return Array(readers.values)
        }
        for target in targets { target.yield(progress) }
    }
}

extension SyncEngine {
    /// A failed download is tried again on later runs until it failed this many times.
    static let downloadAttempts = 5

    /// Items of live pins (`offline_pins`): every live item for a `library` pin, the item of an
    /// `item` pin, and the live members of a pinned collection and of its subcollections (the
    /// sidebar shows them under it).
    static let pinnedItemsSQL = """
        SELECT id FROM items WHERE deleted_at IS NULL AND purged_at IS NULL AND (
            EXISTS (SELECT 1 FROM offline_pins WHERE target_kind = 'library')
            OR id IN (SELECT target_id FROM offline_pins WHERE target_kind = 'item')
            OR id IN (SELECT ic.item_id FROM item_collections ic JOIN offline_pins p
                ON p.target_kind = 'collection' AND ic.collection_id IN (
                    SELECT c.id FROM collections c
                    WHERE c.deleted_at IS NULL AND (c.id = p.target_id OR c.parent_id = p.target_id))
                WHERE ic.deleted_at IS NULL))
        """

    // MARK: - Pins

    /// Keeps an item, a collection or the whole library (`.library`) available offline: their
    /// required assets download and eviction skips them.
    public func pin(_ target: PinTarget, id: EntityID = OfflinePin.libraryTarget) throws {
        try dbWrite { db in try OfflinePin(targetKind: target, targetId: id, pinnedAt: clock()).save(db) }
        trigger(.localChange)
    }

    public func unpin(_ target: PinTarget, id: EntityID = OfflinePin.libraryTarget) throws {
        try dbWrite { db in
            try db.execute(
                sql: "DELETE FROM offline_pins WHERE target_kind = ? AND target_id = ?", arguments: [target, id])
        }
    }

    // MARK: - Queue

    /// Queues one asset for download now that the user wants it (lowest priority).
    public func requestDownload(assetID: EntityID) throws {
        try dbWrite { db in try enqueueDownload(assetID, priority: .onDemand, db: db) }
        trigger(.localChange)
    }

    /// The queue in download order.
    public func downloadQueue() throws -> [DownloadQueueEntry] {
        try dbRead { db in try Self.queueOrder(DownloadQueueEntry.all()).fetchAll(db) }
    }

    /// Queues what this device should hold: the thumbnail of every item and the required assets
    /// of pinned items, when the server has them and this device does not.
    public func refreshDownloadQueue() throws {
        try dbWrite { db in try refreshDownloads(db) }
    }

    /// Refreshes the queue, downloads it in order with progress, then evicts to the budget.
    @discardableResult
    public func processDownloads() async throws -> SyncOutcome {
        try await run { try await self.runDownloads() }
    }

    func runDownloads() async throws {
        try dbWrite { db in
            // An entry left in `downloading` belongs to a run that did not finish.
            try db.execute(sql: "UPDATE download_queue SET state = 'queued' WHERE state = 'downloading'")
            try refreshDownloads(db)
        }
        var completed = 0
        var failed = 0
        while let (entry, remaining) = try dbRead({ db -> (DownloadQueueEntry, Int)? in
            let queued = DownloadQueueEntry.filter(Column("state") == DownloadState.queued)
            guard let next = try Self.queueOrder(queued).fetchOne(db) else { return nil }
            return (next, try queued.fetchCount(db))
        }) {
            let id = entry.assetId
            guard let asset = try dbRead({ db in try Asset.fetchOne(db, key: id) }), asset.state == .uploaded,
                try !hasLocalBytes(assetID: id)
            else {
                try dbWrite { db in _ = try DownloadQueueEntry.deleteOne(db, key: id) }
                continue
            }
            try setDownloadState(id, .downloading)
            let (feed, finished, failures) = (downloadProgress, completed, failed)
            let report: TransferProgressHandler = { done, total in
                feed.send(
                    DownloadProgress(
                        assetID: id, bytesReceived: done, bytesExpected: total, remaining: remaining,
                        completed: finished, failed: failures))
            }
            report(0, asset.bytes)
            do {
                try await fetch(asset, progress: report)
                try dbWrite { db in _ = try DownloadQueueEntry.deleteOne(db, key: id) }
                completed += 1
            } catch let error as SyncTransferError {
                // A missing object or bad bytes: tried again on a later run, up to `downloadAttempts`.
                SaverLog.failure(.blobs, "download_failed", error, ["asset": .string(id.string)])
                try dbWrite { db in
                    try db.execute(
                        sql: "UPDATE download_queue SET state = 'failed', attempts = attempts + 1 WHERE asset_id = ?",
                        arguments: [id])
                }
                failed += 1
            } catch {
                try setDownloadState(id, .queued)
                throw error
            }
        }
        downloadProgress.send(DownloadProgress(assetID: nil, remaining: 0, completed: completed, failed: failed))
        try evict()
    }

    /// Downloads every uploaded asset this device holds without bytes (or only `assetID`, or only
    /// the assets of `itemID`) right away, outside the queue order, and checks each sha256.
    @discardableResult
    public func download(assetID: EntityID? = nil, itemID: EntityID? = nil) async throws -> SyncOutcome {
        try await run { try await self.runDownload(assetID: assetID, itemID: itemID) }
    }

    func runDownload(assetID: EntityID?, itemID: EntityID?) async throws {
        let assets = try dbRead { db in
            try Asset.filter(Column("state") == AssetState.uploaded).order(Column("id")).fetchAll(db)
        }
        for asset in assets where (assetID == nil || asset.id == assetID) && (itemID == nil || asset.itemId == itemID) {
            guard try !hasLocalBytes(assetID: asset.id) else { continue }
            try await fetch(asset, progress: nil)
            try dbWrite { db in _ = try DownloadQueueEntry.deleteOne(db, key: asset.id) }
        }
    }

    /// Downloads into the blob directory, checks the sha256, then records the cache entry.
    func fetch(_ asset: Asset, progress: TransferProgressHandler?) async throws {
        let partial = store.blobsDirectory.appendingPathComponent(".partial-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: partial) }
        do {
            try await transport.download(bucket: asset.bucket, sha256: asset.sha256, to: partial, progress: progress)
        } catch let error as SyncTransferError {
            throw error
        } catch {
            try interrupt(error)
        }
        guard try BlobStore.sha256(of: partial) == asset.sha256 else {
            throw SyncTransferError.checksumMismatch(asset.id)
        }
        let file = try store.blobURL(sha256: asset.sha256)
        if !FileManager.default.fileExists(atPath: file.path) { try FileManager.default.moveItem(at: partial, to: file) }
        let size = (try FileManager.default.attributesOfItem(atPath: file.path)[.size] as? NSNumber)?.int64Value ?? 0
        try dbWrite { db in
            try LocalAssetCacheEntry(assetId: asset.id, path: "blobs/\(asset.sha256)", bytes: size, lastUsedAt: clock())
                .save(db)
        }
    }

    // MARK: - Internal

    static func queueOrder(_ request: QueryInterfaceRequest<DownloadQueueEntry>) -> QueryInterfaceRequest<DownloadQueueEntry> {
        request.order(Column("priority"), Column("enqueued_at"), Column("asset_id"))
    }

    func refreshDownloads(_ db: Database) throws {
        try db.execute(
            sql: "UPDATE download_queue SET state = 'queued' WHERE state = 'failed' AND attempts < ?",
            arguments: [Self.downloadAttempts])
        try db.execute(
            sql: "DELETE FROM download_queue WHERE asset_id NOT IN (SELECT id FROM assets WHERE state = 'uploaded')")
        let thumbnails = try Asset.fetchAll(
            db,
            sql: """
                SELECT a.* FROM assets a JOIN items i ON i.id = a.item_id
                WHERE a.role = 'thumbnail' AND a.state = 'uploaded' AND i.purged_at IS NULL
                    AND a.id NOT IN (SELECT asset_id FROM local_asset_cache)
                """)
        for asset in thumbnails where try !hasBytes(asset.id, db: db) {
            try enqueueDownload(asset.id, priority: .thumbnail, db: db)
        }
        try enqueuePolishedImages(db)  // WP-3.6: card images
        for itemID in try EntityID.fetchAll(db, sql: Self.pinnedItemsSQL) {
            let (required, _) = StatusDerivation.requiredAssets(try contentInput(of: itemID, db: db))
            for asset in required where asset.serverState == .uploaded && !asset.local {
                try enqueueDownload(asset.id, priority: .pinned, db: db)
            }
        }
    }

    func enqueueDownload(_ assetID: EntityID, priority: DownloadPriority, db: Database) throws {
        try db.execute(
            sql: """
                INSERT INTO download_queue (asset_id, priority, state, attempts, enqueued_at)
                VALUES (?, ?, 'queued', 0, ?)
                ON CONFLICT (asset_id) DO UPDATE SET priority = min(priority, excluded.priority)
                """,
            arguments: [assetID, priority.rawValue, StoreDate.text(clock())])
    }

    private func setDownloadState(_ assetID: EntityID, _ state: DownloadState) throws {
        try dbWrite { db in
            try db.execute(sql: "UPDATE download_queue SET state = ? WHERE asset_id = ?", arguments: [state, assetID])
        }
    }
}
