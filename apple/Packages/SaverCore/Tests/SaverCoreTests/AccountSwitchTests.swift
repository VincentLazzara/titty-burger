import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-0.8c, TEST-20: switching accounts keeps each account's outbox, upload queue and blob
/// cache separate. Pending work stays with its account and is sent only under that account.
/// The transport records calls per account instead of reaching a server.
final class AccountSwitchTests: XCTestCase {
    private var root: URL!
    private var registry: AccountRegistry!
    private var auth: AccountAuth!
    private var recorder: Recorder!
    private var switcher: AccountSwitcher!
    private let userA = EntityID()
    private let userB = EntityID()

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("AccountSwitch-\(UUID().uuidString)")
        registry = AccountRegistry(container: StoreContainer(rootURL: root))
        // Never contacted: no session is stored, so no client makes a request.
        let configuration = RemoteConfiguration(url: URL(string: "http://127.0.0.1:9")!, apiKey: "unused")
        auth = AccountAuth(
            configuration: configuration, registry: registry, role: .app, sessionStorage: InMemorySessionStorage())
        let recorder = Recorder()
        self.recorder = recorder
        switcher = AccountSwitcher(
            auth: auth, platform: .mac, deviceName: "mac",
            makeTransport: { RecordingTransport(userID: $0.userID, recorder: recorder) })
    }

    override func tearDown() async throws {
        try await switcher?.close()
        // Each app-role client runs the SDK's refresh loop until closed.
        for user in [userA, userB] { await auth?.account(for: user).close() }
        try? FileManager.default.removeItem(at: root)
    }

    func testSwitchingKeepsEachAccountsOutboxQueueAndCacheSeparate() async throws {
        let engineA = try await signIn(userA)
        let itemA = EntityID()
        let photo = Data("a photo".utf8)
        try await engineA.write(.items, id: itemA, fields: ["type": .string("image"), "title": .string("A's photo")])
        try await engineA.attachAsset(
            itemID: itemA, assetID: EntityID(), role: .original, acquisition: .pageLocal, mime: "image/jpeg", data: photo,
            cover: true)
        let pendingA = try await engineA.outbox().map(\.clientChangeId)
        XCTAssertEqual(pendingA.count, 3)

        // Switch to B before A's work was sent.
        let engineB = try await signIn(userB)
        XCTAssertNotEqual(engineB.deviceID, engineA.deviceID, "one device id per account")
        XCTAssertNotEqual(engineB.store.databaseURL, engineA.store.databaseURL)
        let outboxB = try await engineB.outbox()
        let queueB = try await engineB.uploadQueue()
        let itemsB = try await engineB.rows(.items)
        XCTAssertEqual(outboxB, [])
        XCTAssertEqual(queueB, [])
        XCTAssertEqual(itemsB, [])
        XCTAssertEqual(try cacheCount(engineB.store), 0)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: engineB.store.blobsDirectory.path), [])

        let itemB = EntityID()
        try await engineB.write(.items, id: itemB, fields: ["type": .string("note"), "title": .string("B's note")])
        let syncB = try await engineB.sync()
        let uploadB = try await engineB.upload()
        XCTAssertEqual(syncB, .completed)
        XCTAssertEqual(uploadB, .completed)
        XCTAssertEqual(recorder.pushed[userB]?.map(\.id), [itemB])
        XCTAssertNil(recorder.pushed[userA], "A's work was sent while B was signed in")
        XCTAssertEqual(recorder.uploads, [])

        // A's files kept everything while B was current.
        try inspect(userA) { store in
            try store.pool.read { db in
                XCTAssertEqual(try OutboxEntry.order(Column("position")).fetchAll(db).map(\.clientChangeId), pendingA)
                XCTAssertEqual(try Int.fetchOne(db, sql: "SELECT count(*) FROM upload_queue"), 1)
                XCTAssertEqual(try Int.fetchOne(db, sql: "SELECT count(*) FROM local_asset_cache"), 1)
                XCTAssertEqual(try Int.fetchOne(db, sql: "SELECT count(*) FROM items WHERE id = ?", arguments: [itemB]), 0)
            }
        }

        // Back to A: its pending work resumes and goes to A only.
        let resumedA = try await signIn(userA)
        XCTAssertEqual(resumedA.deviceID, engineA.deviceID)
        let syncA = try await resumedA.sync()
        let uploadA = try await resumedA.upload()
        XCTAssertEqual(syncA, .completed)
        XCTAssertEqual(uploadA, .completed)
        XCTAssertEqual(recorder.pushed[userA]?.map(\.clientChangeID), pendingA)
        XCTAssertEqual(recorder.pushed[userB]?.map(\.id), [itemB])
        XCTAssertEqual(recorder.uploads.count, 1)
        XCTAssertTrue(recorder.uploads.allSatisfy { $0.user == userA })
        let outboxA = try await resumedA.outbox()
        let queueA = try await resumedA.uploadQueue()
        XCTAssertEqual(outboxA, [])
        XCTAssertEqual(queueA, [])
        let itemsA = try await resumedA.rows(.items).compactMap { $0["id"]?.stringValue }
        XCTAssertEqual(itemsA, [itemA.string])
    }

    func testSignOutKeepsPendingWorkForTheNextSignIn() async throws {
        let engine = try await signIn(userA)
        let item = EntityID()
        try await engine.write(.items, id: item, fields: ["type": .string("note"), "title": .string("Unsent")])
        try await switcher.signOut()
        let current = await switcher.current
        XCTAssertNil(current)
        XCTAssertNil(try registry.currentAccount())
        let restored = try await switcher.restore()
        XCTAssertNil(restored, "a signed-out install opens no account")

        let again = try await signIn(userA)
        let outbox = try await again.outbox()
        XCTAssertEqual(outbox.map(\.entityId), [item])
        XCTAssertEqual(recorder.pushed[userA], nil)
    }

    // MARK: - Helpers

    /// What `AccountAuth.signIn` does locally: the account becomes current; then the switcher
    /// opens its store and engine.
    private func signIn(_ userID: EntityID) async throws -> SyncEngine {
        try registry.activate(userID: userID)
        return try await switcher.activate(auth.account(for: userID))
    }

    private func inspect(_ userID: EntityID, _ body: (LocalStore) throws -> Void) throws {
        let store = try LocalStore.open(container: registry.container, userID: userID)
        defer { try? store.close() }
        try body(store)
    }

    private func cacheCount(_ store: LocalStore) throws -> Int {
        try store.pool.read { db in try Int.fetchOne(db, sql: "SELECT count(*) FROM local_asset_cache") ?? 0 }
    }
}

/// Calls per account.
final class Recorder: @unchecked Sendable {
    struct Upload: Equatable {
        let user: EntityID
        let path: String
    }

    private let lock = NSLock()
    private var _pushed: [EntityID: [PushChange]] = [:]
    private var _uploads: [Upload] = []
    private var seq: Int64 = 0

    var pushed: [EntityID: [PushChange]] { lock.withLock { _pushed } }
    var uploads: [Upload] { lock.withLock { _uploads } }

    func push(_ user: EntityID, _ changes: [PushChange]) -> [Int64] {
        lock.withLock {
            _pushed[user, default: []] += changes
            return changes.map { _ in
                seq += 1
                return seq
            }
        }
    }

    func upload(_ user: EntityID, _ path: String) {
        lock.withLock { _uploads.append(Upload(user: user, path: path)) }
    }
}

/// Pull changes a test hands to `RecordingTransport`.
final class PullFeed: @unchecked Sendable {
    private let lock = NSLock()
    private var changes: [String] = []

    func add(_ change: String) { lock.withLock { changes.append(change) } }

    func take() -> [String] {
        lock.withLock {
            defer { changes = [] }
            return changes
        }
    }
}

/// True once after `set()`.
final class DropFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var value = false

    func set() { lock.withLock { value = true } }

    func take() -> Bool {
        lock.withLock {
            defer { value = false }
            return value
        }
    }
}

/// Answers like the server for one account: every change applied, nothing to pull.
struct RecordingTransport: SyncTransport {
    let userID: EntityID
    let recorder: Recorder
    /// The ack status of each pushed change (default `applied`).
    var status: @Sendable (PushChange) -> String = { _ in "applied" }
    /// Answers every push with `upgrade_required`.
    var upgradeRequired = false
    /// Changes the next pull delivers (JSON `changes` entries), then nothing.
    var feed: PullFeed?
    /// When set, the next push is recorded (it applied) and its answer is lost.
    var dropNextAck: DropFlag?

    private var now: String { WireDate.string(Date()) }

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try SyncRPC.decode(type, from: Data(json.utf8))
    }

    func registerDevice(_ request: RegisterDeviceRequest) async throws -> RegisterDeviceResponse {
        try decode(RegisterDeviceResponse.self, #"{"status": "applied", "seq": 1, "server_time": "\#(now)"}"#)
    }

    func push(_ request: PushRequest) async throws -> PushResponse {
        if upgradeRequired {
            return try decode(PushResponse.self, #"{"upgrade_required": true, "server_time": "\#(now)"}"#)
        }
        let seqs = recorder.push(userID, request.changes)
        if dropNextAck?.take() == true { throw URLError(.networkConnectionLost) }
        let acks = zip(request.changes, seqs).map {
            #"{"client_change_id": "\#($0.clientChangeID.string)", "status": "\#(status($0))", "seq": \#($1)}"#
        }
        return try decode(
            PushResponse.self,
            #"{"acks": [\#(acks.joined(separator: ","))], "server_time": "\#(now)", "full_resync_required": false, "clock_skew_seconds": null}"#
        )
    }

    func pull(_ request: PullRequest) async throws -> PullResponse {
        let changes = feed?.take() ?? []
        return try decode(
            PullResponse.self,
            #"{"changes": [\#(changes.joined(separator: ","))], "cursor": \#(request.since + Int64(changes.count)), "has_more": false, "full_resync_required": false, "server_time": "\#(now)"}"#
        )
    }

    func snapshot(_ request: SnapshotRequest) async throws -> SnapshotResponse {
        try decode(
            SnapshotResponse.self,
            #"{"snapshot_seq": 0, "rows": [], "completed_entities": [], "cursor": null, "has_more": false, "full_resync_required": false, "server_time": "\#(now)"}"#
        )
    }

    func markUploaded(assetID: EntityID) async throws -> MarkUploadedResponse {
        try decode(MarkUploadedResponse.self, #"{"status": "applied", "server_time": "\#(now)"}"#)
    }

    func upload(fileURL: URL, bucket: StorageBucket, sha256: String, mime: String) async throws {
        recorder.upload(userID, "\(bucket.rawValue)/\(userID.string)/\(sha256)")
    }

    func download(bucket: StorageBucket, sha256: String) async throws -> Data { throw URLError(.fileDoesNotExist) }

    func subscribeToChanges() async throws -> any ChangeSubscription { throw URLError(.notConnectedToInternet) }

    func sessionState() -> SessionState { .valid }
}
