import Foundation
import Observation
import WebKit

/// Track a listing by URL (WP-3.10), for one account on this device: save first, then read each
/// listing in a hidden WKWebView with the adapter bundle, one at a time, and write the values.
/// The Mac app and the iPhone app use the same instance type; only the triggers differ.
@MainActor
@Observable
public final class ListingFiller {
    public let engine: SyncEngine
    public let bridge: AdapterBridge
    /// The account's web data (`05`): cookies from "Open in Window" stay for later reads.
    public let dataStore: WKWebsiteDataStore
    @ObservationIgnored public var options: AdapterOptions
    @ObservationIgnored let timing: ListingPageReader.Timing
    /// Items waiting for a read, in order.
    public private(set) var queue: [EntityID] = []
    /// The item read now.
    public private(set) var current: EntityID?
    @ObservationIgnored private var worker: Task<Void, Never>?
    @ObservationIgnored private var matcher: WKWebView?
    @ObservationIgnored private var resetDone = false
    #if DEBUG
        /// Tests: content rules for every page load, and the only hosts a cover may come from.
        @ObservationIgnored public var testRules: WKContentRuleList?
        @ObservationIgnored public var testImageHosts: Set<String>?
    #endif

    public init(
        engine: SyncEngine, bridge: AdapterBridge, dataStore: WKWebsiteDataStore? = nil,
        options: AdapterOptions = AdapterOptions(), timing: ListingPageReader.Timing = .standard
    ) {
        self.engine = engine
        self.bridge = bridge
        self.dataStore = dataStore ?? Self.dataStore(for: engine.userID)
        self.options = options
        self.timing = timing
    }

    /// One persistent store per account. Remove it only after its web views are released (S5).
    public static func dataStore(for userID: EntityID) -> WKWebsiteDataStore {
        WKWebsiteDataStore(forIdentifier: userID.uuid)
    }

    // MARK: - Entry points

    /// Save first for each web URL, then queue the reads. Returns the new item ids in order.
    @discardableResult
    public func track(_ urls: [URL]) async throws -> [EntityID] {
        var ids: [EntityID] = []
        for url in urls {
            let site = try? await match(url)
            ids.append(try await engine.trackListing(url: url, site: site))
        }
        ids.forEach(enqueue)
        return ids
    }

    /// The registry's site for `url`, or nil when the generic parser applies.
    public func match(_ url: URL) async throws -> ListingSite? {
        try await bridge.match(url, in: try await matcherView(), options: options)
    }

    /// Retry from the detail view: a new attempt budget and a read now.
    public func retry(_ itemID: EntityID) async {
        try? await engine.retryListingFill(itemID: itemID)
        enqueue(itemID)
    }

    /// Launch and foreground: reads left by an ended process, pending reads and failed reads that
    /// may run again (`SyncEngine.dueListingFills`).
    public func runDue() async {
        if !resetDone {
            resetDone = true
            try? await engine.resetInterruptedListingReads()
        }
        let due = (try? await engine.dueListingFills(now: Date())) ?? []
        due.map(\.itemId).forEach(enqueue)
    }

    /// iPhone foreground: URL items that this device shared in the last `days` days and that the
    /// registry matches become pending fills; other URLs are marked as not listings.
    public func discoverShared(days: Int = 14) async {
        let since = Date().addingTimeInterval(-Double(days) * 86_400)
        let candidates = (try? await engine.sharedListingCandidates(since: since)) ?? []
        for candidate in candidates {
            let site: ListingSite?
            do { site = try await match(candidate.url) } catch { continue }
            try? await engine.classifySharedURL(itemID: candidate.itemID, url: candidate.url, isListing: site != nil)
        }
    }

    /// "Read Listing" in the visible window: parses the page the user sees and writes it.
    public func readOpenPage(_ webView: WKWebView, itemID: EntityID) async throws {
        guard try await engine.beginListingRead(itemID: itemID) != nil else { return }
        do {
            let outcome = try await bridge.parse(in: webView, options: options)
            guard ListingRows.isUsable(outcome.result) else { throw ListingReadFailure.noValues }
            try await commit(outcome, itemID: itemID, webView: webView)
        } catch {
            let failure = Self.failure(error)
            try? await engine.failListingRead(itemID: itemID, code: failure.code)
            throw failure
        }
    }

    /// Resolves when the queue is empty (tests).
    public func waitUntilIdle() async {
        while let worker { await worker.value }
    }

    // MARK: - Queue

    func enqueue(_ itemID: EntityID) {
        guard current != itemID, !queue.contains(itemID) else { return }
        queue.append(itemID)
        guard worker == nil else { return }
        worker = Task { [weak self] in
            while let self, !self.queue.isEmpty {
                let next = self.queue.removeFirst()
                self.current = next
                await self.fill(next)
                self.current = nil
            }
            self?.worker = nil
        }
    }

    private func fill(_ itemID: EntityID) async {
        guard let fill = try? await engine.beginListingRead(itemID: itemID) else { return }
        guard let url = URL(string: fill.url) else {
            try? await engine.failListingRead(itemID: itemID, code: ListingReadFailure.adapter("unsupported_url").code)
            return
        }
        #if DEBUG
            let rules = testRules
        #else
            let rules: WKContentRuleList? = nil
        #endif
        let reader = ListingPageReader(
            bridge: bridge, dataStore: dataStore, options: options, timing: timing, rules: rules)
        defer { reader.close() }
        do {
            let outcome = try await reader.read(url)
            try await commit(outcome, itemID: itemID, webView: reader.webView)
        } catch {
            try? await engine.failListingRead(itemID: itemID, code: Self.failure(error).code)
        }
    }

    /// The cover through the same web view, then one transaction for every value.
    private func commit(_ outcome: AdapterOutcome, itemID: EntityID, webView: WKWebView) async throws {
        for fallback in outcome.fallbacks {
            SaverLog.log(.info, .capture, "listing_adapter_fallback", ["adapter": .string(fallback.adapter)])
        }
        var cover: ListingCover?
        var coverFailed = false
        #if DEBUG
            let hosts = testImageHosts
            let imageHostAllowed: (URL) -> Bool = { url in hosts.map { $0.contains(url.host() ?? "") } ?? true }
        #else
            let imageHostAllowed: (URL) -> Bool = { _ in true }
        #endif
        if let first = outcome.result.images.first, let imageURL = URL(string: first),
            ["http", "https"].contains(imageURL.scheme?.lowercased() ?? ""),
            try await engine.row(.items, id: itemID)?["cover_asset_id"]?.stringValue == nil
        {
            guard imageHostAllowed(imageURL) else {
                try await engine.commitListingFill(itemID: itemID, result: outcome.result, cover: nil, coverFailed: true)
                return
            }
            do {
                cover = try await ListingImage.fetch(imageURL, referer: webView.url, in: webView, store: engine.store)
            } catch {
                coverFailed = true
                SaverLog.failure(.capture, "listing_cover_failed", error, ["item": .string(itemID.string)])
            }
        }
        try await engine.commitListingFill(itemID: itemID, result: outcome.result, cover: cover, coverFailed: coverFailed)
    }

    private func matcherView() async throws -> WKWebView {
        if let matcher { return matcher }
        let view = WKWebView(frame: .zero, configuration: bridge.configuration())
        try await BlankPage.load(in: view)
        matcher = view
        return view
    }

    private static func failure(_ error: any Error) -> ListingReadFailure {
        switch error {
        case let failure as ListingReadFailure: failure
        case let AdapterBridgeError.adapter(failure): .adapter(failure.code)
        case AdapterBridgeError.bundleMissing, AdapterBridgeError.bundleFormat: .adapter("bundle")
        default: .network
        }
    }
}

/// An empty page with no base URL, so the registry can run without any request.
@MainActor
private final class BlankPage: NSObject, WKNavigationDelegate {
    private var continuation: CheckedContinuation<Void, Error>?

    static func load(in webView: WKWebView) async throws {
        let page = BlankPage()
        webView.navigationDelegate = page
        try await withCheckedThrowingContinuation { continuation in
            page.continuation = continuation
            webView.loadHTMLString("<!doctype html><title></title>", baseURL: nil)
        }
        webView.navigationDelegate = nil
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(nil) }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) { finish(error) }

    func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error
    ) { finish(error) }

    private func finish(_ error: (any Error)?) {
        if let error { continuation?.resume(throwing: error) } else { continuation?.resume() }
        continuation = nil
    }
}
