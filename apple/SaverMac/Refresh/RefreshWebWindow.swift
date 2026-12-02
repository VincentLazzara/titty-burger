import AppKit
import SaverCore
import SwiftUI
import WebKit

/// The visible window for a bot check (`05`): the lot page in a web view on the account's data
/// store. The user passes the check once; "Read Listing" reads the page and reports it, and the
/// cookies stay for the hidden checks.
@MainActor
final class RefreshWebWindow: NSObject, NSWindowDelegate {
    private static var open: [EntityID: RefreshWebWindow] = [:]

    private let window: NSWindow
    private let itemID: EntityID

    static func open(url: URL, itemID: EntityID, runner: RefreshRunner) {
        if let existing = open[itemID] {
            existing.window.makeKeyAndOrderFront(nil)
            return
        }
        let controller = RefreshWebWindow(url: url, itemID: itemID, runner: runner)
        open[itemID] = controller
        controller.window.center()
        controller.window.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    private init(url: URL, itemID: EntityID, runner: RefreshRunner) {
        self.itemID = itemID
        let webView = WKWebView(frame: .zero, configuration: runner.bridge.configuration(dataStore: runner.dataStore))
        webView.load(URLRequest(url: url))
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1100, height: 800),
            styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        super.init()
        window.title = RefreshText.windowTitle
        window.isReleasedWhenClosed = false
        window.delegate = self
        let site = url.host() ?? ""
        window.contentView = NSHostingView(
            rootView: RefreshWebPane(webView: webView, itemID: itemID, site: site, runner: runner) { [weak self] in
                self?.window.close()
            })
    }

    func windowWillClose(_ notification: Notification) {
        Self.open[itemID] = nil
    }
}

private struct RefreshWebPane: View {
    let webView: WKWebView
    let itemID: EntityID
    let site: String
    let runner: RefreshRunner
    let close: () -> Void
    @State private var reading = false
    @State private var failed = false

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text(RefreshText.windowHint)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                Spacer()
                if failed {
                    Text(RefreshText.stillBlocked)
                        .font(.callout)
                        .foregroundStyle(.orange)
                        .accessibilityIdentifier("refreshWeb.failure")
                }
                if reading { ProgressView().controlSize(.small) }
                Button(RefreshText.readListing) {
                    Task { await read() }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(reading)
                .accessibilityIdentifier("refreshWeb.read")
            }
            .padding(10)
            .background(.bar)
            RefreshWebViewHost(webView: webView)
        }
        .frame(minWidth: 640, minHeight: 480)
    }

    private func read() async {
        reading = true
        defer { reading = false }
        // The pause key of the site is its id when the runner knows it (product_details.site).
        let siteKey = (try? await runner.engine.row(.productDetails, id: itemID))?["site"]?.stringValue ?? site
        if await runner.readOpenPage(webView, itemID: itemID, site: siteKey) == .ok {
            close()
        } else {
            failed = true
        }
    }
}

private struct RefreshWebViewHost: NSViewRepresentable {
    let webView: WKWebView

    func makeNSView(context: Context) -> WKWebView { webView }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}
