import CryptoKit
import Foundation
import GRDB
import ImageIO
import UniformTypeIdentifiers
import WebKit
import XCTest

@testable import SaverCore

/// WP-3.10: track a listing by URL. Recorded pages (`extension/src/adapters/fixtures/`) come from a
/// loopback server; no live site is contacted. The item and its outbox rows exist before the read;
/// the read writes the values, the cover bytes and an `auction_details` create with `observed_*`.
@MainActor
final class ListingCaptureTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var server: ListingFixtureServer!
    private var filler: ListingFiller!
    private var dataStoreID: UUID!
    private let png = ListingCaptureTests.makePNG(width: 64, height: 48)

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("listing-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "Test Mac")
        server = try ListingFixtureServer()
        try await server.start()
        dataStoreID = UUID()
        filler = ListingFiller(
            engine: engine, bridge: try Self.bridge(), dataStore: WKWebsiteDataStore(forIdentifier: dataStoreID),
            options: AdapterOptions(timeZone: TimeZone(identifier: "America/Chicago")),
            timing: ListingPageReader.Timing(poll: 0.2, limit: 6))
    }

    override func tearDown() async throws {
        await filler?.waitUntilIdle()
        filler = nil
        server?.stop()
        if let dataStoreID { try? await WKWebsiteDataStore.remove(forIdentifier: dataStoreID) }
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - Save first, then fill

    func testSaveFirstThenFillAnAuctionLot() async throws {
        try serveFixture("generic/auction_complete", at: "/lots/123")
        server.set("/photos/123-1-full.jpg", .init(contentType: "image/png", body: png))
        let url = server.url("/lots/123")

        let id = try await track(url)
        let saved = try await row(.items, id)
        XCTAssertEqual(saved["type"]?.stringValue, "product", "the registry has no site for this URL")
        XCTAssertEqual(saved["source_url"]?.stringValue, url.absoluteString)
        XCTAssertEqual(saved["source_domain"]?.stringValue, "127.0.0.1")
        XCTAssertEqual(saved["captured_by"]?.stringValue, "mac")
        let firstOps = try await engine.outbox().map(\.entity)
        XCTAssertEqual(Array(firstOps.prefix(2)), [.items, .productDetails], "saved before the read")

        await filler.waitUntilIdle()
        let fill = try await engine.listingFill(itemID: id)
        XCTAssertEqual(fill?.state, .done)
        XCTAssertNil(fill?.lastError)

        let item = try await row(.items, id)
        XCTAssertEqual(item["title"]?.stringValue, "Lot 123: Mid-Century Walnut Credenza")
        let coverID = try XCTUnwrap(item["cover_asset_id"]?.stringValue.flatMap(EntityID.init))
        let cover = try await row(.assets, coverID)
        XCTAssertEqual(cover["role"]?.stringValue, "original")
        XCTAssertEqual(cover["acquisition"]?.stringValue, "background_fetch")
        XCTAssertEqual(cover["sha256"]?.stringValue, Self.sha256(png), "the served bytes, unchanged")
        XCTAssertEqual(cover["mime"]?.stringValue, "image/png")
        XCTAssertEqual(cover["source_image_url"]?.stringValue, server.url("/photos/123-1-full.jpg").absoluteString)
        XCTAssertEqual(cover["width"], .number(64))
        let local = try await engine.hasLocalBytes(assetID: coverID)
        XCTAssertTrue(local)
        let assets = try await engine.rows(.assets).filter { $0["item_id"]?.stringValue == id.string }
        XCTAssertEqual(Set(assets.compactMap { $0["role"]?.stringValue }), ["original", "thumbnail"])
        XCTAssertFalse(assets.contains { $0["role"]?.stringValue == "screenshot" })

        let product = try await row(.productDetails, id)
        XCTAssertEqual(product["site"]?.stringValue, "generic")
        XCTAssertEqual(product["shop"]?.stringValue, "Smith Auctions Online")
        XCTAssertEqual(product["gallery"], .array([.string(coverID.string)]))
        XCTAssertEqual(product["price"] ?? .null, .null, "missing price stays empty")

        let auction = try await row(.auctionDetails, id)
        XCTAssertEqual(auction["house"]?.stringValue, "Smith Auctions LLC")
        XCTAssertEqual(auction["lot_number"]?.stringValue, "123")
        XCTAssertEqual(auction["pickup_location"]?.stringValue, "1200 Main St, Springfield, IL 62701")
        XCTAssertEqual(auction["currency"]?.stringValue, "USD")
        XCTAssertEqual(auction["observed_current_bid"], .number(100))
        XCTAssertEqual(auction["observed_bid_count"], .number(7))
        XCTAssertEqual(auction["observed_ends_at"]?.stringValue.flatMap(WireDate.date), WireDate.date("2026-10-04T23:05:00Z"))
        XCTAssertEqual(auction["observed_starts_at"] ?? .null, .null, "missing start stays empty")
        XCTAssertEqual(auction["observed_status"]?.stringValue, "open")
        XCTAssertEqual(auction["observed_by"]?.stringValue, "capture")
        XCTAssertNotEqual(auction["observed_at"] ?? .null, .null)
        XCTAssertEqual(auction["user_overrides"] ?? .null, .null)

        let ops = try await engine.outbox()
        let create = try XCTUnwrap(ops.first { $0.entity == .auctionDetails })
        XCTAssertEqual(ops.filter { $0.entity == .auctionDetails }.count, 1, "observed values go in the create only")
        XCTAssertNotNil(create.fields["observed_current_bid"])
        for field in ["raw_snapshot", "last_checked_at", "refresh_state", "next_refresh_at", "user_overrides"] {
            XCTAssertNil(create.fields[field], field)
        }

        let summary = try await summary(id)
        XCTAssertEqual(summary.fill, .done)
        XCTAssertTrue(summary.isAuction)
        XCTAssertEqual(summary.currentBid, ListingResult.Money(amount: 100, currency: "USD"))
        XCTAssertNil(summary.startsAt)
        XCTAssertNil(summary.price)
        XCTAssertNotNil(summary.readAt)
    }

    func testProductPageWritesPriceAndNoAuctionRow() async throws {
        try serveFixture("generic/jsonld_product_complete", at: "/products/oak-side-table")
        server.set("/img/table-1.jpg", .init(contentType: "image/png", body: png))
        let id = try await track(server.url("/products/oak-side-table"))
        await filler.waitUntilIdle()

        let product = try await row(.productDetails, id)
        XCTAssertEqual(product["price"], .number(129))
        XCTAssertEqual(product["currency"]?.stringValue, "EUR")
        XCTAssertEqual(product["listing_id"]?.stringValue, "NW-4410")
        let auction = try await engine.row(.auctionDetails, id: id)
        XCTAssertNil(auction)
        let summary = try await summary(id)
        XCTAssertFalse(summary.isAuction)
        XCTAssertEqual(summary.price, ListingResult.Money(amount: 129, currency: "EUR"))
    }

    // MARK: - Registry

    /// The site adapters come from the registry in the bundle (WP-3.2, WP-4.5, WP-4.6). Their
    /// recorded lot pages are served on the loopback host, which a fixture alias maps to the site.
    /// Content rules block every other host, so the pages' own scripts and images stay offline.
    func testSiteAdaptersFromTheRegistryFillLots() async throws {
        filler.testRules = try await Self.loopbackOnlyRules()
        filler.testImageHosts = ["127.0.0.1"]
        let cases = [
            ("hibid", "hibid/timed_lot"), ("liveauctioneers", "liveauctioneers/timed_lot"),
            ("proxibid", "proxibid/page_timed_days_left"),
        ]
        var ran = 0
        for (site, name) in cases {
            let folder = AdapterBundleTests.fixtures.appendingPathComponent(name, isDirectory: true)
            guard FileManager.default.fileExists(atPath: folder.appendingPathComponent("case.json").path) else { continue }
            let fixture = try ListingResult.decoder.decode(
                SiteCase.self, from: Data(contentsOf: folder.appendingPathComponent("case.json")))
            let path = try XCTUnwrap(URL(string: fixture.url)).path
            try serveFixture(name, at: path)
            try serveResponses(folder)
            var options = AdapterOptions(
                now: fixture.now.flatMap(WireDate.date), timeZone: TimeZone(identifier: fixture.timeZone))
            options.fixtureAliases = [server.host: site]
            filler.options = options

            let id = try await track(server.url(path))
            let type = try await row(.items, id)["type"]?.stringValue
            XCTAssertEqual(type, "auction", name)
            await filler.waitUntilIdle()
            let fill = try await engine.listingFill(itemID: id)
            XCTAssertEqual(fill?.state, .done, name)
            let expected = try XCTUnwrap(fixture.expected.auction, name)
            let item = try await row(.items, id)
            XCTAssertEqual(item["title"]?.stringValue, fixture.expected.title, name)
            let product = try await row(.productDetails, id)
            XCTAssertEqual(product["site"]?.stringValue, site, name)
            XCTAssertEqual(product["listing_id"]?.stringValue, fixture.expected.listingId, name)
            let auction = try await row(.auctionDetails, id)
            XCTAssertEqual(auction["lot_number"]?.stringValue, expected.lotNumber, name)
            XCTAssertEqual(auction["house"]?.stringValue, expected.house, name)
            XCTAssertEqual(auction["pickup_location"]?.stringValue, expected.pickupLocation, name)
            XCTAssertEqual(auction["refresh_capability"]?.stringValue, "unattended", name)
            XCTAssertEqual(auction["observed_by"]?.stringValue, "capture", name)
            let bid = expected.currentBid.map { JSONValue.number(NSDecimalNumber(decimal: $0.amount).doubleValue) }
            XCTAssertEqual(auction["observed_current_bid"] ?? .null, bid ?? .null, name)
            XCTAssertEqual(
                auction["observed_ends_at"]?.stringValue.flatMap(WireDate.date), expected.endsAt.flatMap(WireDate.date), name)
            XCTAssertEqual(fill?.lastError, ListingReadFailure.coverFailedCode, "\(name): the CDN image stays offline")
            ran += 1
        }
        XCTAssertGreaterThanOrEqual(ran, 2, "HiBid and LiveAuctioneers fixtures")
        XCTAssertTrue(server.received.contains { $0.path == "/graphql" }, "the site check ran after the page read")
        XCTAssertTrue(server.received.allSatisfy { !$0.path.contains("img.axd") })
    }

    // MARK: - Failures

    func testBlockedPageKeepsTheItemAndRetryFillsIt() async throws {
        server.set("/lots/123", .html("<title>Access denied</title><p>Forbidden</p>", status: 403))
        server.set("/photos/123-1-full.jpg", .init(contentType: "image/png", body: png))
        let id = try await track(server.url("/lots/123"))
        await filler.waitUntilIdle()

        let failed = try await engine.listingFill(itemID: id)
        XCTAssertEqual(failed?.state, .failed)
        XCTAssertEqual(failed?.lastError, "http_403")
        XCTAssertEqual(failed?.attempts, 1)
        let item = try await row(.items, id)
        XCTAssertEqual(item["title"] ?? .null, .null, "the item stays, with no value from the error page")
        let auction = try await engine.row(.auctionDetails, id: id)
        XCTAssertNil(auction)
        let summary = try await summary(id)
        XCTAssertEqual(summary.fill, .failed(.http(403)))
        XCTAssertFalse(summary.hasValues)
        let due = try await engine.dueListingFills(now: Date())
        XCTAssertEqual(due.count, 0, "no automatic read within 10 min")

        try serveFixture("generic/auction_complete", at: "/lots/123")
        await filler.retry(id)
        await filler.waitUntilIdle()
        let state = try await engine.listingFill(itemID: id)?.state
        XCTAssertEqual(state, .done)
        let bid = try await row(.auctionDetails, id)["observed_current_bid"]
        XCTAssertEqual(bid, .number(100))
    }

    func testChallengePageFails() async throws {
        server.set(
            "/lots/9",
            .html("<html><head><title>Just a moment...</title></head><body><form id=\"challenge-form\"></form></body></html>"))
        let id = try await track(server.url("/lots/9"))
        await filler.waitUntilIdle()
        let code = try await engine.listingFill(itemID: id)?.lastError
        XCTAssertEqual(code, "challenge")
        let auction = try await engine.row(.auctionDetails, id: id)
        XCTAssertNil(auction)
        let title = try await row(.items, id)["title"]
        XCTAssertEqual(title ?? .null, .null)
    }

    func testCoverThatFailsIsAMissingValue() async throws {
        try serveFixture("generic/auction_complete", at: "/lots/123")
        let id = try await track(server.url("/lots/123"))
        await filler.waitUntilIdle()
        let fill = try await engine.listingFill(itemID: id)
        XCTAssertEqual(fill?.state, .done)
        XCTAssertEqual(fill?.lastError, ListingReadFailure.coverFailedCode)
        let cover = try await row(.items, id)["cover_asset_id"]
        XCTAssertEqual(cover ?? .null, .null)
        let assets = try await engine.rows(.assets)
        XCTAssertTrue(assets.isEmpty, "nothing in place of the image")
        let summary = try await summary(id)
        XCTAssertTrue(summary.coverFailed)
    }

    // MARK: - User values

    func testUserTitleAndOverridesStay() async throws {
        try serveFixture("generic/auction_complete", at: "/lots/123")
        let id = try await engine.trackListing(url: server.url("/lots/123"), site: nil)
        try await engine.write(.items, id: id, fields: ["title": .string("My credenza")])
        let overrides: JSONValue = .object(["ends_at": .string("2026-10-05T01:00:00.000Z")])
        try await engine.write(.auctionDetails, id: id, fields: ["user_overrides": overrides])

        await filler.runDue()
        await filler.waitUntilIdle()
        let state = try await engine.listingFill(itemID: id)?.state
        XCTAssertEqual(state, .done)
        let title = try await row(.items, id)["title"]?.stringValue
        XCTAssertEqual(title, "My credenza")
        let auction = try await row(.auctionDetails, id)
        XCTAssertEqual(auction["user_overrides"], overrides)
        XCTAssertEqual(auction["house"]?.stringValue, "Smith Auctions LLC", "empty descriptive fields fill")
        XCTAssertEqual(auction["observed_current_bid"] ?? .null, .null, "observed values only in a create")
        let summary = try await summary(id)
        XCTAssertEqual(summary.endsAt, WireDate.date("2026-10-05T01:00:00.000Z"))
        XCTAssertEqual(summary.edited, ["ends_at"])
    }

    func testDoneItemIsNotFilledAgain() async throws {
        try serveFixture("generic/auction_complete", at: "/lots/123")
        let id = try await track(server.url("/lots/123"))
        await filler.waitUntilIdle()
        let ops = try await engine.outbox().count
        let loads = server.received.filter { $0.path == "/lots/123" }.count

        await filler.retry(id)
        await filler.runDue()
        await filler.waitUntilIdle()
        let after = try await engine.outbox().count
        XCTAssertEqual(after, ops)
        XCTAssertEqual(server.received.filter { $0.path == "/lots/123" }.count, loads, "no second read")
        let state = try await engine.listingFill(itemID: id)?.state
        XCTAssertEqual(state, .done)
    }

    func testInterruptedReadRunsAgainAtLaunch() async throws {
        try serveFixture("generic/auction_complete", at: "/lots/123")
        let id = try await engine.trackListing(url: server.url("/lots/123"), site: nil)
        _ = try await engine.beginListingRead(itemID: id)
        let due = try await engine.dueListingFills(now: Date())
        XCTAssertEqual(due.count, 0)
        await filler.runDue()
        await filler.waitUntilIdle()
        let state = try await engine.listingFill(itemID: id)?.state
        XCTAssertEqual(state, .done)
    }

    // MARK: - Shared URLs (iPhone)

    func testSharedURLsOfThisDeviceAreClassified() async throws {
        filler.testRules = try await Self.loopbackOnlyRules()
        filler.testImageHosts = ["127.0.0.1"]
        let lotPath = "/lot/322566408/kitchenaid-mixer-with-cover"
        try serveFixture("hibid/timed_lot", at: lotPath)
        var options = AdapterOptions(now: WireDate.date("2026-10-12T21:08:39Z"), timeZone: TimeZone(identifier: "America/New_York"))
        options.fixtureAliases = [server.host: "hibid"]
        filler.options = options
        let lot = EntityID()
        let article = EntityID()
        for (id, path) in [(lot, lotPath), (article, "/news/1")] {
            try await engine.saveCapture(
                Capture(
                    itemID: id,
                    item: [
                        "type": .string("bookmark"), "captured_by": .string("share"),
                        "source_url": .string(server.url(path).absoluteString), "title": .string("Shared page"),
                    ]))
        }
        await filler.discoverShared()
        var lotState = try await engine.listingFill(itemID: lot)?.state
        var articleState = try await engine.listingFill(itemID: article)?.state
        XCTAssertEqual(lotState, .pending)
        XCTAssertEqual(articleState, .notListing)
        let articleSummary = try await engine.listingSummary(itemID: article)
        XCTAssertNil(articleSummary)

        await filler.runDue()
        await filler.waitUntilIdle()
        lotState = try await engine.listingFill(itemID: lot)?.state
        XCTAssertEqual(lotState, .done)
        let item = try await row(.items, lot)
        XCTAssertEqual(item["title"]?.stringValue, "Shared page", "the shared title stays")
        XCTAssertEqual(item["type"]?.stringValue, "bookmark")
        let bids = try await row(.auctionDetails, lot)["observed_bid_count"]
        XCTAssertEqual(bids, .number(46))
        let articleProduct = try await engine.row(.productDetails, id: article)
        XCTAssertNil(articleProduct)

        await filler.discoverShared()
        articleState = try await engine.listingFill(itemID: article)?.state
        XCTAssertEqual(articleState, .notListing, "asked once")
    }

    func testFailureCodesRoundTrip() {
        for failure in [ListingReadFailure.http(403), .challenge, .noValues, .network, .adapter("invalid_result")] {
            XCTAssertEqual(ListingReadFailure(code: failure.code), failure)
        }
        XCTAssertNil(ListingReadFailure(code: "something_new"))
    }

    // MARK: - Helpers

    /// Recorded API answers (`responses.json`) at their paths, for the site check.
    private func serveResponses(_ folder: URL) throws {
        let file = folder.appendingPathComponent("responses.json")
        guard let data = try? Data(contentsOf: file),
            let responses = try JSONSerialization.jsonObject(with: data) as? [[String: Any]]
        else { return }
        for response in responses {
            guard let url = (response["url"] as? String).flatMap(URL.init(string:)), let body = response["body"] else {
                continue
            }
            server.set(
                url.path,
                .init(
                    status: response["status"] as? Int ?? 200, contentType: "application/json",
                    body: try JSONSerialization.data(withJSONObject: body)))
        }
    }

    private func track(_ url: URL) async throws -> EntityID {
        let ids = try await filler.track([url])
        return try XCTUnwrap(ids.first)
    }

    private func row(_ entity: SyncEntity, _ id: EntityID) async throws -> JSONMap {
        let row = try await engine.row(entity, id: id)
        return try XCTUnwrap(row, "\(entity.rawValue) \(id.string)")
    }

    private func summary(_ id: EntityID) async throws -> ListingSummary {
        let summary = try await engine.listingSummary(itemID: id)
        return try XCTUnwrap(summary)
    }

    private func serveFixture(_ name: String, at path: String) throws {
        let folder = AdapterBundleTests.fixtures.appendingPathComponent(name, isDirectory: true)
        server.set(path, .init(body: try Data(contentsOf: folder.appendingPathComponent("page.html"))))
    }

    struct SiteCase: Decodable {
        var url: String
        var timeZone: String
        var now: String?
        var expected: ListingResult
    }

    static func bridge() throws -> AdapterBridge {
        let file = AdapterBundleTests.repository.appendingPathComponent("extension/dist-adapters/adapters.bundle.js")
        guard let source = try? String(contentsOf: file, encoding: .utf8) else {
            throw StackError("\(file.path) is missing: run make ext-adapters")
        }
        return AdapterBridge(source: source)
    }

    /// Blocks every load that is not from the loopback fixture server.
    static func loopbackOnlyRules() async throws -> WKContentRuleList {
        let json = #"""
            [{"trigger": {"url-filter": ".*"}, "action": {"type": "block"}},
             {"trigger": {"url-filter": "^http://127\\.0\\.0\\.1[:/]"}, "action": {"type": "ignore-previous-rules"}}]
            """#
        let store = try XCTUnwrap(WKContentRuleListStore.default())
        return try await withCheckedThrowingContinuation { continuation in
            store.compileContentRuleList(forIdentifier: "saver-tests-loopback", encodedContentRuleList: json) { list, error in
                if let list { continuation.resume(returning: list) } else { continuation.resume(throwing: error ?? StackError("rules")) }
            }
        }
    }

    static func makePNG(width: Int, height: Int) -> Data {
        let context = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.setFillColor(red: 0.6, green: 0.3, blue: 0.1, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let data = NSMutableData()
        let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, context.makeImage()!, nil)
        CGImageDestinationFinalize(destination)
        return data as Data
    }

    static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
