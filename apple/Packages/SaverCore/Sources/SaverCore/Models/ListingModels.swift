import Foundation
import GRDB

/// `product_details`: one row per product or auction item; `id = item_id`.
public struct ProductDetails: SyncedRecord {
    public static let entity = SyncEntity.productDetails
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var site: ListingSite?
    public var listingId: String?
    public var shop: String?
    public var price: Decimal?
    /// ISO 4217.
    public var currency: String?
    public var condition: String?
    public var variant: String?
    public var category: String?
    /// Ordered asset ids.
    public var gallery: [EntityID]?
    public var seenPrice: Decimal?
    public var seenAt: Date?
    public var polishState: PolishState
    /// Map: `padding_pct`, `shadow`, `use_original`.
    public var polishParams: JSONMap?

    public init(
        id: EntityID, createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, site: ListingSite? = nil, listingId: String? = nil,
        shop: String? = nil, price: Decimal? = nil, currency: String? = nil, condition: String? = nil,
        variant: String? = nil, category: String? = nil, gallery: [EntityID]? = nil, seenPrice: Decimal? = nil,
        seenAt: Date? = nil, polishState: PolishState = .none, polishParams: JSONMap? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.site = site
        self.listingId = listingId
        self.shop = shop
        self.price = price
        self.currency = currency
        self.condition = condition
        self.variant = variant
        self.category = category
        self.gallery = gallery
        self.seenPrice = seenPrice
        self.seenAt = seenAt
        self.polishState = polishState
        self.polishParams = polishParams
    }
}

/// `auction_details`: `id = item_id`. Effective value = `user_overrides[key]`, else `observed_*`.
public struct AuctionDetails: SyncedRecord {
    public static let entity = SyncEntity.auctionDetails
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var kind: AuctionKind?
    public var house: String?
    /// The house's brand color as the platform states it (`#rrggbb` or nil; `0022`, WP-10.11).
    public var houseColor: String?
    public var auctionTitle: String?
    public var lotNumber: String?
    public var parentUrl: String?
    public var pickupLocation: String?
    public var pickupLat: Double?
    public var pickupLng: Double?
    public var buyersPremiumPct: Decimal?
    public var estimateLow: Decimal?
    public var estimateHigh: Decimal?
    public var currency: String?
    public var observedStartsAt: Date?
    public var observedEndsAt: Date?
    /// The page gave no time zone.
    public var observedTzAssumed: Bool?
    public var observedCurrentBid: Decimal?
    public var observedStartingBid: Decimal?
    public var observedBidCount: Int?
    public var observedStatus: AuctionStatus?
    public var observedAt: Date?
    public var observedBy: ObservedBy?
    public var userOverrides: JSONMap?
    public var refreshEnabled: Bool
    public var refreshCapability: RefreshCapability?
    public var refreshState: RefreshState?
    public var lastCheckedAt: Date?
    public var lastRefreshedAt: Date?
    public var lastCheckError: String?
    /// Device id.
    public var lastRefreshedBy: EntityID?
    public var endsAtChangedAt: Date?
    public var nextRefreshAt: Date?
    /// Last adapter output, for debugging.
    public var rawSnapshot: JSONValue?
    /// The pickup line as the house prints it (WP-6.1).
    public var pickupText: String?

    public init(
        id: EntityID, createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, kind: AuctionKind? = nil, house: String? = nil,
        houseColor: String? = nil, auctionTitle: String? = nil, lotNumber: String? = nil, parentUrl: String? = nil,
        pickupLocation: String? = nil, pickupLat: Double? = nil, pickupLng: Double? = nil,
        buyersPremiumPct: Decimal? = nil, estimateLow: Decimal? = nil, estimateHigh: Decimal? = nil,
        currency: String? = nil, observedStartsAt: Date? = nil, observedEndsAt: Date? = nil,
        observedTzAssumed: Bool? = nil, observedCurrentBid: Decimal? = nil, observedStartingBid: Decimal? = nil,
        observedBidCount: Int? = nil, observedStatus: AuctionStatus? = nil, observedAt: Date? = nil,
        observedBy: ObservedBy? = nil, userOverrides: JSONMap? = nil, refreshEnabled: Bool = true,
        refreshCapability: RefreshCapability? = nil, refreshState: RefreshState? = nil,
        lastCheckedAt: Date? = nil, lastRefreshedAt: Date? = nil, lastCheckError: String? = nil,
        lastRefreshedBy: EntityID? = nil, endsAtChangedAt: Date? = nil, nextRefreshAt: Date? = nil,
        rawSnapshot: JSONValue? = nil, pickupText: String? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.kind = kind
        self.house = house
        self.houseColor = houseColor
        self.auctionTitle = auctionTitle
        self.lotNumber = lotNumber
        self.parentUrl = parentUrl
        self.pickupLocation = pickupLocation
        self.pickupLat = pickupLat
        self.pickupLng = pickupLng
        self.buyersPremiumPct = buyersPremiumPct
        self.estimateLow = estimateLow
        self.estimateHigh = estimateHigh
        self.currency = currency
        self.observedStartsAt = observedStartsAt
        self.observedEndsAt = observedEndsAt
        self.observedTzAssumed = observedTzAssumed
        self.observedCurrentBid = observedCurrentBid
        self.observedStartingBid = observedStartingBid
        self.observedBidCount = observedBidCount
        self.observedStatus = observedStatus
        self.observedAt = observedAt
        self.observedBy = observedBy
        self.userOverrides = userOverrides
        self.refreshEnabled = refreshEnabled
        self.refreshCapability = refreshCapability
        self.refreshState = refreshState
        self.lastCheckedAt = lastCheckedAt
        self.lastRefreshedAt = lastRefreshedAt
        self.lastCheckError = lastCheckError
        self.lastRefreshedBy = lastRefreshedBy
        self.endsAtChangedAt = endsAtChangedAt
        self.nextRefreshAt = nextRefreshAt
        self.rawSnapshot = rawSnapshot
        self.pickupText = pickupText
    }
}

/// `price_observations`: append-only, created by `report` operations.
public struct PriceObservation: SyncedRecord {
    public static let entity = SyncEntity.priceObservations
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var itemId: EntityID
    public var observedAt: Date
    public var amount: Decimal
    public var currency: String
    public var kind: PriceObservationKind
    /// Adapter id or `keepa`.
    public var source: String?
    public var deviceId: EntityID?

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, itemId: EntityID, observedAt: Date,
        amount: Decimal, currency: String, kind: PriceObservationKind, source: String? = nil,
        deviceId: EntityID? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.itemId = itemId
        self.observedAt = observedAt
        self.amount = amount
        self.currency = currency
        self.kind = kind
        self.source = source
        self.deviceId = deviceId
    }
}
