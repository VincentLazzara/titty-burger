import Foundation
import GRDB

/// `reminders`. `fire_at`, `occurrence_rev` and `dispatched_rev` are server-computed.
public struct Reminder: SyncedRecord {
    public static let entity = SyncEntity.reminders
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var itemId: EntityID
    public var kind: ReminderKind
    public var leadSeconds: Int?
    public var fireAtRequested: Date?
    public var anchor: ReminderAnchor?
    /// Nil means every Apple device of the user.
    public var devices: [EntityID]?
    public var fireAt: Date?
    public var occurrenceRev: Int?
    public var dispatchedRev: Int?

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, itemId: EntityID, kind: ReminderKind,
        leadSeconds: Int? = nil, fireAtRequested: Date? = nil, anchor: ReminderAnchor? = nil,
        devices: [EntityID]? = nil, fireAt: Date? = nil, occurrenceRev: Int? = nil, dispatchedRev: Int? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.itemId = itemId
        self.kind = kind
        self.leadSeconds = leadSeconds
        self.fireAtRequested = fireAtRequested
        self.anchor = anchor
        self.devices = devices
        self.fireAt = fireAt
        self.occurrenceRev = occurrenceRev
        self.dispatchedRev = dispatchedRev
    }
}

/// `reminder_deliveries`: written by the server, pulled read-only.
public struct ReminderDelivery: SyncedRecord {
    public static let entity = SyncEntity.reminderDeliveries
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var reminderId: EntityID
    public var occurrenceRev: Int
    public var deviceId: EntityID
    public var channel: DeliveryChannel
    public var state: DeliveryState
    public var error: String?

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, reminderId: EntityID, occurrenceRev: Int,
        deviceId: EntityID, channel: DeliveryChannel, state: DeliveryState, error: String? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.reminderId = reminderId
        self.occurrenceRev = occurrenceRev
        self.deviceId = deviceId
        self.channel = channel
        self.state = state
        self.error = error
    }
}

/// `reminder_schedule_state`: push-only; a device writes only its own row. Merge = max per field.
public struct ReminderScheduleState: SyncedRecord {
    public static let entity = SyncEntity.reminderScheduleState
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var reminderId: EntityID
    public var deviceId: EntityID
    public var scheduledRev: Int?
    public var presentedRev: Int?
    public var openedRev: Int?
    public var scheduledAt: Date?
    public var presentedAt: Date?
    public var openedAt: Date?

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, reminderId: EntityID, deviceId: EntityID,
        scheduledRev: Int? = nil, presentedRev: Int? = nil, openedRev: Int? = nil, scheduledAt: Date? = nil,
        presentedAt: Date? = nil, openedAt: Date? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.reminderId = reminderId
        self.deviceId = deviceId
        self.scheduledRev = scheduledRev
        self.presentedRev = presentedRev
        self.openedRev = openedRev
        self.scheduledAt = scheduledAt
        self.presentedAt = presentedAt
        self.openedAt = openedAt
    }
}
