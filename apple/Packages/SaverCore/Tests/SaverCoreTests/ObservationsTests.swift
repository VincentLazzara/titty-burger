import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-3.7, TEST-08 (SHOP-06, DEC-08): the price section labels this app's observations with their
/// first date, marks each point refresh or visit, leaves gaps where checks did not happen, explains
/// missing history, and shows the external Keepa chart only when the device is online.
final class ObservationsTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private let endsAt = Date(timeIntervalSince1970: 1_800_000_000)

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("Observations-\(UUID().uuidString)")
        let transport = RecordingTransport(userID: EntityID(), recorder: Recorder())
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: transport.userID)
        engine = try SyncEngine(store: store, transport: transport, platform: .mac, deviceName: "mac")
    }

    override func tearDown() {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    func testLabelCountsOnlyThisAppsObservations() async throws {
        let lot = try await seedLot()
        let first = endsAt.addingTimeInterval(-72 * 3600)
        try observe(lot, at: first, 100, .ownRefresh)
        try observe(lot, at: endsAt.addingTimeInterval(-70 * 3600), 110, .visit)
        try observe(lot, at: endsAt.addingTimeInterval(-66 * 3600), 120, .ownRefresh)
        try observe(lot, at: endsAt.addingTimeInterval(-90 * 3600), 80, .external, source: "keepa")

        let page = try await XCTUnwrapAsync(try await engine.observationsPage(itemID: lot))
        let history = page.history
        XCTAssertEqual(history.coverage, .chart(since: first), "Observed by this app since the first own observation")
        XCTAssertEqual(history.recorded, 3, "an external observation is not one of this app's")
        XCTAssertEqual(history.points.map(\.kind), [.refresh, .visit, .refresh], "each point is marked refresh or visit")
        XCTAssertEqual(history.points.map(\.amount), [100, 110, 120])
        XCTAssertEqual(history.currency, "USD")
        XCTAssertEqual(page.external(online: true), .unavailable, "an auction lot has no external history")
        XCTAssertTrue(page.external(online: true).explainsMissing)

        // Points in another currency stay out of the chart but count as recorded.
        try observe(lot, at: endsAt.addingTimeInterval(-65 * 3600), 90, .ownRefresh, currency: "EUR")
        let mixed = try await XCTUnwrapAsync(try await engine.observationsPage(itemID: lot)).history
        XCTAssertEqual(mixed.currency, "EUR", "the newest observation's currency")
        XCTAssertEqual(mixed.points.count, 1)
        XCTAssertEqual(mixed.recorded, 4)
        XCTAssertEqual(mixed.coverage, .tooFew)
    }

    func testGapsFollowTheCadence() async throws {
        let lot = try await seedLot()
        let hour: TimeInterval = 3600
        // More than 24 h before the end the cadence is 6 h: 5 h apart joins, 13 h apart does not.
        try observe(lot, at: endsAt.addingTimeInterval(-72 * hour), 100, .ownRefresh)
        try observe(lot, at: endsAt.addingTimeInterval(-67 * hour), 105, .ownRefresh)
        try observe(lot, at: endsAt.addingTimeInterval(-54 * hour), 110, .ownRefresh)
        // In the last hour the cadence is 5 min: 5 min apart joins, 13 min apart does not.
        try observe(lot, at: endsAt.addingTimeInterval(-30 * 60), 150, .ownRefresh)
        try observe(lot, at: endsAt.addingTimeInterval(-25 * 60), 160, .visit)
        try observe(lot, at: endsAt.addingTimeInterval(-12 * 60), 170, .ownRefresh)

        let history = try await XCTUnwrapAsync(try await engine.observationsPage(itemID: lot)).history
        XCTAssertEqual(history.points.map(\.run), [0, 0, 1, 2, 2, 3])
        XCTAssertEqual(history.runs.map { $0.map(\.amount) }, [[100, 105], [110], [150, 160], [170]])

        // A closed lot keeps the gaps of the time when it was open.
        try await engine.setListingValue(.text("closed"), for: .status, itemID: lot)
        let closed = try await XCTUnwrapAsync(try await engine.observationsPage(itemID: lot)).history
        XCTAssertEqual(closed.points.map(\.run), [0, 0, 1, 2, 2, 3])

        // The boundary: exactly twice the interval is a gap.
        let values = AuctionValues(kind: .timed, endsAt: endsAt)
        let start = endsAt.addingTimeInterval(-72 * hour)
        XCTAssertTrue(PriceHistory.joins(start, start.addingTimeInterval(12 * hour - 1), auction: values))
        XCTAssertFalse(PriceHistory.joins(start, start.addingTimeInterval(12 * hour), auction: values))
        // After the checks stop (30 min past the end) nothing joins.
        let late = endsAt.addingTimeInterval(31 * 60)
        XCTAssertFalse(PriceHistory.joins(late, late.addingTimeInterval(1), auction: values))
        // A live sale: daily until 24 h before the start, then hourly.
        let live = AuctionValues(kind: .live, startsAt: endsAt)
        XCTAssertTrue(PriceHistory.joins(endsAt.addingTimeInterval(-72 * hour), endsAt.addingTimeInterval(-30 * hour), auction: live))
        XCTAssertTrue(PriceHistory.joins(endsAt.addingTimeInterval(-2 * hour), endsAt.addingTimeInterval(-0.5 * hour), auction: live))
        XCTAssertFalse(PriceHistory.joins(endsAt.addingTimeInterval(-2 * hour), endsAt.addingTimeInterval(0.5 * hour), auction: live))
        // Products are read only on visits: no cadence, every point stands alone.
        XCTAssertFalse(PriceHistory.joins(start, start.addingTimeInterval(1), auction: nil))
    }

    func testProductVisitsAreNeverJoined() async throws {
        let product = try await seedProduct(site: "amazon", asin: "B00NTCH52W", url: "https://www.amazon.com/dp/B00NTCH52W")
        let day: TimeInterval = 86_400
        for index in 0..<3 {
            try observe(product, at: endsAt.addingTimeInterval(Double(index) * day), Decimal(40 + index), .visit)
        }
        let history = try await XCTUnwrapAsync(try await engine.observationsPage(itemID: product)).history
        XCTAssertEqual(history.points.map(\.run), [0, 1, 2])
        XCTAssertEqual(history.points.map(\.kind), [.visit, .visit, .visit])
        XCTAssertEqual(history.coverage, .chart(since: endsAt))
    }

    func testEmptyHistoryIsExplained() async throws {
        let lot = try await seedLot()
        var page = try await XCTUnwrapAsync(try await engine.observationsPage(itemID: lot))
        XCTAssertEqual(page.history.coverage, .tooFew)
        XCTAssertEqual(page.history.recorded, 0)
        XCTAssertNil(page.history.since, "no date: \"has not recorded a price yet\"")
        XCTAssertTrue(page.history.points.isEmpty)
        XCTAssertTrue(page.external(online: true).explainsMissing)

        let at = endsAt.addingTimeInterval(-3 * 86_400)
        try observe(lot, at: at, 100, .ownRefresh)
        page = try await XCTUnwrapAsync(try await engine.observationsPage(itemID: lot))
        XCTAssertEqual(page.history.coverage, .tooFew, "one observation is no chart")
        XCTAssertEqual(page.history.recorded, 1)
        XCTAssertEqual(page.history.since, at, "\"has recorded 1 price since <date>\"")

        // A product saved with no price history and no comparables is still in the library.
        let bare = try await seedProduct(site: "amazon", asin: nil, url: "https://www.amazon.com/gp/x")
        page = try await XCTUnwrapAsync(try await engine.observationsPage(itemID: bare))
        XCTAssertEqual(page.history.recorded, 0)
        XCTAssertTrue(page.comparisons.isEmpty)
        XCTAssertEqual(page.external(online: true), .unavailable, "no ASIN: no Keepa chart")
        XCTAssertTrue(page.external(online: true).explainsMissing)
        let note = EntityID()
        try await engine.write(.items, id: note, fields: ["type": .string("note")])
        let none = try await engine.observationsPage(itemID: note)
        XCTAssertNil(none, "not a product or auction item")
    }

    func testExternalPanelOfflineBehavior() async throws {
        let product = try await seedProduct(
            site: "amazon", asin: "b00ntch52w", url: "https://www.amazon.co.uk/dp/B00NTCH52W?th=1")
        let page = try await XCTUnwrapAsync(try await engine.observationsPage(itemID: product))
        let chart = try XCTUnwrap(page.keepaChart)
        XCTAssertEqual(chart.absoluteString, "https://graph.keepa.com/pricehistory.png?asin=B00NTCH52W&domain=co.uk")
        XCTAssertEqual(page.external(online: true), .keepa(chart))
        XCTAssertFalse(page.external(online: true).explainsMissing)
        XCTAssertEqual(page.external(online: false), .needsConnection, "offline: no request, the panel says why")
        XCTAssertTrue(page.external(online: false).explainsMissing, "offline: the missing history is explained")

        XCTAssertEqual(KeepaChart.domain("https://amazon.com/dp/X"), "com")
        XCTAssertEqual(KeepaChart.domain("https://smile.amazon.de/dp/X"), "de")
        XCTAssertNil(KeepaChart.domain("https://www.amazon.com.au/dp/X"), "a store Keepa does not track")
        XCTAssertNil(KeepaChart.domain("https://notamazon.com/dp/X"))
        XCTAssertNil(KeepaChart.url(asin: "SHORT", sourceURL: "https://www.amazon.com/dp/X"))
        let hibid = try await seedProduct(site: "hibid", asin: "B00NTCH52W", url: "https://hibid.com/lot/1")
        let other = try await engine.observationsPage(itemID: hibid)
        XCTAssertNil(other?.keepaChart, "Keepa only for Amazon items")
        XCTAssertEqual(other?.external(online: true), .unavailable)
    }

    func testSearchSiteForSimilar() async throws {
        let amazon = SimilarSearch.make(site: .amazon, sourceURL: "https://www.amazon.co.uk/dp/X", title: " Oak   chair\n")
        XCTAssertEqual(amazon?.siteName, "Amazon")
        XCTAssertEqual(amazon?.url.absoluteString, "https://www.amazon.co.uk/s?k=Oak%20chair")
        XCTAssertEqual(
            SimilarSearch.make(site: .hibid, sourceURL: nil, title: "Oak chair")?.url.absoluteString,
            "https://hibid.com/lots?q=Oak%20chair")
        XCTAssertEqual(
            SimilarSearch.make(site: nil, sourceURL: "https://www.liveauctioneers.com/item/1", title: "Oak & pine")?
                .url.absoluteString,
            "https://www.liveauctioneers.com/search/?keyword=Oak%20%26%20pine")
        XCTAssertEqual(
            SimilarSearch.make(site: .hibid, sourceURL: nil, title: "C++ guide")?.url.absoluteString,
            "https://hibid.com/lots?q=C%2B%2B%20guide", "a plus sign is not read as a space")
        XCTAssertEqual(
            SimilarSearch.make(site: .amazon, sourceURL: "https://evil.example/amazon.com", title: "Chair")?.url.host(),
            "www.amazon.com")
        XCTAssertNil(SimilarSearch.make(site: .proxibid, sourceURL: nil, title: "Chair"))
        XCTAssertNil(SimilarSearch.make(site: .generic, sourceURL: "https://shop.example/x", title: "Chair"))
        XCTAssertNil(SimilarSearch.make(site: .hibid, sourceURL: nil, title: "  "))
        let long = String(repeating: "a", count: 300)
        let query = SimilarSearch.make(site: .hibid, sourceURL: nil, title: long)
            .flatMap { URLComponents(url: $0.url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value }
        XCTAssertEqual(query?.count, SimilarSearch.maxQueryLength)

        let lot = try await seedLot()
        let page = try await engine.observationsPage(itemID: lot)
        XCTAssertEqual(page?.similar?.url.absoluteString, "https://hibid.com/lots?q=Credenza")
    }

    func testModelFollowsNewObservations() async throws {
        let lot = try await seedLot()
        let model = await ObservationsModel(itemID: lot, engine: engine)
        await model.reload()
        var recorded = await model.page?.history.recorded
        XCTAssertEqual(recorded, 0)
        try observe(lot, at: endsAt.addingTimeInterval(-86_400), 100, .ownRefresh)
        await model.reload()
        recorded = await model.page?.history.recorded
        XCTAssertEqual(recorded, 1)
    }

    // MARK: - Helpers

    private func seedLot() async throws -> EntityID {
        let lot = EntityID()
        try await engine.write(
            .items, id: lot,
            fields: [
                "type": .string("auction"), "title": .string("Credenza"),
                "source_url": .string("https://hibid.com/lot/12"),
            ])
        try await engine.write(.productDetails, id: lot, fields: ["site": .string("hibid")])
        try await engine.write(
            .auctionDetails, id: lot,
            fields: [
                "kind": .string("timed"), "currency": .string("USD"),
                "observed_ends_at": .string(WireDate.string(endsAt)), "observed_status": .string("open"),
                "observed_current_bid": .number(100), "observed_at": .string(WireDate.string(Date())),
                "observed_by": .string("capture"),
            ])
        return lot
    }

    private func seedProduct(site: String, asin: String?, url: String) async throws -> EntityID {
        let product = EntityID()
        try await engine.write(
            .items, id: product,
            fields: ["type": .string("product"), "title": .string("Lamp"), "source_url": .string(url)])
        var fields: JSONMap = ["site": .string(site), "price": .number(40), "currency": .string("USD")]
        if let asin { fields["listing_id"] = .string(asin) }
        try await engine.write(.productDetails, id: product, fields: fields)
        return product
    }

    /// A row as a pull delivers it after a server `report`.
    private func observe(
        _ item: EntityID, at date: Date, _ amount: Decimal, _ kind: PriceObservationKind, currency: String = "USD",
        source: String? = "hibid"
    ) throws {
        try store.pool.write { db in
            var row = PriceObservation(
                seq: 1, itemId: item, observedAt: date, amount: amount, currency: currency, kind: kind, source: source)
            try row.insert(db)
        }
    }
}
