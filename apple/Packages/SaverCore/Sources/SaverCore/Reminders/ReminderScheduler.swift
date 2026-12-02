import Foundation

/// One local notification request: what `UNUserNotificationCenter` gets.
public struct ReminderRequest: Equatable, Sendable {
    public var identifier: String
    public var title: String
    public var body: String
    public var fireAt: Date
    public var userID: EntityID
    public var reminderID: EntityID
    public var itemID: EntityID
    public var rev: Int

    /// The same keys as the APNs alert payload (`04`), so a tap reads both the same way.
    public var userInfo: [String: String] {
        [
            ReminderPayload.userID: userID.string, ReminderPayload.reminderID: reminderID.string,
            ReminderPayload.itemID: itemID.string, ReminderPayload.occurrenceRev: String(rev),
        ]
    }
}

/// The keys of a reminder notification's `userInfo`, local or from `send-apns`.
public enum ReminderPayload {
    public static let userID = "user_id"
    public static let reminderID = "reminder_id"
    public static let itemID = "item_id"
    public static let occurrenceRev = "occurrence_rev"

    /// The user, reminder and revision of a notification's `userInfo`; nil for other notifications.
    /// `send-apns` sends the revision as a number, local requests as text.
    public static func parse(_ info: [AnyHashable: Any]) -> (userID: EntityID, reminderID: EntityID, rev: Int)? {
        guard let user = (info[userID] as? String).flatMap(EntityID.init),
            let reminder = (info[reminderID] as? String).flatMap(EntityID.init)
        else { return nil }
        let rev = (info[occurrenceRev] as? NSNumber)?.intValue ?? (info[occurrenceRev] as? String).flatMap { Int($0) } ?? 0
        return (user, reminder, rev)
    }
}

/// The notification center, behind a protocol: the apps pass `SystemReminderCenter`, tests a fake.
public protocol ReminderNotificationCenter: Sendable {
    func pendingIdentifiers() async -> [String]
    /// Adds a request; a pending request with the same identifier is replaced.
    func add(_ request: ReminderRequest) async throws
    func remove(_ identifiers: [String]) async
}

/// Words for a notification, from the app's string table.
public typealias ReminderTextFormatter = @Sendable (ReminderContent) -> (title: String, body: String)

/// Keeps this device's local notifications in line with the synced reminders (`04` device side):
/// after every pull, at launch and after a wake push. It adds a request per planned reminder
/// (same identifier, so the pending one is replaced), removes requests of reminders that were
/// deleted, passed, no longer target this device or fell past the cap, and queues a
/// `reminder_schedule_state` report for each new revision it scheduled.
public actor ReminderScheduler {
    public struct Outcome: Equatable, Sendable {
        public var scheduled = 0
        public var removed = 0
        public var reported = 0
    }

    private let center: any ReminderNotificationCenter
    private let text: ReminderTextFormatter
    private let clock: @Sendable () -> Date

    public init(
        center: any ReminderNotificationCenter, text: @escaping ReminderTextFormatter,
        clock: @escaping @Sendable () -> Date = { Date() }
    ) {
        self.center = center
        self.text = text
        self.clock = clock
    }

    /// `permission` is this device's notification setting. Only `allowed` reports `scheduled_rev`:
    /// a request on a device without permission shows nothing, so the server must not count on it.
    @discardableResult
    public func reschedule(_ engine: SyncEngine, permission: NotificationPermission) async throws -> Outcome {
        let now = clock()
        let plan = ReminderPlanner.plan(try await engine.reminderPlanInput(), now: now)
        let prefix = ReminderIdentifier.prefix(userID: engine.userID)
        let pending = await center.pendingIdentifiers().filter { $0.hasPrefix(prefix) }
        let stored = try await engine.scheduledNotificationIDs()
        let wanted = Set(plan.map(\.identifier))
        let stale = Set(pending + stored).subtracting(wanted)
        if !stale.isEmpty { await center.remove(stale.sorted()) }
        var scheduled: [ReminderNotification] = []
        for notification in plan {
            do {
                try await center.add(request(notification))
                scheduled.append(notification)
            } catch {
                SaverLog.failure(.reminders, "notification_add_failed", error)
            }
        }
        let reported = try await engine.recordScheduled(scheduled, report: permission == .allowed, at: now)
        SaverLog.log(
            .info, .reminders, "rescheduled",
            ["scheduled": .int(scheduled.count), "removed": .int(stale.count), "reported": .int(reported)])
        return Outcome(scheduled: scheduled.count, removed: stale.count, reported: reported)
    }

    /// Account switch and sign-out: every pending request of `userID` goes.
    public func removeAll(userID: EntityID) async {
        let prefix = ReminderIdentifier.prefix(userID: userID)
        let ids = await center.pendingIdentifiers().filter { $0.hasPrefix(prefix) }
        if !ids.isEmpty { await center.remove(ids) }
        SaverLog.log(.info, .reminders, "account_notifications_removed", ["count": .int(ids.count)])
    }

    func request(_ notification: ReminderNotification) -> ReminderRequest {
        let words = text(notification.content)
        return ReminderRequest(
            identifier: notification.identifier, title: words.title, body: words.body, fireAt: notification.fireAt,
            userID: notification.userID, reminderID: notification.reminderID, itemID: notification.itemID,
            rev: notification.rev)
    }
}
