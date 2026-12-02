import Foundation

/// `refresh_claim` (WP-3.3, `0015_refresh.sql`, `05` Coordination): the due listing checks this
/// device may run now, each with a lease. `force` with `itemIDs` is "Refresh now": the named items
/// whatever their schedule. Another device's unexpired lease always leaves an item out.
public struct RefreshClaimRequest: Encodable, Sendable, Equatable {
    public var deviceID: EntityID
    public var itemIDs: [EntityID]?
    public var force: Bool
    public var ttlSeconds: Int
    public var limit: Int

    public init(deviceID: EntityID, itemIDs: [EntityID]? = nil, force: Bool = false, ttlSeconds: Int = 120, limit: Int = 20) {
        self.deviceID = deviceID
        self.itemIDs = itemIDs
        self.force = force
        self.ttlSeconds = ttlSeconds
        self.limit = limit
    }

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version", deviceID = "device_id", itemIDs = "item_ids", force
        case ttlSeconds = "ttl_seconds", limit
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(SyncProtocol.version, forKey: .protocolVersion)
        try container.encode(deviceID, forKey: .deviceID)
        try container.encodeIfPresent(itemIDs, forKey: .itemIDs)
        if force { try container.encode(true, forKey: .force) }
        try container.encode(ttlSeconds, forKey: .ttlSeconds)
        try container.encode(limit, forKey: .limit)
    }
}

public struct RefreshLease: Decodable, Sendable, Equatable {
    public var itemID: EntityID
    public var url: URL
    public var site: ListingSite?
    public var leaseToken: String
    public var until: Date

    public init(itemID: EntityID, url: URL, site: ListingSite?, leaseToken: String, until: Date) {
        self.itemID = itemID
        self.url = url
        self.site = site
        self.leaseToken = leaseToken
        self.until = until
    }

    enum CodingKeys: String, CodingKey {
        case itemID = "item_id", url, site, leaseToken = "lease_token", until
    }
}

public struct RefreshClaimResponse: Decodable, Sendable, Equatable {
    public var items: [RefreshLease]
    public var serverTime: Date?

    public init(items: [RefreshLease], serverTime: Date? = nil) {
        self.items = items
        self.serverTime = serverTime
    }

    enum CodingKeys: String, CodingKey {
        case items, serverTime = "server_time"
    }
}

/// Sends `refresh_claim`. `RemoteAccount` is the real one; tests pass a fake.
public protocol RefreshClaiming: Sendable {
    func claimRefresh(_ request: RefreshClaimRequest) async throws -> RefreshClaimResponse
}

extension SyncRPC {
    public func claimRefresh(_ request: RefreshClaimRequest) async throws -> RefreshClaimResponse {
        try await invoke("refresh_claim", request)
    }
}

extension RemoteAccount: RefreshClaiming {
    public func claimRefresh(_ request: RefreshClaimRequest) async throws -> RefreshClaimResponse {
        try await rpc.claimRefresh(request)
    }
}
