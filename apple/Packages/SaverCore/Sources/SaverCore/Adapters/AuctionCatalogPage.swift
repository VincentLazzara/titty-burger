import Foundation

/// One page of a tracked auction catalog from `SaverAdapters.listLots`
/// (`tools/fixtures/auction-catalog-schema.json`, WP-6.2). Page 1 carries the auction.
public struct AuctionCatalogPage: Codable, Equatable, Sendable {
    public struct Auction: Codable, Equatable, Sendable {
        public var title: String?
        public var house: String?
        public var kind: AuctionKind?
        /// ISO 8601 with `Z`.
        public var startsAt: String?
        public var endsAt: String?
        public var tzAssumed: Bool
        /// The pickup line as printed, for example "Thursday, October 15th from 1-6PM".
        public var pickupText: String?
        public var pickupLocation: String?
        public var lotCount: Int?
        public var currency: String?
        public var buyersPremiumPct: Decimal?
    }

    public struct Lot: Codable, Equatable, Sendable {
        public var siteLotId: String
        public var lotNumber: String?
        public var url: String
        public var title: String?
        public var description: String?
        public var imageUrls: [String]
        public var category: String?
        public var estimateLow: ListingResult.Money?
        public var estimateHigh: ListingResult.Money?
        public var currentBid: ListingResult.Money?
        public var bidCount: Int?
        public var endsAt: String?
        public var tzAssumed: Bool
        /// `open`, `closing` or `closed`.
        public var status: AuctionStatus?

        public init(
            siteLotId: String, lotNumber: String?, url: String, title: String?, description: String?,
            imageUrls: [String], category: String?, estimateLow: ListingResult.Money?,
            estimateHigh: ListingResult.Money?, currentBid: ListingResult.Money?, bidCount: Int?, endsAt: String?,
            tzAssumed: Bool, status: AuctionStatus?
        ) {
            self.siteLotId = siteLotId
            self.lotNumber = lotNumber
            self.url = url
            self.title = title
            self.description = description
            self.imageUrls = imageUrls
            self.category = category
            self.estimateLow = estimateLow
            self.estimateHigh = estimateHigh
            self.currentBid = currentBid
            self.bidCount = bidCount
            self.endsAt = endsAt
            self.tzAssumed = tzAssumed
            self.status = status
        }
    }

    public var site: ListingSite
    public var url: String
    public var siteAuctionId: String
    public var page: Int
    public var pageSize: Int
    public var total: Int?
    public var hasMore: Bool
    public var auction: Auction?
    public var lots: [Lot]

    public init(
        site: ListingSite, url: String, siteAuctionId: String, page: Int, pageSize: Int, total: Int?, hasMore: Bool,
        auction: Auction?, lots: [Lot]
    ) {
        self.site = site
        self.url = url
        self.siteAuctionId = siteAuctionId
        self.page = page
        self.pageSize = pageSize
        self.total = total
        self.hasMore = hasMore
        self.auction = auction
        self.lots = lots
    }
}
