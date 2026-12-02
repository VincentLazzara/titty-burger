import Foundation
import XCTest

@testable import SaverCore

/// WP-0.8c: every `scenario:*` in `tools/fixtures/sync-scenarios` against the local stack, with
/// SaverCore's `SyncEngine` and `AccountSwitcher` as the client (driver: `ScenarioDriver.swift`).
final class SyncScenarioTests: XCTestCase {
    /// One test per fixture. `testEveryFixtureHasATest` fails when a fixture is added or removed.
    static let scenarios = [
        "account_switch_pending_uploads",
        "clock_skew",
        "collection_media_mac",
        "cross_account_references",
        "cursor_below_floor",
        "delete_vs_concurrent_edit",
        "different_fields_two_devices",
        "featured_link_mac",
        "job_cover_changed",
        "job_input_late",
        "job_item_deleted",
        "lost_ack_create_after_delete",
        "note_edit_after_lost_ack",
        "note_markdown_mac",
        "pin_two_devices",
        "plan_assistant_edit",
        "restore_from_trash",
        "retry_same_failed_save",
        "same_image_saved_twice",
        "stack_two_devices",
        "stale_device_after_purge",
        "tags_two_devices",
        "test12_three_devices_first_offline",
        "test17_offline_image_retry",
        "test18_note_fork",
        "test19_delete_vs_offline_device",
        "test20_account_switch",
        "test24_session_expired_pending",
        "test26_metadata_before_blob",
        "tracker_two_devices",
        "web_device_organize",
        "web_prefs_two_browsers",
        "worker_result_reaches_peer",
        "writes_during_full_resync",
    ]

    private var stack: LocalStack!

    override func setUpWithError() throws {
        stack = try LocalStack.load()
    }

    func testEveryFixtureHasATest() throws {
        XCTAssertEqual(try ScenarioRunner.scenarioIDs(), Self.scenarios)
    }

    func testAccountSwitchPendingUploads() async throws { try await run("account_switch_pending_uploads") }

    func testClockSkew() async throws { try await run("clock_skew") }

    func testCollectionMediaMac() async throws { try await run("collection_media_mac") }

    func testCrossAccountReferences() async throws { try await run("cross_account_references") }

    func testCursorBelowFloor() async throws { try await run("cursor_below_floor") }

    func testDeleteVsConcurrentEdit() async throws { try await run("delete_vs_concurrent_edit") }

    func testDifferentFieldsTwoDevices() async throws { try await run("different_fields_two_devices") }

    func testFeaturedLinkMac() async throws { try await run("featured_link_mac") }

    func testJobCoverChanged() async throws { try await run("job_cover_changed") }

    func testJobInputLate() async throws { try await run("job_input_late") }

    func testJobItemDeleted() async throws { try await run("job_item_deleted") }

    func testLostAckCreateAfterDelete() async throws { try await run("lost_ack_create_after_delete") }

    func testNoteEditAfterLostAck() async throws { try await run("note_edit_after_lost_ack") }

    func testNoteMarkdownMac() async throws { try await run("note_markdown_mac") }

    func testPinTwoDevices() async throws { try await run("pin_two_devices") }

    func testPlanAssistantEdit() async throws { try await run("plan_assistant_edit") }

    func testRestoreFromTrash() async throws { try await run("restore_from_trash") }

    func testRetrySameFailedSave() async throws { try await run("retry_same_failed_save") }

    func testSameImageSavedTwice() async throws { try await run("same_image_saved_twice") }

    func testStackTwoDevices() async throws { try await run("stack_two_devices") }

    func testStaleDeviceAfterPurge() async throws { try await run("stale_device_after_purge") }

    func testTagsTwoDevices() async throws { try await run("tags_two_devices") }

    func testTest12ThreeDevicesFirstOffline() async throws { try await run("test12_three_devices_first_offline") }

    func testTest17OfflineImageRetry() async throws { try await run("test17_offline_image_retry") }

    func testTest18NoteFork() async throws { try await run("test18_note_fork") }

    func testTest19DeleteVsOfflineDevice() async throws { try await run("test19_delete_vs_offline_device") }

    func testTest20AccountSwitch() async throws { try await run("test20_account_switch") }

    func testTest24SessionExpiredPending() async throws { try await run("test24_session_expired_pending") }

    func testTest26MetadataBeforeBlob() async throws { try await run("test26_metadata_before_blob") }

    func testTrackerTwoDevices() async throws { try await run("tracker_two_devices") }

    func testWebDeviceOrganize() async throws { try await run("web_device_organize") }

    func testWebPrefsTwoBrowsers() async throws { try await run("web_prefs_two_browsers") }

    func testWorkerResultReachesPeer() async throws { try await run("worker_result_reaches_peer") }

    func testWritesDuringFullResync() async throws { try await run("writes_during_full_resync") }

    /// Triggers (`02` §4): a started engine pulls when a Realtime broadcast arrives, without a
    /// foreground or timer event.
    func testRealtimeBroadcastStartsAPull() async throws {
        let fixture = try StackFixture()
        defer { fixture.tearDown() }
        let user = try await fixture.createUser()
        let writerRoot = fixture.root.appendingPathComponent("writer")
        let writerRegistry = AccountRegistry(container: StoreContainer(rootURL: writerRoot))
        let writerAuth = AccountAuth(
            configuration: stack.configuration, registry: writerRegistry, role: .app, sessionStorage: InMemorySessionStorage())
        let writer = AccountSwitcher(auth: writerAuth, platform: .mac, deviceName: "writer")
        let readerAuth = fixture.auth()
        let reader = AccountSwitcher(auth: readerAuth, platform: .ios, deviceName: "reader")
        let writerEngine = try await writer.activate(writerAuth.signIn(email: user.email, password: user.password))
        let readerEngine = try await reader.activate(readerAuth.signIn(email: user.email, password: user.password))
        let first = try await readerEngine.sync()
        XCTAssertEqual(first, .completed)
        let beforeStart = try await readerEngine.syncState().lastServerTime
        await readerEngine.start(interval: .seconds(3600))
        // start() syncs once (launch). Its pull must answer before the write, or that pull and
        // not the broadcast could bring the item.
        var launched = false
        for _ in 0..<40 where !launched {
            try await Task.sleep(for: .milliseconds(100))
            launched = try await readerEngine.syncState().lastServerTime != beforeStart
        }
        XCTAssertTrue(launched, "the launch sync did not run")

        let item = EntityID()
        try await writerEngine.write(.items, id: item, fields: ["type": .string("note"), "title": .string("Pushed")])
        let pushed = try await writerEngine.sync()
        XCTAssertEqual(pushed, .completed)
        var title: JSONValue?
        for _ in 0..<40 where title == nil {
            try await Task.sleep(for: .milliseconds(250))
            title = try await readerEngine.row(.items, id: item)?["title"]
        }
        XCTAssertEqual(title, .string("Pushed"), "the broadcast did not start a pull")
        try await reader.close()
        try await writer.close()
        await writerAuth.account(for: user.id).close()
        await readerAuth.account(for: user.id).close()
    }

    /// A broadcast sent while the listener is not subscribed (signed out, offline, closed channel)
    /// is lost; when the listener subscribes again, a sync brings what it missed, long before the
    /// timer.
    func testResubscribeAfterAGapPullsWhatWasMissed() async throws {
        let fixture = try StackFixture()
        defer { fixture.tearDown() }
        let user = try await fixture.createUser()
        let writerAuth = fixture.auth()
        let writer = AccountSwitcher(auth: writerAuth, platform: .mac, deviceName: "writer")
        let writerEngine = try await writer.activate(writerAuth.signIn(email: user.email, password: user.password))
        let readerAuth = AccountAuth(
            configuration: stack.configuration,
            registry: AccountRegistry(container: StoreContainer(rootURL: fixture.root.appendingPathComponent("reader-registry"))),
            role: .app, sessionStorage: InMemorySessionStorage())
        let account = try await readerAuth.signIn(email: user.email, password: user.password)
        let store = try LocalStore.open(
            container: StoreContainer(rootURL: fixture.root.appendingPathComponent("reader")), userID: account.userID)
        let gate = GapGate()
        let base = RemoteSyncTransport(account: account, blobs: BlobStore(account: account))
        let reader = try SyncEngine(store: store, transport: GapTransport(base: base, gate: gate), platform: .ios, deviceName: "reader")
        let first = try await reader.sync()
        XCTAssertEqual(first, .completed)
        await reader.start(interval: .seconds(3600), resubscribeDelay: .milliseconds(500))
        await gate.waitUntilAsked()

        // In the gap: the writer's broadcast reaches nobody.
        let item = EntityID()
        try await writerEngine.write(.items, id: item, fields: ["type": .string("note"), "title": .string("Missed")])
        let pushed = try await writerEngine.sync()
        XCTAssertEqual(pushed, .completed)
        try await Task.sleep(for: .seconds(1))
        let early = try await reader.row(.items, id: item)
        XCTAssertNil(early, "nothing pulled during the gap")

        await gate.open()
        var title: JSONValue?
        for _ in 0..<40 where title == nil {
            try await Task.sleep(for: .milliseconds(250))
            title = try await reader.row(.items, id: item)?["title"]
        }
        XCTAssertEqual(title, .string("Missed"), "the new subscription did not catch up")
        await reader.stop()
        try store.close()
        try await writer.close()
        await writerAuth.account(for: user.id).close()
        await account.close()
    }

    private func run(_ id: String) async throws {
        try await ScenarioRunner(id: id, stack: stack).run()
    }
}

/// The first Realtime subscription waits until the test opens the gate, then fails: the gap.
actor GapGate {
    private var asked: CheckedContinuation<Void, Never>?
    private var askedOnce = false
    private var opened: CheckedContinuation<Void, Never>?

    func failFirstSubscription() async -> Bool {
        guard !askedOnce else { return false }
        askedOnce = true
        asked?.resume()
        asked = nil
        await withCheckedContinuation { opened = $0 }
        return true
    }

    func waitUntilAsked() async {
        if askedOnce { return }
        await withCheckedContinuation { asked = $0 }
    }

    func open() {
        opened?.resume()
        opened = nil
    }
}

private struct GapTransport: SyncTransport {
    let base: RemoteSyncTransport
    let gate: GapGate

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
        try await base.upload(fileURL: fileURL, bucket: bucket, sha256: sha256, mime: mime)
    }
    func download(bucket: StorageBucket, sha256: String) async throws -> Data {
        try await base.download(bucket: bucket, sha256: sha256)
    }
    func subscribeToChanges() async throws -> any ChangeSubscription {
        if await gate.failFirstSubscription() { throw URLError(.notConnectedToInternet) }
        return try await base.subscribeToChanges()
    }
    func sessionState() -> SessionState { base.sessionState() }
}
