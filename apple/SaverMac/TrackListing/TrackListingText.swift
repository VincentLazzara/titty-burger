import Foundation
import SaverCore

/// The texts of Track Listing (table `TrackListing`, Simplified Technical English).
enum TrackListingText {
    static let menuTitle = String(localized: "Track Listing…", table: "TrackListing")
    static let windowIntro = String(
        localized: "Paste the address of an auction lot or a product page. You can paste more than one. Saver saves each item now and reads the listing on this Mac.",
        table: "TrackListing")
    static let urlLabel = String(localized: "Listing address", table: "TrackListing")
    static let track = String(localized: "Track", table: "TrackListing")
    static func trackMany(_ count: Int) -> String { String(localized: "Track \(count)", table: "TrackListing") }
    static let cancel = String(localized: "Cancel", table: "TrackListing")
    static let signIn = String(localized: "Sign in to track listings.", table: "TrackListing")
    static let notAnAddress = String(
        localized: "Enter a web address that starts with http:// or https://.", table: "TrackListing")
    static let notSaved = String(localized: "Saver could not save the item. Try again.", table: "TrackListing")
    static let unavailable = String(
        localized: "This build of Saver cannot read listings: the adapter file is missing.", table: "TrackListing")
    static func reading(_ count: Int) -> String {
        count == 1
            ? String(localized: "Reading 1 listing…", table: "TrackListing")
            : String(localized: "Reading \(count) listings…", table: "TrackListing")
    }

    // MARK: - Detail

    static let sectionTitle = String(localized: "Listing", table: "TrackListing")
    static let reading = String(localized: "Reading the listing…", table: "TrackListing")
    static let couldNotRead = String(localized: "Could not read listing", table: "TrackListing")
    static let retry = String(localized: "Retry", table: "TrackListing")
    static let openInWindow = String(localized: "Open in Window", table: "TrackListing")
    static let unknown = String(localized: "Unknown", table: "TrackListing")
    static let notReadHere = String(
        localized: "Not read yet. The device that saved this item reads the listing.", table: "TrackListing")
    static let coverFailed = String(localized: "The listing image could not be saved.", table: "TrackListing")
    static let editedByYou = String(localized: "Edited by you", table: "TrackListing")
    static let timeZoneNotStated = String(localized: "Time zone not stated", table: "TrackListing")
    static let currencyNotStated = String(localized: "currency not stated", table: "TrackListing")

    static func readAt(_ date: Date, now: Date = Date()) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .full
        let relative = formatter.localizedString(for: date, relativeTo: now)
        return String(localized: "Read from the listing \(relative).", table: "TrackListing")
    }

    static func reason(_ failure: ListingReadFailure?) -> String {
        switch failure {
        case .http(let status)?:
            String(localized: "The site refused the request (HTTP \(status)). Open it in a window, then try again.", table: "TrackListing")
        case .challenge?:
            String(localized: "The site asks for a check. Open it in a window, complete the check, then click Read Listing.", table: "TrackListing")
        case .noValues?:
            String(localized: "The page did not show listing values in time.", table: "TrackListing")
        case .network?:
            String(localized: "Saver could not connect to the site. Check the connection.", table: "TrackListing")
        case .adapter?, nil:
            String(localized: "Saver could not read values from this page.", table: "TrackListing")
        }
    }

    // MARK: - Open in Window

    static let windowTitleWeb = String(localized: "Listing", table: "TrackListing")
    static let webHint = String(
        localized: "Sign in or complete a check if the site asks. Then click Read Listing.", table: "TrackListing")
    static let readListing = String(localized: "Read Listing", table: "TrackListing")

    // MARK: - Fields

    struct Row {
        let id: String
        let label: String
        let value: String?
        var note: String?
    }

    static func rows(_ summary: ListingSummary, now: Date = Date()) -> [Row] {
        func edited(_ key: String) -> String? { summary.edited.contains(key) ? editedByYou : nil }
        guard summary.isAuction else {
            return [
                Row(id: "price", label: String(localized: "Price", table: "TrackListing"), value: money(summary.price)),
                Row(id: "shop", label: String(localized: "Shop", table: "TrackListing"), value: summary.shop),
            ]
        }
        var ends = Row(
            id: "ends", label: String(localized: "Ends", table: "TrackListing"), value: time(summary.endsAt, now: now),
            note: edited("ends_at"))
        if summary.timeZoneAssumed { ends.note = timeZoneNotStated }
        var rows = [
            Row(
                id: "currentBid", label: String(localized: "Current bid", table: "TrackListing"),
                value: money(summary.currentBid), note: edited("current_bid")),
            Row(
                id: "bids", label: String(localized: "Bids", table: "TrackListing"),
                value: summary.bidCount.map { $0.formatted() }, note: edited("bid_count")),
            ends,
        ]
        if summary.startsAt != nil {
            rows.append(
                Row(id: "starts", label: String(localized: "Starts", table: "TrackListing"), value: time(summary.startsAt, now: now)))
        }
        rows += [
            Row(id: "lot", label: String(localized: "Lot number", table: "TrackListing"), value: summary.lotNumber, note: edited("lot_number")),
            Row(id: "house", label: String(localized: "Auction house", table: "TrackListing"), value: summary.house, note: edited("house")),
            Row(
                id: "pickup", label: String(localized: "Pickup location", table: "TrackListing"), value: summary.pickupLocation,
                note: edited("pickup_location")),
            Row(
                id: "premium", label: String(localized: "Buyer's premium", table: "TrackListing"),
                value: summary.buyersPremiumPct.map { "\(NSDecimalNumber(decimal: $0).doubleValue.formatted())%" }),
        ]
        if summary.estimateLow != nil || summary.estimateHigh != nil {
            let range = [money(summary.estimateLow), money(summary.estimateHigh)].compactMap { $0 }.joined(separator: " – ")
            rows.append(Row(id: "estimate", label: String(localized: "Estimate", table: "TrackListing"), value: range))
        }
        if let status = summary.status, status != .unknown {
            rows.append(Row(id: "status", label: String(localized: "Status", table: "TrackListing"), value: statusText(status)))
        }
        return rows
    }

    static func money(_ money: ListingSummary.Money?) -> String? {
        guard let money else { return nil }
        let amount = NSDecimalNumber(decimal: money.amount).doubleValue
        if let code = money.currency { return amount.formatted(.currency(code: code)) }
        return "\(amount.formatted(.number.precision(.fractionLength(0...2)))) (\(currencyNotStated))"
    }

    static func time(_ date: Date?, now: Date) -> String? {
        guard let date else { return nil }
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .short
        return "\(date.formatted(date: .abbreviated, time: .shortened)) (\(formatter.localizedString(for: date, relativeTo: now)))"
    }

    static func statusText(_ status: AuctionStatus) -> String {
        switch status {
        case .open: String(localized: "Open", table: "TrackListing")
        case .closing: String(localized: "Closing", table: "TrackListing")
        case .closed: String(localized: "Closed", table: "TrackListing")
        default: unknown
        }
    }
}
