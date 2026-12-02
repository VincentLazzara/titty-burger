import Foundation

/// The texts of the Mac refresh runner (table `Refresh`, Simplified Technical English).
enum RefreshText {
    static let refreshNow = String(localized: "Refresh Now", table: "Refresh")
    static let checking = String(localized: "Checking a listing…", table: "Refresh")
    static func challenge(host: String) -> String {
        String(
            localized: "\(host) asks for a check. Saver cannot update this listing until you complete the check one time.",
            table: "Refresh")
    }
    static let openInWindow = String(localized: "Open in Window", table: "Refresh")
    static let windowTitle = String(localized: "Complete the Check", table: "Refresh")
    static let windowHint = String(
        localized: "Complete the check on the page. Then click Read Listing. Saver keeps the cookies for later checks.",
        table: "Refresh")
    static let readListing = String(localized: "Read Listing", table: "Refresh")
    static let stillBlocked = String(localized: "Saver could not read the listing on this page.", table: "Refresh")
}
