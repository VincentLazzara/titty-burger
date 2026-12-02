import Foundation
import XCTest

@testable import SaverCore

/// WP-3.6, SHOP-09, TEST-07: the compact badge `2d 1h · $100`, its freshness dot from the cadence
/// table in `05`, and the closed state. Locale and calendar are fixed (en_US, UTC).
final class AuctionBadgeTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let words = AuctionBadge.Words(closed: "Closed", ended: "Ended", started: "Started", unknown: "Unknown")
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.locale = Locale(identifier: "en_US")
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    private func usd(_ amount: Decimal) -> CardListing.Money { CardListing.Money(amount: amount, currency: "USD") }

    // MARK: - Countdown

    func testCountdownFormatting() {
        let cases: [(TimeInterval, String)] = [
            (2 * 86_400 + 3_600 + 59 * 60 + 59, "2d 1h"),
            (2 * 86_400, "2d"),
            (86_400 + 30, "1d"),
            (5 * 3_600 + 12 * 60 + 40, "5h 12m"),
            (3_600, "1h"),
            (12 * 60 + 59, "12m"),
            (60, "1m"),
            (45.9, "45s"),
            (0.4, "0s"),
            (-5, "0s"),
        ]
        for (interval, text) in cases {
            XCTAssertEqual(AuctionBadge.countdown(interval, calendar: calendar), text, "\(interval) s")
        }
    }

    func testBadgeText() {
        let open = AuctionValues(kind: .timed, endsAt: now.addingTimeInterval(2 * 86_400 + 3_700), status: .open, amount: usd(100))
        XCTAssertEqual(AuctionBadge(open, now: now, calendar: calendar).text(words, calendar: calendar), "2d 1h · $100")

        var cents = open
        cents.amount = usd(100.5)
        XCTAssertEqual(AuctionBadge(cents, now: now, calendar: calendar).text(words, calendar: calendar), "2d 1h · $100.50")

        var noCurrency = open
        noCurrency.amount = CardListing.Money(amount: 100, currency: nil)
        XCTAssertEqual(AuctionBadge(noCurrency, now: now, calendar: calendar).text(words, calendar: calendar), "2d 1h · 100")

        var noTime = open
        noTime.endsAt = nil
        let timeless = AuctionBadge(noTime, now: now, calendar: calendar)
        XCTAssertEqual(timeless.time, .unknown)
        XCTAssertEqual(timeless.text(words, calendar: calendar), "$100")
        XCTAssertEqual(AuctionBadge(AuctionValues(), now: now, calendar: calendar).text(words, calendar: calendar), "Unknown")

        let live = AuctionValues(
            kind: .live, endsAt: now.addingTimeInterval(9 * 86_400), startsAt: now.addingTimeInterval(3 * 3_600 + 600),
            status: .open, amount: usd(20))
        XCTAssertEqual(
            AuctionBadge(live, now: now, calendar: calendar).text(words, calendar: calendar), "3h 10m · $20",
            "a live sale counts to its start")
        XCTAssertEqual(AuctionBadge(live, now: now.addingTimeInterval(4 * 3_600), calendar: calendar).time, .started)
    }

    func testClosedAndEnded() {
        let closed = AuctionValues(kind: .timed, endsAt: now.addingTimeInterval(-600), status: .closed, amount: usd(140), lastRefreshedAt: now)
        let badge = AuctionBadge(closed, now: now, calendar: calendar)
        XCTAssertEqual(badge.time, .closed)
        XCTAssertEqual(badge.text(words, calendar: calendar), "Closed · $140")
        XCTAssertEqual(badge.freshness, .none, "a closed lot has no dot")

        var hidden = closed
        hidden.amount = nil
        XCTAssertEqual(AuctionBadge(hidden, now: now, calendar: calendar).text(words, calendar: calendar), "Closed", "the house hides the result")

        var closedEarly = closed
        closedEarly.endsAt = now.addingTimeInterval(3_600)
        XCTAssertEqual(AuctionBadge(closedEarly, now: now, calendar: calendar).time, .closed, "the status wins over the time")

        let past = AuctionValues(kind: .timed, endsAt: now.addingTimeInterval(-60), status: .open, amount: usd(90))
        let ended = AuctionBadge(past, now: now, calendar: calendar)
        XCTAssertEqual(ended.time, .ended, "past the end without a closed report")
        XCTAssertEqual(ended.text(words, calendar: calendar), "Ended · $90")
    }

    // MARK: - Freshness

    func testFreshnessFollowsTheCadence() {
        func dot(endsIn: TimeInterval?, refreshedAgo: TimeInterval?, status: AuctionStatus = .open) -> AuctionBadge.Freshness {
            let values = AuctionValues(
                kind: .timed, endsAt: endsIn.map { now.addingTimeInterval($0) }, status: status, amount: usd(1),
                lastRefreshedAt: refreshedAgo.map { now.addingTimeInterval(-$0) })
            return AuctionBadge(values, now: now, calendar: calendar).freshness
        }
        XCTAssertEqual(dot(endsIn: 3 * 86_400, refreshedAgo: nil), .none, "never refreshed")
        // More than 24 h before the end: every 6 h, so fresh under 12 h.
        XCTAssertEqual(dot(endsIn: 3 * 86_400, refreshedAgo: 11 * 3_600), .fresh)
        XCTAssertEqual(dot(endsIn: 3 * 86_400, refreshedAgo: 12 * 3_600), .stale)
        // 1 to 24 h: hourly.
        XCTAssertEqual(dot(endsIn: 5 * 3_600, refreshedAgo: 119 * 60), .fresh)
        XCTAssertEqual(dot(endsIn: 5 * 3_600, refreshedAgo: 121 * 60), .stale)
        // Last hour: every 5 min.
        XCTAssertEqual(dot(endsIn: 30 * 60, refreshedAgo: 9 * 60), .fresh)
        XCTAssertEqual(dot(endsIn: 30 * 60, refreshedAgo: 11 * 60), .stale)
        // Last 10 min and up to 30 min after the end: every minute.
        XCTAssertEqual(dot(endsIn: 5 * 60, refreshedAgo: 90), .fresh)
        XCTAssertEqual(dot(endsIn: 5 * 60, refreshedAgo: 150), .stale)
        XCTAssertEqual(dot(endsIn: -20 * 60, refreshedAgo: 60), .fresh)
        // Checks stop 30 min after the end: old values are stale, never fresh.
        XCTAssertEqual(dot(endsIn: -31 * 60, refreshedAgo: 10), .stale)
        XCTAssertEqual(dot(endsIn: nil, refreshedAgo: 5 * 3_600), .fresh, "no end time: the 6 h cadence")
        XCTAssertEqual(dot(endsIn: -600, refreshedAgo: 10, status: .closed), .none)
    }

    func testCadenceTable() {
        func cadence(_ values: AuctionValues) -> TimeInterval? { AuctionBadge.cadence(values, now: now, calendar: calendar) }
        func timed(_ left: TimeInterval) -> AuctionValues { AuctionValues(kind: .timed, endsAt: now.addingTimeInterval(left)) }
        XCTAssertEqual(cadence(timed(86_401)), 21_600)
        XCTAssertEqual(cadence(timed(86_400)), 3_600)
        XCTAssertEqual(cadence(timed(3_601)), 3_600)
        XCTAssertEqual(cadence(timed(3_600)), 300)
        XCTAssertEqual(cadence(timed(601)), 300)
        XCTAssertEqual(cadence(timed(600)), 60)
        XCTAssertEqual(cadence(timed(-1_799)), 60)
        XCTAssertNil(cadence(timed(-1_800)), "checks stop 30 min after the end")
        XCTAssertNil(cadence(AuctionValues(kind: .timed, endsAt: now.addingTimeInterval(9_000), status: .closed)))
        // Live: daily until 24 h before the start, hourly until 24 h after it, then no more checks.
        XCTAssertEqual(cadence(AuctionValues(kind: .live, startsAt: now.addingTimeInterval(25 * 3_600))), 86_400)
        XCTAssertEqual(cadence(AuctionValues(kind: .live, startsAt: now.addingTimeInterval(23 * 3_600))), 3_600)
        XCTAssertEqual(cadence(AuctionValues(kind: .live, startsAt: now.addingTimeInterval(-3 * 3_600))), 3_600)
        XCTAssertNil(cadence(AuctionValues(kind: .live, startsAt: now.addingTimeInterval(-25 * 3_600))))
        XCTAssertEqual(cadence(AuctionValues(kind: .live)), 86_400, "no start time: daily")
    }

    func testTickPeriod() {
        let soon = AuctionBadge(AuctionValues(kind: .timed, endsAt: now.addingTimeInterval(90)), now: now, calendar: calendar)
        XCTAssertEqual(soon.tick, 1)
        let later = AuctionBadge(AuctionValues(kind: .timed, endsAt: now.addingTimeInterval(9_000)), now: now, calendar: calendar)
        XCTAssertEqual(later.tick, 30)
        let end = now.addingTimeInterval(150)
        XCTAssertEqual(AuctionBadge.tick(anchor: end, at: now), 30)
        XCTAssertEqual(AuctionBadge.tick(anchor: end, at: now.addingTimeInterval(40)), 1, "the last two minutes")
        XCTAssertEqual(AuctionBadge.tick(anchor: end, at: now.addingTimeInterval(200)), 30, "after the end")
        XCTAssertEqual(AuctionBadge.tick(anchor: nil, at: now), 30)
    }
}
