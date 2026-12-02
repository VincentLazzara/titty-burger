import Foundation
import GRDB

/// The cover image of a listing, staged in `staging/` (`06`: bytes as served, never a screenshot).
public struct ListingCover: Sendable {
    public var original: StagedFile
    public var mime: String
    public var sourceURL: String
    public var width: Int
    public var height: Int
    public var thumbnail: StagedFile
    public var thumbnailMime: String
    public var thumbnailWidth: Int
    public var thumbnailHeight: Int
    public var dominantColor: String?
}

public enum ListingCaptureError: Error, Equatable, Sendable {
    case notWebURL
}

extension SyncEngine {
    /// Automatic reads of a failed fill: at most this many, this far apart. Retry always works.
    public static let listingAutoAttempts = 3
    public static let listingRetryInterval: TimeInterval = 600

    // MARK: - Save first

    /// Save first (WP-3.10): the item with its source, `product_details` with the site, and a
    /// pending fill row, in one transaction. The read comes after (`ListingFiller`).
    @discardableResult
    public func trackListing(url: URL, site: ListingSite?, itemID: EntityID = EntityID()) throws -> EntityID {
        guard let domain = ListingRows.sourceDomain(url) else { throw ListingCaptureError.notWebURL }
        try dbWrite { db in
            if let stored = try String.fetchOne(db, sql: "SELECT hlc_last FROM sync_state WHERE id = 1") {
                hlc.receive(version: stored)
            }
            let item: JSONMap = [
                "type": .string(ListingRows.itemType(for: site).rawValue), "source_url": .string(url.absoluteString),
                "source_domain": .string(domain),
            ]
            try write(.items, id: itemID, fields: item, db: db)
            try write(.productDetails, id: itemID, fields: ["site": .string((site ?? .generic).rawValue)], db: db)
            try ListingFill(itemId: itemID, url: url.absoluteString, state: .pending, updatedAt: clock()).insert(db)
        }
        SaverLog.log(.info, .capture, "listing_tracked", ["item": .string(itemID.string)])
        trigger(.localChange)
        return itemID
    }

    // MARK: - Fill state

    public func listingFill(itemID: EntityID) throws -> ListingFill? {
        try dbRead { db in try ListingFill.fetchOne(db, key: itemID) }
    }

    /// Fills that an automatic run reads now: pending ones, and failed ones under the attempt limit
    /// whose last attempt is old enough. Items in Trash wait.
    public func dueListingFills(now: Date) throws -> [ListingFill] {
        let fills = try dbRead { db in
            try ListingFill.fetchAll(
                db,
                sql: """
                    SELECT f.* FROM listing_fills f JOIN items i ON i.id = f.item_id
                    WHERE f.state IN ('pending', 'failed') AND i.deleted_at IS NULL AND i.purged_at IS NULL
                    ORDER BY f.updated_at
                    """)
        }
        return fills.filter { fill in
            guard fill.state == .failed else { return true }
            let last = fill.lastAttemptAt ?? .distantPast
            return fill.attempts < Self.listingAutoAttempts && now.timeIntervalSince(last) >= Self.listingRetryInterval
        }
    }

    /// A process that ended during a read left `reading`: those reads start again.
    public func resetInterruptedListingReads() throws {
        try dbWrite { db in
            try db.execute(sql: "UPDATE listing_fills SET state = 'pending' WHERE state = 'reading'")
        }
    }

    /// Retry: the fill is pending again, with a new attempt budget. A done fill stays done.
    public func retryListingFill(itemID: EntityID) throws {
        try updateFill(itemID) { fill in
            guard fill.state == .failed || fill.state == .pending else { return false }
            fill.state = .pending
            fill.attempts = 0
            return true
        }
    }

    /// Marks the start of a read. Nil when the fill is done, gone or not a listing.
    func beginListingRead(itemID: EntityID) throws -> ListingFill? {
        var started: ListingFill?
        try updateFill(itemID) { fill in
            guard [.pending, .failed, .reading].contains(fill.state) else { return false }
            fill.state = .reading
            fill.lastAttemptAt = clock()
            started = fill
            return true
        }
        return started
    }

    func failListingRead(itemID: EntityID, code: String) throws {
        try updateFill(itemID) { fill in
            guard fill.state == .reading else { return false }
            fill.state = .failed
            fill.attempts += 1
            fill.lastError = code
            return true
        }
        SaverLog.log(.info, .capture, "listing_read_failed", ["item": .string(itemID.string), "code": .string(code)])
    }

    private func updateFill(_ itemID: EntityID, _ change: (inout ListingFill) -> Bool) throws {
        try dbWrite { db in
            guard var fill = try ListingFill.fetchOne(db, key: itemID), change(&fill) else { return }
            fill.updatedAt = clock()
            try fill.update(db)
        }
    }

    // MARK: - Shared URLs (iPhone)

    /// URL items that this device saved in the share extension or the app since `since`, with no
    /// listing values and no fill row. The caller asks the registry which ones are listings.
    public func sharedListingCandidates(since: Date) throws -> [(itemID: EntityID, url: URL)] {
        let rows = try dbRead { db in
            try Row.fetchAll(
                db,
                sql: """
                    SELECT i.id, i.source_url FROM items i
                    WHERE i.type IN ('bookmark', 'link') AND i.captured_by IN ('share', 'ios')
                      AND i.deleted_at IS NULL AND i.purged_at IS NULL AND i.source_url IS NOT NULL
                      AND i.created_at >= ? AND json_extract(i.field_versions, '$.type') LIKE ?
                      AND NOT EXISTS (SELECT 1 FROM listing_fills f WHERE f.item_id = i.id)
                      AND NOT EXISTS (SELECT 1 FROM product_details p WHERE p.id = i.id)
                    ORDER BY i.created_at
                    """,
                arguments: [StoreDate.text(since), "%:" + deviceID.string])
        }
        return rows.compactMap { row in
            guard let id = EntityID(row["id"] as String), let text: String = row["source_url"],
                let url = URL(string: text), ListingRows.sourceDomain(url) != nil
            else { return nil }
            return (id, url)
        }
    }

    /// Records the registry's answer for a shared URL: pending when it is a listing, else
    /// `not_listing`, so the URL is not asked about again.
    public func classifySharedURL(itemID: EntityID, url: URL, isListing: Bool) throws {
        try dbWrite { db in
            guard try ListingFill.fetchOne(db, key: itemID) == nil else { return }
            try ListingFill(
                itemId: itemID, url: url.absoluteString, state: isListing ? .pending : .notListing, updatedAt: clock()
            ).insert(db)
        }
    }

    // MARK: - Fill

    /// Writes a read in one transaction: the cover (original and thumbnail), the title while the
    /// item has none, `product_details`, and the `auction_details` create with `observed_*`
    /// (`observed_by = capture`). An `auction_details` row that exists keeps its observed values
    /// and `user_overrides`; only its empty descriptive fields are filled. False when the item went
    /// to Trash or is gone: nothing is written and the staged files are removed.
    @discardableResult
    func commitListingFill(itemID: EntityID, result: ListingResult, cover: ListingCover?, coverFailed: Bool) throws
        -> Bool
    {
        let staged = cover.map { [$0.original.url, $0.thumbnail.url] } ?? []
        var moved: [(staged: URL, blob: URL)] = []
        let observedAt = clock()
        let coverColor = cover?.dominantColor
        let written: Bool
        do {
            written = try dbWrite { db -> Bool in
                guard let item = try Item.fetchOne(db, key: itemID), item.deletedAt == nil, item.purgedAt == nil else {
                    try ListingFill.deleteOne(db, key: itemID)
                    return false
                }
                if let stored = try String.fetchOne(db, sql: "SELECT hlc_last FROM sync_state WHERE id = 1") {
                    hlc.receive(version: stored)
                }
                // The site of the save (registry match) stays when only the generic parser read the page.
                var result = result
                if result.site == .generic, let saved = try ProductDetails.fetchOne(db, key: itemID)?.site {
                    result.site = saved
                }
                var gallery: [EntityID] = []
                if let cover, item.coverAssetId == nil {
                    let originalID = EntityID()
                    try addAsset(
                        itemID: itemID, assetID: originalID, role: .original, mime: cover.mime, file: cover.original,
                        fields: [
                            "source_image_url": .string(cover.sourceURL), "width": .number(Double(cover.width)),
                            "height": .number(Double(cover.height)),
                        ], moved: &moved, db: db)
                    try addAsset(
                        itemID: itemID, assetID: EntityID(), role: .thumbnail, mime: cover.thumbnailMime,
                        file: cover.thumbnail,
                        fields: [
                            "source_image_url": .string(cover.sourceURL),
                            "width": .number(Double(cover.thumbnailWidth)),
                            "height": .number(Double(cover.thumbnailHeight)),
                        ], moved: &moved, db: db)
                    gallery = [originalID]
                    var coverFields: JSONMap = ["cover_asset_id": .string(originalID.string)]
                    if item.dominantColor == nil, let coverColor { coverFields["dominant_color"] = .string(coverColor) }
                    try write(.items, id: itemID, fields: coverFields, db: db)
                }
                if (item.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                    let title = result.title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty
                {
                    try write(.items, id: itemID, fields: ["title": .string(title)], db: db)
                }
                try write(.productDetails, id: itemID, fields: ListingRows.product(result, gallery: gallery), db: db)
                if let existing = try AuctionDetails.fetchOne(db, key: itemID) {
                    if let auction = result.auction {
                        let empty = ListingRows.auctionDescription(auction).filter { key, _ in
                            Self.isEmpty(key, in: existing)
                        }
                        if !empty.isEmpty { try write(.auctionDetails, id: itemID, fields: empty, db: db) }
                    }
                } else if let create = ListingRows.auctionCreate(result, observedAt: observedAt) {
                    try write(.auctionDetails, id: itemID, fields: create, db: db)
                }
                guard var fill = try ListingFill.fetchOne(db, key: itemID) else { return true }
                fill.state = .done
                fill.attempts = 0
                fill.lastError = coverFailed ? ListingReadFailure.coverFailedCode : nil
                fill.filledAt = observedAt
                fill.updatedAt = observedAt
                try fill.update(db)
                return true
            }
        } catch {
            for file in moved { try? FileManager.default.moveItem(at: file.blob, to: file.staged) }
            throw error
        }
        for url in staged where !moved.contains(where: { $0.staged == url }) {
            try? FileManager.default.removeItem(at: url)
        }
        SaverLog.log(
            .info, .capture, written ? "listing_filled" : "listing_fill_dropped",
            ["item": .string(itemID.string), "cover": .bool(cover != nil)])
        if written { trigger(.localChange) }
        return written
    }

    /// One asset of a fill: staged bytes renamed to `blobs/<sha256>`, cache entry, upload queue and
    /// the asset row, as `saveCapture` does.
    private func addAsset(
        itemID: EntityID, assetID: EntityID, role: AssetRole, mime: String, file: StagedFile, fields: JSONMap,
        moved: inout [(staged: URL, blob: URL)], db: Database
    ) throws {
        let blob = try store.blobURL(sha256: file.sha256)
        if !FileManager.default.fileExists(atPath: blob.path) {
            try FileManager.default.moveItem(at: file.url, to: blob)
            moved.append((file.url, blob))
        }
        try LocalAssetCacheEntry(assetId: assetID, path: "blobs/\(file.sha256)", bytes: file.bytes, lastUsedAt: clock())
            .save(db)
        try SyncDatabase.queueUpload(db, assetID: assetID, at: clock())
        var row: JSONMap = [
            "item_id": .string(itemID.string), "role": .string(role.rawValue),
            "acquisition": .string(Acquisition.backgroundFetch.rawValue), "mime": .string(mime),
            "bytes": .number(Double(file.bytes)), "sha256": .string(file.sha256),
            "bucket": .string(role.bucket.rawValue), "storage_path": .string("\(userID.string)/\(file.sha256)"),
            "state": .string(AssetState.pendingUpload.rawValue), "origin_device_id": .string(deviceID.string),
        ]
        row.merge(fields) { $1 }
        try write(.assets, id: assetID, fields: row, db: db)
    }

    private static func isEmpty(_ key: String, in row: AuctionDetails) -> Bool {
        switch key {
        case "kind": row.kind == nil
        case "house": row.house == nil
        case "house_color": row.houseColor == nil
        case "auction_title": row.auctionTitle == nil
        case "lot_number": row.lotNumber == nil
        case "parent_url": row.parentUrl == nil
        case "pickup_location": row.pickupLocation == nil
        case "buyers_premium_pct": row.buyersPremiumPct == nil
        case "estimate_low": row.estimateLow == nil
        case "estimate_high": row.estimateHigh == nil
        case "currency": row.currency == nil
        default: false
        }
    }
}

extension ListingRows {
    /// `items.source_domain` by `source_domain_steps` (`tools/fixtures/url-normalization.json`);
    /// nil for a URL that is not http or https.
    static func sourceDomain(_ url: URL) -> String? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
            let scheme = components.scheme?.lowercased(), scheme == "http" || scheme == "https",
            var host = components.encodedHost?.lowercased()
        else { return nil }
        while host.hasSuffix(".") { host.removeLast() }
        if host.hasPrefix("www.") { host.removeFirst(4) }
        return host.isEmpty ? nil : host
    }
}
