import Foundation
import SaverCore

/// The texts of the price history and comparisons (WP-3.7, table `Observations`, Simplified
/// Technical English).
enum ObservationsText {
    static let priceHistory = String(localized: "Price history", table: "Observations")
    static let refresh = String(localized: "Refresh", table: "Observations")
    static let visit = String(localized: "Visit", table: "Observations")
    static let observation = String(localized: "Observation", table: "Observations")
    static let date = String(localized: "Date", table: "Observations")
    static let price = String(localized: "Price", table: "Observations")
    static let external = String(localized: "External: Keepa", table: "Observations")
    static let needsConnection = String(
        localized: "The Keepa chart needs an internet connection.", table: "Observations")
    static let keepaFailed = String(localized: "Saver could not load the Keepa chart.", table: "Observations")
    static let comparisons = String(localized: "Comparisons", table: "Observations")
    static let noComparisons = String(
        localized: "No comparisons. Compare this item with a saved item or a web address.", table: "Observations")
    static let compareWith = String(localized: "Compare with…", table: "Observations")
    static let remove = String(localized: "Remove", table: "Observations")
    static let relation = String(localized: "Relation", table: "Observations")
    static let inTrash = String(localized: "In Trash", table: "Observations")
    static let gone = String(localized: "No longer in the library", table: "Observations")
    static let untitled = String(localized: "Untitled item", table: "Observations")
    static let savedItem = String(localized: "Saved item", table: "Observations")
    static let webAddress = String(localized: "Web address", table: "Observations")
    static let searchLibrary = String(localized: "Search the library", table: "Observations")
    static let noMatches = String(localized: "No items match.", table: "Observations")
    static let addressPlaceholder = String(localized: "https://example.com/item", table: "Observations")
    static let note = String(localized: "Note (optional)", table: "Observations")
    static let add = String(localized: "Add", table: "Observations")
    static let cancel = String(localized: "Cancel", table: "Observations")
    static let notSaved = String(localized: "Saver could not save the change. Try again.", table: "Observations")

    static func observedSince(_ date: Date) -> String {
        let day = date.formatted(date: .abbreviated, time: .omitted)
        return String(localized: "Observed by this app since \(day)", table: "Observations")
    }

    /// `05`: "No price history available. This app has recorded <n> prices since <date>."
    static func noHistory(_ history: PriceHistory) -> String {
        guard let since = history.since, history.recorded > 0 else {
            return String(
                localized: "No price history available. This app has not recorded a price yet.", table: "Observations")
        }
        let day = since.formatted(date: .abbreviated, time: .omitted)
        return history.recorded == 1
            ? String(localized: "No price history available. This app has recorded 1 price since \(day).", table: "Observations")
            : String(
                localized: "No price history available. This app has recorded \(history.recorded) prices since \(day).",
                table: "Observations")
    }

    static func kind(_ kind: PriceHistory.Point.Kind) -> String {
        kind == .refresh ? refresh : visit
    }

    static func point(_ point: PriceHistory.Point, currency: String?) -> String {
        let day = point.date.formatted(date: .abbreviated, time: .shortened)
        let amount = ListingFormat.money(CardListing.Money(amount: point.amount, currency: currency))
        return String(localized: "\(day): \(amount), \(kind(point.kind))", table: "Observations")
    }

    static func relationName(_ relation: LinkRelation) -> String {
        switch relation {
        case .sameVariant: String(localized: "Same variant", table: "Observations")
        case .alternative: String(localized: "Alternative", table: "Observations")
        default: String(localized: "Comparable", table: "Observations")
        }
    }

    static func searchSimilar(_ site: String) -> String {
        String(localized: "Search \(site) for similar", table: "Observations")
    }

    static func error(_ error: ComparisonError) -> String {
        switch error {
        case .invalidURL:
            String(localized: "Enter a web address, for example https://example.com/item.", table: "Observations")
        case .sameItem:
            String(localized: "You cannot compare an item with itself.", table: "Observations")
        case .noItem:
            String(localized: "This item is no longer in the library.", table: "Observations")
        }
    }
}
