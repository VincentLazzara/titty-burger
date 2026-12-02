import AppKit
import SaverCore
import SwiftUI
import WebKit

/// "Open in Window" (`05`): the listing in a visible web view on the account's data store, so
/// the user can sign in or pass a check. "Read Listing" reads the page the user sees; cookies stay
/// in the store for later reads.
@MainActor
final class ListingWebWindow: NSObject, NSWindowDelegate {
    private static var open: [EntityID: ListingWebWindow] = [:]

    private let window: NSWindow
    private let itemID: EntityID

    static func open(url: URL, itemID: EntityID, filler: ListingFiller) {
        if let existing = open[itemID] {
            existing.window.makeKeyAndOrderFront(nil)
            return
        }
        let controller = ListingWebWindow(url: url, itemID: itemID, filler: filler)
        open[itemID] = controller
        controller.window.center()
        controller.window.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    private init(url: URL, itemID: EntityID, filler: ListingFiller) {
        self.itemID = itemID
        let webView = WKWebView(frame: .zero, configuration: filler.bridge.configuration(dataStore: filler.dataStore))
        webView.load(URLRequest(url: url))
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 1100, height: 800),
            styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        super.init()
        window.title = TrackListingText.windowTitleWeb
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.contentView = NSHostingView(
            rootView: ListingWebPane(webView: webView, itemID: itemID, filler: filler) { [weak self] in
                self?.window.close()
            })
    }

    func windowWillClose(_ notification: Notification) {
        Self.open[itemID] = nil
    }
}

private struct ListingWebPane: View {
    let webView: WKWebView
    let itemID: EntityID
    let filler: ListingFiller
    let close: () -> Void
    @State private var reading = false
    @State private var failure: ListingReadFailure?

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                Text(TrackListingText.webHint)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .lineLimit(2)
                Spacer()
                if let failure {
                    Text(TrackListingText.reason(failure))
                        .font(.callout)
                        .foregroundStyle(.orange)
                        .lineLimit(2)
                        .accessibilityIdentifier("listingWeb.failure")
                }
                if reading { ProgressView().controlSize(.small) }
                Button(TrackListingText.readListing) {
                    Task { await read() }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(reading)
                .accessibilityIdentifier("listingWeb.read")
            }
            .padding(10)
            .background(.bar)
            WebViewHost(webView: webView)
        }
        .frame(minWidth: 640, minHeight: 480)
    }

    private func read() async {
        reading = true
        defer { reading = false }
        do {
            try await filler.readOpenPage(webView, itemID: itemID)
            close()
        } catch {
            failure = error as? ListingReadFailure ?? .noValues
        }
    }
}

private struct WebViewHost: NSViewRepresentable {
    let webView: WKWebView

    func makeNSView(context: Context) -> WKWebView { webView }
    func updateNSView(_ nsView: WKWebView, context: Context) {}
}
