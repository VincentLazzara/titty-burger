import Foundation

/// The refresh cadence of `05` (`tools/fixtures/refresh-cadence-cases.json`). The server computes
/// `next_refresh_at` with the same rules (`app_private.refresh_cadence`); a device uses the interval
/// for its jitter and for the freshness dot.
public enum RefreshCadence {
    public struct Step: Equatable, Sendable {
        /// The check interval of the current phase; nil: no more checks.
        public var interval: TimeInterval?
        /// The next check, or the next phase boundary when that comes first.
        public var next: Date?
    }

    /// Clients add up to 10% of the interval to `next_refresh_at`.
    public static let jitterShare = 0.1
    /// After `blocked` or `challenge`, unattended checks of the site pause this long on this device.
    public static let pause: TimeInterval = 24 * 3600

    public static func step(kind: AuctionKind?, status: AuctionStatus?, startsAt: Date?, endsAt: Date?, now: Date)
        -> Step
    {
        let hour: TimeInterval = 3600
        let stop = Step(interval: nil, next: nil)
        if status == .closed { return stop }
        func at(_ interval: TimeInterval, _ next: Date) -> Step { Step(interval: interval, next: next) }
        if kind == .live {
            guard let starts = startsAt else { return at(24 * hour, now + 24 * hour) }
            if now < starts - 24 * hour { return at(24 * hour, min(now + 24 * hour, starts - 24 * hour)) }
            if now < starts + 24 * hour { return at(hour, now + hour) }
            return stop
        }
        guard let ends = endsAt else { return at(6 * hour, now + 6 * hour) }
        let left = ends.timeIntervalSince(now)
        if left > 24 * hour { return at(6 * hour, min(now + 6 * hour, ends - 24 * hour)) }
        if left > hour { return at(hour, min(now + hour, ends - hour)) }
        if left > 600 { return at(300, min(now + 300, ends - 600)) }
        if left > -1800 { return at(60, now + 60) }
        return stop
    }

    public static func jitter(_ interval: TimeInterval?, random: Double) -> TimeInterval {
        guard let interval else { return 0 }
        return (random * jitterShare * interval).rounded(.down)
    }
}

/// The values the schedule uses: the user's override, else the observed value (`05`).
public struct AuctionEffective: Equatable, Sendable {
    public var kind: AuctionKind?
    public var status: AuctionStatus?
    public var startsAt: Date?
    public var endsAt: Date?

    public init(_ auction: AuctionDetails) {
        let overrides = auction.userOverrides ?? [:]
        func text(_ key: String) -> String? { overrides[key]?.stringValue }
        func time(_ key: String) -> Date? { text(key).flatMap(WireDate.date) }
        kind = text("kind").map(AuctionKind.init(rawValue:)) ?? auction.kind
        status = text("status").map(AuctionStatus.init(rawValue:)) ?? auction.observedStatus
        startsAt = time("starts_at") ?? auction.observedStartsAt
        endsAt = time("ends_at") ?? auction.observedEndsAt
    }

    public func step(now: Date) -> RefreshCadence.Step {
        RefreshCadence.step(kind: kind, status: status, startsAt: startsAt, endsAt: endsAt, now: now)
    }
}
