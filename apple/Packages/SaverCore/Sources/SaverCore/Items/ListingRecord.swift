import Foundation
import GRDB

/// One listing value in the item detail (WP-3.6, `05` "Observed values versus user
/// corrections"): the value from the site, the user's correction, and the value to show.
public struct ListingField: Identifiable, Equatable, Sendable {
    public enum Key: String, CaseIterable, Sendable {
        // product_details: corrections write the column (the table has no override map).
        case price, shop, condition, variant, category
        // auction_details: corrections go to `user_overrides`, which refresh never writes.
        case currentBid = "current_bid", startingBid = "starting_bid", bidCount = "bid_count"
        case endsAt = "ends_at", startsAt = "starts_at", status, kind
        case lotNumber = "lot_number", house, auctionTitle = "auction_title", pickupLocation = "pickup_location"
        case buyersPremiumPct = "buyers_premium_pct", estimateLow = "estimate_low", estimateHigh = "estimate_high"

        public enum Format: Sendable {
            case text, money, integer, percent, date
            /// One of `choices`.
            case choice
        }

        public var format: Format {
            switch self {
            case .price, .currentBid, .startingBid, .estimateLow, .estimateHigh: .money
            case .bidCount: .integer
            case .buyersPremiumPct: .percent
            case .endsAt, .startsAt: .date
            case .status, .kind: .choice
            default: .text
            }
        }

        /// Stored values of a choice field.
        public var choices: [String] {
            switch self {
            case .status: [AuctionStatus.open, .closing, .closed].map(\.rawValue)
            case .kind: [AuctionKind.timed, .live].map(\.rawValue)
            default: []
            }
        }

        /// True for `auction_details` keys (a correction is a `user_overrides` key).
        public var isOverride: Bool {
            ![.price, .shop, .condition, .variant, .category].contains(self)
        }

        public static let product: [Key] = [.price, .shop, .condition, .variant, .category]
        public static let auction: [Key] = [
            .currentBid, .startingBid, .bidCount, .endsAt, .startsAt, .status, .kind, .lotNumber, .house,
            .auctionTitle, .pickupLocation, .buyersPremiumPct, .estimateLow, .estimateHigh,
        ]
    }

    public enum Value: Equatable, Sendable {
        case text(String)
        case amount(Decimal)
        case integer(Int)
        case date(Date)
    }

    public let key: Key
    /// The value the site gave (`observed_*` or the captured column); nil when it gave none.
    public var site: Value?
    /// The user's correction (`user_overrides[key]`); always nil for product keys.
    public var override: Value?

    public init(key: Key, site: Value?, override: Value? = nil) {
        self.key = key
        self.site = site
        self.override = override
    }

    public var id: String { key.rawValue }
    /// The effective value: the correction, else the site value.
    public var value: Value? { override ?? site }
    /// Shown as "Unknown" with an edit control.
    public var isUnknown: Bool { value == nil }
    /// Shown as "Edited by you".
    public var isEdited: Bool { override != nil }
    /// "Use site value" is offered: the site has a value and it differs from the correction.
    public var offersSiteValue: Bool { override != nil && site != nil && site != override }
}

/// Everything the item detail shows for a product or auction item.
public struct ListingRecord: Equatable, Sendable {
    public var item: Item
    public var card: CardListing
    public var fields: [ListingField]
    /// ISO 4217 code of the money fields; nil when the page did not state it.
    public var currency: String?
    /// The end time came from a page with no time zone (`observed_tz_assumed`) and is not corrected.
    public var timeZoneAssumed: Bool
    public var observedAt: Date?
    public var lastRefreshedAt: Date?
    public var lastCheckedAt: Date?
    public var lastCheckError: String?
    public var parentURL: URL?
    /// Where the pickup place is, geocoded on this device or another one; nil while unknown (WP-3.8).
    public var pickupLat: Double?
    public var pickupLng: Double?
    /// The gallery's original assets, in order.
    public var originals: [Asset]
    /// Files on this device, by asset id.
    public var files: [EntityID: URL]
    public var paddingPct: Double?
    public var shadow: String?
    /// A `rerun` of the cut-out waits to be pushed.
    public var rerunPending: Bool
    /// The read on this device (WP-3.10).
    public var fill: ListingSummary.Fill
    public var fillURL: URL?

    public func field(_ key: ListingField.Key) -> ListingField? { fields.first { $0.key == key } }

    public var pickupCoordinate: Coordinate? { Coordinate(latitude: pickupLat, longitude: pickupLng) }

    /// "~12 mi" from `home`; nil while either position is unknown.
    public func distanceText(home: Coordinate?, locale: Locale = .current) -> String? {
        DistanceText.text(home: home, pickup: pickupCoordinate, locale: locale)
    }

    /// Values can change now; false while this device reads the listing, because the read writes
    /// observed values only into a new `auction_details` row (`02`).
    public var isEditable: Bool { fill != .pending && fill != .reading && item.deletedAt == nil }

    /// The file a card or hero shows: the polished image when it is shown and here, else the cover.
    public var shownImage: URL? {
        if let polished = card.polished, let file = files[polished.id] { return file }
        return item.coverAssetId.flatMap { files[$0] } ?? originals.first.flatMap { files[$0.id] }
    }
}

extension SyncEngine {
    /// Nil when the item is purged, unknown, or not a product or auction item.
    public func listingRecord(itemID: EntityID) throws -> ListingRecord? {
        try dbRead { db in try ListingRecord.read(db, itemID: itemID, directory: store.directoryURL) }
    }

    /// A correction. Auction keys write `user_overrides[key]`; nil removes the correction. Product
    /// keys write the column; nil makes the value unknown.
    public func setListingValue(_ value: ListingField.Value?, for key: ListingField.Key, itemID: EntityID) throws {
        let json = value.map(ListingRecord.encode) ?? .null
        if key.isOverride {
            var fields: JSONMap = ["user_overrides": .object([key.rawValue: json])]
            // A new pickup place makes the stored position wrong; the next lookup fills it again.
            if key == .pickupLocation { fields["pickup_lat"] = .null; fields["pickup_lng"] = .null }
            try write(.auctionDetails, id: itemID, fields: fields)
        } else {
            try write(.productDetails, id: itemID, fields: [key.rawValue: json])
        }
    }

    /// "Use site value": removes the correction, so the observed value shows again.
    public func useSiteValue(_ key: ListingField.Key, itemID: EntityID) throws {
        guard key.isOverride else { return }
        var fields: JSONMap = ["user_overrides": .object([key.rawValue: .null])]
        if key == .pickupLocation { fields["pickup_lat"] = .null; fields["pickup_lng"] = .null }
        try write(.auctionDetails, id: itemID, fields: fields)
    }

    /// "Use original" (DEC-09): the card shows the original; the server stops the cut-out.
    public func setUseOriginal(_ on: Bool, itemID: EntityID) throws {
        try write(.productDetails, id: itemID, fields: ["polish_params": .object(["use_original": on ? .bool(true) : .null])])
    }

    /// Padding (0 to 30 percent) and shadow (`none`, `soft`, `strong`) of the cut-out (`03`). A new
    /// value makes a new polished image. Nil leaves a value as it is.
    public func setPolishParams(itemID: EntityID, paddingPct: Double? = nil, shadow: String? = nil) throws {
        var params: JSONMap = [:]
        if let paddingPct { params["padding_pct"] = .number(min(30, max(0, paddingPct.rounded()))) }
        if let shadow { params["shadow"] = .string(shadow) }
        guard !params.isEmpty else { return }
        try write(.productDetails, id: itemID, fields: ["polish_params": .object(params)])
    }

    /// Re-run: the done or failed cut-out runs again (`rerun` op). False when one already waits.
    @discardableResult
    public func rerunPolish(itemID: EntityID) throws -> Bool {
        try retryProcessing(itemID: itemID, kind: .polish)
    }
}

extension ListingRecord {
    static func read(_ db: Database, itemID: EntityID, directory: URL) throws -> ListingRecord? {
        guard let item = try Item.fetchOne(db, sql: "SELECT * FROM items WHERE id = ? AND purged_at IS NULL", arguments: [itemID])
        else { return nil }
        let product = try ProductDetails.filter(Column("deleted_at") == nil).filter(key: itemID).fetchOne(db)
        let auction = try AuctionDetails.filter(Column("deleted_at") == nil).filter(key: itemID).fetchOne(db)
        let assets = try Asset.filter(Column("item_id") == itemID && Column("deleted_at") == nil)
            .order(Column("created_at"), Column("id")).fetchAll(db)
        guard let card = CardListing(item: item, product: product, auction: auction, assets: assets) else { return nil }
        let fill = try ListingFill.fetchOne(db, key: itemID)
        let summary = ListingSummary(product: product, auction: auction, fill: fill)
        var files: [EntityID: URL] = [:]
        let ids = Set(assets.map(\.id))
        for entry in try LocalAssetCacheEntry.filter(ids.contains(Column("asset_id"))).fetchAll(db) {
            let file = directory.appendingPathComponent(entry.path)
            if FileManager.default.fileExists(atPath: file.path) { files[entry.assetId] = file }
        }
        let byID = Dictionary(assets.map { ($0.id, $0) }) { first, _ in first }
        let params = product?.polishParams ?? [:]
        var padding: Double?
        if case let .number(value)? = params["padding_pct"] { padding = value }
        return ListingRecord(
            item: item, card: card,
            fields: card.isAuction ? auctionFields(auction) : productFields(product),
            currency: card.isAuction ? auction?.currency ?? product?.currency : product?.currency,
            timeZoneAssumed: summary.timeZoneAssumed, observedAt: auction?.observedAt,
            lastRefreshedAt: auction?.lastRefreshedAt, lastCheckedAt: auction?.lastCheckedAt,
            lastCheckError: auction?.lastCheckError, parentURL: auction?.parentUrl.flatMap(URL.init(string:)),
            pickupLat: auction?.pickupLat, pickupLng: auction?.pickupLng,
            originals: card.gallery.compactMap { byID[$0] }, files: files, paddingPct: padding,
            shadow: params["shadow"]?.stringValue,
            rerunPending: try SyncEngine.pendingReruns(db).contains("\(itemID.string):polish"),
            fill: summary.fill, fillURL: summary.url)
    }

    static func productFields(_ product: ProductDetails?) -> [ListingField] {
        ListingField.Key.product.map { key in
            let site: ListingField.Value? =
                switch key {
                case .price: product?.price.map { .amount($0) }
                case .shop: text(product?.shop)
                case .condition: text(product?.condition)
                case .variant: text(product?.variant)
                case .category: text(product?.category)
                default: nil
                }
            return ListingField(key: key, site: site)
        }
    }

    static func auctionFields(_ auction: AuctionDetails?) -> [ListingField] {
        let overrides = auction?.userOverrides ?? [:]
        return ListingField.Key.auction.map { key in
            let site: ListingField.Value? =
                switch key {
                case .currentBid: auction?.observedCurrentBid.map { .amount($0) }
                case .startingBid: auction?.observedStartingBid.map { .amount($0) }
                case .bidCount: auction?.observedBidCount.map { .integer($0) }
                case .endsAt: auction?.observedEndsAt.map { .date($0) }
                case .startsAt: auction?.observedStartsAt.map { .date($0) }
                case .status: auction?.observedStatus.flatMap { $0 == .unknown ? nil : .text($0.rawValue) }
                case .kind: text(auction?.kind?.rawValue)
                case .lotNumber: text(auction?.lotNumber)
                case .house: text(auction?.house)
                case .auctionTitle: text(auction?.auctionTitle)
                case .pickupLocation: text(auction?.pickupLocation)
                case .buyersPremiumPct: auction?.buyersPremiumPct.map { .amount($0) }
                case .estimateLow: auction?.estimateLow.map { .amount($0) }
                case .estimateHigh: auction?.estimateHigh.map { .amount($0) }
                default: nil
                }
            return ListingField(key: key, site: site, override: overrides[key.rawValue].flatMap { decode($0, as: key) })
        }
    }

    private static func text(_ value: String?) -> ListingField.Value? {
        guard let value, !value.isEmpty else { return nil }
        return .text(value)
    }

    /// The JSON of a value as `user_overrides` and the columns store it (`02`, sync scenarios).
    static func encode(_ value: ListingField.Value) -> JSONValue {
        switch value {
        case let .text(text): .string(text)
        case let .amount(amount): .number(NSDecimalNumber(decimal: amount).doubleValue)
        case let .integer(number): .number(Double(number))
        case let .date(date): .string(WireDate.string(date))
        }
    }

    static func decode(_ json: JSONValue, as key: ListingField.Key) -> ListingField.Value? {
        switch (key.format, json) {
        case let (.money, .number(number)), let (.percent, .number(number)):
            return Decimal(string: String(number)).map { .amount($0) }
        case let (.integer, .number(number)):
            return .integer(Int(number))
        case let (.date, .string(text)):
            return WireDate.date(text).map { .date($0) }
        case let (.text, .string(text)), let (.choice, .string(text)):
            return text.isEmpty ? nil : .text(text)
        default:
            return nil
        }
    }
}

/// Text typed in an inline editor, read the same way on the Mac and the iPhone.
extension ListingField.Key {
    public enum Parsed: Equatable, Sendable {
        /// Nil: the field is cleared.
        case value(ListingField.Value?)
        /// Not a number where a number is needed.
        case invalid
    }

    /// The text an editor starts with for `value`.
    public func editableText(_ value: ListingField.Value?, locale: Locale = .current) -> String {
        switch value {
        case let .text(text)?: text
        case let .amount(amount)?: amount.formatted(.number.grouping(.never).locale(locale))
        case let .integer(number)?: String(number)
        default: ""
        }
    }

    /// Empty text clears the value. Amounts accept a currency symbol and the locale's separators.
    public func parse(_ text: String, locale: Locale = .current) -> Parsed {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .value(nil) }
        switch format {
        case .money, .percent:
            let kept = trimmed.filter { $0.isNumber || $0 == "." || $0 == "," || $0 == "-" }
            let formatter = NumberFormatter()
            formatter.locale = locale
            formatter.numberStyle = .decimal
            formatter.generatesDecimalNumbers = true
            if let number = formatter.number(from: kept) as? NSDecimalNumber, number.decimalValue >= 0 {
                return .value(.amount(number.decimalValue))
            }
            return .invalid
        case .integer:
            guard trimmed.allSatisfy({ $0.isNumber || $0 == "," || $0 == "." }), let number = Int(trimmed.filter(\.isNumber))
            else { return .invalid }
            return .value(.integer(number))
        case .text, .choice:
            return .value(.text(trimmed))
        case .date:
            return .invalid
        }
    }
}
