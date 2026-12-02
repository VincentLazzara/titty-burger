import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-3.4 (`04` device side): local notifications from the synced reminders. A fake notification
/// center stands in for `UNUserNotificationCenter` (replace by identifier, pending list); rows are
/// written as a pull leaves them. pgtap:reminder_fire_at and reminder_dispatch cover the server.
final class ReminderSchedulingTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var center: FakeReminderCenter!
    private var scheduler: ReminderScheduler!
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let lot = EntityID()

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("reminders-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        let now = now
        engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .ios, deviceName: "Test iPhone",
            clock: { now })
        center = FakeReminderCenter()
        scheduler = ReminderScheduler(center: center, text: Self.english, clock: { now })
        try put(Item(id: lot, type: .auction, title: "Oak chair", capturedBy: .mac))
        try put(
            AuctionDetails(
                id: lot, kind: .timed, currency: "USD", observedEndsAt: now.addingTimeInterval(7200),
                observedCurrentBid: 100, observedAt: now.addingTimeInterval(-600),
                lastRefreshedAt: now.addingTimeInterval(-600)))
        try setLastPull(now.addingTimeInterval(-60))
    }

    override func tearDown() async throws {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - Replace by identifier

    func testReplaceByIdentifier() async throws {
        let id = try putReminder(fireAt: now.addingTimeInterval(1800), rev: 1)
        try await reschedule()
        let identifier = ReminderIdentifier.make(userID: engine.userID, reminderID: id)
        XCTAssertEqual(center.pending.keys.sorted(), [identifier])
        XCTAssertEqual(center.pending[identifier]?.fireAt, now.addingTimeInterval(1800))
        XCTAssertEqual(center.pending[identifier]?.title, "Oak chair")
        XCTAssertEqual(center.pending[identifier]?.body, "Ends in 30 min\nCurrent bid $100 · updated 7:50 AM")
        XCTAssertEqual(center.pending[identifier]?.userInfo["occurrence_rev"], "1")
        XCTAssertEqual(try scheduledRevs(), [id: 1], "scheduled_rev 1 is queued for the server")

        // The end moved: the next pull brings fire_at 10 min later and revision 2.
        try putReminder(id: id, fireAt: now.addingTimeInterval(2400), rev: 2)
        let outcome = try await reschedule()
        XCTAssertEqual(center.pending.count, 1, "the same identifier replaced the pending request")
        XCTAssertEqual(center.pending[identifier]?.fireAt, now.addingTimeInterval(2400))
        XCTAssertEqual(center.adds, 2)
        XCTAssertEqual(outcome.reported, 1)
        XCTAssertEqual(try scheduledRevs(), [id: 2])
        XCTAssertEqual(try pendingRows(), [PendingNotification(identifier: identifier, reminderId: id, rev: 2)])

        // Nothing new: no second report for revision 2.
        let again = try await reschedule()
        XCTAssertEqual(again.reported, 0)
        XCTAssertEqual(try outboxScheduleOps(), 2)
    }

    // MARK: - Cap

    func testCapOf60SoonestFirst() async throws {
        var ids: [EntityID] = []
        for index in 0..<70 {
            // Inserted latest first, so the order comes from fire_at.
            ids.append(try putReminder(fireAt: now.addingTimeInterval(Double(4000 - index * 10)), rev: 1))
        }
        try await reschedule()
        XCTAssertEqual(center.pending.count, 60)
        let soonest = ids.reversed().prefix(60).map { ReminderIdentifier.make(userID: engine.userID, reminderID: $0) }
        XCTAssertEqual(Set(center.pending.keys), Set(soonest))
        XCTAssertEqual(try scheduledRevs().count, 60, "the 10 latest are not reported, so the server pushes them")

        // Two of the scheduled ones are deleted: the next two come in.
        for id in ids.suffix(2) { try await engine.deleteReminder(id) }
        try await reschedule()
        XCTAssertEqual(center.pending.count, 60)
        XCTAssertEqual(
            Set(center.pending.keys),
            Set(ids.reversed().dropFirst(2).prefix(60).map { ReminderIdentifier.make(userID: engine.userID, reminderID: $0) }))
    }

    // MARK: - Removal

    func testRemovalOnDeleteTrashPassedAndRetarget() async throws {
        let deleted = try putReminder(fireAt: now.addingTimeInterval(3000), rev: 1)
        let retarget = try putReminder(fireAt: now.addingTimeInterval(3100), rev: 1)
        let passing = try putReminder(fireAt: now.addingTimeInterval(3200), rev: 1)
        let other = EntityID()
        try put(Item(id: other, type: .auction, title: "Lamp", capturedBy: .mac))
        let trashed = try putReminder(item: other, fireAt: now.addingTimeInterval(3300), rev: 1)
        try await reschedule()
        XCTAssertEqual(center.pending.count, 4)

        try await engine.deleteReminder(deleted)
        try putReminder(id: retarget, fireAt: now.addingTimeInterval(3100), rev: 1, devices: [EntityID()])
        try putReminder(id: passing, fireAt: now.addingTimeInterval(-60), rev: 2)
        try await engine.delete(.items, id: other)
        let outcome = try await reschedule()
        XCTAssertEqual(outcome.removed, 4)
        XCTAssertTrue(center.pending.isEmpty, "deleted, retargeted, passed and trashed reminders leave no request")
        XCTAssertEqual(center.removed.sorted(), [deleted, retarget, passing, trashed].map {
            ReminderIdentifier.make(userID: engine.userID, reminderID: $0)
        }.sorted())
        XCTAssertTrue(try pendingRows().isEmpty)
    }

    // MARK: - Text

    func testStaleTextWhenTheLastPullIsOld() async throws {
        let id = try putReminder(fireAt: now.addingTimeInterval(1800), rev: 1)
        try setLastPull(now.addingTimeInterval(-3 * 3600))
        try await reschedule()
        let identifier = ReminderIdentifier.make(userID: engine.userID, reminderID: id)
        XCTAssertEqual(
            center.pending[identifier]?.body,
            "Ends in 30 min\nCurrent bid $100 · updated 7:50 AM\nEnd time as of 5:00 AM",
            "the last pull will be more than 1 h old at fire_at: the text says how old the end time is")

        // A pull 30 min before fire_at: the replaced request has no stale line.
        try setLastPull(now)
        try await reschedule()
        XCTAssertEqual(center.pending[identifier]?.body, "Ends in 30 min\nCurrent bid $100 · updated 7:50 AM")
        XCTAssertEqual(center.pending.count, 1)

        // Two hours ahead with no later pull, the text already says "as of" the last pull.
        let later = try putReminder(fireAt: now.addingTimeInterval(7200), rev: 1)
        try await reschedule()
        XCTAssertEqual(
            center.pending[ReminderIdentifier.make(userID: engine.userID, reminderID: later)]?.body,
            "Ends in 30 min\nCurrent bid $100 · updated 7:50 AM\nEnd time as of 8:00 AM")

        let plan = ReminderPlanner.plan(
            ReminderPlanInput(
                userID: engine.userID, deviceID: engine.deviceID,
                reminders: [Reminder(itemId: lot, kind: .absolute, fireAt: now.addingTimeInterval(9000), occurrenceRev: 1)],
                items: [lot: Item(id: lot, type: .auction, capturedBy: .mac)], lastPullAt: now.addingTimeInterval(-86400)),
            now: now)
        XCTAssertEqual(plan.first?.content.lead, .due)
        XCTAssertNil(plan.first?.content.endTimeAsOf, "an absolute time does not depend on the end time")
        XCTAssertNil(plan.first?.content.title)
    }

    func testLiveSaleRemindsBeforeTheStart() throws {
        let live = EntityID()
        let starts = now.addingTimeInterval(86400)
        let auction = AuctionDetails(id: live, kind: .live, observedStartsAt: starts)
        let reminder = Reminder(itemId: live, kind: .relative, leadSeconds: 3600)
        XCTAssertEqual(ReminderPlanner.fireAt(reminder, auction: auction, defaultLead: 1800), starts.addingTimeInterval(-3600))
        let plan = ReminderPlanner.plan(
            ReminderPlanInput(
                userID: engine.userID, deviceID: engine.deviceID, reminders: [reminder],
                items: [live: Item(id: live, type: .auction, capturedBy: .mac)], auctions: [live: auction]),
            now: now)
        XCTAssertEqual(plan.first?.content.lead, .startsIn(seconds: 3600))
        XCTAssertEqual(plan.first?.rev, 0)
        XCTAssertEqual(plan.first?.reportable, false)
    }

    // MARK: - Offline, permission, presented and opened

    func testOfflineReminderSchedulesFromLocalValuesAndReportsNothing() async throws {
        let id = try await engine.saveReminder(
            ReminderDraft(when: .before(seconds: 600, anchor: .endsAt), devices: nil), itemID: lot)
        try await reschedule()
        let identifier = ReminderIdentifier.make(userID: engine.userID, reminderID: id)
        XCTAssertEqual(center.pending[identifier]?.fireAt, now.addingTimeInterval(7200 - 600))
        XCTAssertEqual(center.pending[identifier]?.userInfo["occurrence_rev"], "0")
        XCTAssertEqual(try scheduledRevs(), [:], "no scheduled_rev until the server's revision arrives")
        let ops = try await engine.outbox().filter { $0.entity == .reminders }
        XCTAssertEqual(ops.count, 1)
        XCTAssertEqual(ops.first?.fields["kind"], .string("relative"))
        XCTAssertEqual(ops.first?.fields["lead_seconds"], .number(600))
        XCTAssertEqual(ops.first?.fields["anchor"], .string("ends_at"))
        XCTAssertEqual(ops.first?.fields["item_id"], .string(lot.string))
        XCTAssertEqual(ops.first?.fields["devices"], .null)
    }

    func testDeniedPermissionSchedulesButDoesNotReport() async throws {
        _ = try putReminder(fireAt: now.addingTimeInterval(5400), rev: 1)
        let outcome = try await scheduler.reschedule(engine, permission: .denied)
        XCTAssertEqual(outcome.scheduled, 1)
        XCTAssertEqual(outcome.reported, 0)
        XCTAssertEqual(try scheduledRevs(), [:], "the dispatcher records skipped_denied instead")
    }

    func testPresentedAndOpenedReports() async throws {
        let id = try putReminder(fireAt: now.addingTimeInterval(5400), rev: 3)
        try await engine.recordReminderShown(id, rev: 3, opened: false, at: now)
        try await engine.recordReminderShown(id, rev: 3, opened: true, at: now)
        try await engine.recordReminderShown(id, rev: 2, opened: true, at: now)
        try await engine.recordReminderShown(id, rev: 0, opened: true, at: now)
        let state = try scheduleRows()
        XCTAssertEqual(state.count, 1)
        XCTAssertEqual(state.first?.presentedRev, 3)
        XCTAssertEqual(state.first?.openedRev, 3)
        XCTAssertEqual(state.first?.deviceId, engine.deviceID)
        XCTAssertEqual(try outboxScheduleOps(), 2, "a lower or zero revision queues nothing")
        let info: [AnyHashable: Any] = [
            "user_id": engine.userID.string, "reminder_id": id.string, "occurrence_rev": NSNumber(value: 3),
        ]
        XCTAssertEqual(ReminderPayload.parse(info)?.rev, 3, "send-apns sends the revision as a number")
    }

    // MARK: - Taps

    @MainActor
    func testTapBeforeTheAccountOpensWaitsForIt() async throws {
        let id = try putReminder(fireAt: now.addingTimeInterval(-60), rev: 2)
        let opened = OpenedItems()
        let router = ReminderResponseRouter(open: { opened.ids.append($0) }, fetchMissing: { _ in })
        let info: [AnyHashable: Any] = [
            "user_id": engine.userID.string, "reminder_id": id.string, "item_id": lot.string, "occurrence_rev": "2",
        ]
        let tap = try XCTUnwrap(ReminderResponse(userInfo: info, opened: true))

        // A launch from the notification: the app has not opened the account yet.
        await router.receive(tap, engine: nil)
        XCTAssertEqual(opened.ids, [])
        XCTAssertTrue(try scheduleRows().isEmpty)

        await router.accountOpened(engine)
        XCTAssertEqual(opened.ids, [lot], "the tap opens the item once the account is open")
        XCTAssertEqual(try scheduleRows().first?.openedRev, 2)
        await router.accountOpened(engine)
        XCTAssertEqual(opened.ids, [lot], "it runs once")

        // A tap of another account that waited: the account that opens records and opens nothing.
        var foreign = tap
        foreign.userID = EntityID()
        foreign.rev = 3
        await router.receive(foreign, engine: nil)
        await router.accountOpened(engine)
        XCTAssertEqual(opened.ids, [lot])
        XCTAssertEqual(try scheduleRows().first?.openedRev, 2)
    }

    @MainActor
    func testTapOnAPushForAReminderNotPulledYetPullsFirst() async throws {
        let id = EntityID()
        let lot = lot
        let pool = store.pool
        let pulls = PullCounter()
        let opened = OpenedItems()
        // The pull brings the reminder row.
        let router = ReminderResponseRouter(
            open: { opened.ids.append($0) },
            fetchMissing: { _ in
                pulls.increment()
                try? await pool.write { db in
                    try Reminder(
                        id: id, seq: 1, itemId: lot, kind: .absolute, fireAtRequested: Date(), fireAt: Date(),
                        occurrenceRev: 1
                    ).save(db)
                }
            })
        // An APNs alert: no item id.
        let info: [AnyHashable: Any] = [
            "user_id": engine.userID.string, "reminder_id": id.string, "occurrence_rev": NSNumber(value: 1),
        ]
        await router.receive(try XCTUnwrap(ReminderResponse(userInfo: info, opened: true)), engine: engine)
        XCTAssertEqual(pulls.value, 1)
        XCTAssertEqual(opened.ids, [lot], "the pulled reminder row gives the item")
        XCTAssertEqual(try scheduleRows().first?.openedRev, 1)

        // The row is here now: no second pull.
        await router.receive(try XCTUnwrap(ReminderResponse(userInfo: info, opened: false)), engine: engine)
        XCTAssertEqual(pulls.value, 1)
        XCTAssertEqual(try scheduleRows().first?.presentedRev, 1)
    }

    // MARK: - Account switch

    func testAccountSwitchRemovesOnlyThatAccountsRequests() async throws {
        _ = try putReminder(fireAt: now.addingTimeInterval(5400), rev: 1)
        try await reschedule()
        let other = EntityID()
        let foreign = ReminderIdentifier.make(userID: other, reminderID: EntityID())
        center.pending[foreign] = ReminderRequest(
            identifier: foreign, title: "", body: "", fireAt: now, userID: other, reminderID: EntityID(),
            itemID: EntityID(), rev: 1)
        await scheduler.removeAll(userID: engine.userID)
        XCTAssertEqual(Array(center.pending.keys), [foreign])
        XCTAssertEqual(ReminderIdentifier.parse(foreign)?.userID, other)
        // Rescheduling another account never touches this one's requests.
        try await reschedule()
        XCTAssertTrue(center.pending.keys.contains(foreign))
    }

    // MARK: - Reminder list states

    func testReminderListDeviceStates() async throws {
        let ios = engine.deviceID
        let mac = EntityID()
        let phone = EntityID()
        let off = EntityID()
        try put(Device(id: ios, platform: .ios, name: "This iPhone", notifications: .allowed))
        try put(Device(id: mac, platform: .mac, name: "Studio Mac", notifications: .allowed))
        try put(Device(id: phone, platform: .ios, name: "Old iPhone", notifications: .allowed))
        try put(Device(id: off, platform: .ipad, name: "iPad", notifications: .denied))
        try put(Device(id: EntityID(), platform: .firefox, name: "Firefox"))
        let future = try putReminder(fireAt: now.addingTimeInterval(5400), rev: 1)
        let fired = try putReminder(fireAt: now.addingTimeInterval(-120), rev: 2)
        for (device, channel, state) in [
            (mac, DeliveryChannel.localExpected, DeliveryState.accepted), (phone, .apnsAlert, .expired),
            (ios, .apnsAlert, .accepted), (off, .apnsAlert, .skippedDenied),
        ] {
            try put(ReminderDelivery(reminderId: fired, occurrenceRev: 2, deviceId: device, channel: channel, state: state))
        }
        try put(ReminderDelivery(reminderId: fired, occurrenceRev: 1, deviceId: mac, channel: .apnsAlert, state: .failed))
        try await reschedule()

        let list = try await engine.reminderList(itemID: lot, now: now)
        XCTAssertEqual(list.devices.map(\.name), ["This iPhone", "iPad", "Old iPhone", "Studio Mac"], "this device first")
        let upcoming = try XCTUnwrap(list.rows.first { $0.id == future })
        XCTAssertFalse(upcoming.passed)
        XCTAssertEqual(
            upcoming.deliveries.map(\.state), [.scheduledHere, .notificationsOff, .waiting, .waiting])
        let done = try XCTUnwrap(list.rows.first { $0.id == fired })
        XCTAssertTrue(done.passed)
        XCTAssertEqual(done.deliveries.map(\.state), [.sent, .notificationsOff, .missed, .local])
        XCTAssertEqual(list.fireAt(beforeSeconds: 1800), now.addingTimeInterval(5400))
        XCTAssertEqual(list.anchor, .endsAt)
    }

    // MARK: - Helpers

    static let english: ReminderTextFormatter = { content in
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let time = Date.FormatStyle(date: .omitted, time: .shortened, locale: Locale(identifier: "en_US"), calendar: calendar,
            timeZone: calendar.timeZone)
        var lines: [String] = []
        switch content.lead {
        case let .endsIn(seconds): lines.append("Ends in \(seconds / 60) min")
        case let .startsIn(seconds): lines.append("Starts in \(seconds / 60) min")
        case .due: lines.append("Reminder is due")
        }
        if let bid = content.bid {
            var line = "Current bid \(ListingFormat.money(bid, locale: Locale(identifier: "en_US")))"
            if let updated = content.bidUpdatedAt { line += " · updated \(updated.formatted(time))" }
            lines.append(line)
        }
        if let asOf = content.endTimeAsOf { lines.append("End time as of \(asOf.formatted(time))") }
        // ICU puts a narrow no-break space before AM.
        return (content.title ?? "Saved item", lines.joined(separator: "\n").replacingOccurrences(of: "\u{202F}", with: " "))
    }

    @discardableResult
    private func reschedule() async throws -> ReminderScheduler.Outcome {
        try await scheduler.reschedule(engine, permission: .allowed)
    }

    private func put<R: SyncedRecord>(_ record: R) throws {
        try store.pool.write { db in try record.save(db) }
    }

    /// A reminder row as a pull leaves it: server fire_at and occurrence_rev.
    @discardableResult
    private func putReminder(
        id: EntityID = EntityID(), item: EntityID? = nil, fireAt: Date, rev: Int, devices: [EntityID]? = nil
    ) throws -> EntityID {
        try put(
            Reminder(
                id: id, seq: 1, itemId: item ?? lot, kind: .relative, leadSeconds: 1800, anchor: .endsAt, devices: devices,
                fireAt: fireAt, occurrenceRev: rev))
        return id
    }

    private func setLastPull(_ date: Date) throws {
        try store.pool.write { db in
            try db.execute(sql: "UPDATE sync_state SET last_server_time = ? WHERE id = 1", arguments: [StoreDate.text(date)])
        }
    }

    private func scheduledRevs() throws -> [EntityID: Int] {
        try store.pool.read { db in
            Dictionary(
                try ReminderScheduleState.filter(Column("scheduled_rev") != nil).fetchAll(db).map {
                    ($0.reminderId, $0.scheduledRev!)
                }, uniquingKeysWith: max)
        }
    }

    private func pendingRows() throws -> [PendingNotification] {
        try store.pool.read { db in try PendingNotification.fetchAll(db) }
    }

    private func scheduleRows() throws -> [ReminderScheduleState] {
        try store.pool.read { db in try ReminderScheduleState.fetchAll(db) }
    }

    private func outboxScheduleOps() throws -> Int {
        try store.pool.read { db in
            try Int.fetchOne(db, sql: "SELECT count(*) FROM outbox WHERE entity = 'reminder_schedule_state'") ?? 0
        }
    }
}

@MainActor
private final class OpenedItems {
    var ids: [EntityID] = []
}

private final class PullCounter: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0

    var value: Int { lock.withLock { count } }
    func increment() { lock.withLock { count += 1 } }
}

/// `UNUserNotificationCenter` as the scheduler sees it: adding an identifier replaces its request.
final class FakeReminderCenter: ReminderNotificationCenter, @unchecked Sendable {
    private let lock = NSLock()
    private var _pending: [String: ReminderRequest] = [:]
    private var _removed: [String] = []
    private var _adds = 0

    var pending: [String: ReminderRequest] {
        get { lock.withLock { _pending } }
        set { lock.withLock { _pending = newValue } }
    }
    var removed: [String] { lock.withLock { _removed } }
    var adds: Int { lock.withLock { _adds } }

    func pendingIdentifiers() async -> [String] { lock.withLock { Array(_pending.keys) } }

    func add(_ request: ReminderRequest) async throws {
        lock.withLock {
            _pending[request.identifier] = request
            _adds += 1
        }
    }

    func remove(_ identifiers: [String]) async {
        lock.withLock {
            for id in identifiers { _pending[id] = nil }
            _removed += identifiers
        }
    }
}
