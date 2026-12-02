import Foundation
import SaverCore

/// Search strings (table `Search`, `Search.xcstrings`).
enum SearchStrings {
    static var placeholder: String { String(localized: "Search", table: "Search") }
    static var fieldLabel: String { String(localized: "Search the library", table: "Search") }
    static var findTitle: String { String(localized: "Find", table: "Search") }
    static var filters: String { String(localized: "Filters", table: "Search") }
    static var filtersHelp: String { String(localized: "Filter by type, collection, date or color", table: "Search") }
    static var type: String { String(localized: "Type", table: "Search") }
    static var collection: String { String(localized: "Collection", table: "Search") }
    static var anyCollection: String { String(localized: "Any collection", table: "Search") }
    static var date: String { String(localized: "Date saved", table: "Search") }
    static var anyTime: String { String(localized: "Any time", table: "Search") }
    static var customRange: String { String(localized: "Custom range", table: "Search") }
    static var from: String { String(localized: "From", table: "Search") }
    static var to: String { String(localized: "To", table: "Search") }
    static var color: String { String(localized: "Color", table: "Search") }
    static var clearFilters: String { String(localized: "Clear filters", table: "Search") }
    static var clear: String { String(localized: "Clear", table: "Search") }
    static var retry: String { String(localized: "Retry", table: "Search") }

    static func results(_ count: Int) -> String { String(localized: "\(count) results", table: "Search") }

    /// LIB-07: offline, word matches cover only the content on this Mac.
    static var deviceOnly: String { String(localized: "Results cover this device only", table: "Search") }
    static var offlineHelp: String {
        String(
            localized: "This Mac is offline. Article text and transcripts that are not downloaded are not searched.",
            table: "Search")
    }
    static var unavailableHelp: String {
        String(
            localized: "The server could not be searched. Article text and transcripts that are not downloaded are not searched.",
            table: "Search")
    }
    static func needsConnection(_ count: Int) -> String {
        String(localized: "\(count) need a connection to open", table: "Search")
    }
    static var needsConnectionHelp: String {
        String(
            localized: "These items matched in article text or a transcript that is not on this Mac. Click to select them.",
            table: "Search")
    }
    static func notHereYet(_ count: Int) -> String {
        String(localized: "\(count) more on the server, not on this Mac yet", table: "Search")
    }
    static var truncated: String { String(localized: "The server sent its newest matches only", table: "Search") }

    static func title(_ preset: DatePreset) -> String {
        switch preset {
        case .today: String(localized: "Today", table: "Search")
        case .pastWeek: String(localized: "Past week", table: "Search")
        case .pastMonth: String(localized: "Past month", table: "Search")
        case .pastYear: String(localized: "Past year", table: "Search")
        }
    }

    static func title(_ color: ColorBucket) -> String {
        switch color {
        case .red: String(localized: "Red", table: "Search")
        case .orange: String(localized: "Orange", table: "Search")
        case .yellow: String(localized: "Yellow", table: "Search")
        case .chartreuse: String(localized: "Yellow-green", table: "Search")
        case .green: String(localized: "Green", table: "Search")
        case .spring: String(localized: "Mint", table: "Search")
        case .cyan: String(localized: "Cyan", table: "Search")
        case .azure: String(localized: "Sky blue", table: "Search")
        case .blue: String(localized: "Blue", table: "Search")
        case .violet: String(localized: "Violet", table: "Search")
        case .magenta: String(localized: "Magenta", table: "Search")
        case .rose: String(localized: "Pink", table: "Search")
        case .white: String(localized: "White", table: "Search")
        case .grey: String(localized: "Grey", table: "Search")
        case .black: String(localized: "Black", table: "Search")
        }
    }

    // MARK: - Search bar (WP-9.3)

    static var barPlaceholder: String {
        String(localized: "Search, or type images, last week, #tag, site:…", table: "Search")
    }
    static var saveSearch: String { String(localized: "Save Search…", table: "Search") }
    static var saveSearchTitle: String { String(localized: "Save this search", table: "Search") }
    static var saveSearchMessage: String {
        String(localized: "Saved searches stay on this Mac and show in the sidebar.", table: "Search")
    }
    static var searchName: String { String(localized: "Name", table: "Search") }
    static var save: String { String(localized: "Save", table: "Search") }
    static var cancel: String { String(localized: "Cancel", table: "Search") }
    static var savedSearches: String { String(localized: "Saved Searches", table: "Search") }
    static var rename: String { String(localized: "Rename…", table: "Search") }
    static var delete: String { String(localized: "Delete", table: "Search") }
    static var renameTitle: String { String(localized: "Rename saved search", table: "Search") }

    static func removeChip(_ text: String) -> String { String(localized: "Remove \(text)", table: "Search") }

    /// The label before a recognized chip; plain words have none.
    static func kindLabel(_ kind: SearchChipMeaning.Kind) -> String? {
        switch kind {
        case .text: nil
        case .exclude: String(localized: "Not", table: "Search")
        case .type: String(localized: "Type", table: "Search")
        case .tag: String(localized: "Tag", table: "Search")
        case .site: String(localized: "Site", table: "Search")
        case .color: String(localized: "Color", table: "Search")
        case .date: String(localized: "Time", table: "Search")
        }
    }
}
