import Foundation
import GRDB

/// What a catalog card shows for a product or auction item (WP-3.6, DEC-09): the image to show,
/// title (from the item), price, and on hover or tap the seller, the date saved and the gallery.
/// Both apps build it from the same rows, so the Mac and the iPhone agree.
public struct CardListing: Equatable, Sendable {
    public typealias Money = ListingResult.Money

    /// The item has `auction_details` or is an auction.
    public var isAuction: Bool
    /// The product price, or for an auction the effective current bid, else the starting bid.
    public var price: Money?
    /// The shop, else the auction house (effective values).
    public var seller: String?
    /// Nil for a product.
    public var auction: AuctionValues?
    /// The polished asset that replaces the original thumbnail; nil shows the original.
    public var polished: Asset?
    /// Original images, in gallery order (`product_details.gallery`, else the item's originals).
    public var gallery: [EntityID]
    public var polishState: PolishState
    /// `polish_params.use_original` is true.
    public var useOriginal: Bool

    public init(
        isAuction: Bool, price: Money? = nil, seller: String? = nil, auction: AuctionValues? = nil,
        polished: Asset? = nil, gallery: [EntityID] = [], polishState: PolishState = .none, useOriginal: Bool = false
    ) {
        self.isAuction = isAuction
        self.price = price
        self.seller = seller
        self.auction = auction
        self.polished = polished
        self.gallery = gallery
        self.polishState = polishState
        self.useOriginal = useOriginal
    }

    /// Nil when the item is not a product or auction and has no listing rows.
    public init?(item: Item, product: ProductDetails?, auction: AuctionDetails?, assets: [Asset]) {
        guard product != nil || auction != nil || [.product, .auction].contains(item.type) else { return nil }
        let summary = ListingSummary(product: product, auction: auction, fill: nil)
        self.init(
            isAuction: auction != nil || item.type == .auction,
            price: summary.isAuction ? summary.currentBid ?? summary.startingBid ?? summary.price : summary.price,
            seller: summary.shop ?? summary.house,
            auction: auction.map { AuctionValues($0, summary: summary) } ?? (item.type == .auction ? AuctionValues() : nil),
            polished: PolishedImage.choose(product: product, assets: assets),
            gallery: Self.gallery(item: item, product: product, assets: assets),
            polishState: product?.polishState ?? .none,
            useOriginal: PolishedImage.useOriginal(product))
    }

    /// `product_details.gallery` when it names live assets of the item, else the item's originals
    /// with the cover first.
    static func gallery(item: Item, product: ProductDetails?, assets: [Asset]) -> [EntityID] {
        let live = Set(assets.lazy.filter { $0.deletedAt == nil }.map(\.id))
        let listed = (product?.gallery ?? []).filter(live.contains)
        if !listed.isEmpty { return listed }
        let originals = assets.filter { $0.role == .original && $0.deletedAt == nil }.map(\.id)
        guard let cover = item.coverAssetId, originals.contains(cover) else { return originals }
        return [cover] + originals.filter { $0 != cover }
    }
}

/// The auction values a badge needs; every time and amount is the effective value (`05`:
/// the user's override, else the observed value).
public struct AuctionValues: Equatable, Sendable {
    public var kind: AuctionKind?
    public var endsAt: Date?
    public var startsAt: Date?
    public var status: AuctionStatus?
    /// The current bid, else the starting bid.
    public var amount: CardListing.Money?
    public var lastRefreshedAt: Date?

    public init(
        kind: AuctionKind? = nil, endsAt: Date? = nil, startsAt: Date? = nil, status: AuctionStatus? = nil,
        amount: CardListing.Money? = nil, lastRefreshedAt: Date? = nil
    ) {
        self.kind = kind
        self.endsAt = endsAt
        self.startsAt = startsAt
        self.status = status
        self.amount = amount
        self.lastRefreshedAt = lastRefreshedAt
    }

    /// The time the countdown runs to: the start of a live sale (else its end), the end of a timed lot.
    public var anchor: Date? { kind == .live ? startsAt ?? endsAt : endsAt }

    init(_ auction: AuctionDetails, summary: ListingSummary) {
        var kind = auction.kind
        if case let .string(value)? = auction.userOverrides?["kind"] { kind = AuctionKind(rawValue: value) }
        self.init(
            kind: kind, endsAt: summary.endsAt, startsAt: summary.startsAt, status: summary.status,
            amount: summary.currentBid ?? summary.startingBid, lastRefreshedAt: auction.lastRefreshedAt)
    }
}

/// Which image a card shows (DEC-09): the newest `polished` asset only when `polish_state` is
/// `ready` and the user did not choose "Use original"; otherwise the original's thumbnail.
public enum PolishedImage {
    public static func choose(product: ProductDetails?, assets: [Asset]) -> Asset? {
        guard let product, product.polishState == .ready, !useOriginal(product) else { return nil }
        return assets.filter { $0.role == .polished && $0.deletedAt == nil && $0.state != .failed }
            .max { ($0.createdAt, $0.id.string) < ($1.createdAt, $1.id.string) }
    }

    public static func useOriginal(_ product: ProductDetails?) -> Bool {
        product?.polishParams?["use_original"] == .bool(true)
    }
}

/// Bulk reads of the listing rows for the library (one query per table).
public enum CardListingRows {
    public struct Rows: Sendable {
        public var products: [EntityID: ProductDetails] = [:]
        public var auctions: [EntityID: AuctionDetails] = [:]

        public init() {}
    }

    /// Live `product_details` and `auction_details` rows, or only those of `itemIDs`.
    public static func fetch(_ db: Database, itemIDs: Set<EntityID>? = nil) throws -> Rows {
        var rows = Rows()
        let products = try ProductDetails.filter(Column("deleted_at") == nil).fetchAll(db)
        let auctions = try AuctionDetails.filter(Column("deleted_at") == nil).fetchAll(db)
        for product in products where itemIDs?.contains(product.id) ?? true { rows.products[product.id] = product }
        for auction in auctions where itemIDs?.contains(auction.id) ?? true { rows.auctions[auction.id] = auction }
        return rows
    }

    /// The cards of `items` from rows and assets already read.
    public static func cards(_ items: [Item], rows: Rows, assets: [EntityID: [Asset]]) -> [EntityID: CardListing] {
        var cards: [EntityID: CardListing] = [:]
        for item in items {
            let card = CardListing(
                item: item, product: rows.products[item.id], auction: rows.auctions[item.id],
                assets: assets[item.id] ?? [])
            if let card { cards[item.id] = card }
        }
        return cards
    }
}
