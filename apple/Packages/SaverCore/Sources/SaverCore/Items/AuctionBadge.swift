import Foundation

/// The compact auction badge (SHOP-09, `05` "Freshness display"): `2d 1h · $100` with a freshness
/// dot, or `Closed · $140`. The apps supply the words; numbers and units come from Foundation's
/// formatters, so they follow the locale.
public struct AuctionBadge: Equatable, Sendable {
    public enum Time: Equatable, Sendable {
        /// Time left until the end (timed) or the start (live).
        case remaining(TimeInterval)
        /// The end of a timed lot passed and no read reported it closed.
        case ended
        /// The start of a live sale passed and no read reported it closed.
        case started
        case closed
        /// No end or start time is known.
        case unknown
    }

    /// The dot: fresh when the last refresh is less than twice the current cadence interval old,
    /// stale otherwise, none when the values were never refreshed or the lot is closed.
    public enum Freshness: String, Equatable, Sendable {
        case fresh, stale, none
    }

    /// The words of the badge, from the app's string table.
    public struct Words: Sendable {
        public var closed: String
        public var ended: String
        public var started: String
        public var unknown: String

        public init(closed: String, ended: String, started: String, unknown: String) {
            self.closed = closed
            self.ended = ended
            self.started = started
            self.unknown = unknown
        }
    }

    public var time: Time
    public var amount: CardListing.Money?
    public var freshness: Freshness

    public init(_ values: AuctionValues, now: Date, calendar: Calendar = .current) {
        amount = values.amount
        freshness = Self.freshness(values, now: now, calendar: calendar)
        let anchor = values.anchor
        if values.status == .closed {
            time = .closed
        } else if let anchor {
            let left = anchor.timeIntervalSince(now)
            time = left > 0 ? .remaining(left) : values.kind == .live ? .started : .ended
        } else {
            time = .unknown
        }
    }

    /// `2d 1h · $100`, `Closed · $140`, `Closed`, `$100` (no time known), or `words.unknown`.
    public func text(_ words: Words, calendar: Calendar = .current) -> String {
        let locale = calendar.locale ?? .current
        var parts: [String] = []
        switch time {
        case let .remaining(left): parts.append(Self.countdown(left, calendar: calendar))
        case .ended: parts.append(words.ended)
        case .started: parts.append(words.started)
        case .closed: parts.append(words.closed)
        case .unknown: break
        }
        if let amount { parts.append(ListingFormat.money(amount, locale: locale)) }
        return parts.isEmpty ? words.unknown : parts.joined(separator: " · ")
    }

    /// Seconds until the text can change at `date`: every second in the last two minutes before
    /// `anchor`, else every 30 s. Views redraw the badge on this period.
    public static func tick(anchor: Date?, at date: Date) -> TimeInterval {
        guard let left = anchor?.timeIntervalSince(date), left > 0, left < 120 else { return 30 }
        return 1
    }

    public var tick: TimeInterval {
        if case let .remaining(left) = time, left < 120 { return 1 }
        return 30
    }

    /// The countdown in two units at most, rounded down: `2d 1h`, `5h 12m`, `12m`, `45s`.
    public static func countdown(_ interval: TimeInterval, calendar: Calendar = .current) -> String {
        let total = max(0, Int(interval.rounded(.down)))
        let (days, hours, minutes, seconds) = (total / 86_400, total % 86_400 / 3_600, total % 3_600 / 60, total % 60)
        let formatter = DateComponentsFormatter()
        formatter.calendar = calendar
        formatter.unitsStyle = .abbreviated
        formatter.zeroFormattingBehavior = .dropAll
        var components = DateComponents()
        if days > 0 {
            (components.day, components.hour) = (days, hours)
            formatter.allowedUnits = [.day, .hour]
        } else if hours > 0 {
            (components.hour, components.minute) = (hours, minutes)
            formatter.allowedUnits = [.hour, .minute]
        } else if minutes > 0 {
            components.minute = minutes
            formatter.allowedUnits = [.minute]
        } else {
            components.second = seconds
            formatter.allowedUnits = [.second]
            formatter.zeroFormattingBehavior = .default
        }
        return formatter.string(from: components) ?? ""
    }

    /// The check interval of the cadence table in `05` at `now` (`RefreshCadence.step`, the same
    /// rule as the server); nil when checks stop (closed, or more than 30 min after the end).
    public static func cadence(_ values: AuctionValues, now: Date, calendar: Calendar = .current) -> TimeInterval? {
        RefreshCadence.step(kind: values.kind, status: values.status, startsAt: values.startsAt, endsAt: values.endsAt, now: now)
            .interval
    }

    public static func freshness(_ values: AuctionValues, now: Date, calendar: Calendar = .current) -> Freshness {
        guard let refreshed = values.lastRefreshedAt, values.status != .closed else { return .none }
        guard let interval = cadence(values, now: now, calendar: calendar) else { return .stale }
        return now.timeIntervalSince(refreshed) < 2 * interval ? .fresh : .stale
    }
}

/// Number formats shared by cards, badges and detail views.
public enum ListingFormat {
    /// `$100` for a whole amount, `$100.50` otherwise; the number alone when the currency is not
    /// known (the page showed only a shared symbol).
    public static func money(_ money: CardListing.Money, locale: Locale = .current) -> String {
        var amount = money.amount
        var rounded = Decimal()
        NSDecimalRound(&rounded, &amount, 0, .plain)
        let digits = rounded == money.amount ? 0 : 2
        if let code = money.currency {
            return money.amount.formatted(.currency(code: code).precision(.fractionLength(digits)).locale(locale))
        }
        return money.amount.formatted(.number.precision(.fractionLength(digits)).locale(locale))
    }
}
