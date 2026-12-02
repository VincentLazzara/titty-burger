import CryptoKit
import Foundation
import GRDB
import SaverCore
import XCTest

@testable import SaverMac

/// WP-1.2, TEST-26: the item view model shows arriving, not downloaded and complete states.
/// The derivation cases come from `tools/fixtures/status-cases.json`, which every layer reads.
@MainActor
final class ImageArrivingTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private lazy var peer = DeviceInfo(name: "Studio Firefox", lastSeen: now.addingTimeInterval(-300))

    func testEveryFixtureCase() throws {
        // tools/fixtures/status-cases.json, copied into the test bundle.
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "status-cases", withExtension: "json"))
        let data = try Data(contentsOf: url)
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let cases = try XCTUnwrap(root["cases"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(cases.count, 41)
        var seen = Set<String>()
        for fixture in cases {
            let name = try XCTUnwrap(fixture["name"] as? String)
            let input = try Self.input(XCTUnwrap(fixture["input"] as? [String: Any]))
            let expect = try XCTUnwrap(fixture["expect"] as? [String: Any])
            let output = StatusDerivation.derive(input)
            let online = input.network == .online
            let view = ItemStatusPresentation(type: input.type, output: output, online: online, arrivingFrom: peer)
            let image = view.showsImage
            XCTAssertEqual(view.syncText, Self.syncLabels[expect["sync"] as? String ?? ""], name)
            switch expect["content"] as? String {
            case "arriving":
                XCTAssertEqual(view.content, .arriving(peer), name)
                XCTAssertEqual(view.cardText, image ? "Image still arriving" : "File still arriving", name)
                XCTAssertEqual(
                    view.contentText(now: now),
                    "\(image ? "Image" : "File") still arriving from Studio Firefox, last seen 5 minutes ago", name)
            case "not_downloaded":
                XCTAssertEqual(view.content, .notDownloaded, name)
                XCTAssertEqual(view.contentText(now: now), online ? "Downloading…" : "Needs a connection", name)
                if !online { XCTAssertEqual(view.cardText, "Needs a connection", name) }
            case "complete_here":
                XCTAssertEqual(view.content, .complete, name)
                let offline = expect["available_offline"] as? Bool ?? false
                XCTAssertEqual(view.contentText(now: now), offline ? "Available offline here" : nil, name)
                XCTAssertEqual(view.cardText, view.syncText, name)
            case "missing":
                XCTAssertEqual(view.content, .missing, name)
                XCTAssertEqual(view.cardText, image ? "Image missing" : "File missing", name)
            default:
                XCTFail("unknown content in \(name)")
            }
            // TEST-26: a card whose image is arriving or missing never reads as synced.
            if ["arriving", "missing"].contains(expect["content"] as? String) {
                XCTAssertNotEqual(view.cardText, "Synced", name)
            }
            seen.insert(expect["content"] as? String ?? "")
        }
        XCTAssertEqual(seen, ["arriving", "not_downloaded", "complete_here", "missing"])
    }

    func testArrivingTextWithoutDeviceDetails() {
        let arriving = StatusDerivation.AssetInput(
            id: EntityID(), role: .original, serverState: .pendingUpload, originHere: false, local: false)
        let output = StatusDerivation.derive(StatusDerivation.Input(type: .image, assets: [arriving]))
        XCTAssertEqual(output.content, .arriving)
        func text(_ device: DeviceInfo?) -> String? {
            ItemStatusPresentation(type: .image, output: output, online: true, arrivingFrom: device)
                .contentText(now: now)
        }
        XCTAssertEqual(text(nil), "Image still arriving")
        XCTAssertEqual(text(DeviceInfo(name: nil, lastSeen: now)), "Image still arriving")
        XCTAssertEqual(text(DeviceInfo(name: "iPhone", lastSeen: nil)), "Image still arriving from iPhone")
    }

    /// The same three states through `LibraryReader` on a real store: rows pulled from another
    /// device, then the upload, then the bytes on this Mac.
    func testReaderMovesFromArrivingToNotDownloadedToComplete() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("ImageArriving-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let user = EntityID()
        let store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: user)
        defer { try? store.close() }
        let engine = try SyncEngine(store: store, transport: OfflineTransport(), platform: .mac, deviceName: "Test Mac")
        let peerID = EntityID()
        let item = Item(seq: 1, type: .image, title: "Lamp", capturedBy: .extension)
        let bytes = Data("original".utf8)
        let original = Self.asset(.original, item: item.id, user: user, bytes: bytes, origin: peerID)
        let thumbnail = Self.asset(.thumbnail, item: item.id, user: user, bytes: bytes, origin: peerID)
        try Self.write(store) { db in
            try Device(id: peerID, seq: 1, platform: .firefox, name: "Studio Firefox", lastSeenAt: self.now).insert(db)
            try item.insert(db)
            try original.insert(db)
            try thumbnail.insert(db)
        }
        var rows = try await LibraryReader.snapshots(engine: engine)
        var snapshot = try XCTUnwrap(rows.first)
        XCTAssertEqual(snapshot.status.content, .arriving(DeviceInfo(name: "Studio Firefox", lastSeen: now)))
        XCTAssertEqual(snapshot.status.cardText, "Image still arriving")
        XCTAssertEqual(
            snapshot.status.contentText(now: now.addingTimeInterval(120)),
            "Image still arriving from Studio Firefox, last seen 2 minutes ago")
        XCTAssertNil(snapshot.primaryFile)

        try Self.write(store) { db in
            for var asset in [original, thumbnail] {
                asset.state = .uploaded
                try asset.update(db)
            }
        }
        rows = try await LibraryReader.snapshots(engine: engine)
        snapshot = try XCTUnwrap(rows.first)
        XCTAssertEqual(snapshot.status.content, .notDownloaded)
        XCTAssertEqual(snapshot.primary?.id, original.id)

        let file = try store.blobURL(sha256: original.sha256)
        try bytes.write(to: file)
        try Self.write(store) { db in
            for id in [original.id, thumbnail.id] {
                try LocalAssetCacheEntry(assetId: id, path: "blobs/\(original.sha256)", bytes: Int64(bytes.count)).save(db)
            }
        }
        rows = try await LibraryReader.snapshots(engine: engine)
        snapshot = try XCTUnwrap(rows.first)
        XCTAssertEqual(snapshot.status.content, .complete)
        XCTAssertEqual(snapshot.status.contentText(), "Available offline here")
        XCTAssertEqual(snapshot.primaryFile, file)
        XCTAssertEqual(snapshot.status.cardText, "Synced")
    }

    // MARK: - Helpers

    static let syncLabels = [
        "needs_attention": "Needs attention", "waiting": "Waiting to sync", "syncing": "Syncing",
        "saved_here": "Saved on this device", "synced": "Synced",
    ]

    /// Fixture asset ids (`o1`, `c1`) are names; each gets one uuid per case.
    static func input(_ input: [String: Any]) throws -> StatusDerivation.Input {
        var ids: [String: EntityID] = [:]
        func id(_ name: String) -> EntityID {
            if let known = ids[name] { return known }
            let new = EntityID()
            ids[name] = new
            return new
        }
        let outbox = input["outbox"] as? [String: Any] ?? [:]
        let assets = try (input["assets"] as? [[String: Any]] ?? []).map { asset in
            guard let name = asset["id"] as? String, let role = asset["role"] as? String,
                let state = asset["server_state"] as? String
            else { throw TestStackError("malformed asset \(asset)") }
            return StatusDerivation.AssetInput(
                id: id(name), role: AssetRole(rawValue: role), serverState: AssetState(rawValue: state),
                originHere: asset["origin_here"] as? Bool ?? false, local: asset["local"] as? Bool ?? false,
                uploading: asset["uploading"] as? Bool ?? false, mime: asset["mime"] as? String,
                deleted: asset["deleted_at"] as? String != nil)
        }
        return StatusDerivation.Input(
            type: ItemType(rawValue: input["type"] as? String ?? ""),
            coverAssetId: (input["cover_asset_id"] as? String).map(id),
            pending: outbox["pending"] as? Int ?? 0, inFlight: outbox["in_flight"] as? Int ?? 0,
            pausedError: outbox["paused_error"] as? String,
            network: StatusDerivation.Network(rawValue: input["network"] as? String ?? "") ?? .online,
            session: SessionState(rawValue: input["session"] as? String ?? "") ?? .valid, assets: assets,
            reading: input["reading"] as? String)
    }

    /// GRDB's blocking write; in async code `pool.write` would pick the async overload.
    nonisolated static func write(_ store: LocalStore, _ body: (Database) throws -> Void) throws {
        try store.pool.write(body)
    }

    nonisolated static func asset(_ role: AssetRole, item: EntityID, user: EntityID, bytes: Data, origin: EntityID)
        -> Asset
    {
        let sha = sha256(bytes)
        return Asset(
            seq: 2, itemId: item, role: role, acquisition: .pageLocal, mime: "image/png", bytes: Int64(bytes.count),
            sha256: sha, bucket: role.bucket, storagePath: "\(user.string)/\(sha)", state: .pendingUpload,
            originDeviceId: origin)
    }

    nonisolated static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}

/// A transport for engines that never reach the server in a test.
struct OfflineTransport: SyncTransport {
    func registerDevice(_ request: RegisterDeviceRequest) async throws -> RegisterDeviceResponse { throw URLError(.notConnectedToInternet) }
    func push(_ request: PushRequest) async throws -> PushResponse { throw URLError(.notConnectedToInternet) }
    func pull(_ request: PullRequest) async throws -> PullResponse { throw URLError(.notConnectedToInternet) }
    func snapshot(_ request: SnapshotRequest) async throws -> SnapshotResponse { throw URLError(.notConnectedToInternet) }
    func markUploaded(assetID: EntityID) async throws -> MarkUploadedResponse { throw URLError(.notConnectedToInternet) }
    func upload(fileURL: URL, bucket: StorageBucket, sha256: String, mime: String) async throws { throw URLError(.notConnectedToInternet) }
    func download(bucket: StorageBucket, sha256: String) async throws -> Data { throw URLError(.notConnectedToInternet) }
    func subscribeToChanges() async throws -> any ChangeSubscription { throw URLError(.notConnectedToInternet) }
    func sessionState() -> SessionState { .valid }
}
