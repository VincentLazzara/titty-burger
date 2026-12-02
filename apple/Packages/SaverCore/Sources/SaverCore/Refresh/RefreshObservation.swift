import Foundation

/// One check of a listing, as the `report` op carries it (`02`): `{id, observed_at, kind, fields,
/// status, error, source, lease_token}`. `fields` holds only the values the page gave, so a missing
/// value keeps the last known one on the server.
public struct RefreshObservation: Equatable, Sendable {
    public var id: EntityID
    public var observedAt: Date
    /// `ok`, `blocked`, `challenge` or `failed`.
    public var status: RefreshState
    public var error: String?
    public var source: String
    /// `current_bid`, `starting_bid`, `bid_count`, `starts_at`, `ends_at`, `tz_assumed`, `status`,
    /// `currency`.
    public var fields: JSONMap
    public var leaseToken: String?

    public init(
        id: EntityID = EntityID(), observedAt: Date, status: RefreshState, error: String? = nil, source: String,
        fields: JSONMap = [:], leaseToken: String? = nil
    ) {
        self.id = id
        self.observedAt = observedAt
        self.status = status
        self.error = error
        self.source = source
        self.fields = fields
        self.leaseToken = leaseToken
    }

    /// A read of the page. A page with no bid, time or status is a failed check (`no_values`), never
    /// a fresh one.
    public static func from(_ result: ListingResult, at date: Date) -> RefreshObservation {
        var fields: JSONMap = [:]
        if let auction = result.auction {
            if let bid = auction.currentBid { fields["current_bid"] = number(bid.amount) }
            if let bid = auction.startingBid { fields["starting_bid"] = number(bid.amount) }
            if let count = auction.bidCount { fields["bid_count"] = .number(Double(count)) }
            if let starts = auction.startsAt.flatMap(WireDate.date) { fields["starts_at"] = .string(WireDate.string(starts)) }
            if let ends = auction.endsAt.flatMap(WireDate.date) { fields["ends_at"] = .string(WireDate.string(ends)) }
            if fields["starts_at"] != nil || fields["ends_at"] != nil { fields["tz_assumed"] = .bool(auction.tzAssumed) }
            if let status = auction.status, status != .unknown { fields["status"] = .string(status.rawValue) }
            if let currency = auction.currentBid?.currency ?? auction.startingBid?.currency {
                fields["currency"] = .string(currency)
            }
        }
        let usable = ["current_bid", "starting_bid", "bid_count", "starts_at", "ends_at", "status"]
        guard usable.contains(where: { fields[$0] != nil }) else {
            return RefreshObservation(observedAt: date, status: .failed, error: "no_values", source: result.source)
        }
        return RefreshObservation(observedAt: date, status: .ok, source: result.source, fields: fields)
    }

    /// A read that failed: a bot check is `challenge`; a refusal (HTTP 403 or 429) is `blocked`;
    /// the rest is `failed` with the read's code (`05`).
    public static func from(_ failure: ListingReadFailure, site: String, at date: Date) -> RefreshObservation {
        let source = "adapter:\(site)"
        switch failure {
        case .challenge, .adapter("challenge"):
            return RefreshObservation(observedAt: date, status: .challenge, error: "challenge", source: source)
        case .http(403), .http(429), .adapter("blocked"):
            return RefreshObservation(observedAt: date, status: .blocked, error: failure.code, source: source)
        default:
            return RefreshObservation(observedAt: date, status: .failed, error: failure.code, source: source)
        }
    }

    /// The wire form, the `observation` key of the op.
    public var json: JSONValue {
        var object: JSONMap = [
            "id": .string(id.string), "observed_at": .string(WireDate.string(observedAt)), "kind": .string("refresh"),
            "status": .string(status.rawValue), "source": .string(source),
        ]
        if let error { object["error"] = .string(error) }
        if !fields.isEmpty { object["fields"] = .object(fields) }
        if let leaseToken { object["lease_token"] = .string(leaseToken) }
        return .object(object)
    }

    private static func number(_ value: Decimal) -> JSONValue { .number(NSDecimalNumber(decimal: value).doubleValue) }
}
