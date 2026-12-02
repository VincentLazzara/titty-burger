import Foundation
import GRDB

/// `auctions`: one tracked auction catalog (WP-6.1, `02` "Tracker tables").
/// `id = uuid_v5(NS_AUCTION, "<site>:<site_auction_id>")`, so two Macs that track one catalog write one row.
public struct Auction: SyncedRecord {
    public static let entity = SyncEntity.auctions
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var site: ListingSite
    public var url: String
    public var siteAuctionId: String?
    public var house: String?
    public var title: String?
    public var observedStartsAt: Date?
    public var observedEndsAt: Date?
    public var observedTzAssumed: Bool?
    /// The pickup line as the house prints it.
    public var pickupText: String?
    /// Parsed from `pickupText` when it names a date.
    public var pickupAt: Date?
    public var pickupLocation: String?
    public var pickupLat: Double?
    public var pickupLng: Double?
    public var lotCount: Int?
    public var lastPulledAt: Date?
    public var lastPullError: String?
    /// Device id.
    public var lastPulledBy: EntityID?
    /// "Remove from tracker"; the row and its lots stay.
    public var hidden: Bool
    /// Server-maintained.
    public var state: AuctionTrackState
    public var archivedAt: Date?

    public init(
        id: EntityID, createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, site: ListingSite = .hibid, url: String,
        siteAuctionId: String? = nil, house: String? = nil, title: String? = nil, observedStartsAt: Date? = nil,
        observedEndsAt: Date? = nil, observedTzAssumed: Bool? = nil, pickupText: String? = nil,
        pickupAt: Date? = nil, pickupLocation: String? = nil, pickupLat: Double? = nil, pickupLng: Double? = nil,
        lotCount: Int? = nil, lastPulledAt: Date? = nil, lastPullError: String? = nil,
        lastPulledBy: EntityID? = nil, hidden: Bool = false, state: AuctionTrackState = .open,
        archivedAt: Date? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.site = site
        self.url = url
        self.siteAuctionId = siteAuctionId
        self.house = house
        self.title = title
        self.observedStartsAt = observedStartsAt
        self.observedEndsAt = observedEndsAt
        self.observedTzAssumed = observedTzAssumed
        self.pickupText = pickupText
        self.pickupAt = pickupAt
        self.pickupLocation = pickupLocation
        self.pickupLat = pickupLat
        self.pickupLng = pickupLng
        self.lotCount = lotCount
        self.lastPulledAt = lastPulledAt
        self.lastPullError = lastPullError
        self.lastPulledBy = lastPulledBy
        self.hidden = hidden
        self.state = state
        self.archivedAt = archivedAt
    }
}

/// `auction_lots`: one lot of a tracked auction. `id = uuid_v5(NS_AUCTION_LOT, "<auction_id>:<site_lot_id>")`
/// (else the lot number). A lot becomes a library item only when the user saves it (`itemId`).
public struct AuctionLot: SyncedRecord {
    public static let entity = SyncEntity.auctionLots
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var auctionId: EntityID
    public var lotNumber: String
    public var siteLotId: String?
    public var url: String?
    public var title: String?
    public var description: String?
    /// Remote image URLs, the featured one first. Never asset rows.
    public var imageUrls: [String]?
    public var siteCategory: String?
    public var estimateLow: Decimal?
    public var estimateHigh: Decimal?
    public var currency: String?
    public var observedCurrentBid: Decimal?
    public var observedStartingBid: Decimal?
    public var observedBidCount: Int?
    public var observedEndsAt: Date?
    public var observedStatus: AuctionStatus?
    public var observedAt: Date?
    /// Server-maintained: the last observed bid when the auction is archived.
    public var finalBid: Decimal?
    /// Map: AI suggestions (`AttributeKey`).
    public var attributes: JSONMap?
    /// Map: the user's values for attribute keys.
    public var userOverrides: JSONMap?
    /// Map: `seen_at`, `hidden`, `junk`, `starred`.
    public var userFlags: JSONMap?
    public var itemId: EntityID?

    public init(
        id: EntityID, createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, auctionId: EntityID, lotNumber: String,
        siteLotId: String? = nil, url: String? = nil, title: String? = nil, description: String? = nil,
        imageUrls: [String]? = nil, siteCategory: String? = nil, estimateLow: Decimal? = nil,
        estimateHigh: Decimal? = nil, currency: String? = nil, observedCurrentBid: Decimal? = nil,
        observedStartingBid: Decimal? = nil, observedBidCount: Int? = nil, observedEndsAt: Date? = nil,
        observedStatus: AuctionStatus? = nil, observedAt: Date? = nil, finalBid: Decimal? = nil,
        attributes: JSONMap? = nil, userOverrides: JSONMap? = nil, userFlags: JSONMap? = nil, itemId: EntityID? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.auctionId = auctionId
        self.lotNumber = lotNumber
        self.siteLotId = siteLotId
        self.url = url
        self.title = title
        self.description = description
        self.imageUrls = imageUrls
        self.siteCategory = siteCategory
        self.estimateLow = estimateLow
        self.estimateHigh = estimateHigh
        self.currency = currency
        self.observedCurrentBid = observedCurrentBid
        self.observedStartingBid = observedStartingBid
        self.observedBidCount = observedBidCount
        self.observedEndsAt = observedEndsAt
        self.observedStatus = observedStatus
        self.observedAt = observedAt
        self.finalBid = finalBid
        self.attributes = attributes
        self.userOverrides = userOverrides
        self.userFlags = userFlags
        self.itemId = itemId
    }
}

/// `item_attributes`: suggested attributes of a library item; `id = item_id`.
public struct ItemAttributes: SyncedRecord {
    public static let entity = SyncEntity.itemAttributes
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    /// Map: AI suggestions.
    public var attributes: JSONMap?
    /// Map: the user's values; they win.
    public var userOverrides: JSONMap?

    public init(
        id: EntityID, createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, attributes: JSONMap? = nil,
        userOverrides: JSONMap? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.attributes = attributes
        self.userOverrides = userOverrides
    }
}

/// `assistant_calls`: one Claude call, written by the server (`assistant_log`); pulled read-only.
public struct AssistantCall: SyncedRecord {
    public static let entity = SyncEntity.assistantCalls
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var mode: AssistantMode
    public var model: String
    public var inputTokens: Int
    public var outputTokens: Int
    public var costUsd: Decimal
    public var targetKind: String?
    public var targetId: EntityID?
    public var at: Date

    public init(
        id: EntityID, createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, mode: AssistantMode, model: String,
        inputTokens: Int, outputTokens: Int, costUsd: Decimal, targetKind: String? = nil, targetId: EntityID? = nil,
        at: Date
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.mode = mode
        self.model = model
        self.inputTokens = inputTokens
        self.outputTokens = outputTokens
        self.costUsd = costUsd
        self.targetKind = targetKind
        self.targetId = targetId
        self.at = at
    }
}

public struct AuctionTrackState: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let open: Self = "open"
    public static let closed: Self = "closed"
    public static let archived: Self = "archived"
}

public struct AssistantMode: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let tag: Self = "tag"
    public static let research: Self = "research"
    public static let chat: Self = "chat"
}
