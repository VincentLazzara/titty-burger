import Foundation
import GRDB
import SaverCore
import XCTest

@testable import SaverMac

/// A store and an engine over a chosen transport, for tests that need a state and not a server.
@MainActor
final class StatusRig {
    let root: URL
    let store: LocalStore
    let engine: SyncEngine
    let seed: LibrarySeed

    init(transport: (any SyncTransport)? = nil) throws {
        seed = try LibrarySeed()
        store = seed.store
        root = seed.root
        if let transport {
            engine = try SyncEngine(store: seed.store, transport: transport, platform: .mac, deviceName: "Status Mac")
        } else {
            engine = seed.engine
        }
        try store.pool.write { db in try db.execute(sql: "UPDATE sync_state SET registered = 1 WHERE id = 1") }
    }

    func close() async {
        await seed.close()
    }

    @discardableResult
    func write<T>(_ body: (Database) throws -> T) throws -> T {
        try store.pool.write(body)
    }

    /// An item with a title, in the store only (what a pull leaves).
    @discardableResult
    func item(_ title: String?, type: ItemType = .note, deleted: Bool = false) throws -> EntityID {
        let id = EntityID()
        let seed = seed
        try store.pool.write { db in
            try seed.insertItem(db, id: id, type: type, title: title, deleted: deleted)
        }
        return id
    }

    func snapshot(_ id: EntityID) async throws -> ItemSnapshot {
        let snapshots = try await LibraryReader.snapshots(engine: engine, itemID: id)
        return try XCTUnwrap(snapshots.first)
    }

    func pause(_ op: OutboxEntry, as status: String, detail: JSONMap? = nil) throws {
        try store.pool.write { db in
            var entry = op
            entry.paused = status
            entry.detail = detail ?? ["status": .string(status)]
            try entry.update(db)
        }
    }
}

/// A transport whose push waits until the test lets it go, so a test can look at "Syncing".
final class GatedTransport: SyncTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var started = false
    private var released = false

    var pushStarted: Bool { lock.withLock { started } }

    func release() {
        lock.withLock { released = true }
    }

    func push(_ request: PushRequest) async throws -> PushResponse {
        lock.withLock { started = true }
        while !lock.withLock({ released }) { try await Task.sleep(for: .milliseconds(10)) }
        throw URLError(.notConnectedToInternet)
    }

    func registerDevice(_ request: RegisterDeviceRequest) async throws -> RegisterDeviceResponse { throw URLError(.notConnectedToInternet) }
    func pull(_ request: PullRequest) async throws -> PullResponse { throw URLError(.notConnectedToInternet) }
    func snapshot(_ request: SnapshotRequest) async throws -> SnapshotResponse { throw URLError(.notConnectedToInternet) }
    func markUploaded(assetID: EntityID) async throws -> MarkUploadedResponse { throw URLError(.notConnectedToInternet) }
    func upload(fileURL: URL, bucket: StorageBucket, sha256: String, mime: String) async throws { throw URLError(.notConnectedToInternet) }
    func download(bucket: StorageBucket, sha256: String) async throws -> Data { throw URLError(.notConnectedToInternet) }
    func subscribeToChanges() async throws -> any ChangeSubscription { throw URLError(.notConnectedToInternet) }
    func sessionState() -> SessionState { .valid }
}

/// WP-2.9 (SYS-04, TEST-17, TEST-24): the `StatusUITests` steps through the models and the real
/// engine, without a server and without XCUITest. `StatusStackFlowTests` has the steps that need
/// the local stack.
@MainActor
final class StatusFlowTests: XCTestCase {
    private var rig: StatusRig!

    override func tearDown() async throws {
        await rig?.close()
        rig = nil
    }

    // MARK: - Status strings

    func testEverySyncStatusStringAppearsInItsState() async throws {
        let gate = GatedTransport()
        rig = try StatusRig(transport: gate)
        let engine = rig.engine

        // Saved on this device: a local edit that has not started to sync.
        let id = EntityID()
        try await engine.write(.items, id: id, fields: ["type": .string("note"), "title": .string("Groceries")])
        var snapshot = try await rig.snapshot(id)
        XCTAssertEqual(snapshot.status.syncText, "Saved on this device")
        XCTAssertEqual(snapshot.status.cardText, "Saved on this device")

        // Waiting to sync: the same edit while the Mac is offline.
        await engine.setOnline(false)
        snapshot = try await rig.snapshot(id)
        XCTAssertEqual(snapshot.status.sync, .waiting)
        XCTAssertEqual(snapshot.status.cardText, "Waiting to sync")
        await engine.setOnline(true)

        // Syncing: the push is on the wire.
        let running = Task { try await engine.sync() }
        try await waitUntil("the push") { gate.pushStarted }
        snapshot = try await rig.snapshot(id)
        XCTAssertEqual(snapshot.status.syncText, "Syncing")
        XCTAssertEqual(snapshot.status.cardText, "Syncing")
        gate.release()
        _ = try await running.value

        // Needs attention: the server refused the change.
        let pending = try await engine.outbox()
        let op = try XCTUnwrap(pending.first)
        try rig.pause(op, as: "invalid")
        snapshot = try await rig.snapshot(id)
        XCTAssertEqual(snapshot.status.syncText, "Needs attention")
        XCTAssertEqual(snapshot.status.cardText, "Needs attention")

        // Synced: Retry, then the server takes it (here: the op is gone).
        try await engine.retry(clientChangeIDs: [op.clientChangeId])
        try rig.write { db in try db.execute(sql: "DELETE FROM outbox") }
        snapshot = try await rig.snapshot(id)
        XCTAssertEqual(snapshot.status.syncText, "Synced")
        XCTAssertEqual(snapshot.status.cardText, "Synced")
    }

    func testContentStatusStringsFollowTheFiles() async throws {
        rig = try StatusRig()
        let seed = rig.seed
        let item = try rig.item("Lamp", type: .image)
        let peer = EntityID()
        let (original, thumbnail) = try rig.write { db -> (EntityID, EntityID) in
            let original = try seed.insertAsset(db, item: item, role: .original, width: 10, height: 10, sha: nil)
            let thumbnail = try seed.insertAsset(db, item: item, role: .thumbnail, width: 10, height: 10, sha: nil)
            try db.execute(
                sql: "UPDATE assets SET state = 'pending_upload', origin_device_id = ?", arguments: [peer])
            return (original, thumbnail)
        }
        var snapshot = try await rig.snapshot(item)
        XCTAssertEqual(snapshot.status.cardText, "Image still arriving")

        try rig.write { db in try db.execute(sql: "UPDATE assets SET state = 'uploaded'") }
        await rig.engine.setOnline(false)
        snapshot = try await rig.snapshot(item)
        XCTAssertEqual(snapshot.status.cardText, "Needs a connection")
        XCTAssertEqual(snapshot.status.contentText(), "Needs a connection")

        let sha = String(repeating: "a", count: 64)
        try Data("bytes".utf8).write(to: rig.store.blobURL(sha256: sha))
        try rig.write { db in
            for id in [original, thumbnail] {
                try LocalAssetCacheEntry(assetId: id, path: "blobs/\(sha)", bytes: 5).save(db)
            }
        }
        snapshot = try await rig.snapshot(item)
        XCTAssertEqual(snapshot.status.contentText(), "Available offline here")
    }

    // MARK: - The list

    func testListGroupsSyncProblemsAndShowsFailedJobsWithTheirActions() async throws {
        rig = try StatusRig()
        let engine = rig.engine
        let seed = rig.seed
        let table = try rig.item("Walnut table")
        let lamp = try rig.item("Lamp")
        let purged = try rig.item(nil)
        let broken = try rig.item("Broken image", type: .image)
        let article = try rig.item("Long read", type: .article)
        let video = try rig.item("Talk", type: .video)
        let product = try rig.item("Shoes", type: .product)
        let trashed = try rig.item("In Trash", type: .article, deleted: true)
        let unsupported = try rig.item("PDF", type: .article)

        try await engine.write(.items, id: table, fields: ["title": .string("Walnut side table")])
        try await engine.write(.items, id: table, fields: ["favorite": .bool(true)])
        try await engine.write(.items, id: lamp, fields: ["title": .string("Lamp, brass")])
        try await engine.write(.userSettings, id: engine.userID, fields: ["home_label": .string("Home")])
        let ops = try await engine.outbox()
        let tableOps = ops.filter { $0.entityId == table }
        XCTAssertEqual(tableOps.count, 2)
        let deleted: JSONMap = ["status": .string("target_deleted"), "deleted_at": .string("2026-10-02T17:00:00.412Z")]
        for op in tableOps { try rig.pause(op, as: "target_deleted", detail: deleted) }
        try rig.pause(
            try XCTUnwrap(ops.first { $0.entityId == lamp }), as: "invalid",
            detail: ["status": .string("invalid"), "field": .string("title")])
        try rig.pause(
            try XCTUnwrap(ops.first { $0.entityId == engine.userID }), as: "forbidden_field",
            detail: ["status": .string("forbidden_field"), "field": .string("home_label")])

        try rig.write { db in
            let now = seed.clock.now
            try db.execute(
                sql: "INSERT INTO sync_notices (kind, entity, entity_id, detail, created_at) VALUES ('purged', 'items', ?, ?, ?)",
                arguments: [
                    purged, JSONValue.object(["status": .string("purged"), "purged_at": .string("2026-10-03T10:00:00.000Z")]),
                    now,
                ])
            try db.execute(
                sql: "INSERT INTO sync_kept (entity, id, item_id, row) VALUES ('items', ?, ?, ?)",
                arguments: [purged, purged, JSONValue.object(["id": .string(purged.string), "title": .string("Old lamp")])])
            let asset = try seed.insertAsset(db, item: broken, role: .original, width: 10, height: 10, sha: nil)
            try db.execute(sql: "UPDATE assets SET state = 'failed' WHERE id = ?", arguments: [asset])
            for (id, table, state, error) in [
                (article, "reading_content", "failed", "The saved page has no article text."),
                (trashed, "reading_content", "failed", "Trashed."), (unsupported, "reading_content", "unsupported", "PDF."),
                (video, "transcripts", "failed", nil),
            ] as [(EntityID, String, String, String?)] {
                try db.execute(
                    sql: "INSERT INTO \(table) (id, created_at, updated_at, seq, state, error) VALUES (?, ?, ?, 1, ?, ?)",
                    arguments: [id, now, now, state, error])
            }
            try db.execute(
                sql: "INSERT INTO product_details (id, created_at, updated_at, seq, polish_state) VALUES (?, ?, ?, 1, 'failed')",
                arguments: [product, now, now])
        }

        let model = AttentionModel(engine: engine)
        await model.reload()
        let rows = Dictionary(uniqueKeysWithValues: model.rows.map { ($0.title, $0) })
        XCTAssertEqual(model.count, 8, "an item with two paused edits is one line; Trash and unsupported are not listed")
        XCTAssertEqual(
            model.rows.map(\.title),
            ["Walnut side table", "Lamp, brass", "Settings", "Old lamp", "Broken image", "Long read", "Talk", "Shoes"]
        )

        let table2 = try XCTUnwrap(rows["Walnut side table"])
        XCTAssertEqual(table2.changeIDs.count, 2)
        XCTAssertEqual(table2.actions, [.keepAsNew, .discard])
        let day = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-10-02T17:00:00Z"))
        XCTAssertEqual(
            table2.message, "Edited here, deleted on another device on \(day.formatted(date: .abbreviated, time: .omitted)).")

        let lamp2 = try XCTUnwrap(rows["Lamp, brass"])
        XCTAssertEqual(lamp2.message, "Couldn't sync this change.")
        XCTAssertEqual(lamp2.detail, "Answer from the server: invalid (title)")
        XCTAssertEqual(lamp2.actions, [.retry, .discard, .exportDiagnostics])
        XCTAssertEqual(try XCTUnwrap(rows["Settings"]).actions, [.retry, .discard, .exportDiagnostics])

        let oldLamp = try XCTUnwrap(rows["Old lamp"])
        XCTAssertEqual(oldLamp.actions, [.dismiss])
        XCTAssertTrue(oldLamp.message.hasPrefix("Permanently deleted on "), oldLamp.message)
        XCTAssertTrue(oldLamp.message.hasSuffix("; it can't be restored."), oldLamp.message)

        let file = try XCTUnwrap(rows["Broken image"])
        XCTAssertEqual(file.message, "Couldn't save the file for this item.")
        XCTAssertEqual(file.actions, [.showItem, .moveToTrash])

        let reading = try XCTUnwrap(rows["Long read"])
        XCTAssertEqual(reading.message, "Couldn't prepare this item for offline reading.")
        XCTAssertEqual(reading.detail, "The saved page has no article text.")
        XCTAssertEqual(reading.actions, [.retry])
        XCTAssertEqual(try XCTUnwrap(rows["Talk"]).message, "Couldn't get the transcript.")
        XCTAssertNil(try XCTUnwrap(rows["Talk"]).detail)
        XCTAssertEqual(
            try XCTUnwrap(rows["Shoes"]).message, "Couldn't make the cut-out picture. The card keeps the original.")
    }

    func testRetryOnAFailedJobQueuesOneRerunAndTheLineWaits() async throws {
        rig = try StatusRig()
        let engine = rig.engine
        let seed = rig.seed
        let article = try rig.item("Long read", type: .article)
        try rig.write { db in
            let now = seed.clock.now
            try db.execute(
                sql: "INSERT INTO reading_content (id, created_at, updated_at, seq, state, error) VALUES (?, ?, ?, 1, 'failed', 'Timed out.')",
                arguments: [article, now, now])
        }
        let model = AttentionModel(engine: engine)
        await model.reload()
        let row = try XCTUnwrap(model.rows.first)
        XCTAssertEqual(row.actions, [.retry])

        await model.retry(row)
        await model.retry(row)
        let reruns = try await engine.outbox().filter { $0.op == .rerun }
        XCTAssertEqual(reruns.count, 1, "one rerun op per job")
        XCTAssertEqual(reruns.first?.entity, .jobs)
        XCTAssertEqual(reruns.first?.fields["item_id"]?.stringValue, article.string)
        XCTAssertEqual(reruns.first?.fields["kind"]?.stringValue, "archive")
        let waiting = try XCTUnwrap(model.rows.first)
        XCTAssertTrue(waiting.retrying)
        XCTAssertTrue(waiting.actions.isEmpty, "no button while the retry waits")
        XCTAssertEqual(model.count, 1)

        // The server starts the job again: the pulled row says `preparing`, and the line goes.
        try rig.write { db in
            try db.execute(sql: "UPDATE reading_content SET state = 'preparing', error = NULL WHERE id = ?", arguments: [article])
        }
        await model.reload()
        XCTAssertEqual(model.count, 0)
    }

    func testRetryAndDiscardActOnOneLinesOpsOnly() async throws {
        rig = try StatusRig()
        let engine = rig.engine
        let first = try rig.item("First")
        let second = try rig.item("Second")
        let loaded = try await engine.row(.items, id: second)
        let baseRow = try XCTUnwrap(loaded)
        try rig.write { db in
            try db.execute(
                sql: "INSERT INTO sync_base (entity, id, row) VALUES ('items', ?, ?)",
                arguments: [second, JSONValue.object(baseRow)])
        }
        try await engine.write(.items, id: first, fields: ["title": .string("First, edited")])
        try await engine.write(.items, id: second, fields: ["title": .string("Second, edited")])
        for op in try await engine.outbox() { try rig.pause(op, as: "forbidden_reference") }

        let model = AttentionModel(engine: engine)
        await model.reload()
        XCTAssertEqual(model.count, 2)
        let firstRow = try XCTUnwrap(model.rows.first { $0.title == "First, edited" })
        let secondRow = try XCTUnwrap(model.rows.first { $0.title == "Second, edited" })

        await model.retry(firstRow)
        var ops = try await engine.outbox()
        XCTAssertEqual(ops.filter { $0.paused == nil }.map(\.entityId), [first], "only the first line's op is unpaused")

        await model.discard(secondRow)
        ops = try await engine.outbox()
        XCTAssertEqual(ops.map(\.entityId), [first])
        let local = try await engine.row(.items, id: second)
        XCTAssertEqual(local?["title"]?.stringValue, "Second", "the discarded edit leaves the row as the server had it")
    }

    func testDismissAndMoveToTrashGoThroughTheEngine() async throws {
        rig = try StatusRig()
        let seed = rig.seed
        let engine = rig.engine
        let purged = try rig.item(nil)
        let broken = try rig.item("Broken", type: .image)
        try rig.write { db in
            try db.execute(
                sql: "INSERT INTO sync_notices (kind, entity, entity_id, detail, created_at) VALUES ('purged', 'items', ?, '{}', ?)",
                arguments: [purged, seed.clock.now])
            let asset = try seed.insertAsset(db, item: broken, role: .original, width: 1, height: 1, sha: nil)
            try db.execute(sql: "UPDATE assets SET state = 'failed' WHERE id = ?", arguments: [asset])
        }
        let model = AttentionModel(engine: engine)
        await model.reload()
        XCTAssertEqual(model.count, 2)
        await model.dismiss(try XCTUnwrap(model.rows.first { $0.actions == [.dismiss] }))
        XCTAssertEqual(model.count, 1)
        await model.moveToTrash(try XCTUnwrap(model.rows.first))
        let trashed = try await engine.row(.items, id: broken)
        XCTAssertNotNil(trashed?["deleted_at"]?.stringValue, "the item is in Trash")
        XCTAssertEqual(model.count, 0, "a failed file of an item in Trash is not listed")
        XCTAssertNil(model.failureMessage)
    }

    func testDiagnosticsFileHasNoItemTitles() async throws {
        rig = try StatusRig()
        let id = try rig.item("A private title")
        try await rig.engine.write(.items, id: id, fields: ["title": .string("A private title, edited")])
        let model = AttentionModel(engine: rig.engine)
        let data = try await model.diagnostics()
        let text = String(decoding: data, as: UTF8.self)
        XCTAssertFalse(text.contains("A private title"))
        XCTAssertTrue(text.contains("\"format\""))
        XCTAssertTrue(DiagnosticsFile.name(now: Date(timeIntervalSince1970: 1_790_000_000)).hasSuffix("1790000000.json"))
    }

    // MARK: - Clock

    func testClockSkewNoticeSaysTheMinutes() {
        XCTAssertNil(ClockSkew(nil))
        XCTAssertNil(ClockSkew(0))
        XCTAssertEqual(ClockSkew(3600)?.minutes, 60)
        XCTAssertEqual(ClockSkew(-3600)?.minutes, 60, "ahead or behind")
        XCTAssertEqual(ClockSkew(-310)?.minutes, 5)
        XCTAssertEqual(ClockSkew(3600)?.message, "This Mac's clock is off by 60 minutes.")
        XCTAssertFalse(try XCTUnwrap(ClockSkew(3600)).explanation.isEmpty)
    }
}

// MARK: - With the local stack

/// An install of one account with its own store: the Mac under test, or another device. The clock
/// can be moved, to see what the server says about it.
@MainActor
final class StatusDevice {
    final class ClockOffset: @unchecked Sendable {
        private let lock = NSLock()
        private var value: TimeInterval
        init(_ seconds: TimeInterval = 0) { value = seconds }
        var seconds: TimeInterval {
            get { lock.withLock { value } }
            set { lock.withLock { value = newValue } }
        }
    }

    let root: URL
    let auth: AccountAuth
    let engine: SyncEngine
    let offset: ClockOffset

    private init(root: URL, auth: AccountAuth, engine: SyncEngine, offset: ClockOffset) {
        self.root = root
        self.auth = auth
        self.engine = engine
        self.offset = offset
    }

    static func signIn(
        _ stack: TestStack, user: TestStack.User, name: String, platform: DevicePlatform = .mac,
        offset: ClockOffset = ClockOffset()
    ) async throws -> StatusDevice {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("StatusDevice-\(UUID().uuidString)")
        let container = StoreContainer(rootURL: root)
        let auth = AccountAuth(
            configuration: stack.configuration, registry: AccountRegistry(container: container), role: .standalone,
            sessionStorage: InMemorySessionStorage())
        let remote = try await auth.signIn(email: user.email, password: user.password)
        let store = try LocalStore.open(container: container, userID: remote.userID)
        let engine = try SyncEngine(
            store: store, transport: RemoteSyncTransport(account: remote, transfers: .makeForeground()),
            platform: platform, deviceName: name, clock: { Date().addingTimeInterval(offset.seconds) })
        return StatusDevice(root: root, auth: auth, engine: engine, offset: offset)
    }

    func sync() async throws {
        let outcome = try await engine.sync()
        guard outcome == .completed else { throw TestStackError("\(engine.deviceID) sync: \(outcome)") }
    }

    func snapshot(_ id: EntityID) async throws -> ItemSnapshot {
        let snapshots = try await LibraryReader.snapshots(engine: engine, itemID: id)
        return try XCTUnwrap(snapshots.first)
    }

    func close() async {
        await engine.stop()
        try? engine.store.close()
        await auth.account(for: engine.userID).close()
        try? FileManager.default.removeItem(at: root)
    }
}

/// The `StatusUITests` steps that need the server: refused changes, Retry, deletes on another
/// device, the clock, and an expired session with work waiting.
@MainActor
final class StatusStackFlowTests: XCTestCase {
    private var stack: TestStack!
    private var devices: [StatusDevice] = []
    private var harness: MacHarness?

    override func setUp() async throws {
        stack = try TestStack.load()
    }

    override func tearDown() async throws {
        for device in devices { await device.close() }
        devices = []
        harness?.cleanUp()
    }

    private func device(
        _ user: TestStack.User, _ name: String, offset: StatusDevice.ClockOffset = .init()
    ) async throws -> StatusDevice {
        let device = try await StatusDevice.signIn(stack, user: user, name: name, offset: offset)
        devices.append(device)
        return device
    }

    func testRetryClearsARetryableSyncFailure() async throws {
        let user = try await stack.createUser()
        let mac = try await device(user, "Studio Mac")
        let other = try await device(user, "Other Mac")
        let note = EntityID()
        let collection = EntityID()
        let add = EntityID()
        try await mac.engine.write(.items, id: note, fields: ["type": .string("note"), "title": .string("Groceries")])
        // The membership is queued before its collection, so the server cannot find the collection yet.
        try await mac.engine.write(
            .itemCollections, id: add,
            fields: ["item_id": .string(note.string), "collection_id": .string(collection.string)])
        try await mac.engine.write(
            .collections, id: collection, fields: ["name": .string("Lists"), "sort_key": .string("a0")])
        try await mac.sync()

        let model = AttentionModel(engine: mac.engine)
        await model.reload()
        let row = try XCTUnwrap(model.rows.first)
        XCTAssertEqual(model.count, 1)
        guard case let .syncRefused(status, _) = row.kind else { return XCTFail("\(row.kind)") }
        XCTAssertEqual(status, "forbidden_reference")
        XCTAssertEqual(row.message, "Couldn't sync this change.")
        XCTAssertEqual(row.title, "Groceries")
        XCTAssertEqual(row.actions, [.retry, .discard, .exportDiagnostics])
        let refused = try await mac.snapshot(note)
        XCTAssertEqual(refused.status.syncText, "Needs attention")

        await model.retry(row)
        try await mac.sync()
        await model.reload()
        XCTAssertEqual(model.count, 0, "Retry cleared the failure: the collection exists now")
        let synced = try await mac.snapshot(note)
        XCTAssertEqual(synced.status.syncText, "Synced")

        try await other.sync()
        let memberships = try await other.engine.rows(.itemCollections)
        XCTAssertEqual(memberships.compactMap { $0["id"]?.stringValue }, [add.string])
    }

    /// Another device purged the item while this Mac still had an edit: the edit pauses.
    private func pausedEdit(_ user: TestStack.User) async throws -> (mac: StatusDevice, item: EntityID, model: AttentionModel) {
        let mac = try await device(user, "Studio Mac")
        let other = try await device(user, "Other Mac")
        let item = EntityID()
        try await other.engine.write(.items, id: item, fields: ["type": .string("note"), "title": .string("Plan")])
        try await other.engine.editNote(itemID: item, body: "Buy a lamp")
        try await other.sync()
        try await mac.sync()
        try await other.engine.purge(itemID: item)
        try await other.sync()
        try await mac.engine.write(.items, id: item, fields: ["title": .string("Plan v2")])
        try await mac.sync()
        let model = AttentionModel(engine: mac.engine)
        await model.reload()
        return (mac, item, model)
    }

    func testKeepAsNewItemCopiesTheEditedItemAndClearsTheLine() async throws {
        let user = try await stack.createUser()
        let (mac, item, model) = try await pausedEdit(user)
        let row = try XCTUnwrap(model.rows.first)
        XCTAssertEqual(model.count, 1)
        XCTAssertEqual(row.itemID, item)
        XCTAssertEqual(row.actions, [.keepAsNew, .discard])
        XCTAssertTrue(row.message.hasPrefix("Edited here, deleted on another device on "), row.message)
        XCTAssertEqual(row.title, "Plan v2")

        let made = await model.keepAsNewItem(row)
        let created = try XCTUnwrap(made)
        XCTAssertNotEqual(created, item)
        XCTAssertEqual(model.count, 0)
        let copy = try await mac.engine.row(.items, id: created)
        XCTAssertEqual(copy?["title"]?.stringValue, "Plan v2")
        XCTAssertEqual(copy?["body_md"]?.stringValue, "Buy a lamp", "the note comes along")

        try await mac.sync()
        let other = try await device(user, "Third Mac")
        try await other.sync()
        let titles = try await other.engine.rows(.items).filter { $0["purged_at"]?.stringValue == nil }
            .compactMap { $0["title"]?.stringValue }
        XCTAssertEqual(titles, ["Plan v2"], "the new item syncs; the purged one stays gone")
    }

    func testDiscardDropsTheEditAndClearsTheLine() async throws {
        let user = try await stack.createUser()
        let (mac, _, model) = try await pausedEdit(user)
        let row = try XCTUnwrap(model.rows.first)
        await model.discard(row)
        XCTAssertEqual(model.count, 0)
        let ops = try await mac.engine.outbox()
        XCTAssertTrue(ops.isEmpty)
        try await mac.sync()
        await model.reload()
        XCTAssertEqual(model.count, 0, "nothing comes back after the next sync")
    }

    func testServerAcceptsTheRerunOp() async throws {
        let user = try await stack.createUser()
        let mac = try await device(user, "Studio Mac")
        let article = EntityID()
        try await mac.engine.write(
            .items, id: article,
            fields: [
                "type": .string("article"), "title": .string("Long read"),
                "source_url": .string("https://example.invalid/post"),
            ])
        try await mac.engine.write(.readingContent, id: article, fields: ["state": .string("link_saved")])
        try await mac.sync()
        let queued = try await mac.engine.retryProcessing(itemID: article, kind: .reading)
        XCTAssertTrue(queued)
        try await mac.sync()
        let ops = try await mac.engine.outbox()
        XCTAssertTrue(ops.isEmpty, "the server answered the rerun with applied: \(ops.map(\.paused))")
        let entries = try await mac.engine.attention()
        XCTAssertTrue(entries.isEmpty)
    }

    func testClockSkewNoticeComesFromTheServerAndClearsWhenTheClockIsRight() async throws {
        let user = try await stack.createUser()
        let offset = StatusDevice.ClockOffset(3600)
        let mac = try await device(user, "Studio Mac", offset: offset)
        let note = EntityID()
        try await mac.engine.write(.items, id: note, fields: ["type": .string("note"), "title": .string("Clock")])
        try await mac.sync()
        let seconds = try await mac.engine.clockSkewSeconds()
        let skew = try XCTUnwrap(ClockSkew(seconds), "the server reported \(String(describing: seconds))")
        XCTAssertTrue((59...61).contains(skew.minutes), "\(skew.minutes)")
        XCTAssertTrue(skew.message.hasPrefix("This Mac's clock is off by 6"), skew.message)

        offset.seconds = 0
        try await mac.engine.write(.items, id: note, fields: ["favorite": .bool(true)])
        try await mac.sync()
        let cleared = try await mac.engine.clockSkewSeconds()
        XCTAssertNil(cleared)
        XCTAssertNil(ClockSkew(cleared))
    }

    /// TEST-24: the session expires with work waiting. The work stays, shows "Waiting to sync",
    /// counts in the sign-out warning, and syncs after the same account signs in again.
    func testExpiredSessionKeepsWorkWaitingUntilSignInAndOtherAccountsDoNotGetIt() async throws {
        let harness = try MacHarness()
        self.harness = harness
        let user = try await stack.createUser()
        let app = await harness.signedInApp(user)
        let library = try XCTUnwrap(app.library)
        let engine = library.engine
        let before = await app.currentUnsyncedWork()
        XCTAssertTrue(before.isEmpty)

        try await stack.revokeAllSessions(user)
        await app.appBecameActive()
        try await waitUntil("the expired session") { app.session == .expired }
        let note = EntityID()
        try await engine.write(.items, id: note, fields: ["type": .string("note"), "title": .string("Written offline")])
        let waitingRows = try await LibraryReader.snapshots(engine: engine, itemID: note)
        let waiting = try XCTUnwrap(waitingRows.first)
        XCTAssertEqual(waiting.status.syncText, "Waiting to sync")
        XCTAssertEqual(waiting.status.cardText, "Waiting to sync")
        let work = await app.currentUnsyncedWork()
        XCTAssertEqual(work.changes, 1)
        XCTAssertTrue(work.summaryLines.contains { $0.contains("1 change has not synced") }, "\(work.summaryLines)")

        await app.signIn(email: user.email, password: user.password)
        XCTAssertEqual(app.session, .valid)
        XCTAssertTrue(app.library === library, "the same account keeps its library and its work")
        try await waitUntil("the work to sync") {
            (try? await LibraryReader.snapshots(engine: engine, itemID: note).first?.status.sync) == .synced
        }
        let after = await app.currentUnsyncedWork()
        XCTAssertTrue(after.isEmpty)

        let stranger = try await stack.createUser()
        let strangerDevice = try await device(stranger, "Stranger Mac")
        try await strangerDevice.sync()
        let strangerItems = try await strangerDevice.engine.rows(.items)
        XCTAssertTrue(strangerItems.isEmpty, "a different account never gets the work")
        await app.shutDown()
    }
}
