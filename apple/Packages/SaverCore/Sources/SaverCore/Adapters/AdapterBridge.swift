import Foundation
import WebKit

/// Runs `adapters.bundle.js` (`make ext-adapters`) in a WKWebView, in its own content world: it
/// shares the page's DOM, but page scripts cannot reach it. Requests and results cross as JSON.
@MainActor
public final class AdapterBridge {
    public static let resourceName = "adapters.bundle"
    public static let contentWorld = WKContentWorld.world(name: "saver-adapters")
    /// `FORMAT` in `extension/src/adapters/index.ts`.
    public static let format = 1

    public let source: String

    public init(source: String) {
        self.source = source
    }

    /// The bundle that the SaverMac and SaveriOS build phase copies into the app resources.
    public convenience init(bundle: Bundle) throws {
        guard let url = bundle.url(forResource: Self.resourceName, withExtension: "js") else {
            throw AdapterBridgeError.bundleMissing
        }
        self.init(source: try String(contentsOf: url, encoding: .utf8))
    }

    public var userScript: WKUserScript {
        WKUserScript(source: source, injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: Self.contentWorld)
    }

    /// Keep page JavaScript on: without it WebKit leaves `<script>` elements (JSON-LD, page state)
    /// out of the DOM.
    public func configuration(dataStore: WKWebsiteDataStore? = nil) -> WKWebViewConfiguration {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.addUserScript(userScript)
        if let dataStore { configuration.websiteDataStore = dataStore }
        return configuration
    }

    /// The site adapter for `url`, or nil when the generic parser applies.
    public func match(_ url: URL, in webView: WKWebView, options: AdapterOptions = AdapterOptions()) async throws
        -> ListingSite?
    {
        try await prepare(webView)
        let value = try await Self.call(
            "return SaverAdapters.host.match(request)", arguments: ["request": try options.request(url: url)],
            in: webView, as: String.self)
        return value.map(ListingSite.init(rawValue:))
    }

    /// Parses the page loaded in `webView`. `url` is the listing URL (default: the page URL); pass it
    /// when the page came from `loadHTMLString`.
    public func parse(in webView: WKWebView, url: URL? = nil, options: AdapterOptions = AdapterOptions())
        async throws -> AdapterOutcome
    {
        try await run("SaverAdapters.host.parsePage(request)", in: webView, request: options.request(url: url))
    }

    /// Unattended check of `url` with the page's own `fetch`, as the page would send it. Load a page
    /// of the same site first; a request to another origin needs CORS.
    public func refresh(_ url: URL, in webView: WKWebView, options: AdapterOptions = AdapterOptions())
        async throws -> AdapterOutcome
    {
        try await run("SaverAdapters.host.refresh(request)", in: webView, request: options.request(url: url))
    }

    /// WP-6.2: the site whose catalog reader takes `url`, without loading it.
    public func matchCatalog(_ url: URL, in webView: WKWebView, options: AdapterOptions = AdapterOptions())
        async throws -> ListingSite?
    {
        try await prepare(webView)
        let value = try await Self.call(
            "return SaverAdapters.host.matchCatalog(request)",
            arguments: ["request": try options.request(url: url)], in: webView, as: String.self)
        return value.map(ListingSite.init(rawValue:))
    }

    /// WP-6.2: the site when the page loaded in `webView` is a catalog (also on a house's own domain).
    public func detectCatalog(in webView: WKWebView, url: URL? = nil, options: AdapterOptions = AdapterOptions())
        async throws -> ListingSite?
    {
        try await prepare(webView)
        let value = try await Self.call(
            "return SaverAdapters.host.detectCatalog(request)",
            arguments: ["request": try options.request(url: url)], in: webView, as: String.self)
        return value.map(ListingSite.init(rawValue:))
    }

    /// WP-6.2: one page (1-based) of the catalog loaded in `webView`, read with the page's own `fetch`.
    public func listLots(
        page: Int, in webView: WKWebView, url: URL? = nil, options: AdapterOptions = AdapterOptions()
    ) async throws -> AuctionCatalogPage {
        try await prepare(webView)
        let request = try options.request(url: url, extra: ["page": page])
        let body = "return await SaverAdapters.host.listLots(request)"
        guard let text = try await Self.call(body, arguments: ["request": request], in: webView, as: String.self)
        else { throw AdapterBridgeError.malformedResponse("not a string") }
        let envelope: CatalogEnvelope
        do {
            envelope = try ListingResult.decoder.decode(CatalogEnvelope.self, from: Data(text.utf8))
        } catch {
            throw AdapterBridgeError.malformedResponse(String(describing: error))
        }
        if let result = envelope.result, envelope.ok { return result }
        if let failure = envelope.error, !envelope.ok { throw AdapterBridgeError.adapter(failure) }
        throw AdapterBridgeError.malformedResponse(text)
    }

    private func run(_ call: String, in webView: WKWebView, request: String) async throws -> AdapterOutcome {
        try await prepare(webView)
        let body = "return await \(call)"
        guard let text = try await Self.call(body, arguments: ["request": request], in: webView, as: String.self)
        else { throw AdapterBridgeError.malformedResponse("not a string") }
        let envelope: Envelope
        do {
            envelope = try ListingResult.decoder.decode(Envelope.self, from: Data(text.utf8))
        } catch {
            throw AdapterBridgeError.malformedResponse(String(describing: error))
        }
        if let result = envelope.result, envelope.ok {
            return AdapterOutcome(result: result, fallbacks: envelope.fallbacks ?? [])
        }
        if let failure = envelope.error, !envelope.ok { throw AdapterBridgeError.adapter(failure) }
        throw AdapterBridgeError.malformedResponse(text)
    }

    /// Loads the bundle into a web view made without `configuration()`.
    private func prepare(_ webView: WKWebView) async throws {
        let probe = "return typeof SaverAdapters === 'object' ? SaverAdapters.FORMAT : null"
        var format = try await Self.call(probe, in: webView, as: Int.self)
        if format == nil {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                webView.__evaluateJavaScript(source + "\n;0", inFrame: nil, in: Self.contentWorld) { _, error in
                    if let error { continuation.resume(throwing: error) } else { continuation.resume() }
                }
            }
            format = try await Self.call(probe, in: webView, as: Int.self)
        }
        guard format == Self.format else { throw AdapterBridgeError.bundleFormat(format) }
    }

    /// `callAsyncJavaScript` in `world` through the Objective-C method: the Swift async and Result
    /// forms are in libswiftWebKit, which the iOS 26 SDK links and iOS 17 and 18 do not have.
    static func call<T: Sendable>(
        _ body: String, arguments: [String: String] = [:], in webView: WKWebView,
        world: WKContentWorld = contentWorld, as type: T.Type
    ) async throws -> T? {
        try await withCheckedThrowingContinuation { continuation in
            webView.__callAsyncJavaScript(body, arguments: arguments, inFrame: nil, in: world) { value, error in
                if let error {
                    continuation.resume(throwing: error)
                } else {
                    continuation.resume(returning: value as? T)
                }
            }
        }
    }

    private struct Envelope: Decodable {
        var ok: Bool
        var result: ListingResult?
        var fallbacks: [AdapterFailure]?
        var error: AdapterFailure?
    }

    private struct CatalogEnvelope: Decodable {
        var ok: Bool
        var result: AuctionCatalogPage?
        var error: AdapterFailure?
    }
}

/// Values the host injects into the bundle.
public struct AdapterOptions: Sendable {
    /// Defaults: the web view's clock and zone.
    public var now: Date?
    public var timeZone: TimeZone?
    #if DEBUG
        /// Fixture-host aliases: a loopback `host:port` mapped to a site id (debug builds only).
        public var fixtureAliases: [String: String] = [:]
    #endif

    public init(now: Date? = nil, timeZone: TimeZone? = nil) {
        self.now = now
        self.timeZone = timeZone
    }

    func request(url: URL?, extra: [String: Any] = [:]) throws -> String {
        var object: [String: Any] = extra
        if let url { object["url"] = url.absoluteString }
        if let now { object["now"] = ISO8601DateFormatter().string(from: now) }
        if let timeZone { object["timeZone"] = timeZone.identifier }
        #if DEBUG
            if !fixtureAliases.isEmpty { object["aliases"] = fixtureAliases }
        #endif
        return String(decoding: try JSONSerialization.data(withJSONObject: object), as: UTF8.self)
    }
}

public struct AdapterOutcome: Equatable, Sendable {
    public var result: ListingResult
    /// Site adapters that failed during capture before the generic parser filled in (diagnostics).
    public var fallbacks: [AdapterFailure]
}

/// An `AdapterError` from the bundle. Codes: `unsupported_url`, `no_refresh`, `network`, `http`,
/// `adapter`, `invalid_result`, `challenge`, `blocked`.
public struct AdapterFailure: Codable, Equatable, Sendable, Error {
    public var code: String
    public var adapter: String
    public var message: String
    public var status: Int?
    public var details: [String]
}

public enum AdapterBridgeError: Error, Equatable {
    case bundleMissing
    /// The bundle's `FORMAT` is not `AdapterBridge.format` (nil: it did not load).
    case bundleFormat(Int?)
    case adapter(AdapterFailure)
    case malformedResponse(String)
}
