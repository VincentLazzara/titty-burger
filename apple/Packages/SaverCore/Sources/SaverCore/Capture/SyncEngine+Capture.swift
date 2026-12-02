import CryptoKit
import Foundation
import GRDB

/// Bytes copied into the account directory (`staging/`) and hashed while copying.
public struct StagedFile: Sendable, Equatable {
    public let url: URL
    public let sha256: String
    public let bytes: Int64
}

/// One asset of a capture whose bytes are in a staged file.
public struct CaptureAsset: Sendable {
    public var id: EntityID
    public var role: AssetRole
    public var acquisition: Acquisition
    public var mime: String
    public var file: StagedFile
    /// Extra asset columns: `width`, `height`, `source_image_url`.
    public var fields: JSONMap
    /// Sets `items.cover_asset_id`, after the asset row.
    public var cover: Bool

    public init(
        id: EntityID = EntityID(), role: AssetRole, acquisition: Acquisition, mime: String, file: StagedFile,
        fields: JSONMap = [:], cover: Bool = false
    ) {
        self.id = id
        self.role = role
        self.acquisition = acquisition
        self.mime = mime
        self.file = file
        self.fields = fields
        self.cover = cover
    }
}

/// A new item with its assets and an optional first note revision (`06`: one transaction).
public struct Capture: Sendable {
    public var itemID: EntityID
    /// Item columns of the create: `type`, `captured_by`, `title`, `source_url`, ...
    public var item: JSONMap
    public var assets: [CaptureAsset]
    public var note: String?

    public init(itemID: EntityID = EntityID(), item: JSONMap, assets: [CaptureAsset] = [], note: String? = nil) {
        self.itemID = itemID
        self.item = item
        self.assets = assets
        self.note = note
    }
}

extension LocalStore {
    /// Copies that `saveCapture` has not moved into `blobs/` yet. Same volume as `blobs/`, so the
    /// move is a rename.
    public var stagingDirectory: URL { directoryURL.appendingPathComponent("staging", isDirectory: true) }

    /// Streams `source` into `staging/` in 1 MiB chunks and hashes it on the way, so a large file
    /// is never held in memory.
    public func stage(copying source: URL) throws -> StagedFile {
        let target = try newStagingURL()
        guard FileManager.default.createFile(atPath: target.path, contents: nil) else {
            throw CocoaError(.fileWriteUnknown, userInfo: [NSFilePathErrorKey: target.path])
        }
        do {
            let input = try FileHandle(forReadingFrom: source)
            defer { try? input.close() }
            let output = try FileHandle(forWritingTo: target)
            defer { try? output.close() }
            var hash = SHA256()
            var total: Int64 = 0
            while true {
                let more = try autoreleasepool { () -> Bool in
                    guard let chunk = try input.read(upToCount: 1 << 20), !chunk.isEmpty else { return false }
                    hash.update(data: chunk)
                    try output.write(contentsOf: chunk)
                    total += Int64(chunk.count)
                    return true
                }
                if !more { break }
            }
            try output.synchronize()
            return StagedFile(url: target, sha256: Self.hex(hash.finalize()), bytes: total)
        } catch {
            try? FileManager.default.removeItem(at: target)
            throw error
        }
    }

    /// Writes `data` into `staging/` (a source that offers only data, or a thumbnail).
    public func stage(data: Data) throws -> StagedFile {
        let target = try newStagingURL()
        try data.write(to: target, options: .atomic)
        return StagedFile(url: target, sha256: Self.hex(SHA256.hash(data: data)), bytes: Int64(data.count))
    }

    /// Removes staged files older than `age`: copies of a process that ended before its commit.
    @discardableResult
    public func removeStaleStaging(olderThan age: TimeInterval, now: Date = Date()) -> Int {
        let keys: [URLResourceKey] = [.contentModificationDateKey]
        let files = (try? FileManager.default.contentsOfDirectory(
            at: stagingDirectory, includingPropertiesForKeys: keys)) ?? []
        var removed = 0
        for file in files {
            let modified = (try? file.resourceValues(forKeys: Set(keys)).contentModificationDate) ?? .distantPast
            if now.timeIntervalSince(modified) > age, (try? FileManager.default.removeItem(at: file)) != nil {
                removed += 1
            }
        }
        return removed
    }

    private func newStagingURL() throws -> URL {
        try FileManager.default.createDirectory(at: stagingDirectory, withIntermediateDirectories: true)
        return stagingDirectory.appendingPathComponent(UUID().uuidString, isDirectory: false)
    }

    static func hex(_ digest: SHA256.Digest) -> String {
        digest.map { String(format: "%02x", $0) }.joined()
    }
}

extension SyncEngine {
    /// Commits a capture in one transaction: the item create, each asset (staged bytes renamed
    /// to `blobs/<sha256>`, cache entry, upload queue, asset row), the cover, then the note. The
    /// outbox gets one op per row in that order. On success the staged files are gone; on failure
    /// no row is written and every staged file is back in place, so the caller can retry.
    ///
    /// The app and the share extension write one database with one device id; each version
    /// follows the stored `hlc_last` (`tick`).
    public func saveCapture(_ capture: Capture) throws {
        var moved: [(staged: URL, blob: URL)] = []
        do {
            try dbWrite { db in
                // GRDB write transactions are IMMEDIATE: no other process writes until the commit.
                var item = capture.item
                item["cover_asset_id"] = nil
                try write(.items, id: capture.itemID, fields: item, db: db)
                for asset in capture.assets {
                    let sha = asset.file.sha256
                    let blob = try store.blobURL(sha256: sha)
                    // Eviction deletes files inside its own transaction, so the rename happens under the lock.
                    if !FileManager.default.fileExists(atPath: blob.path) {
                        try FileManager.default.moveItem(at: asset.file.url, to: blob)
                        moved.append((asset.file.url, blob))
                    }
                    try LocalAssetCacheEntry(
                        assetId: asset.id, path: "blobs/\(sha)", bytes: asset.file.bytes, lastUsedAt: clock()
                    ).save(db)
                    try SyncDatabase.queueUpload(db, assetID: asset.id, at: clock())
                    var row: JSONMap = [
                        "item_id": .string(capture.itemID.string), "role": .string(asset.role.rawValue),
                        "acquisition": .string(asset.acquisition.rawValue), "mime": .string(asset.mime),
                        "bytes": .number(Double(asset.file.bytes)), "sha256": .string(sha),
                        "bucket": .string(asset.role.bucket.rawValue),
                        "storage_path": .string("\(userID.string)/\(sha)"),
                        "state": .string(AssetState.pendingUpload.rawValue),
                        "origin_device_id": .string(deviceID.string),
                    ]
                    row.merge(asset.fields) { $1 }
                    try write(.assets, id: asset.id, fields: row, db: db)
                }
                if let cover = capture.assets.first(where: \.cover) {
                    try write(.items, id: capture.itemID, fields: ["cover_asset_id": .string(cover.id.string)], db: db)
                }
                if let note = capture.note, !note.isEmpty {
                    try write(
                        .noteRevisions, id: EntityID(),
                        fields: [
                            "item_id": .string(capture.itemID.string), "parent_rev_id": .null, "resolves": .array([]),
                            "device_id": .string(deviceID.string), "body_md": .string(note),
                        ], db: db)
                }
            }
        } catch {
            for file in moved { try? FileManager.default.moveItem(at: file.blob, to: file.staged) }
            throw error
        }
        // Equal bytes were already in `blobs/`; their staged copies are not needed.
        for asset in capture.assets where !moved.contains(where: { $0.staged == asset.file.url }) {
            try? FileManager.default.removeItem(at: asset.file.url)
        }
        SaverLog.log(
            .info, .capture, "capture_saved",
            ["item": .string(capture.itemID.string), "assets": .int(capture.assets.count)])
        trigger(.localChange)
    }
}
