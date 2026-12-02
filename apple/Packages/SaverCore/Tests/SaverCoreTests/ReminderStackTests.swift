import Foundation
import XCTest

@testable import SaverCore

/// WP-3.4 against the local stack (in `APPLE_STACK_TESTS`): a reminder made on this device gets
/// `fire_at` and revision 1 from the server; the scheduler adds the request and reports
/// `scheduled_rev`; the dispatcher at the time records `local_expected` for this device (no push)
/// and a skipped push for a second device that never scheduled; the pull shows both states.
final class ReminderStackTests: XCTestCase {
    private var fixture: StackFixture!
    private var store: LocalStore?

    override func setUp() async throws {
        fixture = try StackFixture()
    }

    override func tearDown() async throws {
        try? store?.close()
        fixture?.tearDown()
    }

    func testScheduledRevisionMeansNoPush() async throws {
        let stack = fixture.stack
        let user = try await fixture.createUser()
        let account = try await fixture.auth().signIn(email: user.email, password: user.password)
        let store = try LocalStore.open(container: fixture.container, userID: account.userID)
        self.store = store
        let engine = try SyncEngine(
            store: store, transport: RemoteSyncTransport(account: account), platform: .ios, deviceName: "Stack iPhone")
        let other = EntityID()
        let registered = try await account.rpc.registerDevice(
            RegisterDeviceRequest(deviceID: other, platform: .some(.mac), name: .some("Stack Mac"), notifications: .some(.allowed)))
        XCTAssertEqual(registered.status, .applied)

        let lot = EntityID()
        let ends = Date().addingTimeInterval(3 * 3600).rounded()
        try await engine.write(.items, id: lot, fields: ["type": .string("auction"), "title": .string("Oak chair")])
        try await engine.write(
            .auctionDetails, id: lot,
            fields: [
                "kind": .string("timed"), "currency": .string("USD"), "observed_ends_at": .string(WireDate.string(ends)),
                "observed_current_bid": .number(100), "observed_at": .string(WireDate.string(Date())),
                "observed_by": .string("capture"),
            ])
        let id = try await engine.saveReminder(
            ReminderDraft(when: .before(seconds: 1800, anchor: .endsAt), devices: nil), itemID: lot)
        let pushed = try await engine.sync()
        XCTAssertEqual(pushed, .completed)
        let outbox = try await engine.outbox()
        XCTAssertEqual(outbox, [])

        let row1 = try await reminderRow(engine, id)
        let reminder = try XCTUnwrap(row1)
        XCTAssertEqual(reminder.fireAt, ends.addingTimeInterval(-1800), "the server computed fire_at")
        XCTAssertEqual(reminder.occurrenceRev, 1)
        let lastPull = try await engine.syncState().lastServerTime
        XCTAssertNotNil(lastPull, "a pull stores the server time")

        let center = FakeReminderCenter()
        let scheduler = ReminderScheduler(center: center, text: ReminderSchedulingTests.english)
        let outcome = try await scheduler.reschedule(engine, permission: .allowed)
        XCTAssertEqual(outcome.scheduled, 1)
        XCTAssertEqual(outcome.reported, 1)
        let reported = try await engine.push()
        XCTAssertEqual(reported, .completed)
        let acked = try await engine.outbox()
        XCTAssertEqual(acked, [], "the scheduled_rev report was applied")

        // The dispatcher at fire_at + 1 min, for this user only.
        let admin = ScenarioStack(stack: stack)
        _ = try await admin.serviceRPC(
            "test_run_cron",
            [
                "name": .string("dispatch_due_reminders"), "users": .array([.string(account.userID.string)]),
                "now": .string(WireDate.string(ends.addingTimeInterval(-1800 + 60))),
            ])
        _ = try await engine.pull()
        let list = try await engine.reminderList(itemID: lot, now: ends.addingTimeInterval(-1800 + 60))
        let row = try XCTUnwrap(list.rows.first)
        XCTAssertTrue(row.passed)
        let states = Dictionary(uniqueKeysWithValues: row.deliveries.map { ($0.device.id, $0.state) })
        XCTAssertEqual(states[engine.deviceID], .local, "this device scheduled revision 1: local, no push")
        XCTAssertEqual(states[other], .missed, "the Mac has no token and never scheduled: did not reach it")
        let row2 = try await reminderRow(engine, id)
        let refreshed = try XCTUnwrap(row2)
        XCTAssertEqual(refreshed.dispatchedRev, 1)
    }

    private func reminderRow(_ engine: SyncEngine, _ id: EntityID) async throws -> Reminder? {
        try await engine.store.pool.read { db in try Reminder.fetchOne(db, key: id) }
    }
}

extension Date {
    /// Whole seconds, as the server keeps a time a client sent.
    fileprivate func rounded() -> Date { Date(timeIntervalSince1970: timeIntervalSince1970.rounded(.down)) }
}
