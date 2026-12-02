import Foundation

/// When a Mac reads a tracked catalog again (WP-6.3, `16-phase-6.md`): more than 24 h before the
/// end every 6 h; in the last day hourly; in the last hour every 10 min; after the end every
/// 10 min for one more hour, then never. Hidden and archived auctions are not read. Cases:
/// `tools/fixtures/catalog-cadence-cases.json`.
public enum CatalogCadence {
    public static let far: TimeInterval = 6 * 3_600
    public static let lastDay: TimeInterval = 3_600
    public static let close: TimeInterval = 600
    /// Reads go on this long after the end, so the last bids and the close are seen.
    public static let afterEnd: TimeInterval = 3_600
    /// A failed read waits this long before an automatic retry. Retry always works.
    public static let retryAfterFailure: TimeInterval = 600

    /// The time between reads at `now`, or nil when the auction is no longer read.
    public static func interval(now: Date, endsAt: Date?) -> TimeInterval? {
        guard let endsAt else { return far }
        let left = endsAt.timeIntervalSince(now)
        if left > 86_400 { return far }
        if left > 3_600 { return lastDay }
        if left > -afterEnd { return close }
        return nil
    }

    /// True when the auction should be read now.
    public static func isDue(
        now: Date, endsAt: Date?, lastPulledAt: Date?, hidden: Bool, state: AuctionTrackState,
        lastFailedAt: Date? = nil
    ) -> Bool {
        guard !hidden, state != .archived else { return false }
        if let lastFailedAt, now.timeIntervalSince(lastFailedAt) < retryAfterFailure { return false }
        guard let lastPulledAt else { return true }
        guard let interval = interval(now: now, endsAt: endsAt) else { return false }
        return now.timeIntervalSince(lastPulledAt) >= interval
    }
}
