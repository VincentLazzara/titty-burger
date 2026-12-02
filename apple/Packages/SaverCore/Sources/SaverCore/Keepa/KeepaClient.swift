import Foundation

/// A Keepa store: the `domain` value of the API (Keepa's `AmazonLocale` ordinal) and the currency of
/// its prices. Same stores as `KeepaChart.domains`.
public struct KeepaStore: Equatable, Sendable {
    public var id: Int
    public var currency: String

    static let byDomain: [String: KeepaStore] = [
        "com": KeepaStore(id: 1, currency: "USD"), "co.uk": KeepaStore(id: 2, currency: "GBP"),
        "de": KeepaStore(id: 3, currency: "EUR"), "fr": KeepaStore(id: 4, currency: "EUR"),
        "co.jp": KeepaStore(id: 5, currency: "JPY"), "ca": KeepaStore(id: 6, currency: "CAD"),
        "it": KeepaStore(id: 8, currency: "EUR"), "es": KeepaStore(id: 9, currency: "EUR"),
        "in": KeepaStore(id: 10, currency: "INR"), "com.mx": KeepaStore(id: 11, currency: "MXN"),
        "com.br": KeepaStore(id: 12, currency: "BRL"),
    ]

    /// The store of an Amazon product URL; nil for other hosts and stores Keepa lacks.
    public static func of(sourceURL: String?) -> KeepaStore? {
        KeepaChart.domain(sourceURL).flatMap { byDomain[$0] }
    }

    /// Keepa prices are integers in the smallest unit of the currency: cents, but whole yen.
    func amount(_ price: Int) -> Decimal {
        currency == "JPY" ? Decimal(price) : Decimal(price) / 100
    }
}

/// One price from Keepa's history.
public struct KeepaPoint: Equatable, Sendable {
    /// The Keepa minute of the price; the observation id is made from it.
    public var minute: Int
    public var date: Date
    public var amount: Decimal

    public init(minute: Int, amount: Decimal) {
        self.minute = minute
        self.date = KeepaClient.date(minute: minute)
        self.amount = amount
    }
}

public struct KeepaHistory: Equatable, Sendable {
    public var asin: String
    public var store: KeepaStore
    /// Oldest first.
    public var points: [KeepaPoint]
    /// `tokensLeft` of the answer: what the user's plan has left.
    public var tokensLeft: Int?
}

public enum KeepaError: Error, Equatable, Sendable {
    /// No key in the Keychain: no request was made.
    case noKey
    /// HTTP 400 with `invalidKey`, or 401.
    case invalidKey
    /// HTTP 402: the key's plan is not active.
    case paymentRequired
    /// HTTP 429: the plan has no tokens now; `refillIn` milliseconds.
    case notEnoughTokens(refillIn: Int?)
    case http(Int)
    case badResponse
}

/// GET with the response body and status. Tests pass a mock.
public typealias KeepaTransport = @Sendable (URL) async throws -> (Data, Int)

/// Keepa's product API (`05`: off by default; the Mac app calls it only with the user's own key). One
/// request reads one product with the price history of the last `historyDays` days.
public struct KeepaClient: Sendable {
    public static let endpoint = URL(string: "https://api.keepa.com/product")!
    public static let historyDays = 365
    /// The newest points kept from one answer; each one is a `report` op.
    public static let maxPoints = 400
    /// `csv` series: 0 is the price when Amazon sells the item, 1 the lowest new price of any seller.
    static let amazonSeries = 0
    static let newSeries = 1

    public let keys: any KeepaKeyStore
    let transport: KeepaTransport

    public init(keys: any KeepaKeyStore, transport: @escaping KeepaTransport = KeepaClient.urlSession) {
        self.keys = keys
        self.transport = transport
    }

    public static let urlSession: KeepaTransport = { url in
        var request = URLRequest(url: url, timeoutInterval: 30)
        request.setValue("gzip", forHTTPHeaderField: "Accept-Encoding")
        let (data, response) = try await URLSession.shared.data(for: request)
        return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }

    /// Keepa minutes count from 2011-01-01 00:00 UTC: `(minute + 21_564_000) * 60` is Unix time.
    public static func date(minute: Int) -> Date {
        Date(timeIntervalSince1970: TimeInterval(minute + 21_564_000) * 60)
    }

    public static func url(key: String, asin: String, store: KeepaStore) -> URL {
        var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)!
        components.queryItems = [
            URLQueryItem(name: "key", value: key), URLQueryItem(name: "domain", value: String(store.id)),
            URLQueryItem(name: "asin", value: asin), URLQueryItem(name: "history", value: "1"),
            URLQueryItem(name: "days", value: String(historyDays)),
        ]
        return components.url!
    }

    /// Throws `.noKey` before any request when the Keychain has no key.
    public func history(asin: String, store: KeepaStore) async throws -> KeepaHistory {
        guard let key = try keys.key() else { throw KeepaError.noKey }
        let (data, status) = try await transport(Self.url(key: key, asin: asin, store: store))
        return try Self.parse(data, status: status, asin: asin, store: store)
    }

    static func parse(_ data: Data, status: Int, asin: String, store: KeepaStore) throws -> KeepaHistory {
        let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let error = (body?["error"] as? [String: Any])?["type"] as? String
        switch status {
        case 200 where error == nil: break
        case 400 where error == "invalidKey", 401: throw KeepaError.invalidKey
        case 402: throw KeepaError.paymentRequired
        case 429: throw KeepaError.notEnoughTokens(refillIn: body?["refillIn"] as? Int)
        default: throw KeepaError.http(status)
        }
        guard let body else { throw KeepaError.badResponse }
        let tokens = body["tokensLeft"] as? Int
        let products = body["products"] as? [[String: Any]] ?? []
        let product = products.first { ($0["asin"] as? String)?.uppercased() == asin } ?? products.first
        let csv = product?["csv"] as? [Any] ?? []
        func series(_ index: Int) -> [KeepaPoint] {
            guard index < csv.count, let pairs = csv[index] as? [Int] else { return [] }
            return stride(from: 0, to: pairs.count - 1, by: 2).compactMap { i in
                // -1: no offer at that time (out of stock), not a price.
                pairs[i + 1] < 0 ? nil : KeepaPoint(minute: pairs[i], amount: store.amount(pairs[i + 1]))
            }
        }
        var points = series(amazonSeries)
        if points.isEmpty { points = series(newSeries) }
        points.sort { $0.minute < $1.minute }
        return KeepaHistory(asin: asin, store: store, points: Array(points.suffix(maxPoints)), tokensLeft: tokens)
    }
}
