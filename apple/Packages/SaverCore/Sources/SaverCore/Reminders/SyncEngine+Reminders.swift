import Foundation
import GRDB

/// A reminder as the user sets it in the reminder sheet (DEC-07): a preset before the end (or the
/// start of a live sale) or an absolute time, and the target devices (nil = every Apple device).
public struct ReminderDraft: Equatable, Sendable {
    public enum When: Equatable, Sendable {
        case before(seconds: Int, anchor: ReminderAnchor)
        case at(Date)
    }

    public var when: When
    public var devices: [EntityID]?

    public init(when: When, devices: [EntityID]?) {
        self.when = when
        self.devices = devices
    }
}

extension SyncEngine {
    // MARK: - Edits

    /// Creates (`id` nil) or updates a reminder; the server computes `fire_at` (`04`). Returns its id.
    @discardableResult
    public func saveReminder(_ draft: ReminderDraft, itemID: EntityID, id: EntityID? = nil) throws -> EntityID {
        var fields: JSONMap
        switch draft.when {
        case let .before(seconds, anchor):
            fields = [
                "kind": .string(ReminderKind.relative.rawValue), "lead_seconds": .number(Double(max(0, seconds))),
                "anchor": .string(anchor.rawValue), "fire_at_requested": .null,
            ]
        case let .at(date):
            fields = [
                "kind": .string(ReminderKind.absolute.rawValue), "fire_at_requested": .string(WireDate.string(date)),
                "lead_seconds": .null, "anchor": .null,
            ]
        }
        fields["devices"] = draft.devices.map { .array($0.map { .string($0.string) }) } ?? .null
        if id == nil { fields["item_id"] = .string(itemID.string) }
        let reminderID = id ?? EntityID()
        try write(.reminders, id: reminderID, fields: fields)
        return reminderID
    }

    public func deleteReminder(_ id: EntityID) throws {
        try delete(.reminders, id: id)
    }

    // MARK: - Scheduling

    /// The rows `ReminderPlanner` reads.
    public func reminderPlanInput() throws -> ReminderPlanInput {
        try dbRead { db in
            let reminders = try Reminder.filter(Column("deleted_at") == nil).fetchAll(db)
            let ids = Set(reminders.map(\.itemId))
            let items = try Item.filter(keys: ids).fetchAll(db)
            let auctions = try AuctionDetails.filter(keys: ids).fetchAll(db)
            let pending = try EntityID.fetchAll(
                db, sql: "SELECT DISTINCT entity_id FROM outbox WHERE entity = ?", arguments: [SyncEntity.reminders.rawValue])
            let settings = try UserSettings.fetchOne(db, key: userID)
            return ReminderPlanInput(
                userID: userID, deviceID: deviceID, reminders: reminders,
                items: Dictionary(items.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first }),
                auctions: Dictionary(auctions.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first }),
                pendingEdits: Set(pending), defaultLeadSeconds: settings?.reminderDefaultLeadSeconds ?? 1800,
                lastPullAt: try SyncDatabase.state(db).lastServerTime)
        }
    }

    /// Identifiers in `pending_notifications`: what this device scheduled last time.
    public func scheduledNotificationIDs() throws -> [String] {
        try dbRead { db in try String.fetchAll(db, sql: "SELECT identifier FROM pending_notifications") }
    }

    /// Stores what is scheduled now and, with `report`, queues `scheduled_rev` for each reportable
    /// reminder whose revision is above the one this device reported. Returns the reports queued.
    @discardableResult
    public func recordScheduled(_ scheduled: [ReminderNotification], report: Bool, at date: Date) throws -> Int {
        let reported = try dbWrite { db -> Int in
            try db.execute(sql: "DELETE FROM pending_notifications")
            for notification in scheduled {
                var row = PendingNotification(
                    identifier: notification.identifier, reminderId: notification.reminderID, rev: notification.rev)
                try row.insert(db)
            }
            guard report else { return 0 }
            var count = 0
            for notification in scheduled where notification.reportable && notification.rev > 0 {
                let state = try scheduleState(notification.reminderID, db: db)
                guard (state?.scheduledRev ?? 0) < notification.rev else { continue }
                var fields: JSONMap = [
                    "scheduled_rev": .number(Double(notification.rev)), "scheduled_at": .string(WireDate.string(date)),
                ]
                if state == nil {
                    fields["reminder_id"] = .string(notification.reminderID.string)
                    fields["device_id"] = .string(deviceID.string)
                }
                try write(.reminderScheduleState, id: state?.id ?? EntityID(), fields: fields, db: db)
                count += 1
            }
            return count
        }
        if reported > 0 { trigger(.localChange) }
        return reported
    }

    /// `presented_rev` (shown in the foreground) or `opened_rev` (tapped) for this device. A revision
    /// at or below the reported one, or 0 (not computed by the server), changes nothing.
    public func recordReminderShown(_ reminderID: EntityID, rev: Int, opened: Bool, at date: Date) throws {
        guard rev > 0 else { return }
        let wrote = try dbWrite { db -> Bool in
            guard try Reminder.fetchOne(db, key: reminderID) != nil else { return false }
            let state = try scheduleState(reminderID, db: db)
            let current = opened ? state?.openedRev : state?.presentedRev
            guard (current ?? 0) < rev else { return false }
            let key = opened ? "opened" : "presented"
            var fields: JSONMap = ["\(key)_rev": .number(Double(rev)), "\(key)_at": .string(WireDate.string(date))]
            if state == nil {
                fields["reminder_id"] = .string(reminderID.string)
                fields["device_id"] = .string(deviceID.string)
            }
            try write(.reminderScheduleState, id: state?.id ?? EntityID(), fields: fields, db: db)
            return true
        }
        if wrote { trigger(.localChange) }
    }

    /// This device's own `reminder_schedule_state` row of a reminder (the only rows it holds).
    func scheduleState(_ reminderID: EntityID, db: Database) throws -> ReminderScheduleState? {
        try ReminderScheduleState.filter(Column("reminder_id") == reminderID && Column("device_id") == deviceID)
            .fetchOne(db)
    }
}
