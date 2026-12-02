import Foundation
import XCTest

@testable import SaverCore

/// The trigger loop keeps only the newest trigger, so a Realtime broadcast can replace the
/// `.localChange` of an edit made during a sync. The broadcast run must still push that edit.
final class SyncTriggerTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private let recorder = Recorder()
    private let userID = EntityID()

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SyncTrigger-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: userID)
        engine = try SyncEngine(
            store: store, transport: RecordingTransport(userID: userID, recorder: recorder), platform: .mac,
            deviceName: "mac")
    }

    override func tearDown() {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    func testABroadcastPushesOpsThatAreWaiting() async throws {
        let id = EntityID()
        try await engine.write(.items, id: id, fields: ["type": .string("image"), "title": .string("Lamp")])
        try await engine.pin(itemIDs: [id])
        let waiting = try await engine.outbox().count
        XCTAssertEqual(waiting, 2)
        let outcome = await engine.runTriggered(.broadcast(seq: 1_000))
        XCTAssertEqual(outcome, .completed)
        let left = try await engine.outbox().count
        XCTAssertEqual(left, 0, "the broadcast run pushed the pin")
        XCTAssertEqual(recorder.pushed[userID]?.count, 2)
    }

    func testABroadcastWithNothingToPushOnlyPulls() async throws {
        let outcome = await engine.runTriggered(.broadcast(seq: 1_000))
        XCTAssertEqual(outcome, .completed)
        XCTAssertNil(recorder.pushed[userID])
    }
}
