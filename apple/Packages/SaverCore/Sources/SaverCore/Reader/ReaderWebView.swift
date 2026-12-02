import Foundation
import WebKit

/// The reader's web view (WP-4.2): page JavaScript off, no persistent website data, images only
/// through `saver-asset://` from the local cache, and every navigation cancelled except the page
/// the reader loads. A link the reader taps opens outside the reader (`openExternal`). With the
/// page's content security policy, nothing in the reader can reach the network.
@MainActor
public final class ReaderWebController: NSObject {
    public let webView: WKWebView
    public let assets: ReaderAssetHandler
    /// Opens an http, https or mailto link outside the reader (the system browser or mail).
    public var openExternal: (URL) -> Void

    private var loads: [ObjectIdentifier: CheckedContinuation<Void, Error>] = [:]
    /// Main-frame loads of the reader's own page that may still start (`loadHTMLString`).
    private var expectedLoads = 0
    private(set) var shownPage: String?
    private var rulesAdded = false
    /// Navigations the reader refused, for tests and the log.
    public private(set) var refusedNavigations: [URL] = []

    public init(openExternal: @escaping (URL) -> Void = { _ in }) {
        let assets = ReaderAssetHandler()
        let configuration = WKWebViewConfiguration()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        configuration.websiteDataStore = .nonPersistent()
        configuration.setURLSchemeHandler(assets, forURLScheme: ArticleSanitizer.assetScheme)
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        #if os(iOS)
            configuration.dataDetectorTypes = []
            configuration.allowsInlineMediaPlayback = false
        #endif
        self.assets = assets
        self.openExternal = openExternal
        webView = WKWebView(frame: .zero, configuration: configuration)
        super.init()
        webView.navigationDelegate = self
        webView.uiDelegate = self
        #if os(macOS)
            webView.allowsMagnification = true
        #endif
    }

    /// Shows a page unless it is already shown. For views; errors go to the log.
    public func show(_ page: String, images: [EntityID: ReaderImage]) {
        guard page != shownPage || images != assets.images else { return }
        Task { try? await load(page, images: images) }
    }

    /// Loads a page (from `ReaderPage.html`) and returns when it finished loading. The first load
    /// adds the content rule list.
    public func load(_ page: String, images: [EntityID: ReaderImage]) async throws {
        if !rulesAdded {
            await ReaderContentRules.prepare()
            if let rules = ReaderContentRules.compiled {
                webView.configuration.userContentController.add(rules)
                rulesAdded = true
            }
        }
        assets.images = images
        shownPage = page
        expectedLoads += 1
        guard let navigation = webView.loadHTMLString(page, baseURL: nil) else { return }
        try await withCheckedThrowingContinuation { continuation in
            loads[ObjectIdentifier(navigation)] = continuation
        }
    }

    private func finish(_ navigation: WKNavigation?, _ error: Error?) {
        guard let navigation, let continuation = loads.removeValue(forKey: ObjectIdentifier(navigation)) else { return }
        if let error { continuation.resume(throwing: error) } else { continuation.resume() }
    }

    static func isExternalLink(_ url: URL) -> Bool {
        ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "")
    }
}

extension ReaderWebController: WKNavigationDelegate, WKUIDelegate {
    public func webView(
        _ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
    ) {
        let url = navigationAction.request.url
        let ownPage =
            navigationAction.targetFrame?.isMainFrame == true && navigationAction.navigationType == .other
            && url?.absoluteString == "about:blank" && expectedLoads > 0
        if ownPage {
            expectedLoads -= 1
            decisionHandler(.allow)
            return
        }
        decisionHandler(.cancel)
        guard let url else { return }
        if navigationAction.navigationType == .linkActivated, Self.isExternalLink(url) {
            openExternal(url)
        } else {
            refusedNavigations.append(url)
            SaverLog.log(.info, .blobs, "reader_navigation_refused", ["scheme": .string(url.scheme ?? "")])
        }
    }

    public func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(navigation, nil) }

    public func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        finish(navigation, error)
    }

    public func webView(
        _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error
    ) {
        finish(navigation, error)
    }

    public func webView(
        _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url, Self.isExternalLink(url) { openExternal(url) }
        return nil
    }
}

/// Answers `saver-asset://<id>` with the local file of an image the shown article names. Any
/// other id, or a file that is not here, fails; nothing is downloaded. The files are known
/// before the page loads, so a request needs no database or network.
@MainActor
public final class ReaderAssetHandler: NSObject, WKURLSchemeHandler {
    public var images: [EntityID: ReaderImage] = [:]
    /// Ids served and addresses refused since the handler was made, for tests and the log.
    public private(set) var served: [EntityID] = []
    public private(set) var refused: [String] = []

    public func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url, let id = ArticleSanitizer.assetID(url.absoluteString),
            let image = images[id], let data = try? Data(contentsOf: image.file, options: .alwaysMapped)
        else {
            refused.append(urlSchemeTask.request.url?.absoluteString ?? "")
            urlSchemeTask.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        served.append(id)
        let response = HTTPURLResponse(
            url: url, statusCode: 200, httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": image.mime, "Content-Length": String(data.count), "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
            ])!
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    public func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {}
}

/// A content rule list that blocks every load except `saver-asset:` and the reader's own
/// `about:blank` page: a third barrier after the sanitizer and the content security policy.
/// Compiled once; if compiling fails, the reader keeps the other two barriers.
@MainActor
public enum ReaderContentRules {
    public static let identifier = "saver-reader-block-network-1"
    static let source = """
        [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
         {"trigger":{"url-filter":"^saver-asset:"},"action":{"type":"ignore-previous-rules"}},
         {"trigger":{"url-filter":"^about:"},"action":{"type":"ignore-previous-rules"}}]
        """
    public private(set) static var compiled: WKContentRuleList?

    public static func prepare() async {
        guard compiled == nil, let store = WKContentRuleListStore.default() else { return }
        do {
            compiled = try await store.compileContentRuleList(forIdentifier: identifier, encodedContentRuleList: source)
        } catch {
            SaverLog.failure(.blobs, "reader_rules_failed", error)
        }
    }
}
