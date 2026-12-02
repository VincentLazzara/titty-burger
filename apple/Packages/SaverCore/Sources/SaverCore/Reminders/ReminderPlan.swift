import Foundation

/// The identifier of a reminder's local notification (`04` device side): `acct:<uid>:reminder:<id>`.
/// The account id in it lets an account switch remove exactly the old account's requests.
public enum ReminderIdentifier {
    public static func make(userID: EntityID, reminderID: EntityID) -> String {
        "acct:\(userID.string):reminder:\(reminderID.string)"
    }

    public static func prefix(userID: EntityID) -> String { "acct:\(userID.string):" }

    public static func parse(_ identifier: String) -> (userID: EntityID, reminderID: EntityID)? {
        let parts = identifier.split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 4, parts[0] == "acct", parts[2] == "reminder", let user = EntityID(String(parts[1])),
            let reminder = EntityID(String(parts[3]))
        else { return nil }
        return (user, reminder)
    }
}

/// What a reminder's notification says. The apps turn it into words from their string tables.
public struct ReminderContent: Equatable, Sendable {
    public enum Lead: Equatable, Sendable {
        /// Relative to the end (`<title> ends in 30 min`).
        case endsIn(seconds: Int)
        /// Relative to the start of a live sale.
        case startsIn(seconds: Int)
        /// An absolute time.
        case due
    }

    public var title: String?
    public var lead: Lead
    /// The effective current bid, else the starting bid (`Current bid $100 · updated 4:05 PM`).
    public var bid: CardListing.Money?
    public var bidUpdatedAt: Date?
    /// Set when the notification fires more than an hour after the last successful pull: the text
    /// then adds "End time as of <time>" (`04`).
    public var endTimeAsOf: Date?

    public init(
        title: String?, lead: Lead, bid: CardListing.Money? = nil, bidUpdatedAt: Date? = nil, endTimeAsOf: Date? = nil
    ) {
        self.title = title
        self.lead = lead
        self.bid = bid
        self.bidUpdatedAt = bidUpdatedAt
        self.endTimeAsOf = endTimeAsOf
    }
}

/// One local notification this device schedules for a reminder.
public struct ReminderNotification: Equatable, Sendable {
    public var identifier: String
    public var userID: EntityID
    public var reminderID: EntityID
    public var itemID: EntityID
    /// `occurrence_rev`; 0 for a reminder the server has not computed yet (created offline).
    public var rev: Int
    public var fireAt: Date
    public var content: ReminderContent
    /// True when `fireAt` is the server's time for `rev`, so scheduling it reports `scheduled_rev`.
    /// A reminder created or edited here and not yet acknowledged is scheduled from the local
    /// values and reports nothing until the server's revision arrives.
    public var reportable: Bool
}

/// The rows the plan reads, from the local database (`SyncEngine.reminderPlanInput`).
public struct ReminderPlanInput: Sendable {
    public var userID: EntityID
    public var deviceID: EntityID
    public var reminders: [Reminder]
    public var items: [EntityID: Item]
    public var auctions: [EntityID: AuctionDetails]
    /// Reminders with outbox ops that the server has not acknowledged.
    public var pendingEdits: Set<EntityID>
    public var defaultLeadSeconds: Int
    /// Server time of the last successful pull.
    public var lastPullAt: Date?

    public init(
        userID: EntityID, deviceID: EntityID, reminders: [Reminder], items: [EntityID: Item] = [:],
        auctions: [EntityID: AuctionDetails] = [:], pendingEdits: Set<EntityID> = [], defaultLeadSeconds: Int = 1800,
        lastPullAt: Date? = nil
    ) {
        self.userID = userID
        self.deviceID = deviceID
        self.reminders = reminders
        self.items = items
        self.auctions = auctions
        self.pendingEdits = pendingEdits
        self.defaultLeadSeconds = defaultLeadSeconds
        self.lastPullAt = lastPullAt
    }
}

/// Which local notifications this device keeps (`04` device side): one per live reminder that
/// targets the device and fires in the future, the soonest `cap` of them.
public enum ReminderPlanner {
    /// iOS keeps at most 64 pending requests; both platforms schedule the soonest 60.
    public static let cap = 60
    /// The last successful pull is old after an hour.
    public static let staleAfter: TimeInterval = 3600

    public static func plan(_ input: ReminderPlanInput, now: Date) -> [ReminderNotification] {
        var out: [ReminderNotification] = []
        for reminder in input.reminders where reminder.deletedAt == nil {
            guard reminder.devices.map({ $0.contains(input.deviceID) }) ?? true,
                let item = input.items[reminder.itemId], item.deletedAt == nil, item.purgedAt == nil
            else { continue }
            let auction = input.auctions[reminder.itemId]
            let local = reminder.occurrenceRev == nil || input.pendingEdits.contains(reminder.id)
            let fireAt =
                local
                ? fireAt(reminder, auction: auction, defaultLead: input.defaultLeadSeconds) : reminder.fireAt
            guard let fireAt, fireAt > now else { continue }
            out.append(
                ReminderNotification(
                    identifier: ReminderIdentifier.make(userID: input.userID, reminderID: reminder.id),
                    userID: input.userID, reminderID: reminder.id, itemID: item.id, rev: reminder.occurrenceRev ?? 0,
                    fireAt: fireAt,
                    content: content(reminder, item: item, auction: auction, fireAt: fireAt, lastPull: input.lastPullAt),
                    reportable: !local))
        }
        out.sort { ($0.fireAt, $0.reminderID) < ($1.fireAt, $1.reminderID) }
        return Array(out.prefix(cap))
    }

    /// `fire_at` as the server computes it (`0016` `reminder_fire_at`): absolute, the requested
    /// time; relative, the effective anchor time minus the lead. The anchor column picks the
    /// time; without it a live sale uses its start and any other auction its end.
    public static func fireAt(_ reminder: Reminder, auction: AuctionDetails?, defaultLead: Int) -> Date? {
        if reminder.kind == .absolute { return reminder.fireAtRequested }
        guard let values = auction.map(effective) else { return nil }
        let anchor = anchor(reminder, kind: values.kind)
        let time = anchor == .startsAt ? values.startsAt : values.endsAt
        return time?.addingTimeInterval(-Double(reminder.leadSeconds ?? defaultLead))
    }

    public static func anchor(_ reminder: Reminder, kind: AuctionKind?) -> ReminderAnchor {
        reminder.anchor ?? (kind == .live ? .startsAt : .endsAt)
    }

    static func effective(_ auction: AuctionDetails) -> AuctionValues {
        AuctionValues(auction, summary: ListingSummary(product: nil, auction: auction, fill: nil))
    }

    static func content(
        _ reminder: Reminder, item: Item, auction: AuctionDetails?, fireAt: Date, lastPull: Date?
    ) -> ReminderContent {
        let values = auction.map(effective)
        let lead: ReminderContent.Lead
        if reminder.kind == .relative {
            let seconds = reminder.leadSeconds ?? 0
            lead = anchor(reminder, kind: values?.kind) == .startsAt ? .startsIn(seconds: seconds) : .endsIn(seconds: seconds)
        } else {
            lead = .due
        }
        let title = [item.title, item.sourceTitle].compactMap { $0?.trimmingCharacters(in: .whitespaces) }
            .first { !$0.isEmpty }
        var stale: Date?
        if reminder.kind == .relative, let lastPull, fireAt.timeIntervalSince(lastPull) > staleAfter { stale = lastPull }
        return ReminderContent(
            title: title, lead: lead, bid: values?.amount,
            bidUpdatedAt: values?.amount == nil ? nil : auction?.lastRefreshedAt ?? auction?.observedAt,
            endTimeAsOf: stale)
    }
}
