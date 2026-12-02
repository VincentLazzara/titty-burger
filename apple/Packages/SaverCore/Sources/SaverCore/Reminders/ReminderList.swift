import Foundation
import GRDB
import Observation

/// The reminders of one item for the reminder section and sheet (Mac and iPhone): each reminder
/// with its time and the delivery state on each target device (`04`: a miss is never silent).
public struct ReminderList: Equatable, Sendable {
    public struct Row: Identifiable, Equatable, Sendable {
        public var reminder: Reminder
        /// The server's time; the local computation while an edit is not acknowledged or the
        /// server has not computed it.
        public var fireAt: Date?
        /// The time has passed (or passed before this occurrence existed): "Reminder passed".
        public var passed: Bool
        public var deliveries: [DeviceState]

        public var id: EntityID { reminder.id }
    }

    public struct DeviceState: Identifiable, Equatable, Sendable {
        public enum State: Equatable, Sendable {
            /// Before the time: nothing known yet for that device.
            case waiting
            /// This device has a pending local notification.
            case scheduledHere
            /// The device scheduled the current revision; no push was needed.
            case local
            case sending
            /// APNs accepted the push. Accepted is not seen.
            case sent
            /// Failed, expired, or no token and nothing scheduled: "Did not reach <device>".
            case missed
            /// "Notifications are off on <device>".
            case notificationsOff
        }

        public var device: Device
        public var isThisDevice: Bool
        public var state: State
        public var error: String?

        public var id: EntityID { device.id }
    }

    public var itemID: EntityID
    public var thisDevice: EntityID
    public var auction: AuctionValues?
    /// `auction_details.ends_at_changed_at`: the item shows "End time changed".
    public var endsAtChangedAt: Date?
    public var rows: [Row]
    /// The user's Apple devices, for the device picker.
    public var devices: [Device]
    public var defaultLeadSeconds: Int
    public var defaultDevices: [EntityID]?

    public init(
        itemID: EntityID, thisDevice: EntityID, auction: AuctionValues? = nil, endsAtChangedAt: Date? = nil,
        rows: [Row] = [], devices: [Device] = [], defaultLeadSeconds: Int = 1800, defaultDevices: [EntityID]? = nil
    ) {
        self.itemID = itemID
        self.thisDevice = thisDevice
        self.auction = auction
        self.endsAtChangedAt = endsAtChangedAt
        self.rows = rows
        self.devices = devices
        self.defaultLeadSeconds = defaultLeadSeconds
        self.defaultDevices = defaultDevices
    }

    /// The anchor a new relative reminder of this item uses: the start of a live sale, else the end.
    public var anchor: ReminderAnchor { auction?.kind == .live ? .startsAt : .endsAt }

    /// The time a preset gives, or nil when the anchor time is not known.
    public func fireAt(beforeSeconds seconds: Int) -> Date? {
        let time = anchor == .startsAt ? auction?.startsAt : auction?.endsAt
        return time?.addingTimeInterval(-Double(seconds))
    }

    static func state(
        for device: Device, reminder: Reminder, deliveries: [ReminderDelivery], scheduledHere: Bool, thisDevice: EntityID
    ) -> DeviceState {
        let mine = deliveries.filter {
            $0.reminderId == reminder.id && $0.deviceId == device.id && $0.occurrenceRev == reminder.occurrenceRev
                && $0.channel != .apnsWake
        }
        var state: DeviceState.State = .waiting
        var error: String?
        if let delivery = mine.first {
            error = delivery.error
            switch (delivery.channel, delivery.state) {
            case (.localExpected, _): state = .local
            case (_, .queued): state = .sending
            case (_, .accepted): state = .sent
            case (_, .skippedDenied): state = .notificationsOff
            default: state = .missed
            }
        } else if device.notifications == .denied {
            state = .notificationsOff
        } else if scheduledHere {
            state = .scheduledHere
        }
        return DeviceState(device: device, isThisDevice: device.id == thisDevice, state: state, error: error)
    }
}

extension SyncEngine {
    /// The reminder list of `itemID` at `now`.
    public func reminderList(itemID: EntityID, now: Date = Date()) throws -> ReminderList {
        try dbRead { db in
            let reminders = try Reminder.filter(Column("item_id") == itemID && Column("deleted_at") == nil)
                .order(Column("created_at"), Column("id")).fetchAll(db)
            let auction = try AuctionDetails.fetchOne(db, key: itemID)
            let settings = try UserSettings.fetchOne(db, key: userID)
            // This device first, then by name.
            let devices = try Device.filter(Column("deleted_at") == nil).fetchAll(db)
                .filter { [.mac, .ios, .ipad].contains($0.platform) }
                .sorted { a, b in
                    if (a.id == deviceID) != (b.id == deviceID) { return a.id == deviceID }
                    let order = (a.name ?? "").localizedStandardCompare(b.name ?? "")
                    return order == .orderedSame ? a.id < b.id : order == .orderedAscending
                }
            let deliveries = try ReminderDelivery.filter(reminders.map(\.id).contains(Column("reminder_id"))).fetchAll(db)
            let scheduled = Set(try String.fetchAll(db, sql: "SELECT identifier FROM pending_notifications"))
            let pending = Set(
                try EntityID.fetchAll(
                    db, sql: "SELECT DISTINCT entity_id FROM outbox WHERE entity = ?",
                    arguments: [SyncEntity.reminders.rawValue]))
            let lead = settings?.reminderDefaultLeadSeconds ?? 1800
            let rows = reminders.map { reminder -> ReminderList.Row in
                let local = reminder.occurrenceRev == nil || pending.contains(reminder.id)
                let fireAt = local ? ReminderPlanner.fireAt(reminder, auction: auction, defaultLead: lead) : reminder.fireAt
                let targets = devices.filter { reminder.devices?.contains($0.id) ?? true }
                let here = scheduled.contains(ReminderIdentifier.make(userID: userID, reminderID: reminder.id))
                return ReminderList.Row(
                    reminder: reminder, fireAt: fireAt, passed: fireAt.map { $0 <= now } ?? false,
                    deliveries: targets.map {
                        ReminderList.state(
                            for: $0, reminder: reminder, deliveries: deliveries, scheduledHere: here && $0.id == deviceID,
                            thisDevice: deviceID)
                    })
            }
            return ReminderList(
                itemID: itemID, thisDevice: deviceID, auction: auction.map(ReminderPlanner.effective),
                endsAtChangedAt: auction?.endsAtChangedAt, rows: rows, devices: devices, defaultLeadSeconds: lead,
                defaultDevices: settings?.reminderDefaultDevices)
        }
    }
}

/// The reminder list of one item, read again after each change of its rows.
@MainActor
@Observable
public final class ReminderListModel {
    public let itemID: EntityID
    public let engine: SyncEngine
    public private(set) var list: ReminderList?
    /// The last write that failed; the view shows it until the next write.
    public private(set) var writeError: String?
    @ObservationIgnored private var cancellable: AnyDatabaseCancellable?

    public init(itemID: EntityID, engine: SyncEngine) {
        self.itemID = itemID
        self.engine = engine
    }

    public func start() {
        guard cancellable == nil else { return }
        let tables = [
            "reminders", "reminder_deliveries", "devices", "auction_details", "user_settings", "pending_notifications",
            "outbox",
        ]
        cancellable = DatabaseRegionObservation(tracking: tables.map { Table($0) }).start(
            in: engine.store.pool, onError: { error in SaverLog.failure(.store, "reminder_observation_failed", error) },
            onChange: { [weak self] _ in Task { @MainActor in await self?.reload() } })
        Task { await reload() }
    }

    public func stop() {
        cancellable?.cancel()
        cancellable = nil
    }

    public func reload() async {
        do {
            list = try await engine.reminderList(itemID: itemID)
        } catch {
            SaverLog.failure(.store, "reminder_read_failed", error)
        }
    }

    public func save(_ draft: ReminderDraft, id: EntityID? = nil) async {
        await perform { [itemID] engine in try await engine.saveReminder(draft, itemID: itemID, id: id) }
    }

    public func delete(_ id: EntityID) async {
        await perform { engine in try await engine.deleteReminder(id) }
    }

    private func perform(_ body: @escaping @Sendable (SyncEngine) async throws -> Void) async {
        writeError = nil
        do {
            try await body(engine)
        } catch {
            SaverLog.failure(.store, "reminder_write_failed", error)
            writeError = String(describing: error)
        }
        await reload()
    }
}
