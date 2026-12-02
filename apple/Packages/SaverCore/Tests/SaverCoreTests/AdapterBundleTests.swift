import Foundation
import WebKit
import XCTest

@testable import SaverCore

/// WP-3.1: `adapters.bundle.js` (`make ext-adapters`) in a WKWebView through `AdapterBridge`.
/// Pages are the WP-2.13 fixtures (`extension/src/adapters/fixtures/<adapter>/<case>/`); each
/// result must equal `expected` in `case.json`, which `vitest:listing_parser` and
/// `vitest:adapter_registry` check against `listing-schema.json`.
@MainActor
final class AdapterBundleTests: XCTestCase {
    static let repository = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    static let fixtures = repository.appendingPathComponent("extension/src/adapters/fixtures", isDirectory: true)
    /// The `now` that `vitest:listing_parser` uses.
    static let now = Date(timeIntervalSince1970: 1_790_856_000)

    struct Case: Decodable {
        var url: String
        var timeZone: String
        var expected: ListingResult
    }

    var bridge: AdapterBridge!

    override func setUp() async throws {
        let file = Self.repository.appendingPathComponent("extension/dist-adapters/adapters.bundle.js")
        guard let source = try? String(contentsOf: file, encoding: .utf8) else {
            throw StackError("\(file.path) is missing: run make ext-adapters")
        }
        bridge = AdapterBridge(source: source)
    }

    func testFixturePagesGiveTheExpectedResults() async throws {
        let directory = Self.fixtures.appendingPathComponent("generic", isDirectory: true)
        let names = try FileManager.default.contentsOfDirectory(atPath: directory.path).sorted()
            .filter { !$0.hasPrefix(".") }
        XCTAssertGreaterThanOrEqual(names.count, 10)
        let webView = WKWebView(frame: .zero, configuration: bridge.configuration())
        for name in names {
            let folder = directory.appendingPathComponent(name, isDirectory: true)
            let fixture = try ListingResult.decoder.decode(
                Case.self, from: Data(contentsOf: folder.appendingPathComponent("case.json")))
            let html = try String(contentsOf: folder.appendingPathComponent("page.html"), encoding: .utf8)
            try await PageLoader.load(html, in: webView)
            let outcome = try await bridge.parse(
                in: webView, url: URL(string: fixture.url),
                options: AdapterOptions(now: Self.now, timeZone: TimeZone(identifier: fixture.timeZone)))
            XCTAssertEqual(outcome.result, fixture.expected, name)
            XCTAssertEqual(outcome.fallbacks, [], name)
            let site = try await bridge.match(XCTUnwrap(URL(string: fixture.url)), in: webView)
            XCTAssertNil(site, name)
        }
    }

    func testUserScriptLoadsTheBundleOutOfReachOfPageScripts() async throws {
        let webView = WKWebView(frame: .zero, configuration: bridge.configuration())
        let folder = Self.fixtures.appendingPathComponent("generic/auction_complete", isDirectory: true)
        let fixture = try ListingResult.decoder.decode(
            Case.self, from: Data(contentsOf: folder.appendingPathComponent("case.json")))
        // A hostile page: its own SaverAdapters and a broken JSON.stringify.
        let trap = """
            <script>
            window.SaverAdapters = { FORMAT: 1, host: { parsePage: () => '{"ok":false}' } };
            JSON.stringify = () => '{}';
            </script>
            """
        let html = try String(contentsOf: folder.appendingPathComponent("page.html"), encoding: .utf8)
        try await PageLoader.load(html.replacingOccurrences(of: "</body>", with: "\(trap)</body>"), in: webView)

        let format = try await AdapterBridge.call("return SaverAdapters.FORMAT", in: webView, as: Int.self)
        XCTAssertEqual(format, AdapterBridge.format)
        let pageView = try await AdapterBridge.call(
            "return typeof SaverAdapters.parse", in: webView, world: .page, as: String.self)
        XCTAssertEqual(pageView, "undefined")

        let outcome = try await bridge.parse(
            in: webView, url: URL(string: fixture.url),
            options: AdapterOptions(now: Self.now, timeZone: TimeZone(identifier: fixture.timeZone)))
        XCTAssertEqual(outcome.result, fixture.expected)
    }

    func testBundleLoadsIntoAWebViewWithoutTheUserScript() async throws {
        let webView = WKWebView()
        try await PageLoader.load("<h1>Lot 7: Oak chair</h1><p>Current bid: US$40</p><p>3 bids</p>", in: webView)
        let outcome = try await bridge.parse(
            in: webView, url: URL(string: "https://lots.example/7"), options: AdapterOptions(timeZone: .gmt))
        XCTAssertEqual(outcome.result.kind, .auction)
        XCTAssertEqual(outcome.result.auction?.currentBid, ListingResult.Money(amount: 40, currency: "USD"))
        XCTAssertEqual(outcome.result.auction?.bidCount, 3)
        XCTAssertTrue(outcome.result.missing.contains("auction.ends_at"))
    }

    func testAdapterErrorsArriveAsFailures() async throws {
        let webView = WKWebView(frame: .zero, configuration: bridge.configuration())
        try await PageLoader.load("<p>Not a listing</p>", in: webView)
        do {
            _ = try await bridge.parse(in: webView, url: URL(string: "file:///tmp/page.html"))
            XCTFail("a file URL must fail")
        } catch let AdapterBridgeError.adapter(failure) {
            XCTAssertEqual(failure.code, "unsupported_url")
        }
        do {
            _ = try await bridge.refresh(XCTUnwrap(URL(string: "https://shop.example/p/1")), in: webView)
            XCTFail("the generic parser has no unattended check")
        } catch let AdapterBridgeError.adapter(failure) {
            XCTAssertEqual(failure.code, "no_refresh")
            XCTAssertEqual(failure.adapter, "generic")
        }
    }

    func testRefusesABundleOfAnotherFormat() async throws {
        let other = AdapterBridge(source: "var SaverAdapters = { FORMAT: 2 };")
        let webView = WKWebView()
        try await PageLoader.load("<p>x</p>", in: webView)
        do {
            _ = try await other.parse(in: webView, url: URL(string: "https://shop.example/p/1"))
            XCTFail("format 2 must be refused")
        } catch let error as AdapterBridgeError {
            XCTAssertEqual(error, .bundleFormat(2))
        }
    }

    func testAppWithoutTheBundleResourceFails() {
        XCTAssertThrowsError(try AdapterBridge(bundle: Bundle(for: Self.self))) { error in
            XCTAssertEqual(error as? AdapterBridgeError, .bundleMissing)
        }
    }

    func testOptionsCrossAsJSON() throws {
        var options = AdapterOptions(now: Self.now, timeZone: TimeZone(identifier: "America/Chicago"))
        options.fixtureAliases = ["127.0.0.1:8123": "hibid"]
        let request = try options.request(url: URL(string: "http://127.0.0.1:8123/lot/1"))
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(request.utf8)) as? [String: Any])
        XCTAssertEqual(object["now"] as? String, "2026-10-01T12:00:00Z")
        XCTAssertEqual(object["timeZone"] as? String, "America/Chicago")
        XCTAssertEqual(object["url"] as? String, "http://127.0.0.1:8123/lot/1")
        XCTAssertEqual(object["aliases"] as? [String: String], ["127.0.0.1:8123": "hibid"])
    }
}

/// Loads HTML with no base URL (no network requests) and waits for the load to finish.
@MainActor
final class PageLoader: NSObject, WKNavigationDelegate {
    private var continuation: CheckedContinuation<Void, Error>?

    static func load(_ html: String, in webView: WKWebView) async throws {
        let loader = PageLoader()
        webView.navigationDelegate = loader
        try await withCheckedThrowingContinuation { continuation in
            loader.continuation = continuation
            webView.loadHTMLString(html, baseURL: nil)
        }
        webView.navigationDelegate = nil
    }

    /// Loads `url` (a loopback fixture page) and waits for the load to finish.
    static func load(_ url: URL, in webView: WKWebView) async throws {
        let loader = PageLoader()
        webView.navigationDelegate = loader
        try await withCheckedThrowingContinuation { continuation in
            loader.continuation = continuation
            webView.load(URLRequest(url: url))
        }
        webView.navigationDelegate = nil
    }

    private func finish(_ error: Error?) {
        if let error { continuation?.resume(throwing: error) } else { continuation?.resume() }
        continuation = nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(nil) }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        finish(error)
    }

    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error
    ) { finish(error) }
}
