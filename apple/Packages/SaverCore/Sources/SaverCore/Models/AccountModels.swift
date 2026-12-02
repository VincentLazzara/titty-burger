import Foundation
import GRDB

/// `devices`: written only by `register_device`.
public struct Device: SyncedRecord {
    public static let entity = SyncEntity.devices
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var platform: DevicePlatform
    public var name: String?
    public var apnsToken: String?
    public var apnsEnv: APNsEnvironment?
    /// Bundle id.
    public var apnsTopic: String?
    public var notifications: NotificationPermission
    public var protocolVersion: Int?
    public var appVersion: String?
    /// Silent field: updated without a seq bump.
    public var lastSeenAt: Date?
    /// Silent field: updated without a seq bump.
    public var lastPullSeq: Int64?

    public init(
        id: EntityID, createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, platform: DevicePlatform, name: String? = nil,
        apnsToken: String? = nil, apnsEnv: APNsEnvironment? = nil, apnsTopic: String? = nil,
        notifications: NotificationPermission = .unknown, protocolVersion: Int? = nil, appVersion: String? = nil,
        lastSeenAt: Date? = nil, lastPullSeq: Int64? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.platform = platform
        self.name = name
        self.apnsToken = apnsToken
        self.apnsEnv = apnsEnv
        self.apnsTopic = apnsTopic
        self.notifications = notifications
        self.protocolVersion = protocolVersion
        self.appVersion = appVersion
        self.lastSeenAt = lastSeenAt
        self.lastPullSeq = lastPullSeq
    }
}

/// `user_settings`: one row, `id = user_id`.
public struct UserSettings: SyncedRecord {
    public static let entity = SyncEntity.userSettings
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var homeLabel: String?
    public var homeLat: Double?
    public var homeLng: Double?
    public var defaultCollectionId: EntityID?
    /// Map: host → enabled.
    public var hoverSaveSites: [String: Bool]?
    public var minImagePx: Int?
    public var reminderDefaultLeadSeconds: Int?
    /// Nil means every device.
    public var reminderDefaultDevices: [EntityID]?
    public var refreshEnabled: Bool?
    /// No effect in v1.
    public var serverRefresh: Bool?

    public init(
        id: EntityID, createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, homeLabel: String? = nil, homeLat: Double? = nil,
        homeLng: Double? = nil, defaultCollectionId: EntityID? = nil, hoverSaveSites: [String: Bool]? = nil,
        minImagePx: Int? = 200, reminderDefaultLeadSeconds: Int? = 1800, reminderDefaultDevices: [EntityID]? = nil,
        refreshEnabled: Bool? = true, serverRefresh: Bool? = false
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.homeLabel = homeLabel
        self.homeLat = homeLat
        self.homeLng = homeLng
        self.defaultCollectionId = defaultCollectionId
        self.hoverSaveSites = hoverSaveSites
        self.minImagePx = minImagePx
        self.reminderDefaultLeadSeconds = reminderDefaultLeadSeconds
        self.reminderDefaultDevices = reminderDefaultDevices
        self.refreshEnabled = refreshEnabled
        self.serverRefresh = serverRefresh
    }
}
