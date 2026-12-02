import AppKit
import SaverCore
import SwiftUI

/// Search and filters (WP-2.7, LIB-07). WP-9.3: the search bar above the grid (`SearchBar`) holds
/// the chips, Command-F and the filter popover (type, collection, date, color). Under the grid: the
/// number of results and whose content they cover. The results narrow the sidebar choice through
/// `LibraryBrowser.narrowing`.
struct SearchFeature: LibraryFeature {
    func accessory(_ context: LibraryContext) -> AnyView? {
        let model = LibrarySearchModels.model(for: context)
        guard model.active else { return nil }
        return AnyView(SearchResultsBar(model: model, browser: context.browser))
    }
}

// MARK: - Results

/// What the strip under the grid says, from the search model; the view shows it in this order.
struct SearchStrip: Equatable {
    var count: String
    /// "Results cover this device only" when word matches do not include the server's.
    var coverage: String?
    var coverageHelp: String?
    var offline = false
    /// The server could not be searched: Retry.
    var retry = false
    var needsConnection: String?
    var notHereYet: String?
    var truncated: String?

    @MainActor
    init(_ model: LibrarySearchModel) {
        count = SearchStrings.results(model.count)
        if case let .deviceOnly(reason) = model.coverage {
            coverage = SearchStrings.deviceOnly
            offline = reason == .offline
            coverageHelp = offline ? SearchStrings.offlineHelp : SearchStrings.unavailableHelp
            retry = !offline
        }
        let waiting = model.needsConnection.count
        if waiting > 0 { needsConnection = SearchStrings.needsConnection(waiting) }
        if let results = model.results, model.coverage == .deviceAndServer {
            if results.notHereYet > 0 { notHereYet = SearchStrings.notHereYet(results.notHereYet) }
            if results.truncated { truncated = SearchStrings.truncated }
        }
    }
}

/// The strip under the grid while words or filters are set.
struct SearchResultsBar: View {
    let model: LibrarySearchModel
    let browser: LibraryBrowser

    var body: some View {
        let strip = SearchStrip(model)
        HStack(spacing: 12) {
            Text(strip.count)
                .monospacedDigit()
                .accessibilityIdentifier("search.count")
            if model.searching {
                ProgressView().controlSize(.small)
            }
            if let coverage = strip.coverage {
                Label(coverage, systemImage: strip.offline ? "wifi.slash" : "exclamationmark.icloud")
                    .help(strip.coverageHelp ?? "")
                    .accessibilityIdentifier("search.coverage")
            }
            if strip.retry {
                Button(SearchStrings.retry) { Task { await model.refresh() } }
                    .accessibilityIdentifier("search.retry")
            }
            if let text = strip.needsConnection {
                Button {
                    browser.selection.selectAll(model.needsConnection)
                } label: {
                    Label(text, systemImage: "icloud.and.arrow.down")
                }
                .buttonStyle(.link)
                .help(SearchStrings.needsConnectionHelp)
                .accessibilityIdentifier("search.needsConnection")
            }
            if let text = strip.notHereYet {
                Text(text).accessibilityIdentifier("search.notHereYet")
            }
            if let text = strip.truncated {
                Text(text).accessibilityIdentifier("search.truncated")
            }
            Spacer()
            Button(SearchStrings.clear) { model.clear() }
                .accessibilityIdentifier("search.clear")
        }
        .font(.callout)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(.bar)
        .overlay(alignment: .top) { Divider() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("search.bar")
    }
}
