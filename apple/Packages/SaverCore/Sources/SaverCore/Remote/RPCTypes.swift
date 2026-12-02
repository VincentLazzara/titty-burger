import Foundation

// Wire types of the `02` client RPCs. Keys are written explicitly (no key strategy), because
// field names, map keys and version keys must reach the server unchanged.

// MARK: - sync_push

public struct PushRequest: Encodable, Sendable {
    public var deviceID: EntityID
    public var cursor: Int64?
    /// Always sent: the server derives `clock_skew_seconds` from it (`02` §3).
    public var clientNow: Date
    public var changes: [PushChange]

    public init(deviceID: EntityID, cursor: Int64?, clientNow: Date = Date(), changes: [PushChange]) {
        self.deviceID = deviceID
        self.cursor = cursor
        self.clientNow = clientNow
        self.changes = changes
    }

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version", deviceID = "device_id", cursor, clientNow = "client_now", changes
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(SyncProtocol.version, forKey: .protocolVersion)
        try container.encode(deviceID, forKey: .deviceID)
        try container.encodeIfPresent(cursor, forKey: .cursor)
        try container.encode(WireDate.string(clientNow), forKey: .clientNow)
        try container.encode(changes, forKey: .changes)
    }
}

/// One change of a push batch (`02` operations table).
public struct PushChange: Encodable, Sendable, Equatable {
    public var clientChangeID: EntityID
    public var entity: SyncEntity
    public var id: EntityID
    public var op: OutboxOp
    /// `upsert`: the changed fields. `report`, `rerun`: the op's top-level keys (`observation`;
    /// `item_id`, `kind`, `params`).
    public var fields: JSONMap
    public var versions: [String: String]

    public init(
        clientChangeID: EntityID, entity: SyncEntity, id: EntityID, op: OutboxOp, fields: JSONMap = [:],
        versions: [String: String] = [:]
    ) {
        self.clientChangeID = clientChangeID
        self.entity = entity
        self.id = id
        self.op = op
        self.fields = fields
        self.versions = versions
    }

    public init(_ entry: OutboxEntry) {
        self.init(
            clientChangeID: entry.clientChangeId, entity: entry.entity, id: entry.entityId, op: entry.op,
            fields: entry.fields, versions: entry.versions)
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: WireKey.self)
        try container.encode(clientChangeID, forKey: "client_change_id")
        try container.encode(entity, forKey: "entity")
        try container.encode(id, forKey: "id")
        try container.encode(op, forKey: "op")
        switch op {
        case .delete, .restore:
            try container.encode(versions, forKey: "versions")
        case .purge:
            break
        case .report, .rerun:
            for (key, value) in fields { try container.encode(value, forKey: WireKey(key)) }
            if !versions.isEmpty { try container.encode(versions, forKey: "versions") }
        default:
            try container.encode(fields, forKey: "fields")
            try container.encode(versions, forKey: "versions")
        }
    }
}

public struct PushResponse: Decodable, Sendable {
    public var acks: [Ack]
    public var serverTime: Date
    public var fullResyncRequired: Bool
    public var clockSkewSeconds: Int?

    enum CodingKeys: String, CodingKey {
        case acks, serverTime = "server_time", fullResyncRequired = "full_resync_required"
        case clockSkewSeconds = "clock_skew_seconds"
    }
}

/// `02` acknowledgements. `field` names the field of `forbidden_*`; `detail` explains `invalid`.
public struct Ack: Decodable, Sendable, Equatable {
    public var clientChangeID: EntityID
    public var status: AckStatus
    public var seq: Int64?
    public var field: String?
    public var detail: String?
    public var deletedAt: Date?
    public var purgedAt: Date?

    enum CodingKeys: String, CodingKey {
        case clientChangeID = "client_change_id", status, seq, field, detail
        case deletedAt = "deleted_at", purgedAt = "purged_at"
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        clientChangeID = try container.decode(EntityID.self, forKey: .clientChangeID)
        status = try container.decode(AckStatus.self, forKey: .status)
        seq = try container.decodeIfPresent(Int64.self, forKey: .seq)
        field = try container.decodeIfPresent(String.self, forKey: .field)
        detail = try container.decodeIfPresent(String.self, forKey: .detail)
        deletedAt = try WireDate.decodeIfPresent(container, .deletedAt)
        purgedAt = try WireDate.decodeIfPresent(container, .purgedAt)
    }
}

public struct AckStatus: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let applied: Self = "applied"
    public static let alreadyApplied: Self = "already_applied"
    public static let targetDeleted: Self = "target_deleted"
    public static let purged: Self = "purged"
    public static let forbiddenReference: Self = "forbidden_reference"
    public static let forbiddenField: Self = "forbidden_field"
    public static let invalid: Self = "invalid"
}

// MARK: - sync_pull

public struct PullRequest: Encodable, Sendable {
    public var since: Int64
    /// Log entries per page; the server defaults to 500 and caps at 1000.
    public var limit: Int?
    /// When set, the server records this device's `last_pull_seq` and `last_seen_at`.
    public var deviceID: EntityID?

    public init(since: Int64, limit: Int? = nil, deviceID: EntityID? = nil) {
        self.since = since
        self.limit = limit
        self.deviceID = deviceID
    }

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version", since, limit, deviceID = "device_id"
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(SyncProtocol.version, forKey: .protocolVersion)
        try container.encode(since, forKey: .since)
        try container.encodeIfPresent(limit, forKey: .limit)
        try container.encodeIfPresent(deviceID, forKey: .deviceID)
    }
}

public struct PullResponse: Decodable, Sendable {
    public var changes: [PulledChange]
    public var cursor: Int64
    public var hasMore: Bool
    public var fullResyncRequired: Bool
    public var serverTime: Date

    enum CodingKeys: String, CodingKey {
        case changes, cursor, hasMore = "has_more", fullResyncRequired = "full_resync_required"
        case serverTime = "server_time"
    }
}

public struct ChangeOp: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let upsert: Self = "upsert"
    public static let purge: Self = "purge"
}

/// A pulled change. `row` is the row's current state with snake_case keys (nil for `purge`);
/// decode it into the entity's model with `.convertFromSnakeCase`.
public struct PulledChange: Decodable, Sendable, Equatable {
    public var seq: Int64
    public var entity: SyncEntity
    public var id: EntityID
    public var op: ChangeOp
    public var row: JSONMap?
}

// MARK: - sync_snapshot

public struct SnapshotCursor: Codable, Sendable, Equatable {
    public var entity: SyncEntity
    /// Nil starts the entity.
    public var id: EntityID?

    public init(entity: SyncEntity, id: EntityID?) {
        self.entity = entity
        self.id = id
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(entity, forKey: .entity)
        try container.encode(id, forKey: .id)
    }
}

public struct SnapshotRequest: Encodable, Sendable {
    /// Nil on the first call; later calls send back the first response's value.
    public var snapshotSeq: Int64?
    public var cursor: SnapshotCursor?
    public var limit: Int?
    public var deviceID: EntityID?

    public init(snapshotSeq: Int64? = nil, cursor: SnapshotCursor? = nil, limit: Int? = nil, deviceID: EntityID? = nil) {
        self.snapshotSeq = snapshotSeq
        self.cursor = cursor
        self.limit = limit
        self.deviceID = deviceID
    }

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version", snapshotSeq = "snapshot_seq", cursor, limit
        case deviceID = "device_id"
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(SyncProtocol.version, forKey: .protocolVersion)
        try container.encodeIfPresent(snapshotSeq, forKey: .snapshotSeq)
        try container.encodeIfPresent(cursor, forKey: .cursor)
        try container.encodeIfPresent(limit, forKey: .limit)
        try container.encodeIfPresent(deviceID, forKey: .deviceID)
    }
}

public struct SnapshotResponse: Decodable, Sendable {
    public var snapshotSeq: Int64
    public var rows: [SnapshotRow]
    public var completedEntities: [SyncEntity]
    public var cursor: SnapshotCursor?
    public var hasMore: Bool
    public var fullResyncRequired: Bool
    public var serverTime: Date

    enum CodingKeys: String, CodingKey {
        case snapshotSeq = "snapshot_seq", rows, completedEntities = "completed_entities", cursor
        case hasMore = "has_more", fullResyncRequired = "full_resync_required", serverTime = "server_time"
    }
}

public struct SnapshotRow: Decodable, Sendable, Equatable {
    public var entity: SyncEntity
    public var id: EntityID
    public var row: JSONMap
}

// MARK: - register_device

/// `register_device`: a field left nil is not sent and stays unchanged on the server; a field set
/// to `.some(nil)` is sent as null and clears the value.
public struct RegisterDeviceRequest: Encodable, Sendable {
    public var deviceID: EntityID
    public var platform: DevicePlatform??
    public var name: String??
    public var apnsToken: String??
    public var apnsEnv: APNsEnvironment??
    public var apnsTopic: String??
    public var notifications: NotificationPermission??
    public var appVersion: String??

    public init(
        deviceID: EntityID, platform: DevicePlatform?? = nil, name: String?? = nil, apnsToken: String?? = nil,
        apnsEnv: APNsEnvironment?? = nil, apnsTopic: String?? = nil, notifications: NotificationPermission?? = nil,
        appVersion: String?? = nil
    ) {
        self.deviceID = deviceID
        self.platform = platform
        self.name = name
        self.apnsToken = apnsToken
        self.apnsEnv = apnsEnv
        self.apnsTopic = apnsTopic
        self.notifications = notifications
        self.appVersion = appVersion
    }

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version", deviceID = "device_id", platform, name
        case apnsToken = "apns_token", apnsEnv = "apns_env", apnsTopic = "apns_topic", notifications
        case appVersion = "app_version"
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(SyncProtocol.version, forKey: .protocolVersion)
        try container.encode(deviceID, forKey: .deviceID)
        if let platform { try container.encode(platform, forKey: .platform) }
        if let name { try container.encode(name, forKey: .name) }
        if let apnsToken { try container.encode(apnsToken, forKey: .apnsToken) }
        if let apnsEnv { try container.encode(apnsEnv, forKey: .apnsEnv) }
        if let apnsTopic { try container.encode(apnsTopic, forKey: .apnsTopic) }
        if let notifications { try container.encode(notifications, forKey: .notifications) }
        if let appVersion { try container.encode(appVersion, forKey: .appVersion) }
    }
}

public struct RegisterDeviceResponse: Decodable, Sendable {
    public var status: AckStatus
    public var seq: Int64?
    public var field: String?
    /// The device row (snake_case keys); nil when the call was rejected.
    public var device: JSONMap?
    public var serverTime: Date

    enum CodingKeys: String, CodingKey {
        case status, seq, field, device, serverTime = "server_time"
    }
}

// MARK: - Wire helpers

struct WireKey: CodingKey, ExpressibleByStringLiteral {
    let stringValue: String
    var intValue: Int? { nil }

    init(_ string: String) { stringValue = string }
    init(stringLiteral value: String) { stringValue = value }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { nil }
}

/// ISO 8601 UTC times on the wire (`02` conventions): `server_time` has milliseconds; row
/// timestamps from `to_jsonb` have microseconds and an offset.
enum WireDate {
    nonisolated(unsafe) private static let fractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()
    nonisolated(unsafe) private static let whole: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    static func string(_ date: Date) -> String { fractional.string(from: date) }

    static func date(_ text: String) -> Date? {
        if let date = fractional.date(from: text) ?? whole.date(from: text) { return date }
        // Postgres can send more than 3 fractional digits; keep milliseconds.
        guard let dot = text.firstIndex(of: "."),
            let end = text[dot...].firstIndex(where: { !$0.isNumber && $0 != "." })
        else { return nil }
        let digits = text[text.index(after: dot)..<end].prefix(3)
        return fractional.date(from: text[..<dot] + "." + digits + text[end...])
    }

    static func decodeIfPresent<K: CodingKey>(_ container: KeyedDecodingContainer<K>, _ key: K) throws -> Date? {
        guard let text = try container.decodeIfPresent(String.self, forKey: key) else { return nil }
        guard let date = date(text) else {
            throw DecodingError.dataCorruptedError(forKey: key, in: container, debugDescription: "Not ISO 8601: \(text)")
        }
        return date
    }

    static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            let text = try container.decode(String.self)
            guard let date = date(text) else {
                throw DecodingError.dataCorruptedError(in: container, debugDescription: "Not ISO 8601: \(text)")
            }
            return date
        }
        return decoder
    }
}
