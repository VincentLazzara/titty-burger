import CryptoKit
import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-0.8d, TEST-17, TEST-26: SaverCore uploads and downloads against the local stack (in
/// `APPLE_STACK_TESTS`). An interrupted upload keeps its queue entry and a later run finishes the
/// same asset; a refused upload or download URL gets one fresh URL; nothing is `uploaded` unless
/// `asset_mark_uploaded` found the object. `BlobCacheTests` (below) needs no server.
final class BlobStoreTests: XCTestCase {
    private var fixture: StackFixture!
    private var admin: ScenarioStack!
    private var devices: [Device] = []

    override func setUpWithError() throws {
        fixture = try StackFixture()
        admin = ScenarioStack(stack: fixture.stack)
    }

    override func tearDown() async throws {
        for device in devices { await device.close() }
        devices = []
        fixture?.tearDown()
    }

    func testInterruptedUploadResumesWithTheSameAsset() async throws {
        let account = try await signIn()
        let cut = Flag(true)
        let mac = try device(account, name: "mac") { base in
            WrappedTransport(base: base) { base, file, bucket, sha, mime in
                guard cut.take() else {
                    return try await base.upload(fileURL: file, bucket: bucket, sha256: sha, mime: mime)
                }
                // The connection drops once bytes are on the wire.
                let (session, key, once) = (base.blobs.session, base.blobs.key("upload", bucket: bucket, sha256: sha), Flag(true))
                try await base.blobs.upload(fileURL: file, bucket: bucket, sha256: sha, mime: mime) { done, _ in
                    if done > 0 && once.take() { Task { await session.cancel(key: key) } }
                }
            }
        }
        let saved = try await saveImage(mac, bytes: Self.bytes(megabytes: 24))
        let outcome = try await mac.engine.upload()
        XCTAssertEqual(outcome, .completed)

        // Saved, not uploaded: the entry stays, both sides say pending_upload.
        try await expectEqual(try await mac.engine.uploadQueue(), [saved.asset])
        XCTAssertEqual(try queueEntry(mac, saved.asset)?.attempts, 1)
        try await expectEqual(try await mac.engine.row(.assets, id: saved.asset)?["state"]?.stringValue, "pending_upload")
        try await expectEqual(try await serverState(saved.asset), "pending_upload")
        try await expectEqual(try await mac.engine.status(of: saved.item).sync, .savedHere)

        // The app quits and starts again: a new engine and session finish the same asset.
        await mac.close()
        let again = try device(account, name: "mac")
        try await expectEqual(try await again.engine.upload(), .completed)
        try await expectEqual(try await again.engine.uploadQueue(), [])
        try await expectEqual(try await again.engine.row(.assets, id: saved.asset)?["state"]?.stringValue, "uploaded")
        try await expectEqual(try await serverState(saved.asset), "uploaded")
        let items = try await admin.select("items", filters: [("user_id", "eq.\(account.userID.string)")])
        XCTAssertEqual(items.count, 1, "no duplicate item")
        let objects = try await admin.listObjects(bucket: "originals", prefix: account.userID.string)
        XCTAssertEqual(objects.count, 1)
        try await expectEqual(try await again.engine.status(of: saved.item).sync, .synced)
    }

    func testExpiredUploadURLGetsAFreshOne() async throws {
        let account = try await signIn()
        let signs = Counter()
        let mac = try device(account, name: "mac") { bucket, sha in
            let target = try await account.blobs.uploadTarget(bucket: bucket, sha256: sha)
            guard signs.increment() == 1, case let .signed(upload) = target else { return target }
            // Storage refuses this URL's token, as it refuses an expired one.
            return .signed(SignedUpload(bucket: upload.bucket, path: upload.path, url: try Self.tampered(upload.url)))
        }
        let saved = try await saveImage(mac, bytes: Self.bytes(megabytes: 1))
        try await expectEqual(try await mac.engine.upload(), .completed)
        XCTAssertEqual(signs.value, 2, "one fresh URL after the refused one")
        try await expectEqual(try await serverState(saved.asset), "uploaded")
        try await expectEqual(try await mac.engine.uploadQueue(), [])
    }

    func testNothingIsMarkedUploadedWithoutTheObject() async throws {
        let account = try await signIn()
        let pretend = Flag(true)
        let mac = try device(account, name: "mac") { base in
            WrappedTransport(base: base) { base, file, bucket, sha, mime in
                // A transfer that reports success but stored nothing.
                if pretend.value { return }
                try await base.upload(fileURL: file, bucket: bucket, sha256: sha, mime: mime)
            }
        }
        let first = try await saveImage(mac, bytes: Self.bytes(megabytes: 1))
        try await expectEqual(try await mac.engine.upload(), .completed)
        try await expectEqual(try await mac.engine.row(.assets, id: first.asset)?["state"]?.stringValue, "pending_upload")
        try await expectEqual(try await serverState(first.asset), "pending_upload")
        XCTAssertEqual(try queueEntry(mac, first.asset)?.lastError, "object_missing")
        try await expectEqual(try await mac.engine.status(of: first.item).sync, .savedHere)
        pretend.value = false
        try await expectEqual(try await mac.engine.upload(), .completed)
        try await expectEqual(try await serverState(first.asset), "uploaded")

        // The bytes are gone here and the server never got them: failed, never uploaded.
        let lost = try await saveImage(mac, bytes: Self.bytes(megabytes: 1))
        try FileManager.default.removeItem(at: mac.store.blobURL(sha256: lost.sha256))
        try await expectEqual(try await mac.engine.upload(), .completed)
        try await expectEqual(try await mac.engine.row(.assets, id: lost.asset)?["state"]?.stringValue, "failed")
        try await expectTrue(try await mac.engine.attention().contains { $0.kind == "asset_failed" && $0.entityID == lost.asset })
        try await expectEqual(try await mac.engine.uploadQueue(), [])
        try await expectEqual(try await mac.engine.status(of: lost.item), .init(sync: .needsAttention, content: .missing, availableOffline: false))
        try await expectEqual(try await mac.engine.sync(), .completed)
        try await expectEqual(try await serverState(lost.asset), "failed")

        // The bytes are gone here but an earlier PUT stored them: the check finds the object.
        let stored = try await saveImage(mac, bytes: Self.bytes(megabytes: 1))
        let file = try mac.store.blobURL(sha256: stored.sha256)
        try await mac.blobs.upload(fileURL: file, bucket: .originals, sha256: stored.sha256, mime: "image/jpeg")
        try FileManager.default.removeItem(at: file)
        try await expectEqual(try await mac.engine.upload(), .completed)
        try await expectEqual(try await serverState(stored.asset), "uploaded")
    }

    func testAdoptsATransferThatOutlivedItsCaller() async throws {
        let account = try await signIn()
        let signs = Counter()
        let transfers = TransferSession.makeForeground()
        let mac = try device(account, name: "mac", transfers: transfers) { bucket, sha in
            signs.increment()
            return try await account.blobs.uploadTarget(bucket: bucket, sha256: sha)
        }
        let saved = try await saveImage(mac, bytes: Self.bytes(megabytes: 24))
        let file = try mac.store.blobURL(sha256: saved.sha256)

        // A caller starts the PUT and goes away (the app is suspended or quits); the task goes on.
        let started = expectation(description: "bytes on the wire")
        let once = Flag(true)
        let caller = Task {
            try await mac.blobs.upload(fileURL: file, bucket: .originals, sha256: saved.sha256, mime: "image/jpeg") { done, _ in
                if done > 0 && once.take() { started.fulfill() }
            }
        }
        await fulfillment(of: [started], timeout: 30)
        caller.cancel()

        // The next run waits for that task or takes its result; it signs no new URL.
        try await expectEqual(try await mac.engine.upload(), .completed)
        XCTAssertEqual(signs.value, 1)
        try await expectEqual(try await serverState(saved.asset), "uploaded")
    }

    func testDownloadQueueOrderProgressAndFreshURL() async throws {
        let account = try await signIn()
        let mac = try device(account, name: "mac")
        let lamp = try await saveImage(mac, bytes: Self.bytes(megabytes: 1), thumbnail: Self.bytes(kilobytes: 20))
        let chair = try await saveImage(mac, bytes: Self.bytes(megabytes: 1), thumbnail: Self.bytes(kilobytes: 20))
        try await expectEqual(try await mac.engine.upload(), .completed)

        let iphone = try device(account, name: "iphone")
        try await expectEqual(try await iphone.engine.sync(), .completed)
        try await expectEqual(try await iphone.engine.status(of: lamp.item).content, .notDownloaded)
        try await iphone.engine.pin(.item, id: chair.item)
        try await iphone.engine.requestDownload(assetID: lamp.asset)
        // A cached download URL that Storage now refuses (an expired one): signed again once.
        let key = iphone.blobs.key("download", bucket: .derived, sha256: try XCTUnwrap(lamp.thumbnailSha))
        let good = try await iphone.blobs.downloadURL(bucket: .derived, sha256: lamp.thumbnailSha!, fresh: true)
        iphone.blobs.downloadURLs.set(key, url: try Self.tampered(good), expires: Date().addingTimeInterval(3000))

        let updates = iphone.engine.downloadProgress.updates()
        let collector = Task { () -> [DownloadProgress] in
            var seen: [DownloadProgress] = []
            for await update in updates {
                seen.append(update)
                if update.assetID == nil { break }
            }
            return seen
        }
        try await expectEqual(try await iphone.engine.processDownloads(), .completed)
        let seen = await collector.value
        var order: [EntityID] = []
        for case let id? in seen.map(\.assetID) where order.last != id { order.append(id) }
        XCTAssertEqual(Set(order.prefix(2)), [lamp.thumbnail!, chair.thumbnail!], "thumbnails first")
        XCTAssertEqual(Array(order.dropFirst(2)), [chair.asset, lamp.asset], "then pinned, then on demand")
        XCTAssertEqual(seen.last, DownloadProgress(assetID: nil, remaining: 0, completed: 4, failed: 0))
        XCTAssertTrue(seen.contains { $0.assetID == lamp.asset && $0.bytesReceived == 1 << 20 })

        try await expectEqual(try await iphone.engine.downloadQueue().count, 0)
        for id in [lamp.asset, lamp.thumbnail!, chair.asset, chair.thumbnail!] {
            let local = try await iphone.engine.hasLocalBytes(assetID: id)
            XCTAssertTrue(local)
        }
        try await expectEqual(try await iphone.engine.status(of: chair.item).availableOffline, true)

        // The object is gone from Storage: the entry fails and the queue run still completes.
        try await admin.request(
            "DELETE", "/storage/v1/object/originals/\(account.userID.string)/\(chair.sha256)", token: admin.service,
            key: admin.service)
        try await iphone.store.pool.write { db in
            try db.execute(sql: "DELETE FROM local_asset_cache WHERE asset_id = ?", arguments: [chair.asset])
        }
        try FileManager.default.removeItem(at: iphone.store.blobURL(sha256: chair.sha256))
        try await expectEqual(try await iphone.engine.processDownloads(), .completed)
        try await expectEqual(try await iphone.engine.downloadQueue().map(\.state), [.failed])
        try await expectEqual(try await iphone.engine.downloadQueue().map(\.assetId), [chair.asset])
    }

    // MARK: - Helpers

    struct Device {
        let engine: SyncEngine
        let store: LocalStore
        let blobs: BlobStore

        func close() async {
            await engine.stop()
            try? store.close()
        }
    }

    struct Saved {
        let item: EntityID
        let asset: EntityID
        let sha256: String
        var thumbnail: EntityID?
        var thumbnailSha: String?
    }

    private func signIn() async throws -> RemoteAccount {
        let user = try await fixture.createUser()
        return try await fixture.auth().signIn(email: user.email, password: user.password)
    }

    private func device(_ account: RemoteAccount, name: String) throws -> Device {
        try makeDevice(account, name: name, transfers: .makeForeground(), sign: nil, wrap: nil)
    }

    private func device(
        _ account: RemoteAccount, name: String, transfers: TransferSession = .makeForeground(),
        sign: @escaping BlobStore.Signer
    ) throws -> Device {
        try makeDevice(account, name: name, transfers: transfers, sign: sign, wrap: nil)
    }

    private func device(
        _ account: RemoteAccount, name: String, wrap: @escaping (RemoteSyncTransport) -> any SyncTransport
    ) throws -> Device {
        try makeDevice(account, name: name, transfers: .makeForeground(), sign: nil, wrap: wrap)
    }

    /// One install: its own container (so its own database and device id), with this account.
    private func makeDevice(
        _ account: RemoteAccount, name: String, transfers: TransferSession, sign: BlobStore.Signer?,
        wrap: ((RemoteSyncTransport) -> any SyncTransport)?
    ) throws -> Device {
        let container = StoreContainer(rootURL: fixture.root.appendingPathComponent(name, isDirectory: true))
        let store = try LocalStore.open(container: container, userID: account.userID)
        let blobs = BlobStore(account: account, session: transfers, sign: sign)
        let base = RemoteSyncTransport(account: account, blobs: blobs)
        let engine = try SyncEngine(store: store, transport: wrap?(base) ?? base, platform: .mac, deviceName: name)
        let device = Device(engine: engine, store: store, blobs: blobs)
        devices.append(device)
        return device
    }

    /// An image item with its original (and thumbnail), pushed so the server has the asset rows.
    private func saveImage(_ device: Device, bytes: Data, thumbnail: Data? = nil) async throws -> Saved {
        let item = EntityID()
        try await device.engine.write(.items, id: item, fields: ["type": .string("image"), "title": .string("Lamp")])
        let asset = EntityID()
        try await device.engine.attachAsset(
            itemID: item, assetID: asset, role: .original, acquisition: .pageLocal, mime: "image/jpeg", data: bytes)
        var saved = Saved(item: item, asset: asset, sha256: Self.sha256(bytes))
        if let thumbnail {
            let id = EntityID()
            try await device.engine.attachAsset(
                itemID: item, assetID: id, role: .thumbnail, acquisition: .pageLocalReencoded, mime: "image/jpeg",
                data: thumbnail)
            saved.thumbnail = id
            saved.thumbnailSha = Self.sha256(thumbnail)
        }
        try await expectEqual(try await device.engine.sync(), .completed)
        return saved
    }

    private func serverState(_ asset: EntityID) async throws -> String? {
        try await admin.select("assets", filters: [("id", "eq.\(asset.string)"), ("select", "state")]).first?["state"]?
            .stringValue
    }

    private func queueEntry(_ device: Device, _ asset: EntityID) throws -> (attempts: Int, lastError: String?)? {
        try device.store.pool.read { db in
            try Row.fetchOne(db, sql: "SELECT attempts, last_error FROM upload_queue WHERE asset_id = ?", arguments: [asset])
                .map { ($0["attempts"], $0["last_error"]) }
        }
    }

    /// Distinct bytes of the given size (a random head makes the sha256 unique).
    static func bytes(megabytes: Int = 0, kilobytes: Int = 0) -> Data {
        var data = Data(UUID().uuidString.utf8)
        data.append(Data(repeating: 0xA5, count: megabytes << 20 + kilobytes << 10 - data.count))
        return data
    }

    static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func tampered(_ url: URL) throws -> URL {
        var components = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
        components.queryItems = components.queryItems?.map {
            $0.name == "token" ? URLQueryItem(name: "token", value: ($0.value ?? "") + "x") : $0
        }
        return try XCTUnwrap(components.url)
    }
}

/// WP-0.8d: cache accounting, eviction and the download queue order, with no server.
final class BlobCacheTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private let objects = ObjectStore()
    private let clock = Date(timeIntervalSince1970: 1_700_000_000)

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("BlobCache-\(UUID().uuidString)")
        let user = EntityID()
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: user)
        engine = try SyncEngine(store: store, transport: ObjectTransport(objects: objects), platform: .ios, deviceName: "iphone")
    }

    override func tearDown() async throws {
        await engine?.stop()
        try? store?.close()
        try? FileManager.default.removeItem(at: root)
    }

    func testEvictionKeepsPinnedUnsyncedKeptAndThumbnails() async throws {
        let pinned = try item()
        let plain = try item()
        try await engine.pin(.item, id: pinned)
        let pinnedOriginal = try asset(pinned, size: 100, usedAt: 0)
        let pending = try asset(plain, size: 100, state: .pendingUpload, usedAt: 1)
        let failed = try asset(plain, size: 100, state: .failed, usedAt: 2)
        let thumbnail = try asset(plain, role: .thumbnail, size: 10, usedAt: 3)
        let old = try asset(plain, size: 100, usedAt: 4)
        let recent = try asset(plain, size: 100, usedAt: 9)
        // Equal bytes: a plain copy shares its file with an unsynced asset.
        let unsyncedTwin = try asset(plain, size: 100, state: .pendingUpload, usedAt: 5)
        let twin = try asset(plain, size: 100, usedAt: 0, sameBytesAs: unsyncedTwin)
        // Purged on the server, kept for "Keep as new item": no asset row, yet not an orphan.
        let kept = try asset(plain, size: 100, usedAt: 0, rowless: true)
        try await store.pool.write { db in
            try SyncDatabase.keep(db, entity: .assets, itemID: plain.string, row: ["id": .string(kept.id.string)])
        }
        let orphan = try asset(plain, size: 100, usedAt: 8, rowless: true)

        let usage = try await engine.cacheUsage()
        XCTAssertEqual(usage.files, 9, "the twins share one file")
        XCTAssertEqual(usage.bytes, 810)
        XCTAssertEqual(usage.protectedBytes, 510)

        // Room for everything that must stay plus one more file: the orphan and `old` go.
        let freed = try await engine.evict(toFit: 610)
        XCTAssertEqual(freed, 200)
        for gone in [orphan, old] {
            try await expectFalse(try await engine.hasLocalBytes(assetID: gone.id))
            XCTAssertFalse(FileManager.default.fileExists(atPath: gone.file.path))
        }
        for stays in [pinnedOriginal, pending, failed, thumbnail, recent, unsyncedTwin, twin, kept] {
            let local = try await engine.hasLocalBytes(assetID: stays.id)
            XCTAssertTrue(local)
        }

        // Nothing evictable is left but `recent`; a zero budget removes only that.
        try await expectEqual(try await engine.evict(toFit: 0), 100)
        try await expectFalse(try await engine.hasLocalBytes(assetID: recent.id))
        try await expectEqual(try await engine.cacheUsage().bytes, 510)
    }

    func testUsingAFileMakesItRecent() async throws {
        let plain = try item()
        let first = try asset(plain, size: 100, usedAt: 0)
        let second = try asset(plain, size: 100, usedAt: 1)
        try await expectEqual(try await engine.localFile(assetID: first.id), first.file)
        try await expectEqual(try await engine.evict(toFit: 100), 100)
        try await expectTrue(try await engine.hasLocalBytes(assetID: first.id))
        try await expectFalse(try await engine.hasLocalBytes(assetID: second.id))
        try await expectNil(try await engine.localFile(assetID: second.id))
    }

    func testDownloadQueueOrder() async throws {
        let lamp = try item()
        let chair = try item()
        let lampThumb = try asset(lamp, role: .thumbnail, size: 10, local: false)
        let lampOriginal = try asset(lamp, size: 300, local: false)
        let chairThumb = try asset(chair, role: .thumbnail, size: 10, local: false)
        let chairOriginal = try asset(chair, size: 300, local: false)
        try await engine.requestDownload(assetID: lampOriginal.id)
        try await engine.pin(.item, id: chair)
        try await engine.refreshDownloadQueue()
        let queue = try await engine.downloadQueue()
        XCTAssertEqual(queue.map(\.priority), [0, 0, 1, 2])
        XCTAssertEqual(Set(queue.prefix(2).map(\.assetId)), [lampThumb.id, chairThumb.id])
        XCTAssertEqual(queue.suffix(2).map(\.assetId), [chairOriginal.id, lampOriginal.id])

        try await expectEqual(try await engine.processDownloads(), .completed)
        XCTAssertEqual(objects.downloads.suffix(2), [chairOriginal.sha, lampOriginal.sha])
        try await expectEqual(try await engine.downloadQueue().count, 0)
        XCTAssertEqual(engine.downloadProgress.latest, DownloadProgress(assetID: nil, remaining: 0, completed: 4, failed: 0))
        try await expectEqual(try await engine.status(of: chair).availableOffline, true)
        try await expectEqual(try await engine.status(of: lamp).content, .completeHere)

        // A missing object fails the entry and leaves the rest of the queue going.
        let gone = try asset(chair, role: .original, size: 50, local: false)
        objects.remove(gone.sha)
        try await expectEqual(try await engine.processDownloads(), .completed)
        try await expectEqual(try await engine.downloadQueue().map(\.state), [.failed])
        XCTAssertEqual(engine.downloadProgress.latest?.failed, 1)
    }

    // MARK: - Helpers

    struct Stored {
        let id: EntityID
        let sha: String
        let file: URL
    }

    private func item() throws -> EntityID {
        let id = EntityID()
        try store.pool.write { db in try Item(id: id, type: .image, capturedBy: .ios).insert(db) }
        return id
    }

    /// An asset row (unless `rowless`) with bytes on the server and, when `local`, in the cache
    /// with `last_used_at` = start + `usedAt` seconds.
    private func asset(
        _ item: EntityID, role: AssetRole = .original, size: Int, state: AssetState = .uploaded, usedAt: Int = 0,
        local: Bool = true, rowless: Bool = false, sameBytesAs twin: Stored? = nil
    ) throws -> Stored {
        let id = EntityID()
        let data = try twin.map { try Data(contentsOf: $0.file) } ?? Data((0..<size).map { _ in UInt8.random(in: 0...255) })
        let sha = BlobStoreTests.sha256(data)
        objects.put(sha, data)
        let file = try store.blobURL(sha256: sha)
        try store.pool.write { db in
            if !rowless {
                try Asset(
                    id: id, itemId: item, role: role, acquisition: .pageLocal, mime: "image/jpeg", bytes: Int64(size),
                    sha256: sha, bucket: role.bucket, storagePath: "u/\(sha)", state: state
                ).insert(db)
            }
            if local {
                try data.write(to: file)
                try LocalAssetCacheEntry(
                    assetId: id, path: "blobs/\(sha)", bytes: Int64(size),
                    lastUsedAt: clock.addingTimeInterval(TimeInterval(usedAt))
                ).save(db)
            }
        }
        return Stored(id: id, sha: sha, file: file)
    }
}

// MARK: - Async assertions (`XCTAssert*` autoclosures cannot await)

func expectEqual<T: Equatable>(
    _ actual: @autoclosure () async throws -> T, _ expected: @autoclosure () throws -> T, _ message: String = "",
    file: StaticString = #filePath, line: UInt = #line
) async throws {
    let value = try await actual()
    XCTAssertEqual(value, try expected(), message, file: file, line: line)
}

func expectTrue(
    _ actual: @autoclosure () async throws -> Bool, _ message: String = "", file: StaticString = #filePath,
    line: UInt = #line
) async throws {
    let value = try await actual()
    XCTAssertTrue(value, message, file: file, line: line)
}

func expectFalse(
    _ actual: @autoclosure () async throws -> Bool, _ message: String = "", file: StaticString = #filePath,
    line: UInt = #line
) async throws {
    let value = try await actual()
    XCTAssertFalse(value, message, file: file, line: line)
}

func expectNil<T>(
    _ actual: @autoclosure () async throws -> T?, _ message: String = "", file: StaticString = #filePath,
    line: UInt = #line
) async throws {
    let value = try await actual()
    XCTAssertNil(value, message, file: file, line: line)
}

// MARK: - Test transports

/// Answers what the flag says once, then the opposite.
final class Flag: @unchecked Sendable {
    private let lock = NSLock()
    private var _value: Bool
    init(_ value: Bool) { _value = value }

    var value: Bool {
        get { lock.withLock { _value } }
        set { lock.withLock { _value = newValue } }
    }

    /// True once.
    func take() -> Bool {
        lock.withLock {
            defer { _value = false }
            return _value
        }
    }
}

final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    var value: Int { lock.withLock { count } }

    @discardableResult
    func increment() -> Int { lock.withLock { count += 1; return count } }
}

/// The real transport with the upload replaced.
struct WrappedTransport: SyncTransport {
    let base: RemoteSyncTransport
    let onUpload: @Sendable (RemoteSyncTransport, URL, StorageBucket, String, String) async throws -> Void

    func registerDevice(_ request: RegisterDeviceRequest) async throws -> RegisterDeviceResponse {
        try await base.registerDevice(request)
    }
    func push(_ request: PushRequest) async throws -> PushResponse { try await base.push(request) }
    func pull(_ request: PullRequest) async throws -> PullResponse { try await base.pull(request) }
    func snapshot(_ request: SnapshotRequest) async throws -> SnapshotResponse { try await base.snapshot(request) }
    func markUploaded(assetID: EntityID) async throws -> MarkUploadedResponse {
        try await base.markUploaded(assetID: assetID)
    }
    func upload(fileURL: URL, bucket: StorageBucket, sha256: String, mime: String) async throws {
        try await onUpload(base, fileURL, bucket, sha256, mime)
    }
    func download(bucket: StorageBucket, sha256: String) async throws -> Data {
        try await base.download(bucket: bucket, sha256: sha256)
    }
    func download(bucket: StorageBucket, sha256: String, to destination: URL, progress: TransferProgressHandler?)
        async throws
    {
        try await base.download(bucket: bucket, sha256: sha256, to: destination, progress: progress)
    }
    func subscribeToChanges() async throws -> any ChangeSubscription { try await base.subscribeToChanges() }
    func sessionState() -> SessionState { base.sessionState() }
}

/// Objects by sha256, and the order they were downloaded in.
final class ObjectStore: @unchecked Sendable {
    private let lock = NSLock()
    private var objects: [String: Data] = [:]
    private var log: [String] = []

    var downloads: [String] { lock.withLock { log } }
    func put(_ sha: String, _ data: Data) { lock.withLock { objects[sha] = data } }
    func remove(_ sha: String) { lock.withLock { _ = objects.removeValue(forKey: sha) } }

    func get(_ sha: String) -> Data? {
        lock.withLock {
            log.append(sha)
            return objects[sha]
        }
    }
}

/// Serves downloads from an `ObjectStore`; every RPC fails as if offline.
struct ObjectTransport: SyncTransport {
    let objects: ObjectStore
    private var offline: URLError { URLError(.notConnectedToInternet) }

    func registerDevice(_ request: RegisterDeviceRequest) async throws -> RegisterDeviceResponse { throw offline }
    func push(_ request: PushRequest) async throws -> PushResponse { throw offline }
    func pull(_ request: PullRequest) async throws -> PullResponse { throw offline }
    func snapshot(_ request: SnapshotRequest) async throws -> SnapshotResponse { throw offline }
    func markUploaded(assetID: EntityID) async throws -> MarkUploadedResponse { throw offline }
    func upload(fileURL: URL, bucket: StorageBucket, sha256: String, mime: String) async throws { throw offline }
    func download(bucket: StorageBucket, sha256: String) async throws -> Data {
        guard let data = objects.get(sha256) else { throw SyncTransferError.downloadFailed(statusCode: 404) }
        return data
    }
    func subscribeToChanges() async throws -> any ChangeSubscription { throw offline }
    func sessionState() -> SessionState { .valid }
}
