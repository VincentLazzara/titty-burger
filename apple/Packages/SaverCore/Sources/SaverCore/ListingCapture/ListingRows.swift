import Foundation

/// Rows from a `ListingResult` (`02` product_details and auction_details, `05`). Only values the
/// page gave are written; a missing value stays absent, so the UI shows "Unknown".
enum ListingRows {
    /// `items.type` is fixed at create. Only a registry match tells the kind before the page loads.
    static func itemType(for site: ListingSite?) -> ItemType {
        guard let site else { return .product }
        return [.hibid, .liveauctioneers, .proxibid, .bidsquare, .bidwrangler].contains(site) ? .auction : .product
    }

    /// `refresh_capability` from the capability table in `05`.
    static func refreshCapability(for site: ListingSite) -> RefreshCapability? {
        switch site {
        case .hibid, .liveauctioneers, .proxibid, .bidsquare, .bidwrangler: .unattended
        case .amazon: .visitOnly
        default: nil
        }
    }

    /// `product_details` (every field is last-writer-wins).
    static func product(_ result: ListingResult, gallery: [EntityID]) -> JSONMap {
        var fields: JSONMap = ["site": .string(result.site.rawValue)]
        fields["listing_id"] = text(result.listingId)
        fields["shop"] = text(result.shop)
        if let price = result.price {
            fields["price"] = number(price.amount)
            fields["currency"] = text(price.currency)
        }
        fields["condition"] = text(result.condition)
        fields["variant"] = text(result.variant)
        fields["category"] = text(result.category)
        if !gallery.isEmpty { fields["gallery"] = .array(gallery.map { .string($0.string) }) }
        return fields
    }

    /// Descriptive `auction_details` fields (last-writer-wins).
    static func auctionDescription(_ auction: ListingResult.Auction) -> JSONMap {
        var fields: JSONMap = [:]
        fields["kind"] = text(auction.kind?.rawValue)
        fields["house"] = text(auction.house)
        fields["house_color"] = text(auction.houseColor)
        fields["auction_title"] = text(auction.auctionTitle)
        fields["lot_number"] = text(auction.lotNumber)
        fields["parent_url"] = text(auction.parentUrl)
        fields["pickup_location"] = text(auction.pickupLocation)
        if let premium = auction.buyersPremiumPct { fields["buyers_premium_pct"] = number(premium) }
        if let low = auction.estimateLow { fields["estimate_low"] = number(low.amount) }
        if let high = auction.estimateHigh { fields["estimate_high"] = number(high.amount) }
        let amounts = [auction.currentBid, auction.startingBid, auction.estimateLow, auction.estimateHigh]
        fields["currency"] = text(amounts.lazy.compactMap { $0?.currency }.first)
        return fields
    }

    /// The `auction_details` create of a capture: the descriptive fields and `observed_*`, which a
    /// client may write only in the create (`02` "Client-writable fields").
    static func auctionCreate(_ result: ListingResult, observedAt: Date) -> JSONMap? {
        guard let auction = result.auction else { return nil }
        var fields = auctionDescription(auction)
        fields["observed_starts_at"] = time(auction.startsAt)
        fields["observed_ends_at"] = time(auction.endsAt)
        if auction.startsAt != nil || auction.endsAt != nil { fields["observed_tz_assumed"] = .bool(auction.tzAssumed) }
        if let bid = auction.currentBid { fields["observed_current_bid"] = number(bid.amount) }
        if let bid = auction.startingBid { fields["observed_starting_bid"] = number(bid.amount) }
        if let count = auction.bidCount { fields["observed_bid_count"] = .number(Double(count)) }
        fields["observed_status"] = .string((auction.status ?? .unknown).rawValue)
        fields["observed_at"] = .string(WireDate.string(observedAt))
        fields["observed_by"] = .string(ObservedBy.capture.rawValue)
        if let capability = refreshCapability(for: result.site) {
            fields["refresh_capability"] = .string(capability.rawValue)
        }
        return fields
    }

    /// `primary` with its empty values taken from `secondary` (same listing, two reads).
    static func merge(_ primary: ListingResult, over secondary: ListingResult) -> ListingResult {
        var result = primary
        result.listingId = result.listingId ?? secondary.listingId
        result.title = result.title ?? secondary.title
        if result.images.isEmpty { result.images = secondary.images }
        result.price = result.price ?? secondary.price
        result.shop = result.shop ?? secondary.shop
        result.condition = result.condition ?? secondary.condition
        result.variant = result.variant ?? secondary.variant
        result.category = result.category ?? secondary.category
        guard let other = secondary.auction else { return result }
        guard var auction = result.auction else {
            result.auction = other
            return result
        }
        auction.kind = auction.kind ?? other.kind
        auction.house = auction.house ?? other.house
        auction.houseColor = auction.houseColor ?? other.houseColor
        auction.auctionTitle = auction.auctionTitle ?? other.auctionTitle
        auction.lotNumber = auction.lotNumber ?? other.lotNumber
        if auction.startsAt == nil && auction.endsAt == nil {
            auction.startsAt = other.startsAt
            auction.endsAt = other.endsAt
            auction.tzAssumed = other.tzAssumed
        }
        auction.currentBid = auction.currentBid ?? other.currentBid
        auction.startingBid = auction.startingBid ?? other.startingBid
        auction.bidCount = auction.bidCount ?? other.bidCount
        auction.estimateLow = auction.estimateLow ?? other.estimateLow
        auction.estimateHigh = auction.estimateHigh ?? other.estimateHigh
        auction.buyersPremiumPct = auction.buyersPremiumPct ?? other.buyersPremiumPct
        auction.pickupLocation = auction.pickupLocation ?? other.pickupLocation
        auction.status = auction.status ?? other.status
        auction.parentUrl = auction.parentUrl ?? other.parentUrl
        result.auction = auction
        return result
    }

    /// True when the page gave at least one value the user tracks.
    static func isUsable(_ result: ListingResult) -> Bool {
        let auction = result.auction
        let values: [Any?] = [
            result.title, result.price, auction?.currentBid, auction?.startingBid, auction?.endsAt, auction?.startsAt,
            auction?.lotNumber,
        ]
        return values.contains { $0 != nil }
    }

    private static func text(_ value: String?) -> JSONValue? {
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
        return .string(value)
    }

    private static func number(_ value: Decimal) -> JSONValue {
        .number(NSDecimalNumber(decimal: value).doubleValue)
    }

    /// The adapter's ISO 8601 text (`Z` or an offset) in the wire form.
    private static func time(_ value: String?) -> JSONValue? {
        guard let value, let date = WireDate.date(value) else { return nil }
        return .string(WireDate.string(date))
    }
}
