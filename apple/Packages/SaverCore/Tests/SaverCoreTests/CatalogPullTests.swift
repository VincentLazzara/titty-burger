import Foundation
import GRDB
import WebKit
import XCTest

@testable import SaverCore

/// WP-6.3: track a HiBid catalog and read it on the device. The catalog page and its three
/// LotSearchLotOnly pages (`extension/src/adapters/fixtures/hibid-catalog/`, synthetic until the
/// user records a catalog) come from a loopback server; no live site is contacted.
@MainActor
final class CatalogPullTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var server: ListingFixtureServer!
    private var puller: CatalogPuller!
    private var dataStoreID: UUID!
    private var pages: [Int: [String: Any]] = [:]
    private let path = "/catalog/778664/leffler-estate-auction"
    private let now = WireDate.date("2026-10-11T12:00:00Z")!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("catalog-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "Test Mac")
        server = try ListingFixtureServer()
        try await server.start()
        let recorded = try JSONSerialization.jsonObject(
            with: Data(contentsOf: CatalogBridgeTests.folder.appendingPathComponent("responses.json"))) as! [[String: Any]]
        for response in recorded {
            let number = ((response["request_body"] as! [String: Any])["variables"] as! [String: Any])["pageNumber"] as! Int
            pages[number] = response["body"] as? [String: Any]
        }
        serveCatalog()
        server.set(path, .html(try CatalogBridgeTests.page()))
        dataStoreID = UUID()
        var options = AdapterOptions(now: now, timeZone: TimeZone(identifier: "America/New_York"))
        options.fixtureAliases = [server.host: "hibid"]
        let source = try String(
            contentsOf: AdapterBundleTests.repository.appendingPathComponent("extension/dist-adapters/adapters.bundle.js"),
            encoding: .utf8)
        puller = CatalogPuller(
            engine: engine, bridge: AdapterBridge(source: source),
            dataStore: WKWebsiteDataStore(forIdentifier: dataStoreID), options: options,
            timing: ListingPageReader.Timing(poll: 0.1, limit: 6))
    }

    override func tearDown() async throws {
        await puller?.waitUntilIdle()
        puller = nil
        server?.stop()
        if let dataStoreID { try? await WKWebsiteDataStore.remove(forIdentifier: dataStoreID) }
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    /// Answers LotSearchLotOnly from `pages` by page number.
    private func serveCatalog() {
        let answers = pages.mapValues { try! JSONSerialization.data(withJSONObject: $0) }
        server.handle("/graphql") { body in
            let request = (try? JSONSerialization.jsonObject(with: Data(body.utf8))) as? [String: Any]
            let number = (request?["variables"] as? [String: Any])?["pageNumber"] as? Int ?? 0
            guard let data = answers[number] else { return .html("{}", status: 404) }
            return ListingFixtureServer.Response(contentType: "application/json", body: data)
        }
    }

    private func lots() async throws -> [AuctionLot] {
        try await engine.store.pool.read { db in try AuctionLot.order(Column("lot_number").collating(.localizedStandardCompare)).fetchAll(db) }
    }

    private func fetchAuction(_ id: EntityID) async throws -> Auction {
        try await engine.store.pool.read { db in try XCTUnwrap(Auction.fetchOne(db, key: id)) }
    }

    func testTrackSavesFirstThenReadsEveryPage() async throws {
        let id = try await puller.track(server.url(path))
        XCTAssertEqual(id, TrackerIDs.auctionID(site: .hibid, siteAuctionID: "778664"))
        let first = try await engine.outbox().first
        XCTAssertEqual(first?.entity, .auctions, "the auction row is saved before any page")
        XCTAssertEqual(first?.fields["site_auction_id"], .string("778664"))

        await puller.waitUntilIdle()
        let lots = try await lots()
        XCTAssertEqual(lots.count, 250)
        XCTAssertEqual(Set(lots.map(\.id)).count, 250)
        XCTAssertEqual(lots.first?.id, TrackerIDs.lotID(auctionID: id, key: "900000001"))
        XCTAssertEqual(lots.first?.observedCurrentBid, 5)
        XCTAssertEqual(lots.first?.currency, "USD")
        XCTAssertEqual(lots.first?.description, "Item 1 with extra spaces")
        XCTAssertNil(lots.first(where: { $0.lotNumber == "3" })?.observedCurrentBid, "no bids: no current bid")

        let auction = try await fetchAuction(id)
        XCTAssertEqual(auction.house, "United Country Burke Auction and Realty")
        XCTAssertEqual(auction.pickupText, "Thursday, October 15th from 1-6PM")
        XCTAssertEqual(auction.pickupAt, WireDate.date("2026-10-15T17:00:00Z"))
        XCTAssertEqual(auction.lotCount, 1003)
        XCTAssertNotNil(auction.lastPulledAt)
        XCTAssertNil(auction.lastPullError)
        XCTAssertEqual(auction.lastPulledBy, engine.deviceID)
    }

    func testAReadOfAnUnchangedCatalogWritesNothingAndAChangeWritesOneLot() async throws {
        let id = try await puller.track(server.url(path))
        await puller.waitUntilIdle()
        let after = try await engine.outbox().count

        // Two seconds later the same seconds-left give an end time 2 s later: not a change.
        puller.options.now = now.addingTimeInterval(2)
        puller.pull(id)
        await puller.waitUntilIdle()
        let lotOps = try await engine.outbox().dropFirst(after).filter { $0.entity == .auctionLots }
        XCTAssertEqual(lotOps.count, 0, "nothing changed")

        var page = pages[1]!
        var paged = ((page["data"] as! [String: Any])["lotSearch"] as! [String: Any])["pagedResults"] as! [String: Any]
        var results = paged["results"] as! [[String: Any]]
        var state = results[0]["lotState"] as! [String: Any]
        state["highBid"] = 75.0
        state["bidCount"] = 9
        results[0]["lotState"] = state
        paged["results"] = results
        page["data"] = ["lotSearch": ["pagedResults": paged]]
        pages[1] = page
        serveCatalog()
        let before = try await engine.outbox().count
        puller.pull(id)
        await puller.waitUntilIdle()
        let changed = try await engine.outbox().dropFirst(before).filter { $0.entity == .auctionLots }
        XCTAssertEqual(changed.count, 1)
        XCTAssertEqual(changed.first?.fields["observed_current_bid"], .number(75))
        XCTAssertNotNil(changed.first?.fields["observed_at"], "observed_at goes with an observed change")
        XCTAssertNil(changed.first?.fields["title"], "only the changed values")
    }

    func testABlockedReadOrAChallengeKeepsTheAuctionWithAnError() async throws {
        server.set("/graphql", .html("", status: 403))
        server.handle("/graphql") { _ in .html("", status: 403) }
        let id = try await puller.track(server.url(path))
        await puller.waitUntilIdle()
        var auction = try await fetchAuction(id)
        XCTAssertEqual(auction.lastPullError, "adapter_blocked")
        XCTAssertNil(auction.lastPulledAt)
        let none = try await lots()
        XCTAssertTrue(none.isEmpty)

        server.set(path, .html("<html><head><title>Just a moment...</title></head><body></body></html>", status: 503))
        puller.pull(id)
        await puller.waitUntilIdle()
        auction = try await fetchAuction(id)
        XCTAssertEqual(auction.lastPullError, "http_503")

        server.set(path, .html("<html><head><title>Just a moment...</title></head><body></body></html>"))
        puller.pull(id)
        await puller.waitUntilIdle()
        auction = try await fetchAuction(id)
        XCTAssertEqual(auction.lastPullError, "challenge")

        // Retry after the site lets the device in again.
        server.set(path, .html(try CatalogBridgeTests.page()))
        serveCatalog()
        puller.pull(id)
        await puller.waitUntilIdle()
        auction = try await fetchAuction(id)
        XCTAssertNil(auction.lastPullError)
        let all = try await lots()
        XCTAssertEqual(all.count, 250)
    }

    func testACompleteReadMarksVanishedLotsRemoved() async throws {
        let id = try await puller.track(server.url(path))
        await puller.waitUntilIdle()
        var page = pages[3]!
        var paged = ((page["data"] as! [String: Any])["lotSearch"] as! [String: Any])["pagedResults"] as! [String: Any]
        paged["results"] = Array((paged["results"] as! [[String: Any]]).dropLast())
        paged["totalCount"] = 249
        page["data"] = ["lotSearch": ["pagedResults": paged]]
        pages[3] = page
        serveCatalog()
        puller.pull(id)
        await puller.waitUntilIdle()
        let removed = try await lots().filter { $0.observedStatus == .removed }
        XCTAssertEqual(removed.map(\.lotNumber), ["250"])
    }

    func testSaveToLibraryMakesAnAuctionItem() async throws {
        let id = try await puller.track(server.url(path))
        await puller.waitUntilIdle()
        let all = try await lots()
        let lot = try XCTUnwrap(all.first)
        try await engine.write(
            .auctionLots, id: lot.id,
            fields: ["attributes": .object(["category": .string("table")]), "user_overrides": .object(["room": .string("den")])])

        let itemID = try await engine.promoteLot(lot.id)
        let again = try await engine.promoteLot(lot.id)
        XCTAssertEqual(again, itemID, "a saved lot keeps its item")
        let item = try await engine.row(.items, id: itemID)
        XCTAssertEqual(item?["type"], .string("auction"))
        XCTAssertEqual(item?["title"], .string("Lot 1 walnut side table"))
        XCTAssertEqual(item?["source_url"], .string(server.origin + "/lot/900000001"))
        let product = try await engine.row(.productDetails, id: itemID)
        XCTAssertEqual(product?["site"], .string("hibid"))
        XCTAssertEqual(product?["listing_id"], .string("900000001"))
        XCTAssertEqual(product?["shop"], .string("United Country Burke Auction and Realty"))
        let details = try await engine.row(.auctionDetails, id: itemID)
        XCTAssertEqual(details?["observed_current_bid"], .number(5))
        XCTAssertEqual(details?["observed_by"], .string("capture"))
        XCTAssertEqual(details?["pickup_text"], .string("Thursday, October 15th from 1-6PM"))
        XCTAssertEqual(details?["parent_url"], .string(server.url(path).absoluteString))
        XCTAssertEqual(details?["refresh_capability"], .string("unattended"))
        let attributes = try await engine.row(.itemAttributes, id: itemID)
        XCTAssertEqual(attributes?["attributes"], .object(["category": .string("table")]))
        XCTAssertEqual(attributes?["user_overrides"], .object(["room": .string("den")]))
        let linked = try await engine.row(.auctionLots, id: lot.id)
        XCTAssertEqual(linked?["item_id"], .string(itemID.string))
        let fill = try await engine.listingFill(itemID: itemID)
        XCTAssertEqual(fill?.state, .pending, "the cover comes from a listing read")
        _ = id
    }

    func testDueReadsFollowTheCadence() async throws {
        let id = try await puller.track(server.url(path))
        await puller.waitUntilIdle()
        let pulled = try await fetchAuction(id).lastPulledAt!
        // Twelve hours before the end, reads are hourly.
        try await engine.write(
            .auctions, id: id, fields: ["observed_ends_at": .string(WireDate.string(pulled.addingTimeInterval(12 * 3_600)))])
        let soon = try await engine.dueCatalogPulls(now: pulled.addingTimeInterval(60))
        XCTAssertTrue(soon.isEmpty, "just read")
        let hourLater = try await engine.dueCatalogPulls(now: pulled.addingTimeInterval(3_601))
        XCTAssertEqual(hourLater.map(\.id), [id])
        let failed = try await engine.dueCatalogPulls(
            now: pulled.addingTimeInterval(3_601), failedAt: [id: pulled.addingTimeInterval(3_500)])
        XCTAssertTrue(failed.isEmpty, "a failed read waits 10 minutes")
        try await engine.setAuctionHidden(id, hidden: true)
        let hidden = try await engine.dueCatalogPulls(now: pulled.addingTimeInterval(3_601))
        XCTAssertTrue(hidden.isEmpty, "hidden auctions are not read")
    }
}
