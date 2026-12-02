import Foundation
import SaverCore

/// The texts of item cards and the item detail (table `Items`, Simplified Technical English).
enum ItemsText {
    static let showDetails = String(localized: "Show Item Details", table: "Items")
    static let unknown = String(localized: "Unknown", table: "Items")
    static let editedByYou = String(localized: "Edited by you", table: "Items")
    static let edit = String(localized: "Edit", table: "Items")
    static let save = String(localized: "Save", table: "Items")
    static let cancel = String(localized: "Cancel", table: "Items")
    static let source = String(localized: "Source", table: "Items")
    static let pickupDistance = String(localized: "Pickup distance", table: "Items")
    static let pickupDistanceNote = String(localized: "Straight line from your home location.", table: "Items")
    static let auctionPage = String(localized: "Auction page", table: "Items")
    static let originals = String(localized: "Original photos", table: "Items")
    static let originalNotHere = String(localized: "Downloading…", table: "Items")
    static let catalogImage = String(localized: "Catalog image", table: "Items")
    static let useOriginal = String(localized: "Use original", table: "Items")
    static let padding = String(localized: "Padding", table: "Items")
    static let shadow = String(localized: "Shadow", table: "Items")
    static let rerun = String(localized: "Re-run", table: "Items")
    static let rerunWaiting = String(localized: "Re-run waits to sync.", table: "Items")
    static let timeZoneNotStated = String(localized: "Time zone not stated", table: "Items")
    static let currencyNotStated = String(localized: "currency not stated", table: "Items")
    static let notEditableWhileReading = String(
        localized: "You can change values after the listing read ends.", table: "Items")
    static let notSaved = String(localized: "Saver could not save the change. Try again.", table: "Items")
    static let freshDot = String(localized: "Values are up to date", table: "Items")
    static let staleDot = String(localized: "Values may be out of date", table: "Items")

    static let badgeWords = AuctionBadge.Words(
        closed: String(localized: "Closed", table: "Items"), ended: String(localized: "Ended", table: "Items"),
        started: String(localized: "Started", table: "Items"), unknown: String(localized: "Unknown", table: "Items"))

    static func useSiteValue(_ site: String) -> String {
        String(localized: "Use site value (\(site))", table: "Items")
    }

    static func saved(_ date: Date) -> String {
        let day = date.formatted(date: .abbreviated, time: .omitted)
        return String(localized: "Saved \(day)", table: "Items")
    }

    static func photos(_ count: Int) -> String {
        count == 1
            ? String(localized: "1 photo", table: "Items")
            : String(localized: "\(count) photos", table: "Items")
    }

    static func shadowName(_ value: String) -> String {
        switch value {
        case "none": String(localized: "None", table: "Items")
        case "strong": String(localized: "Strong", table: "Items")
        default: String(localized: "Soft", table: "Items")
        }
    }

    static func polishState(_ state: PolishState, useOriginal: Bool) -> String? {
        if useOriginal { return String(localized: "The card shows the original photo.", table: "Items") }
        switch state {
        case .waitingForInput:
            return String(localized: "The catalog image starts after the photo uploads.", table: "Items")
        case .pending:
            return String(localized: "Making the catalog image…", table: "Items")
        case .ready:
            return String(localized: "The card shows the catalog image. The original photo stays below.", table: "Items")
        case .failed:
            return String(
                localized: "Saver could not make the catalog image. The card shows the original photo.", table: "Items")
        case .disabled:
            return String(localized: "Catalog images are off for this item.", table: "Items")
        default:
            return nil
        }
    }

    // MARK: - Freshness (`05`)

    static func freshness(_ record: ListingRecord, now: Date = Date()) -> String? {
        let relative = RelativeDateTimeFormatter()
        relative.unitsStyle = .short
        if let refreshed = record.lastRefreshedAt {
            let updated = relative.localizedString(for: refreshed, relativeTo: now)
            if let checked = record.lastCheckedAt, checked > refreshed, record.lastCheckError != nil {
                let failed = relative.localizedString(for: checked, relativeTo: now)
                return String(localized: "Updated \(updated) · check failed \(failed)", table: "Items")
            }
            return String(localized: "Updated \(updated)", table: "Items")
        }
        if let observed = record.observedAt {
            let time = observed.formatted(date: .abbreviated, time: .shortened)
            return String(localized: "As of \(time)", table: "Items")
        }
        return nil
    }

    // MARK: - Fields

    static func label(_ key: ListingField.Key, isAuction: Bool) -> String {
        switch key {
        case .price: String(localized: "Price", table: "Items")
        case .shop: String(localized: "Shop", table: "Items")
        case .condition: String(localized: "Condition", table: "Items")
        case .variant: String(localized: "Variant", table: "Items")
        case .category: String(localized: "Category", table: "Items")
        case .currentBid: String(localized: "Current bid", table: "Items")
        case .startingBid: String(localized: "Starting bid", table: "Items")
        case .bidCount: String(localized: "Bids", table: "Items")
        case .endsAt: String(localized: "Ends", table: "Items")
        case .startsAt: String(localized: "Starts", table: "Items")
        case .status: String(localized: "Status", table: "Items")
        case .kind: String(localized: "Auction type", table: "Items")
        case .lotNumber: String(localized: "Lot number", table: "Items")
        case .house: String(localized: "Auction house", table: "Items")
        case .auctionTitle: String(localized: "Auction", table: "Items")
        case .pickupLocation: String(localized: "Pickup location", table: "Items")
        case .buyersPremiumPct: String(localized: "Buyer's premium", table: "Items")
        case .estimateLow: String(localized: "Estimate (low)", table: "Items")
        case .estimateHigh: String(localized: "Estimate (high)", table: "Items")
        }
    }

    static func choice(_ value: String) -> String {
        switch value {
        case "open": String(localized: "Open", table: "Items")
        case "closing": String(localized: "Closing", table: "Items")
        case "closed": String(localized: "Closed", table: "Items")
        case "timed": String(localized: "Timed", table: "Items")
        case "live": String(localized: "Live", table: "Items")
        default: value
        }
    }

    /// The shown text of a value; nil for "Unknown".
    static func value(_ value: ListingField.Value?, key: ListingField.Key, currency: String?) -> String? {
        guard let value else { return nil }
        switch (value, key.format) {
        case let (.amount(amount), .money):
            let text = ListingFormat.money(CardListing.Money(amount: amount, currency: currency))
            return currency == nil ? "\(text) (\(currencyNotStated))" : text
        case let (.amount(amount), .percent):
            return "\(NSDecimalNumber(decimal: amount).doubleValue.formatted())%"
        case let (.integer(number), _):
            return number.formatted()
        case let (.date(date), _):
            return date.formatted(date: .abbreviated, time: .shortened)
        case let (.text(text), .choice):
            return choice(text)
        case let (.text(text), _):
            return text
        case let (.amount(amount), _):
            return NSDecimalNumber(decimal: amount).doubleValue.formatted()
        }
    }

    static let invalidNumber = String(localized: "Enter a number.", table: "Items")
}
