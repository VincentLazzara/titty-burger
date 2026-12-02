import Foundation
import SaverCore

/// The texts of the auction tracker (table `Auctions`, Simplified Technical English). WP-6.3 to 6.5.
enum AuctionsText {
    // MARK: - Track Auction

    static let menuTitle = String(localized: "Track Auction…", table: "Auctions")
    static let windowIntro = String(
        localized: "Paste the address of an auction catalog. Saver adds the auction to the tracker, reads every lot on this Mac and reads it again until the auction ends.",
        table: "Auctions")
    static let urlLabel = String(localized: "Catalog address", table: "Auctions")
    static let track = String(localized: "Track", table: "Auctions")
    static let cancel = String(localized: "Cancel", table: "Auctions")
    static let signIn = String(localized: "Sign in to track auctions.", table: "Auctions")
    static let notACatalog = String(
        localized: "This is not an auction catalog that Saver can read. Saver reads HiBid catalogs, for example https://example.hibid.com/catalog/123456.",
        table: "Auctions")
    static let unavailable = String(
        localized: "This build of Saver cannot read catalogs: the adapter file is missing.", table: "Auctions")
    static func reading(_ lots: Int) -> String {
        String(localized: "Reading a catalog: \(lots) lots so far…", table: "Auctions")
    }

    // MARK: - Board

    static let title = String(localized: "Auctions", table: "Auctions")
    static let emptyTitle = String(localized: "No tracked auctions", table: "Auctions")
    static let emptyHint = String(
        localized: "Choose File > Track Auction… or paste a catalog address in the library window.", table: "Auctions")
    static let emptyArchive = String(localized: "No ended auctions yet.", table: "Auctions")
    static let noMatches = String(localized: "No lots match the filters.", table: "Auctions")
    static let unknownHouse = String(localized: "House not stated", table: "Auctions")
    static let allCategories = String(localized: "All categories", table: "Auctions")
    static let allRooms = String(localized: "All rooms", table: "Auctions")
    static let category = String(localized: "Category", table: "Auctions")
    static let room = String(localized: "Room", table: "Auctions")
    static let search = String(localized: "Search lots", table: "Auctions")
    static let starredOnly = String(localized: "Starred", table: "Auctions")
    static let unseenOnly = String(localized: "Not seen", table: "Auctions")
    static func showHidden(_ count: Int) -> String {
        String(localized: "Show hidden (\(count))", table: "Auctions")
    }
    static let hideHidden = String(localized: "Hide junk and hidden lots", table: "Auctions")
    static let open = String(localized: "Open", table: "Auctions")
    static func archive(_ count: Int) -> String { String(localized: "Ended (\(count))", table: "Auctions") }
    static func lotsCount(_ count: Int) -> String { String(localized: "\(count) lots", table: "Auctions") }
    static func tuckedHere(_ count: Int) -> String { String(localized: "\(count) hidden", table: "Auctions") }

    // MARK: - Auction header

    static func ends(_ date: Date) -> String {
        String(localized: "Ends \(date.formatted(date: .abbreviated, time: .shortened))", table: "Auctions")
    }
    static let ended = String(localized: "Ended", table: "Auctions")
    static let endUnknown = String(localized: "End time not stated", table: "Auctions")
    static let timeZoneAssumed = String(localized: "time zone not stated", table: "Auctions")
    static func pickup(_ text: String) -> String { String(localized: "Pickup: \(text)", table: "Auctions") }
    static let pickupUnknown = String(localized: "Pickup not stated", table: "Auctions")
    static func distance(_ text: String) -> String { String(localized: "\(text) away", table: "Auctions") }
    static let neverRead = String(localized: "Not read yet", table: "Auctions")
    static func readAgo(_ date: Date, now: Date = Date()) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .short
        return String(localized: "Read \(formatter.localizedString(for: date, relativeTo: now))", table: "Auctions")
    }
    static let stale = String(localized: "These values may be out of date.", table: "Auctions")
    static func failed(_ code: String) -> String {
        switch ListingReadFailure(code: code) {
        case .http(let status)?:
            String(localized: "The site refused the last read (HTTP \(String(status))).", table: "Auctions")
        case .challenge?:
            String(localized: "The site asked for a check. Open the catalog in a window, then read again.", table: "Auctions")
        case .network?:
            String(localized: "Saver could not connect to the site.", table: "Auctions")
        case .adapter("blocked")?:
            String(localized: "The site refused the last read.", table: "Auctions")
        default:
            String(localized: "Saver could not read the catalog.", table: "Auctions")
        }
    }
    static let readNow = String(localized: "Read Now", table: "Auctions")
    static let openCatalog = String(localized: "Open Catalog Page", table: "Auctions")
    static let removeFromTracker = String(localized: "Remove from Tracker", table: "Auctions")

    // MARK: - Lots

    static let saveToLibrary = String(localized: "Save to Library", table: "Auctions")
    static let saved = String(localized: "In library", table: "Auctions")
    static let star = String(localized: "Star", table: "Auctions")
    static let unstar = String(localized: "Remove Star", table: "Auctions")
    static let hide = String(localized: "Hide", table: "Auctions")
    static let unhide = String(localized: "Show", table: "Auctions")
    static let markJunk = String(localized: "Mark as Junk", table: "Auctions")
    static let notJunk = String(localized: "Not Junk", table: "Auctions")
    static let openLotPage = String(localized: "Open Lot Page", table: "Auctions")
    static let suggestAgain = String(localized: "Suggest Attributes Again", table: "Auctions")
    static let noBids = String(localized: "No bids", table: "Auctions")
    static func bids(_ count: Int) -> String { String(localized: "\(count) bids", table: "Auctions") }
    static func lot(_ number: String) -> String { String(localized: "Lot \(number)", table: "Auctions") }
    static let junk = String(localized: "Junk", table: "Auctions")
    static let removed = String(localized: "Withdrawn", table: "Auctions")
    static let wishMatch = String(localized: "Matches your wish list", table: "Auctions")
    static let notCategorized = String(localized: "Not categorized", table: "Auctions")
    static func inLibrary(_ count: Int, category: String) -> String {
        String(localized: "\(count) saved \(category) items in your library", table: "Auctions")
    }
}
