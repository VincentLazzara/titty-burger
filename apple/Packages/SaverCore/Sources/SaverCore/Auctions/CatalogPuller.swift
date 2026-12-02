import Foundation
import Observation
import WebKit

#if canImport(AppKit)
    import AppKit
#endif

/// The auction tracker's reader (WP-6.3) for one account on this Mac: "Track Auction" saves the
/// auction first, then each read loads the catalog page in a hidden WKWebView on the account's
/// data store (`05`, the same store as `ListingFiller`) and lists every lot with the adapter
/// bundle, one page of 100 lots at a time, each page written in one transaction. Only Macs read
/// catalogs; the iPhone shows what they wrote.
@MainActor
@Observable
public final class CatalogPuller {
    public let engine: SyncEngine
    public let bridge: AdapterBridge
    public let dataStore: WKWebsiteDataStore
    @ObservationIgnored public var options: AdapterOptions
    @ObservationIgnored let timing: ListingPageReader.Timing
    /// Auctions waiting for a read, in order.
    public private(set) var queue: [EntityID] = []
    /// The auction read now, and the lots it wrote so far.
    public private(set) var current: EntityID?
    public private(set) var lotsRead = 0
    /// Called with the lot ids of each page after it is written (WP-6.4 suggests their attributes).
    @ObservationIgnored public var onLotsCommitted: (@MainActor (EntityID, [EntityID]) async -> Void)?
    @ObservationIgnored private var failedAt: [EntityID: Date] = [:]
    @ObservationIgnored private var worker: Task<Void, Never>?
    @ObservationIgnored private var matcher: WKWebView?
    #if DEBUG
        /// Tests: content rules for every page load.
        @ObservationIgnored public var testRules: WKContentRuleList?
    #endif

    public init(
        engine: SyncEngine, bridge: AdapterBridge, dataStore: WKWebsiteDataStore? = nil,
        options: AdapterOptions = AdapterOptions(), timing: ListingPageReader.Timing = .standard
    ) {
        self.engine = engine
        self.bridge = bridge
        self.dataStore = dataStore ?? ListingFiller.dataStore(for: engine.userID)
        self.options = options
        self.timing = timing
    }

    // MARK: - Entry points

    /// The site whose catalog reader takes `url`, without loading it (paste and drop routing).
    public func matchCatalog(_ url: URL) async -> ListingSite? {
        guard let view = try? await matcherView() else { return nil }
        return try? await bridge.matchCatalog(url, in: view, options: options)
    }

    /// "Track Auction": save first, then a read. A catalog on a house's own domain is recognized
    /// from its loaded page. Throws `TrackerError.notACatalog` for other URLs.
    @discardableResult
    public func track(_ url: URL) async throws -> EntityID {
        guard let siteAuctionID = TrackerIDs.catalogAuctionID(url) else { throw TrackerError.notACatalog }
        var site = await matchCatalog(url)
        if site == nil {
            let loader = CatalogPageLoader(bridge: bridge, dataStore: dataStore, timing: timing, rules: rules)
            defer { loader.close() }
            try? await loader.load(url)
            site = try? await bridge.detectCatalog(in: loader.webView, url: url, options: options)
        }
        guard let site else { throw TrackerError.notACatalog }
        let id = try await engine.trackAuction(url: url, site: site, siteAuctionID: siteAuctionID)
        failedAt[id] = nil
        enqueue(id)
        return id
    }

    /// Retry and "Read Now".
    public func pull(_ auctionID: EntityID) {
        failedAt[auctionID] = nil
        enqueue(auctionID)
    }

    /// Timer, launch and wake: every tracked auction whose cadence says so.
    public func runDue(now: Date = Date()) async {
        let due = (try? await engine.dueCatalogPulls(now: now, failedAt: failedAt)) ?? []
        due.map(\.id).forEach(enqueue)
    }

    /// Resolves when the queue is empty (tests).
    public func waitUntilIdle() async {
        while let worker { await worker.value }
    }

    // MARK: - Queue

    func enqueue(_ auctionID: EntityID) {
        guard current != auctionID, !queue.contains(auctionID) else { return }
        queue.append(auctionID)
        guard worker == nil else { return }
        worker = Task { [weak self] in
            while let self, !self.queue.isEmpty {
                let next = self.queue.removeFirst()
                self.current = next
                self.lotsRead = 0
                await self.read(next)
                self.current = nil
            }
            self?.worker = nil
        }
    }

    private var rules: WKContentRuleList? {
        #if DEBUG
            testRules
        #else
            nil
        #endif
    }

    private func read(_ auctionID: EntityID) async {
        guard let row = try? await engine.row(.auctions, id: auctionID), let text = row["url"]?.stringValue,
            let url = URL(string: text)
        else { return }
        let loader = CatalogPageLoader(bridge: bridge, dataStore: dataStore, timing: timing, rules: rules)
        defer { loader.close() }
        do {
            try await loader.load(url)
            var seen = Set<EntityID>()
            var complete = false
            for number in 1...25 {
                let page = try await bridge.listLots(page: number, in: loader.webView, url: url, options: options)
                let ids = try await engine.commitCatalogPage(auctionID: auctionID, page: page, zone: options.timeZone)
                seen.formUnion(ids)
                lotsRead = seen.count
                await onLotsCommitted?(auctionID, ids)
                if !page.hasMore {
                    complete = true
                    break
                }
            }
            try await engine.finishCatalogPull(auctionID: auctionID, seen: seen, complete: complete)
            failedAt[auctionID] = nil
        } catch {
            failedAt[auctionID] = Date()
            try? await engine.failCatalogPull(auctionID: auctionID, code: Self.failure(error).code)
        }
    }

    private func matcherView() async throws -> WKWebView {
        if let matcher { return matcher }
        let view = WKWebView(frame: .zero, configuration: bridge.configuration())
        view.loadHTMLString("<!doctype html><title></title>", baseURL: nil)
        matcher = view
        return view
    }

    static func failure(_ error: any Error) -> ListingReadFailure {
        switch error {
        case let failure as ListingReadFailure: failure
        case let AdapterBridgeError.adapter(failure):
            failure.code == "challenge" ? .challenge : .adapter(failure.code)
        case AdapterBridgeError.bundleMissing, AdapterBridgeError.bundleFormat: .adapter("bundle")
        default: .network
        }
    }
}

/// Loads a catalog page in a WKWebView that is never shown and waits for the load: HTTP 400 or
/// more, a bot challenge, a network error or no load within the time limit is a failure.
@MainActor
final class CatalogPageLoader: NSObject, WKNavigationDelegate {
    let webView: WKWebView
    private let timing: ListingPageReader.Timing
    #if canImport(AppKit)
        private var window: NSWindow?
    #endif
    private var status: Int?
    private var finished = false
    private var loadFailed = false

    init(bridge: AdapterBridge, dataStore: WKWebsiteDataStore, timing: ListingPageReader.Timing, rules: WKContentRuleList?) {
        self.timing = timing
        let configuration = bridge.configuration(dataStore: dataStore)
        if let rules { configuration.userContentController.add(rules) }
        webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 1280, height: 900), configuration: configuration)
        super.init()
        webView.navigationDelegate = self
        #if canImport(AppKit)
            let window = NSWindow(contentRect: webView.frame, styleMask: [.borderless], backing: .buffered, defer: true)
            window.isReleasedWhenClosed = false
            window.contentView = webView
            self.window = window
        #endif
    }

    func close() {
        webView.stopLoading()
        webView.navigationDelegate = nil
        #if canImport(AppKit)
            window?.contentView = nil
            window = nil
        #endif
    }

    func load(_ url: URL) async throws {
        let start = Date()
        webView.load(URLRequest(url: url))
        while true {
            try Task.checkCancellation()
            if loadFailed && !finished { throw ListingReadFailure.network }
            if finished {
                if let status, status >= 400 { throw ListingReadFailure.http(status) }
                if try await isChallenge() { throw ListingReadFailure.challenge }
                return
            }
            if Date().timeIntervalSince(start) >= timing.limit { throw ListingReadFailure.network }
            try await Task.sleep(nanoseconds: UInt64(min(timing.poll, 0.2) * 1_000_000_000))
        }
    }

    private func isChallenge() async throws -> Bool {
        let probe = """
            const title = (document.title || '').toLowerCase();
            const titles = ['just a moment', 'attention required', 'access denied', 'pardon our interruption'];
            if (titles.some((t) => title.includes(t))) return true;
            return document.querySelector('#challenge-form, #challenge-stage, #challenge-running, '
              + '#cf-challenge-running, .cf-browser-verification') !== null;
            """
        return try await AdapterBridge.call(probe, in: webView, as: Bool.self) ?? false
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse) async
        -> WKNavigationResponsePolicy
    {
        if navigationResponse.isForMainFrame { status = (navigationResponse.response as? HTTPURLResponse)?.statusCode }
        return .allow
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) { finished = false }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        finished = true
        loadFailed = false
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { record(error) }

    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error
    ) { record(error) }

    private func record(_ error: any Error) {
        if (error as NSError).code == NSURLErrorCancelled { return }
        loadFailed = true
    }
}
