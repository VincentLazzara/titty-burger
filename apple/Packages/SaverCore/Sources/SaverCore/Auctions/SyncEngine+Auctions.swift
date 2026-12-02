import Foundation
import GRDB

/// The auction tracker on one device (WP-6.3, `02` "Tracker tables"): save first, catalog pages
/// written in one transaction each with only the values that changed, the read state, user flags
/// and "Save to Library". Reads happen in `CatalogPuller`; this file only writes rows.
extension SyncEngine {
    // MARK: - Save first

    /// Adds a catalog to the tracker (or shows it again when it was hidden). The `auctions` row
    /// exists before the first page is read. Returns its id, which every device computes alike.
    @discardableResult
    public func trackAuction(url: URL, site: ListingSite, siteAuctionID: String) throws -> EntityID {
        let id = TrackerIDs.auctionID(site: site, siteAuctionID: siteAuctionID)
        try dbWrite { db in
            if let existing = try Auction.fetchOne(db, key: id) {
                if existing.hidden { try write(.auctions, id: id, fields: ["hidden": .bool(false)], db: db) }
                return
            }
            try write(
                .auctions, id: id,
                fields: [
                    "site": .string(site.rawValue), "url": .string(url.absoluteString),
                    "site_auction_id": .string(siteAuctionID),
                ], db: db)
        }
        SaverLog.log(.info, .capture, "auction_tracked", ["auction": .string(id.string)])
        trigger(.localChange)
        return id
    }

    // MARK: - Catalog pages

    /// Writes one catalog page in one transaction: the auction values on page 1, then each lot's
    /// changed values (a new lot gets every value). `observed_at` is written only with another
    /// observed change, so a re-read of an unchanged catalog writes nothing. Returns the lot ids of
    /// the page.
    @discardableResult
    public func commitCatalogPage(auctionID: EntityID, page: AuctionCatalogPage, zone: TimeZone? = nil) throws
        -> [EntityID]
    {
        let now = clock()
        let ids = try dbWrite { db -> [EntityID] in
            guard let auction = try Auction.fetchOne(db, key: auctionID) else { return [] }
            if let info = page.auction {
                let fields = Self.auctionFields(info, reference: auction, zone: zone ?? .current)
                let changed = try Self.changed(fields, in: RowCodec.load(.auctions, id: auctionID, in: db))
                if !changed.isEmpty { try write(.auctions, id: auctionID, fields: changed, db: db) }
            }
            var ids: [EntityID] = []
            for lot in page.lots {
                let id = TrackerIDs.lotID(auctionID: auctionID, key: lot.siteLotId)
                ids.append(id)
                let fields = Self.lotFields(lot, observedAt: now)
                guard let current = try RowCodec.load(.auctionLots, id: id, in: db) else {
                    var create = fields
                    create["auction_id"] = .string(auctionID.string)
                    create["lot_number"] = .string(lot.lotNumber ?? lot.siteLotId)
                    create["site_lot_id"] = .string(lot.siteLotId)
                    try write(.auctionLots, id: id, fields: create, db: db)
                    continue
                }
                var changed = Self.changed(fields.filter { $0.key != "observed_at" }, in: current)
                if changed.keys.contains(where: { $0.hasPrefix("observed_") }) { changed["observed_at"] = fields["observed_at"] }
                if !changed.isEmpty { try write(.auctionLots, id: id, fields: changed, db: db) }
            }
            return ids
        }
        trigger(.localChange)
        return ids
    }

    /// The end of a read. A complete read (every page, no error) marks lots that are no longer in
    /// the catalog as `removed`; they come back if a later read has them.
    public func finishCatalogPull(auctionID: EntityID, seen: Set<EntityID>, complete: Bool) throws {
        try dbWrite { db in
            guard let auction = try Auction.fetchOne(db, key: auctionID) else { return }
            var fields: JSONMap = [
                "last_pulled_at": .string(nowText), "last_pulled_by": .string(deviceID.string),
            ]
            if auction.lastPullError != nil { fields["last_pull_error"] = .null }
            try write(.auctions, id: auctionID, fields: fields, db: db)
            guard complete else { return }
            let gone = try AuctionLot.filter(Column("auction_id") == auctionID).fetchAll(db)
                .filter { !seen.contains($0.id) && $0.observedStatus != .removed }
            for lot in gone {
                try write(
                    .auctionLots, id: lot.id,
                    fields: ["observed_status": .string(AuctionStatus.removed.rawValue), "observed_at": .string(nowText)],
                    db: db)
            }
        }
        trigger(.localChange)
    }

    /// A read that failed: the auction shows the error until the next read succeeds.
    public func failCatalogPull(auctionID: EntityID, code: String) throws {
        try dbWrite { db in
            guard let auction = try Auction.fetchOne(db, key: auctionID), auction.lastPullError != code else { return }
            try write(.auctions, id: auctionID, fields: ["last_pull_error": .string(code)], db: db)
        }
        SaverLog.log(.info, .capture, "auction_read_failed", ["auction": .string(auctionID.string), "code": .string(code)])
        trigger(.localChange)
    }

    /// Tracked auctions this Mac should read now (`CatalogCadence`).
    public func dueCatalogPulls(now: Date, failedAt: [EntityID: Date] = [:]) throws -> [Auction] {
        try dbRead { db in try Auction.filter(Column("deleted_at") == nil).order(Column("id")).fetchAll(db) }
            .filter { auction in
                CatalogCadence.isDue(
                    now: now, endsAt: auction.observedEndsAt, lastPulledAt: auction.lastPulledAt, hidden: auction.hidden,
                    state: auction.state, lastFailedAt: failedAt[auction.id])
            }
    }

    // MARK: - User flags and attributes

    /// "Remove from Tracker" (hidden) and its undo. Lots stay for comparisons.
    public func setAuctionHidden(_ auctionID: EntityID, hidden: Bool) throws {
        try write(.auctions, id: auctionID, fields: ["hidden": .bool(hidden)])
    }

    /// Keys of `user_flags`: `seen_at`, `hidden`, `junk`, `starred`. A null value removes a key.
    public func setLotFlags(_ lotID: EntityID, _ flags: JSONMap) throws {
        try write(.auctionLots, id: lotID, fields: ["user_flags": .object(flags)])
    }

    /// Marks lots seen once; a lot already seen keeps its first time.
    public func markLotsSeen(_ lotIDs: [EntityID]) throws {
        let unseen = try dbRead { db in
            try AuctionLot.filter(keys: lotIDs).fetchAll(db).filter { $0.userFlags?["seen_at"] == nil }.map(\.id)
        }
        guard !unseen.isEmpty else { return }
        try dbWrite { db in
            for id in unseen {
                try write(.auctionLots, id: id, fields: ["user_flags": .object(["seen_at": .string(nowText)])], db: db)
            }
        }
        trigger(.localChange)
    }

    // MARK: - Save to Library

    /// "Save to Library": the lot becomes an auction item with its observed values, its suggested
    /// attributes and a pending listing read for the cover (WP-3.10), and the lot links the item.
    /// From then on the item refreshes per lot like any saved auction item. Returns the item id;
    /// a lot saved before returns its item.
    @discardableResult
    public func promoteLot(_ lotID: EntityID, itemID: EntityID = EntityID()) throws -> EntityID {
        let id = try dbWrite { db -> EntityID? in
            guard let lot = try AuctionLot.fetchOne(db, key: lotID), let url = lot.url.flatMap(URL.init(string:)),
                let domain = ListingRows.sourceDomain(url)
            else { return nil }
            if let existing = lot.itemId, let item = try Item.fetchOne(db, key: existing), item.purgedAt == nil {
                return existing
            }
            let auction = try Auction.fetchOne(db, key: lot.auctionId)
            var item: JSONMap = [
                "type": .string(ItemType.auction.rawValue), "source_url": .string(url.absoluteString),
                "source_domain": .string(domain),
            ]
            if let title = lot.title { item["title"] = .string(title) }
            try write(.items, id: itemID, fields: item, db: db)
            var product: JSONMap = ["site": .string((auction?.site ?? .hibid).rawValue)]
            if let listing = lot.siteLotId { product["listing_id"] = .string(listing) }
            if let house = auction?.house { product["shop"] = .string(house) }
            if let category = lot.siteCategory { product["category"] = .string(category) }
            try write(.productDetails, id: itemID, fields: product, db: db)
            try write(.auctionDetails, id: itemID, fields: Self.auctionCreate(lot, auction: auction, now: nowText), db: db)
            if lot.attributes != nil || lot.userOverrides != nil {
                var attributes: JSONMap = [:]
                if let values = lot.attributes { attributes["attributes"] = .object(values) }
                if let values = lot.userOverrides { attributes["user_overrides"] = .object(values) }
                try write(.itemAttributes, id: itemID, fields: attributes, db: db)
            }
            try write(.auctionLots, id: lotID, fields: ["item_id": .string(itemID.string)], db: db)
            if try ListingFill.fetchOne(db, key: itemID) == nil {
                try ListingFill(itemId: itemID, url: url.absoluteString, state: .pending, updatedAt: clock()).insert(db)
            }
            return itemID
        }
        guard let id else { throw TrackerError.lotNotFound }
        SaverLog.log(.info, .capture, "lot_saved", ["lot": .string(lotID.string), "item": .string(id.string)])
        trigger(.localChange)
        return id
    }

    // MARK: - Distance

    /// Finds the pickup place of a tracked auction on this device (WP-3.8 queue). False when it
    /// has no pickup location, already has a position, or the place is not found.
    @discardableResult
    public func geocodeAuctionPickup(_ auctionID: EntityID, using queue: GeocodingQueue) async throws -> Bool {
        let address = try dbRead { db -> String? in
            guard let auction = try Auction.fetchOne(db, key: auctionID), auction.pickupLat == nil || auction.pickupLng == nil
            else { return nil }
            return auction.pickupLocation?.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard let address, !address.isEmpty, let place = try await queue.coordinate(of: address) else { return false }
        try write(.auctions, id: auctionID, fields: ["pickup_lat": .number(place.latitude), "pickup_lng": .number(place.longitude)])
        return true
    }

    /// "~12 mi" from home to the auction's pickup, nil while either position is unknown.
    public func auctionPickupDistance(_ auctionID: EntityID, locale: Locale = .current) throws -> String? {
        let home = try homeCoordinate()
        let pickup = try dbRead { db in
            try Auction.fetchOne(db, key: auctionID).flatMap { Coordinate(latitude: $0.pickupLat, longitude: $0.pickupLng) }
        }
        return DistanceText.text(home: home, pickup: pickup, locale: locale)
    }

    // MARK: - Rows

    static func auctionFields(_ info: AuctionCatalogPage.Auction, reference: Auction, zone: TimeZone) -> JSONMap {
        var fields: JSONMap = [:]
        fields["house"] = text(info.house)
        fields["title"] = text(info.title)
        fields["observed_starts_at"] = time(info.startsAt)
        fields["observed_ends_at"] = time(info.endsAt)
        if info.startsAt != nil || info.endsAt != nil { fields["observed_tz_assumed"] = .bool(info.tzAssumed) }
        fields["pickup_text"] = text(info.pickupText)
        if let pickup = info.pickupText,
            let start = PickupText.start(
                pickup, reference: info.endsAt.flatMap(WireDate.date) ?? reference.observedEndsAt ?? Date(), zone: zone)
        {
            fields["pickup_at"] = .string(WireDate.string(start))
        }
        fields["pickup_location"] = text(info.pickupLocation)
        if let count = info.lotCount { fields["lot_count"] = .number(Double(count)) }
        return fields
    }

    static func lotFields(_ lot: AuctionCatalogPage.Lot, observedAt: Date) -> JSONMap {
        var fields: JSONMap = [:]
        fields["url"] = .string(lot.url)
        fields["title"] = text(lot.title)
        fields["description"] = text(lot.description)
        fields["image_urls"] = lot.imageUrls.isEmpty ? nil : .array(lot.imageUrls.map(JSONValue.string))
        fields["site_category"] = text(lot.category)
        if let low = lot.estimateLow { fields["estimate_low"] = number(low.amount) }
        if let high = lot.estimateHigh { fields["estimate_high"] = number(high.amount) }
        fields["currency"] = text([lot.currentBid, lot.estimateLow, lot.estimateHigh].lazy.compactMap { $0?.currency }.first)
        // A lot without a bid has no current bid: null, so an old bid does not stay after a reset.
        fields["observed_current_bid"] = lot.currentBid.map { number($0.amount) } ?? .null
        fields["observed_bid_count"] = lot.bidCount.map { .number(Double($0)) } ?? .null
        fields["observed_ends_at"] = time(lot.endsAt) ?? .null
        fields["observed_status"] = .string((lot.status ?? .unknown).rawValue)
        fields["observed_at"] = .string(WireDate.string(observedAt))
        return fields
    }

    /// The `auction_details` create of a saved lot: descriptive values and `observed_*` from the
    /// last catalog read (`02`: observed values only in the create), unattended refresh.
    static func auctionCreate(_ lot: AuctionLot, auction: Auction?, now: String) -> JSONMap {
        var fields: JSONMap = [
            "kind": .string(AuctionKind.timed.rawValue),
            "lot_number": .string(lot.lotNumber),
            "observed_status": .string((lot.observedStatus ?? .unknown).rawValue),
            "observed_at": lot.observedAt.map { .string(WireDate.string($0)) } ?? .string(now),
            "observed_by": .string(ObservedBy.capture.rawValue),
            "refresh_capability": .string(RefreshCapability.unattended.rawValue),
        ]
        fields["house"] = text(auction?.house)
        fields["auction_title"] = text(auction?.title)
        fields["parent_url"] = text(auction?.url)
        fields["pickup_location"] = text(auction?.pickupLocation)
        fields["pickup_text"] = text(auction?.pickupText)
        fields["currency"] = text(lot.currency)
        if let low = lot.estimateLow { fields["estimate_low"] = number(low) }
        if let high = lot.estimateHigh { fields["estimate_high"] = number(high) }
        if let ends = lot.observedEndsAt ?? auction?.observedEndsAt {
            fields["observed_ends_at"] = .string(WireDate.string(ends))
            fields["observed_tz_assumed"] = .bool(lot.observedEndsAt == nil && auction?.observedTzAssumed == true)
        }
        if let bid = lot.observedCurrentBid { fields["observed_current_bid"] = number(bid) }
        if let count = lot.observedBidCount { fields["observed_bid_count"] = .number(Double(count)) }
        return fields
    }

    /// The fields of `fields` whose value differs from `row` (numbers by value, times within 5 s).
    static func changed(_ fields: JSONMap, in row: JSONMap?) -> JSONMap {
        guard let row else { return fields }
        return fields.filter { key, value in !same(value, row[key] ?? .null) }
    }

    private static func same(_ a: JSONValue, _ b: JSONValue) -> Bool {
        switch (a, b) {
        case let (.number(x), .number(y)): return abs(x - y) < 0.000_001
        case let (.string(x), .string(y)):
            if x == y { return true }
            // HiBid gives seconds left, so one end time read twice can differ by a second or two.
            if let dx = WireDate.date(x), let dy = WireDate.date(y) { return abs(dx.timeIntervalSince(dy)) < 5 }
            if let dx = Double(x), let dy = Double(y) { return abs(dx - dy) < 0.000_001 }
            return false
        case let (.number(x), .string(y)), let (.string(y), .number(x)):
            return Double(y).map { abs($0 - x) < 0.000_001 } ?? false
        default: return a == b
        }
    }

    private static func text(_ value: String?) -> JSONValue? {
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
        return .string(value)
    }

    private static func number(_ value: Decimal) -> JSONValue { .number(NSDecimalNumber(decimal: value).doubleValue) }

    private static func time(_ value: String?) -> JSONValue? {
        guard let value, let date = WireDate.date(value) else { return nil }
        return .string(WireDate.string(date))
    }
}

public enum TrackerError: Error, Equatable, Sendable {
    case lotNotFound
    case notACatalog
}
