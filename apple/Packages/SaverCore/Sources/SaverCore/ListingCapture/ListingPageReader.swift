import Foundation
import WebKit

#if canImport(AppKit)
    import AppKit
#endif

/// Why a listing read gave no values (WP-3.10). `code` is stored in `listing_fills.last_error`.
public enum ListingReadFailure: Error, Equatable, Sendable {
    /// The main frame answered with this HTTP status (400 or more).
    case http(Int)
    /// A bot challenge page (Cloudflare, Imperva, PerimeterX, DataDome).
    case challenge
    /// The page loaded but gave no title, price, bid, time or lot number in time.
    case noValues
    case network
    /// An adapter error code from the bundle (`AdapterFailure.code`).
    case adapter(String)

    /// A done fill whose cover image did not download or decode.
    public static let coverFailedCode = "cover_failed"

    public var code: String {
        switch self {
        case let .http(status): "http_\(status)"
        case .challenge: "challenge"
        case .noValues: "no_values"
        case .network: "network"
        case let .adapter(code): "adapter_\(code)"
        }
    }

    public init?(code: String) {
        if code.hasPrefix("http_"), let status = Int(code.dropFirst(5)) {
            self = .http(status)
        } else if code.hasPrefix("adapter_") {
            self = .adapter(String(code.dropFirst(8)))
        } else {
            switch code {
            case "challenge": self = .challenge
            case "no_values": self = .noValues
            case "network": self = .network
            default: return nil
            }
        }
    }
}

/// Loads a listing URL in a WKWebView that is never shown, with the account's data store (`05`
/// Mac runner), and runs the adapter bundle on it until the values hold still. Requests go out as
/// WKWebView sends them: default user agent, no header changes.
@MainActor
public final class ListingPageReader: NSObject, WKNavigationDelegate {
    public struct Timing: Sendable {
        /// Time between two parses after the page finished loading.
        public var poll: TimeInterval
        /// Longest read from the start of the load. S5: lot data came about 10 s after didFinish.
        public var limit: TimeInterval

        /// Longest wait for the site's own check after the page read.
        public var check: TimeInterval

        public init(poll: TimeInterval = 1, limit: TimeInterval = 25, check: TimeInterval = 10) {
            self.poll = poll
            self.limit = limit
            self.check = check
        }

        public static let standard = Timing()
    }

    public let bridge: AdapterBridge
    public let options: AdapterOptions
    let timing: Timing
    public private(set) var webView: WKWebView
    #if canImport(AppKit)
        private var window: NSWindow?
    #endif
    private var status: Int?
    private var finished = false
    private var loadFailed = false

    /// `rules`: content rules for every load (tests block every host but the fixture server).
    public init(
        bridge: AdapterBridge, dataStore: WKWebsiteDataStore, options: AdapterOptions, timing: Timing,
        rules: WKContentRuleList? = nil
    ) {
        self.bridge = bridge
        self.options = options
        self.timing = timing
        let configuration = bridge.configuration(dataStore: dataStore)
        if let rules { configuration.userContentController.add(rules) }
        webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 1280, height: 900), configuration: configuration)
        super.init()
        webView.navigationDelegate = self
        #if canImport(AppKit)
            // S5 read every site from a web view in a window that is never shown.
            let window = NSWindow(
                contentRect: webView.frame, styleMask: [.borderless], backing: .buffered, defer: true)
            window.isReleasedWhenClosed = false
            window.contentView = webView
            self.window = window
        #endif
    }

    /// Releases the web view, so the data store is no longer in use.
    public func close() {
        webView.stopLoading()
        webView.navigationDelegate = nil
        #if canImport(AppKit)
            window?.contentView = nil
            window = nil
        #endif
    }

    /// The page URL after redirects.
    public var pageURL: URL? { webView.url }

    /// Reads the loaded page. For a site with an unattended check, the check then runs from the
    /// page (the page's `fetch`, as the site's own page would send it) and its values come first:
    /// they come from the server HTML or API, which page scripts have not changed (WP-4.6: Proxibid
    /// removes its lot end time from the page after load). The page's values fill the gaps.
    public func read(_ url: URL) async throws -> AdapterOutcome {
        let page = try await readPage(url)
        guard page.result.site != .generic, let checked = await siteCheck(webView.url ?? url),
            ListingRows.isUsable(checked.result)
        else { return page }
        return AdapterOutcome(result: ListingRows.merge(checked.result, over: page.result), fallbacks: page.fallbacks)
    }

    /// `host.refresh` with a time limit; nil on any failure. The call itself cannot be cancelled,
    /// so a late answer is ignored.
    private func siteCheck(_ url: URL) async -> AdapterOutcome? {
        let once = OnceGate()
        let limit = timing.check
        let bridge = bridge
        let webView = webView
        let options = options
        return await withCheckedContinuation { (continuation: CheckedContinuation<AdapterOutcome?, Never>) in
            Task { @MainActor in
                let outcome = try? await bridge.refresh(url, in: webView, options: options)
                if once.claim() { continuation.resume(returning: outcome) }
            }
            Task {
                try? await Task.sleep(nanoseconds: UInt64(limit * 1_000_000_000))
                if once.claim() { continuation.resume(returning: nil) }
            }
        }
    }

    private func readPage(_ url: URL) async throws -> AdapterOutcome {
        let start = Date()
        webView.load(URLRequest(url: url))
        var previous: AdapterOutcome?
        var blocked: ListingReadFailure?
        var adapterError: String?
        while true {
            try Task.checkCancellation()
            if loadFailed && !finished { throw ListingReadFailure.network }
            if finished {
                if let status, status >= 400 {
                    blocked = .http(status)
                } else if try await isChallenge() {
                    blocked = .challenge
                } else {
                    blocked = nil
                    do {
                        let outcome = try await bridge.parse(in: webView, options: options)
                        adapterError = nil
                        if ListingRows.isUsable(outcome.result) {
                            if outcome == previous { return outcome }
                            previous = outcome
                        }
                    } catch let AdapterBridgeError.adapter(failure) {
                        adapterError = failure.code
                    }
                }
            }
            if Date().timeIntervalSince(start) >= timing.limit {
                if let previous, blocked == nil { return previous }
                if let blocked { throw blocked }
                if let adapterError { throw ListingReadFailure.adapter(adapterError) }
                throw finished ? ListingReadFailure.noValues : ListingReadFailure.network
            }
            try await Task.sleep(nanoseconds: UInt64(timing.poll * 1_000_000_000))
        }
    }

    /// Challenge pages by title and by the markers S5 looked for. Cloudflare's bot script on normal
    /// pages and HiBid's Turnstile for forms do not count.
    private func isChallenge() async throws -> Bool {
        let probe = """
            const title = (document.title || '').toLowerCase();
            const titles = ['just a moment', 'attention required', 'access denied', 'pardon our interruption'];
            if (titles.some((t) => title.includes(t))) return true;
            return document.querySelector('#challenge-form, #challenge-stage, #challenge-running, '
              + '#cf-challenge-running, .cf-browser-verification, iframe[src*="_Incapsula_Resource"], '
              + '#px-captcha, iframe[src*="captcha-delivery.com"]') !== null;
            """
        return try await AdapterBridge.call(probe, in: webView, as: Bool.self) ?? false
    }

    // MARK: - WKNavigationDelegate

    public func webView(
        _ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse
    ) async -> WKNavigationResponsePolicy {
        if navigationResponse.isForMainFrame { status = (navigationResponse.response as? HTTPURLResponse)?.statusCode }
        return .allow
    }

    public func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        finished = false
    }

    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        finished = true
        loadFailed = false
    }

    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error) {
        record(error)
    }

    public func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: any Error
    ) {
        record(error)
    }

    private func record(_ error: any Error) {
        // A redirect or a new navigation cancels the one before it.
        if (error as NSError).code == NSURLErrorCancelled { return }
        loadFailed = true
    }
}

private final class OnceGate: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func claim() -> Bool {
        lock.withLock {
            defer { done = true }
            return !done
        }
    }
}
