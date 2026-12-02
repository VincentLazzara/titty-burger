import Foundation

/// The server calls a `SyncEngine` makes. `RemoteSyncTransport` sends them through a
/// `RemoteAccount`; tests wrap it to drop responses or interrupt transfers.
///
/// Network failures surface as `URLError`. Session and protocol failures surface as `RemoteError`.
public protocol SyncTransport: Sendable {
    func registerDevice(_ request: RegisterDeviceRequest) async throws -> RegisterDeviceResponse
    func push(_ request: PushRequest) async throws -> PushResponse
    func pull(_ request: PullRequest) async throws -> PullResponse
    func snapshot(_ request: SnapshotRequest) async throws -> SnapshotResponse
    func markUploaded(assetID: EntityID) async throws -> MarkUploadedResponse
    /// Stores the file at `<bucket>/<user_id>/<sha256>`. An object that exists is a success.
    func upload(fileURL: URL, bucket: StorageBucket, sha256: String, mime: String) async throws
    func download(bucket: StorageBucket, sha256: String) async throws -> Data
    /// Downloads the object into `destination` (replacing a file there), with progress. The
    /// default implementation calls `download(bucket:sha256:)`.
    func download(bucket: StorageBucket, sha256: String, to destination: URL, progress: TransferProgressHandler?)
        async throws
    func subscribeToChanges() async throws -> any ChangeSubscription
    func sessionState() -> SessionState
}

extension SyncTransport {
    public func download(
        bucket: StorageBucket, sha256: String, to destination: URL, progress: TransferProgressHandler?
    ) async throws {
        let data = try await download(bucket: bucket, sha256: sha256)
        try data.write(to: destination, options: .atomic)
        progress?(Int64(data.count), Int64(data.count))
    }
}

/// Realtime broadcasts of `user:<uid>` (`02` §4): the `seq` of each, in arrival order.
public protocol ChangeSubscription: Sendable {
    var seqs: AsyncStream<Int64> { get }
    func cancel() async
}

extension ChangeFeed: ChangeSubscription {}

/// `asset_mark_uploaded` (`02` §8). `status`: `applied` (with `asset`), `object_missing`,
/// `size_mismatch`, `forbidden_reference` or `target_deleted`.
public struct MarkUploadedResponse: Decodable, Sendable {
    public var status: String
    public var seq: Int64?
    public var asset: JSONMap?
    public var serverTime: Date

    enum CodingKeys: String, CodingKey {
        case status, seq, asset, serverTime = "server_time"
    }
}

public enum SyncTransferError: Error, Equatable, Sendable {
    case uploadRejected(statusCode: Int, message: String?)
    case downloadFailed(statusCode: Int)
    case checksumMismatch(EntityID)
}

public struct RemoteSyncTransport: SyncTransport {
    public let account: RemoteAccount
    public let blobs: BlobStore

    /// `transfers`: `TransferSession.background(identifier:)` in the iOS app and share extension.
    public init(account: RemoteAccount, transfers: TransferSession = .foreground) {
        self.init(account: account, blobs: BlobStore(account: account, session: transfers))
    }

    public init(account: RemoteAccount, blobs: BlobStore) {
        self.account = account
        self.blobs = blobs
    }

    public func registerDevice(_ request: RegisterDeviceRequest) async throws -> RegisterDeviceResponse {
        try await account.rpc.registerDevice(request)
    }

    public func push(_ request: PushRequest) async throws -> PushResponse {
        try await account.rpc.push(request)
    }

    public func pull(_ request: PullRequest) async throws -> PullResponse {
        try await account.rpc.pull(request)
    }

    public func snapshot(_ request: SnapshotRequest) async throws -> SnapshotResponse {
        try await account.rpc.snapshot(request)
    }

    public func markUploaded(assetID: EntityID) async throws -> MarkUploadedResponse {
        try await account.rpc.invoke("asset_mark_uploaded", MarkUploadedRequest(assetID: assetID))
    }

    public func upload(fileURL: URL, bucket: StorageBucket, sha256: String, mime: String) async throws {
        try await blobs.upload(fileURL: fileURL, bucket: bucket, sha256: sha256, mime: mime)
    }

    public func download(bucket: StorageBucket, sha256: String) async throws -> Data {
        let file = try await blobs.download(bucket: bucket, sha256: sha256)
        defer { try? FileManager.default.removeItem(at: file) }
        return try Data(contentsOf: file)
    }

    public func download(
        bucket: StorageBucket, sha256: String, to destination: URL, progress: TransferProgressHandler?
    ) async throws {
        let file = try await blobs.download(bucket: bucket, sha256: sha256, progress: progress)
        try? FileManager.default.removeItem(at: destination)
        try FileManager.default.moveItem(at: file, to: destination)
    }

    public func subscribeToChanges() async throws -> any ChangeSubscription {
        try await account.subscribeToChanges()
    }

    public func sessionState() -> SessionState { account.sessionState() }

    private struct MarkUploadedRequest: Encodable, Sendable {
        let assetID: EntityID

        func encode(to encoder: any Encoder) throws {
            var container = encoder.container(keyedBy: WireKey.self)
            try container.encode(SyncProtocol.version, forKey: "protocol_version")
            try container.encode(assetID, forKey: "asset_id")
        }
    }
}
