import CryptoKit
import Foundation
import Supabase

/// Uploads and downloads of one account's objects at `<bucket>/<uid>/<sha256>` (`02` §8, `03`
/// Storage) over a `TransferSession`: a background session on iOS, a default one on macOS.
///
/// Upload: a signed upload URL right before the transfer, then a PUT from the file. An expired or
/// refused URL gets one fresh URL; "already exists" (409) is a success, because the path is the
/// content hash. Nothing here marks an asset uploaded: the engine calls `asset_mark_uploaded`.
/// Download: a signed URL valid 1 hour, cached until shortly before it expires.
public struct BlobStore: Sendable {
    /// Returns a signed upload URL, or `.alreadyExists`. Tests wrap it to hand out a bad URL.
    public typealias Signer = @Sendable (_ bucket: StorageBucket, _ sha256: String) async throws -> UploadTarget

    public let transfer: BlobTransfer
    public let session: TransferSession
    let sign: Signer
    let downloadURLs = SignedURLCache()

    public init(account: RemoteAccount, session: TransferSession = .foreground, sign: Signer? = nil) {
        let transfer = account.blobs
        self.transfer = transfer
        self.session = session
        self.sign = sign ?? { try await transfer.uploadTarget(bucket: $0, sha256: $1) }
    }

    /// The transfer key in `taskDescription`; equal bytes of one account share it.
    public func key(_ kind: String, bucket: StorageBucket, sha256: String) -> String {
        "\(kind):\(bucket.rawValue)/\(transfer.objectPath(sha256: sha256))"
    }

    public func upload(
        fileURL: URL, bucket: StorageBucket, sha256: String, mime: String, progress: TransferProgressHandler? = nil
    ) async throws {
        let key = key("upload", bucket: bucket, sha256: sha256)
        // A PUT that finished or still runs from an earlier launch (or from the share extension).
        if let adopted = try await session.adopt(key: key),
            UploadOutcome.classify(statusCode: adopted.statusCode, body: adopted.body).isSuccess
        {
            return
        }
        for _ in 0..<2 {
            guard case let .signed(target) = try await signOrReject(bucket, sha256) else { return }
            let response = try await session.upload(
                BlobTransfer.uploadRequest(for: target, mime: mime), fromFile: fileURL, key: key, progress: progress)
            switch UploadOutcome.classify(statusCode: response.statusCode, body: response.body) {
            case .uploaded, .alreadyExists: return
            case .urlExpired: continue
            case let .failed(statusCode, message):
                throw SyncTransferError.uploadRejected(statusCode: statusCode, message: message)
            }
        }
        throw SyncTransferError.uploadRejected(statusCode: 403, message: "the upload URL was refused twice")
    }

    /// A refused signing (other than 409, which `sign` reports as `.alreadyExists`) fails this
    /// asset only, not the whole upload run.
    private func signOrReject(_ bucket: StorageBucket, _ sha256: String) async throws -> UploadTarget {
        do {
            return try await sign(bucket, sha256)
        } catch let error as StorageError {
            throw SyncTransferError.uploadRejected(statusCode: Int(error.statusCode ?? "") ?? 0, message: error.error)
        }
    }

    /// Downloads the object to a temporary file that the caller checks and moves.
    public func download(
        bucket: StorageBucket, sha256: String, progress: TransferProgressHandler? = nil
    ) async throws -> URL {
        let key = key("download", bucket: bucket, sha256: sha256)
        if let adopted = try await session.adopt(key: key), (200..<300).contains(adopted.statusCode),
            let file = adopted.file
        {
            return file
        }
        var status = 0
        for attempt in 0..<2 {
            let url = try await downloadURL(bucket: bucket, sha256: sha256, fresh: attempt > 0)
            let response = try await session.download(URLRequest(url: url), key: key, progress: progress)
            status = response.statusCode
            if (200..<300).contains(status), let file = response.file { return file }
            if let file = response.file { try? FileManager.default.removeItem(at: file) }
            // Storage answers an expired signed URL with HTTP 400 and `InvalidJWT`: sign again once.
            let text = String(decoding: response.body, as: UTF8.self).lowercased()
            guard status == 401 || status == 403 || text.contains("jwt") else { break }
            downloadURLs.remove(key)
        }
        throw SyncTransferError.downloadFailed(statusCode: status)
    }

    func downloadURL(bucket: StorageBucket, sha256: String, fresh: Bool) async throws -> URL {
        let key = key("download", bucket: bucket, sha256: sha256)
        if !fresh, let cached = downloadURLs.url(key) { return cached }
        let lifetime = 3600
        let url = try await transfer.signedDownloadURL(bucket: bucket, sha256: sha256, expiresIn: lifetime)
        downloadURLs.set(key, url: url, expires: Date().addingTimeInterval(TimeInterval(lifetime)))
        return url
    }

    /// Lowercase hex sha256 of a file, read in 1 MiB chunks.
    public static func sha256(of file: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var hash = SHA256()
        while let chunk = try handle.read(upToCount: 1 << 20), !chunk.isEmpty { hash.update(data: chunk) }
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }
}

/// Signed download URLs until a minute before they expire.
final class SignedURLCache: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [String: (url: URL, expires: Date)] = [:]

    func url(_ key: String, now: Date = Date()) -> URL? {
        lock.withLock {
            guard let entry = entries[key], entry.expires.timeIntervalSince(now) > 60 else { return nil }
            return entry.url
        }
    }

    func set(_ key: String, url: URL, expires: Date) {
        lock.withLock { entries[key] = (url, expires) }
    }

    func remove(_ key: String) {
        lock.withLock { _ = entries.removeValue(forKey: key) }
    }
}
