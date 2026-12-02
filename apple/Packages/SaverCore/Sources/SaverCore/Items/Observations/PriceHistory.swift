import Foundation

/// The prices this app observed for one item (WP-3.7, SHOP-06, DEC-08): `own_refresh` and `visit`
/// rows of `price_observations`, never shown as a complete history. `external` rows (Keepa API,
/// WP-4.7) are not observations of this app and stay out of the chart, the count and the date.
public struct PriceHistory: Equatable, Sendable {
    public struct Point: Identifiable, Equatable, Sendable {
        public enum Kind: String, Sendable {
            case refresh, visit
        }

        public var id: EntityID
        public var date: Date
        public var amount: Decimal
        public var kind: Kind
        /// Points with the same run are joined by a line; a new run starts after a gap.
        public var run: Int

        public init(id: EntityID = EntityID(), date: Date, amount: Decimal, kind: Kind, run: Int = 0) {
            self.id = id
            self.date = date
            self.amount = amount
            self.kind = kind
            self.run = run
        }

        public var value: Double { NSDecimalNumber(decimal: amount).doubleValue }
    }

    /// What the price section says about coverage.
    public enum Coverage: Equatable, Sendable {
        /// A chart labeled "Observed by this app since <date>".
        case chart(since: Date)
        /// Fewer than two observations: no chart.
        case tooFew
    }

    /// Points in one currency (the currency of the newest observation), oldest first.
    public var points: [Point]
    public var currency: String?
    /// The first observation of this app, in any currency.
    public var since: Date?
    /// Observations of this app, in every currency.
    public var recorded: Int

    public init(points: [Point] = [], currency: String? = nil, since: Date? = nil, recorded: Int = 0) {
        self.points = points
        self.currency = currency
        self.since = since
        self.recorded = recorded
    }

    /// `auction`: the effective auction values (they give the cadence); nil for a product.
    public init(observations: [PriceObservation], auction: AuctionValues?) {
        let own = observations.filter { $0.deletedAt == nil && $0.kind != .external }
            .sorted { ($0.observedAt, $0.id.string) < ($1.observedAt, $1.id.string) }
        let currency = own.last?.currency
        var points: [Point] = []
        for row in own where row.currency == currency {
            let kind: Point.Kind = row.kind == .ownRefresh ? .refresh : .visit
            var point = Point(id: row.id, date: row.observedAt, amount: row.amount, kind: kind)
            if let last = points.last {
                let joined = Self.joins(last.date, point.date, auction: auction)
                point.run = joined ? last.run : last.run + 1
            }
            points.append(point)
        }
        self.init(points: points, currency: currency, since: own.first?.observedAt, recorded: own.count)
    }

    public var coverage: Coverage {
        guard points.count >= 2, let since else { return .tooFew }
        return .chart(since: since)
    }

    /// The points of each run, in order.
    public var runs: [[Point]] {
        var runs: [[Point]] = []
        for point in points {
            if runs.last?.last?.run == point.run { runs[runs.count - 1].append(point) } else { runs.append([point]) }
        }
        return runs
    }

    /// WP-3.7: joined when less than twice the interval apart, with the `RefreshCadence` interval at
    /// the earlier point as if the lot was still open. Products (visits only) have no interval.
    public static func joins(_ earlier: Date, _ later: Date, auction: AuctionValues?) -> Bool {
        guard let values = auction else { return false }
        let step = RefreshCadence.step(
            kind: values.kind, status: nil, startsAt: values.startsAt, endsAt: values.endsAt, now: earlier)
        guard let interval = step.interval else { return false }
        return later.timeIntervalSince(earlier) < 2 * interval
    }
}

/// External price history (`05` "Amazon and Keepa"): Keepa's chart image for a known ASIN, loaded on
/// the device when it is online and labeled "External: Keepa".
public enum ExternalHistory: Equatable, Sendable {
    case keepa(URL)
    /// The item has a Keepa chart, but the device is offline: no request is made.
    case needsConnection
    /// No external source for this item (not Amazon, no ASIN, or a Keepa-unsupported store).
    case unavailable

    public init(chart: URL?, online: Bool) {
        guard let chart else {
            self = .unavailable
            return
        }
        self = online ? .keepa(chart) : .needsConnection
    }

    /// "No price history available" is shown: no external chart can show now.
    public var explainsMissing: Bool {
        if case .keepa = self { return false }
        return true
    }
}

/// Keepa's public chart image (checked 2026-10-12: a 500 x 200 PNG; `domain` is the store's TLD).
public enum KeepaChart {
    /// Amazon stores that Keepa tracks, by the part of the host after `amazon.`.
    public static let domains: Set<String> = [
        "com", "co.uk", "de", "fr", "co.jp", "ca", "it", "es", "in", "com.mx", "com.br",
    ]

    public static func url(asin: String?, sourceURL: String?) -> URL? {
        guard let asin = asin?.trimmingCharacters(in: .whitespaces).uppercased(), isASIN(asin),
            let domain = domain(sourceURL)
        else { return nil }
        var components = URLComponents(string: "https://graph.keepa.com/pricehistory.png")!
        components.queryItems = [URLQueryItem(name: "asin", value: asin), URLQueryItem(name: "domain", value: domain)]
        return components.url
    }

    /// `co.uk` for `https://www.amazon.co.uk/dp/...`; nil for other hosts and stores Keepa lacks.
    public static func domain(_ sourceURL: String?) -> String? {
        guard let host = sourceURL.flatMap(URL.init(string:))?.host()?.lowercased() else { return nil }
        guard let range = host.range(of: "amazon.") else { return nil }
        let prefix = host[..<range.lowerBound]
        guard prefix.isEmpty || prefix.hasSuffix(".") else { return nil }
        let domain = String(host[range.upperBound...])
        return domains.contains(domain) ? domain : nil
    }

    static func isASIN(_ text: String) -> Bool {
        text.count == 10 && text.allSatisfy { ($0.isASCII && $0.isNumber) || ("A"..."Z").contains($0) }
    }
}

/// "Search <site> for similar" (DEC-08): the site's own search page for the item's title, opened in
/// the user's browser. Only sites whose search address was checked (2026-10-12) are offered.
public struct SimilarSearch: Equatable, Sendable {
    /// The site's name as the site writes it (not translated).
    public var siteName: String
    public var url: URL

    public init(siteName: String, url: URL) {
        self.siteName = siteName
        self.url = url
    }

    public static let maxQueryLength = 120

    /// Nil for Proxibid and Bidsquare (search pages not checked), generic sites, and items without
    /// a title.
    public static func make(site: ListingSite?, sourceURL: String?, title: String?) -> SimilarSearch? {
        let words = (title ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !words.isEmpty else { return nil }
        let query = String(words.prefix(maxQueryLength))
        let host = sourceURL.flatMap(URL.init(string:))?.host()?.lowercased()
        switch site ?? host.flatMap(Self.site(host:)) {
        case .amazon?:
            let store = host.flatMap { isAmazonStore($0) ? $0 : nil } ?? "www.amazon.com"
            return make("Amazon", "https://\(store)/s", "k", query)
        case .hibid?:
            return make("HiBid", "https://hibid.com/lots", "q", query)
        case .liveauctioneers?:
            return make("LiveAuctioneers", "https://www.liveauctioneers.com/search/", "keyword", query)
        default:
            return nil
        }
    }

    static func site(host: String) -> ListingSite? {
        func under(_ domain: String) -> Bool { host == domain || host.hasSuffix(".\(domain)") }
        if under("hibid.com") { return .hibid }
        if under("liveauctioneers.com") { return .liveauctioneers }
        if under("proxibid.com") { return .proxibid }
        if under("bidsquare.com") || under("centralvaauctions.com") { return .bidsquare }
        if isAmazonStore(host) { return .amazon }
        return nil
    }

    /// `amazon.com`, `www.amazon.co.uk`: the label `amazon` followed by a store's top-level domain.
    static func isAmazonStore(_ host: String) -> Bool {
        guard let range = host.range(of: "amazon.") else { return false }
        let prefix = host[..<range.lowerBound]
        guard prefix.isEmpty || prefix.hasSuffix(".") else { return false }
        let rest = host[range.upperBound...].split(separator: ".", omittingEmptySubsequences: false)
        return (1...2).contains(rest.count) && rest.allSatisfy { (2...3).contains($0.count) }
    }

    private static func make(_ name: String, _ base: String, _ key: String, _ query: String) -> SimilarSearch? {
        // `URLComponents.queryItems` leaves `+` as is, which sites read as a space.
        let unreserved = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~")
        guard let value = query.addingPercentEncoding(withAllowedCharacters: unreserved),
            let url = URL(string: "\(base)?\(key)=\(value)")
        else { return nil }
        return SimilarSearch(siteName: name, url: url)
    }
}
