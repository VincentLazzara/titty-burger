import Foundation
import GRDB

/// What a detail view shows for a listing (WP-3.10): the effective value of each field (`05`:
/// the user's override, else the observed value), nil for "Unknown", and the state of the read
/// on this device.
public struct ListingSummary: Equatable, Sendable {
    public enum Fill: Equatable, Sendable {
        /// No read on this device (another device saved the item, or not a listing).
        case none
        case pending
        case reading
        /// Nil when the stored code is not known to this build.
        case failed(ListingReadFailure?)
        case done
    }

    public typealias Money = ListingResult.Money

    public var fill: Fill = .none
    /// The URL this device reads (the fill's URL).
    public var url: URL?
    public var site: ListingSite?
    public var isAuction = false
    public var price: Money?
    public var currentBid: Money?
    public var startingBid: Money?
    public var bidCount: Int?
    public var endsAt: Date?
    public var startsAt: Date?
    public var timeZoneAssumed = false
    public var status: AuctionStatus?
    public var lotNumber: String?
    public var house: String?
    public var auctionTitle: String?
    public var pickupLocation: String?
    public var shop: String?
    public var buyersPremiumPct: Decimal?
    public var estimateLow: Money?
    public var estimateHigh: Money?
    /// When the values were read from the page (`observed_at`, else the fill time).
    public var readAt: Date?
    /// The read worked but the cover image did not download or decode.
    public var coverFailed = false
    /// Fields that show a user override (`user_overrides` keys).
    public var edited: Set<String> = []
    /// A read wrote values (here or on another device).
    public var hasValues = false

    public init() {}
}

extension SyncEngine {
    /// Nil when the item has no listing rows and no fill on this device.
    public func listingSummary(itemID: EntityID) throws -> ListingSummary? {
        try dbRead { db in
            let product = try ProductDetails.fetchOne(db, key: itemID)
            let auction = try AuctionDetails.fetchOne(db, key: itemID)
            let fill = try ListingFill.fetchOne(db, key: itemID)
            if product == nil && auction == nil && (fill == nil || fill?.state == .notListing) { return nil }
            return ListingSummary(product: product, auction: auction, fill: fill)
        }
    }
}

extension ListingSummary {
    init(product: ProductDetails?, auction: AuctionDetails?, fill: ListingFill?) {
        switch fill?.state {
        case .pending?: self.fill = .pending
        case .reading?: self.fill = .reading
        case .failed?: self.fill = .failed(fill?.lastError.flatMap(ListingReadFailure.init(code:)))
        case .done?: self.fill = .done
        default: self.fill = .none
        }
        coverFailed = fill?.state == .done && fill?.lastError == ListingReadFailure.coverFailedCode
        url = fill.flatMap { URL(string: $0.url) }
        site = product?.site
        shop = product?.shop
        if let amount = product?.price { price = Money(amount: amount, currency: product?.currency) }
        hasValues = fill?.state == .done || auction?.observedAt != nil || product?.price != nil
            || product?.listingId != nil || product?.shop != nil
        readAt = auction?.observedAt ?? fill?.filledAt
        guard let auction else { return }
        isAuction = true
        let overrides = auction.userOverrides ?? [:]
        edited = Set(overrides.keys)
        let currency = auction.currency
        func money(_ key: String, _ observed: Decimal?) -> Money? {
            if case let .number(value)? = overrides[key] { return Money(amount: Decimal(value), currency: currency) }
            return observed.map { Money(amount: $0, currency: currency) }
        }
        func text(_ key: String, _ observed: String?) -> String? {
            if case let .string(value)? = overrides[key] { return value }
            return observed
        }
        func time(_ key: String, _ observed: Date?) -> Date? {
            if case let .string(value)? = overrides[key], let date = WireDate.date(value) { return date }
            return observed
        }
        currentBid = money("current_bid", auction.observedCurrentBid)
        startingBid = money("starting_bid", auction.observedStartingBid)
        if case let .number(value)? = overrides["bid_count"] { bidCount = Int(value) } else { bidCount = auction.observedBidCount }
        endsAt = time("ends_at", auction.observedEndsAt)
        startsAt = time("starts_at", auction.observedStartsAt)
        timeZoneAssumed = overrides["ends_at"] == nil && auction.observedTzAssumed == true
        status = text("status", auction.observedStatus?.rawValue).map(AuctionStatus.init(rawValue:))
        lotNumber = text("lot_number", auction.lotNumber)
        house = text("house", auction.house)
        auctionTitle = text("auction_title", auction.auctionTitle)
        pickupLocation = text("pickup_location", auction.pickupLocation)
        buyersPremiumPct = auction.buyersPremiumPct
        estimateLow = auction.estimateLow.map { Money(amount: $0, currency: currency) }
        estimateHigh = auction.estimateHigh.map { Money(amount: $0, currency: currency) }
    }
}
