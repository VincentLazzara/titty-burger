import Foundation

/// The output of a listing adapter (`tools/fixtures/listing-schema.json`). A value the page does not
/// give is nil (`images`: empty) and its path is in `missing`.
public struct ListingResult: Codable, Equatable, Sendable {
    public struct Money: Codable, Equatable, Sendable {
        public var amount: Decimal
        /// ISO 4217. Nil when the page shows only a shared symbol such as `$`.
        public var currency: String?

        public init(amount: Decimal, currency: String?) {
            self.amount = amount
            self.currency = currency
        }
    }

    public struct Auction: Codable, Equatable, Sendable {
        public var kind: AuctionKind?
        public var house: String?
        /// The house's brand color as the platform states it (`#rrggbb`, BidWrangler; WP-10.10).
        public var houseColor: String?
        public var auctionTitle: String?
        public var lotNumber: String?
        /// ISO 8601 with `Z` or an offset.
        public var startsAt: String?
        public var endsAt: String?
        public var tzAssumed: Bool
        public var currentBid: Money?
        public var startingBid: Money?
        public var bidCount: Int?
        public var estimateLow: Money?
        public var estimateHigh: Money?
        public var buyersPremiumPct: Decimal?
        public var pickupLocation: String?
        /// `open`, `closing` or `closed`; nil is stored as `unknown`.
        public var status: AuctionStatus?
        public var parentUrl: String?
    }

    public var site: ListingSite
    public var kind: ItemType
    public var url: String
    public var listingId: String?
    public var title: String?
    public var images: [String]
    public var price: Money?
    public var shop: String?
    public var condition: String?
    public var variant: String?
    public var category: String?
    public var auction: Auction?
    /// Paths of the unknown values, for example `auction.ends_at` or `price.currency`.
    public var missing: [String]
    /// `adapter:<id>`: the parser that produced the values.
    public var source: String

    /// Decodes the JSON form (snake_case keys).
    public static func decode(_ data: Data) throws -> ListingResult {
        try decoder.decode(ListingResult.self, from: data)
    }

    static var decoder: JSONDecoder {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return decoder
    }
}
