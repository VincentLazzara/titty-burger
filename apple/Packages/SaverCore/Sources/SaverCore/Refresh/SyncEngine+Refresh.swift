import Foundation
import GRDB

/// An auction item this device may check (`05`): refresh on, capability `unattended`, live item
/// with a source URL and a `next_refresh_at`.
public struct RefreshCandidate: Equatable, Sendable {
    public var itemID: EntityID
    public var url: URL
    public var site: ListingSite?
    /// `next_refresh_at`.
    public var nextRefreshAt: Date
    /// `next_refresh_at` plus this device's jitter (`refresh_schedule`).
    public var checkAt: Date
    /// Checked here since it became due; waits for the server's next `next_refresh_at`.
    public var checkedSinceDue: Bool

    /// The key of the 24 h pause: the site, else the host.
    public var siteKey: String { site?.rawValue ?? url.host() ?? "" }
}

/// A site that this device does not check unattended until `until` (`05`: 24 h after `blocked` or
/// `challenge`). Migration `refresh_pauses` in `Schema`.
public struct RefreshPause: SaverRecord, PersistableRecord {
    public static let databaseTableName = "refresh_pauses"
    public var site: String
    public var until: Date

    public init(site: String, until: Date) {
        self.site = site
        self.until = until
    }

    static let schema = ["CREATE TABLE refresh_pauses (site TEXT PRIMARY KEY NOT NULL, until TEXT NOT NULL) STRICT"]
}

extension SyncEngine {
    /// The `refresh_claim` sender of this account: the remote account behind the sync transport;
    /// nil for a transport that sends nothing.
    public nonisolated var refreshClaimer: (any RefreshClaiming)? { (transport as? RemoteSyncTransport)?.account }

    /// The auction row of an item, or nil.
    public func auctionDetails(itemID: EntityID) throws -> AuctionDetails? {
        try dbRead { db in try AuctionDetails.fetchOne(db, key: itemID) }
    }

    /// Items this device may check, with this device's check time. The jittered time stays in
    /// `refresh_schedule` while it fits the server's `next_refresh_at` (within 10% of the interval
    /// after it); a new `next_refresh_at` draws a new one. Refresh off for the account: none.
    public func refreshCandidates(now: Date, random: @Sendable () -> Double = { Double.random(in: 0..<1) }) throws
        -> [RefreshCandidate]
    {
        try dbWrite { db in
            let settingsOn = try Bool.fetchOne(
                db, sql: "SELECT refresh_enabled FROM user_settings WHERE id = ?", arguments: [userID])
            guard settingsOn ?? true else { return [] }
            let rows = try Row.fetchAll(
                db,
                sql: """
                    SELECT a.id, i.source_url, p.site, s.next_check_at FROM auction_details a
                    JOIN items i ON i.id = a.id
                    LEFT JOIN product_details p ON p.id = a.id
                    LEFT JOIN refresh_schedule s ON s.item_id = a.id
                    WHERE a.refresh_enabled = 1 AND a.refresh_capability = 'unattended' AND a.next_refresh_at IS NOT NULL
                      AND a.deleted_at IS NULL AND i.deleted_at IS NULL AND i.purged_at IS NULL
                      AND i.source_url IS NOT NULL
                    ORDER BY a.next_refresh_at
                    """)
            var out: [RefreshCandidate] = []
            for row in rows {
                guard let id = EntityID(row["id"] as String), let auction = try AuctionDetails.fetchOne(db, key: id),
                    let next = auction.nextRefreshAt, let text: String = row["source_url"], let url = URL(string: text)
                else { continue }
                let interval = AuctionEffective(auction).step(now: now).interval
                let window = RefreshCadence.jitter(interval, random: 1) + 1
                let stored: DatabaseValue = row["next_check_at"]
                var checkAt = stored.isNull ? nil : StoreDate.date(stored)
                if let time = checkAt, time < next || time.timeIntervalSince(next) > window { checkAt = nil }
                if checkAt == nil {
                    let drawn = next + RefreshCadence.jitter(interval, random: random())
                    try db.execute(
                        sql: "INSERT OR REPLACE INTO refresh_schedule (item_id, next_check_at) VALUES (?, ?)",
                        arguments: [id, StoreDate.text(drawn)])
                    checkAt = drawn
                }
                let site: String? = row["site"]
                out.append(
                    RefreshCandidate(
                        itemID: id, url: url, site: site.map(ListingSite.init(rawValue:)), nextRefreshAt: next,
                        checkAt: checkAt!, checkedSinceDue: (auction.lastCheckedAt ?? .distantPast) >= next))
            }
            return out
        }
    }

    public func refreshPauses(now: Date) throws -> [String: Date] {
        try dbRead { db in
            try RefreshPause.filter(Column("until") > StoreDate.text(now)).fetchAll(db)
                .reduce(into: [:]) { $0[$1.site] = $1.until }
        }
    }

    public func pauseRefresh(site: String, until: Date) throws {
        try dbWrite { db in try RefreshPause(site: site, until: until).save(db) }
    }

    /// After the user passed a check in the visible window, automatic checks of the site resume.
    public func resumeRefresh(site: String) throws {
        try dbWrite { db in _ = try RefreshPause.deleteOne(db, key: site) }
    }

    /// Queues the `report` op of one check (`02`) and shows its result here at once: the newest
    /// check sets `last_checked_at`, `refresh_state` and `last_check_error`; a successful one newer
    /// than `observed_at` sets the observed values it carries and `last_refreshed_at`. The server
    /// applies the same rules; its row replaces this one at the next pull. A failed check never
    /// changes the values or `last_refreshed_at`.
    public func report(itemID: EntityID, observation: RefreshObservation) throws {
        try dbWrite { db in
            var entry = OutboxEntry(
                entity: .auctionDetails, entityId: itemID, op: .report, fields: ["observation": observation.json],
                createdAt: clock())
            try entry.insert(db)
            guard var row = try AuctionDetails.fetchOne(db, key: itemID) else { return }
            let at = observation.observedAt
            if (row.lastCheckedAt ?? .distantPast) <= at {
                row.lastCheckedAt = at
                row.refreshState = observation.status
                row.lastCheckError = observation.status == .ok ? nil : (observation.error ?? observation.status.rawValue)
            }
            if observation.status == .ok {
                if (row.observedAt ?? .distantPast) < at {
                    Self.applyObserved(observation.fields, to: &row)
                    row.observedAt = at
                    row.observedBy = .refresh
                }
                if (row.lastRefreshedAt ?? .distantPast) < at {
                    row.lastRefreshedAt = at
                    row.lastRefreshedBy = deviceID
                }
            }
            try row.update(db)
        }
        SaverLog.log(
            .info, .sync, "refresh_reported",
            ["item": .string(itemID.string), "status": .string(observation.status.rawValue)])
        trigger(.localChange)
    }

    private static func applyObserved(_ fields: JSONMap, to row: inout AuctionDetails) {
        func decimal(_ key: String) -> Decimal? {
            if case let .number(value)? = fields[key] { return Decimal(string: String(value)) ?? Decimal(value) }
            return nil
        }
        if let value = decimal("current_bid") { row.observedCurrentBid = value }
        if let value = decimal("starting_bid") { row.observedStartingBid = value }
        if case let .number(value)? = fields["bid_count"] { row.observedBidCount = Int(value) }
        if let value = fields["starts_at"]?.stringValue.flatMap(WireDate.date) { row.observedStartsAt = value }
        if let value = fields["ends_at"]?.stringValue.flatMap(WireDate.date) { row.observedEndsAt = value }
        if case let .bool(value)? = fields["tz_assumed"] { row.observedTzAssumed = value }
        if let value = fields["status"]?.stringValue { row.observedStatus = AuctionStatus(rawValue: value) }
    }
}
