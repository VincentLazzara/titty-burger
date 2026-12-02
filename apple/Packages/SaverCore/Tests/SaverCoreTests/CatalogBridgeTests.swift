import Foundation
import WebKit
import XCTest

@testable import SaverCore

/// WP-6.2: `SaverAdapters.host.listLots` through `AdapterBridge` in a WKWebView. The catalog page
/// and three LotSearchLotOnly pages (`extension/src/adapters/fixtures/hibid-catalog/`, synthetic
/// until the user records a catalog) come from a loopback server with a fixture-host alias, so the
/// bundle's POST /graphql goes to the same origin as the page.
@MainActor
final class CatalogBridgeTests: XCTestCase {
    static let folder = AdapterBundleTests.fixtures
        .appendingPathComponent("hibid-catalog/synthetic_leffler", isDirectory: true)

    var bridge: AdapterBridge!
    var server: ListingFixtureServer!

    override func setUp() async throws {
        let file = AdapterBundleTests.repository.appendingPathComponent("extension/dist-adapters/adapters.bundle.js")
        guard let source = try? String(contentsOf: file, encoding: .utf8) else {
            throw StackError("\(file.path) is missing: run make ext-adapters")
        }
        bridge = AdapterBridge(source: source)
        server = try ListingFixtureServer()
        try await server.start()
    }

    override func tearDown() async throws {
        server?.stop()
    }

    /// The recorded page without its scripts (except the page data) and styles, so the test makes no network
    /// request.
    static func page() throws -> String {
        let html = try String(contentsOf: folder.appendingPathComponent("page.html"), encoding: .utf8)
        return html
            .replacingOccurrences(
                of: #"<script(?![^>]*id="hibid-state")[^>]*>[\s\S]*?</script>"#, with: "", options: .regularExpression)
            .replacingOccurrences(of: #"<link[^>]*>"#, with: "", options: .regularExpression)
            // Images and styles stay, but only this origin may load anything.
            .replacingOccurrences(
                of: "<head>",
                with: #"<head><meta http-equiv="Content-Security-Policy" content="default-src 'self'">"#)
    }

    func testListLotsReadsEveryPageOfTheCatalog() async throws {
        let html = try Self.page()
        let recorded = try JSONSerialization.jsonObject(
            with: Data(contentsOf: Self.folder.appendingPathComponent("responses.json"))) as! [[String: Any]]
        var pages: [Int: Data] = [:]
        for response in recorded {
            let request = response["request_body"] as! [String: Any]
            let number = (request["variables"] as! [String: Any])["pageNumber"] as! Int
            pages[number] = try JSONSerialization.data(withJSONObject: response["body"]!)
        }
        let answers = pages
        server.set("/catalog/778664/leffler-estate-auction", .html(html))
        server.handle("/graphql") { body in
            let request = (try? JSONSerialization.jsonObject(with: Data(body.utf8))) as? [String: Any]
            let number = (request?["variables"] as? [String: Any])?["pageNumber"] as? Int ?? 0
            guard let data = answers[number] else { return .html("{}", status: 404) }
            return ListingFixtureServer.Response(contentType: "application/json", body: data)
        }

        let url = server.url("/catalog/778664/leffler-estate-auction")
        var options = AdapterOptions(
            now: ISO8601DateFormatter().date(from: "2026-10-11T12:00:00Z"),
            timeZone: TimeZone(identifier: "America/New_York"))
        options.fixtureAliases = [server.host: "hibid"]
        let webView = WKWebView(frame: .zero, configuration: bridge.configuration())
        try await PageLoader.load(url, in: webView)

        let matched = try await bridge.matchCatalog(url, in: webView, options: options)
        XCTAssertEqual(matched, .hibid)
        let detected = try await bridge.detectCatalog(in: webView, url: url, options: options)
        XCTAssertEqual(detected, .hibid)

        var all: [AuctionCatalogPage] = []
        for number in 1...25 {
            let page = try await bridge.listLots(page: number, in: webView, url: url, options: options)
            all.append(page)
            if !page.hasMore { break }
        }
        XCTAssertEqual(all.map(\.lots.count), [100, 100, 50])
        XCTAssertEqual(Set(all.flatMap { $0.lots.map(\.siteLotId) }).count, 250)
        let auction = try XCTUnwrap(all.first?.auction)
        XCTAssertEqual(auction.pickupText, "Thursday, October 15th from 1-6PM")
        XCTAssertEqual(auction.house, "United Country Burke Auction and Realty")
        XCTAssertEqual(auction.lotCount, 1003)
        XCTAssertEqual(auction.endsAt, "2026-10-12T23:00:00Z")
        XCTAssertNil(all[1].auction)
        let first = try XCTUnwrap(all.first?.lots.first)
        XCTAssertEqual(first.lotNumber, "1")
        XCTAssertEqual(first.currentBid, ListingResult.Money(amount: 5, currency: "USD"))
        XCTAssertEqual(first.url, server.origin + "/lot/900000001")
        XCTAssertEqual(server.receivedBodies.filter { $0.path == "/graphql" }.count, 3)
    }

    func testABlockedCatalogIsAnAdapterFailure() async throws {
        server.set("/catalog/778664/x", .html(try Self.page()))
        server.set("/graphql", .html("", status: 403))
        let url = server.url("/catalog/778664/x")
        var options = AdapterOptions()
        options.fixtureAliases = [server.host: "hibid"]
        let webView = WKWebView(frame: .zero, configuration: bridge.configuration())
        try await PageLoader.load(url, in: webView)
        do {
            _ = try await bridge.listLots(page: 1, in: webView, url: url, options: options)
            XCTFail("expected a failure")
        } catch let AdapterBridgeError.adapter(failure) {
            XCTAssertEqual(failure.code, "blocked")
            XCTAssertEqual(failure.status, 403)
        }
    }
}
