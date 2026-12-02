import Foundation
import GRDB

/// The home and pickup positions (WP-3.8). They come from the device's geocoder, one request at a
/// time, and are stored in `user_settings.home_*` and `auction_details.pickup_*` (`02`).
extension SyncEngine {
    /// One queue per account; found places stay in a file of the account's folder.
    public nonisolated func makeGeocodingQueue(geocoder: any AddressGeocoder = AppleAddressGeocoder()) -> GeocodingQueue {
        GeocodingQueue(geocoder: geocoder, cacheFile: store.directoryURL.appendingPathComponent("geocode-cache.json"))
    }

    /// The home position, nil while the address is empty or not found.
    public func homeCoordinate() throws -> Coordinate? {
        try dbRead { db in
            let row = try UserSettings.fetchOne(db, key: userID)
            return Coordinate(latitude: row?.homeLat, longitude: row?.homeLng)
        }
    }

    /// Finds the home address when it has no position. Returns the position, or nil when the
    /// address is empty or not found. Errors of the geocoder go to the caller.
    @discardableResult
    public func geocodeHome(using queue: GeocodingQueue) async throws -> Coordinate? {
        let (label, known) = try dbRead { db -> (String?, Coordinate?) in
            let row = try UserSettings.fetchOne(db, key: userID)
            return (row?.homeLabel, Coordinate(latitude: row?.homeLat, longitude: row?.homeLng))
        }
        if let known { return known }
        guard let label, !label.isEmpty, let place = try await queue.coordinate(of: label) else { return nil }
        let current = try dbRead { db in try UserSettings.fetchOne(db, key: userID)?.homeLabel }
        guard current == label else { return nil }
        try write(.userSettings, id: userID, fields: ["home_lat": .number(place.latitude), "home_lng": .number(place.longitude)])
        return place
    }

    /// Items with a pickup place and no position: the pickup text (a correction first), by item.
    public func pickupsWithoutPosition() throws -> [(itemID: EntityID, address: String)] {
        try dbRead { db in
            try AuctionDetails.fetchAll(
                db,
                sql: """
                    SELECT a.* FROM auction_details a JOIN items i ON i.id = a.id
                    WHERE a.deleted_at IS NULL AND i.deleted_at IS NULL AND i.purged_at IS NULL
                      AND (a.pickup_lat IS NULL OR a.pickup_lng IS NULL)
                    ORDER BY a.updated_at DESC
                    """
            ).compactMap { row in Self.pickupAddress(row).map { (row.id, $0) } }
        }
    }

    /// Finds the pickup place of every item that has none, one at a time. The first geocoder error
    /// stops the run and is thrown (the queue waits before it asks again); a place that is not found
    /// stays blank. Returns the count of positions stored.
    @discardableResult
    public func geocodePickups(using queue: GeocodingQueue) async throws -> Int {
        var stored = 0
        for (itemID, address) in try pickupsWithoutPosition() where try await geocodePickup(itemID, address, using: queue) {
            stored += 1
        }
        return stored
    }

    /// The same for one item. False when it has no pickup text, has a position, or none is found.
    @discardableResult
    public func geocodePickup(itemID: EntityID, using queue: GeocodingQueue) async throws -> Bool {
        guard let address = try pickupsWithoutPosition().first(where: { $0.itemID == itemID })?.address else { return false }
        return try await geocodePickup(itemID, address, using: queue)
    }

    private func geocodePickup(_ itemID: EntityID, _ address: String, using queue: GeocodingQueue) async throws -> Bool {
        guard let place = try await queue.coordinate(of: address) else { return false }
        let unchanged = try dbRead { db in
            try AuctionDetails.fetchOne(db, key: itemID).flatMap(Self.pickupAddress) == address
        }
        guard unchanged else { return false }
        try write(.auctionDetails, id: itemID, fields: ["pickup_lat": .number(place.latitude), "pickup_lng": .number(place.longitude)])
        return true
    }

    /// The distance text of an item for `locale`, nil while the home or the pickup position is unknown.
    public func pickupDistance(itemID: EntityID, locale: Locale = .current) throws -> String? {
        let home = try homeCoordinate()
        let pickup = try dbRead { db in
            try AuctionDetails.fetchOne(db, key: itemID).flatMap { Coordinate(latitude: $0.pickupLat, longitude: $0.pickupLng) }
        }
        return DistanceText.text(home: home, pickup: pickup, locale: locale)
    }

    static func pickupAddress(_ auction: AuctionDetails) -> String? {
        var address = auction.pickupLocation
        if case let .string(text)? = auction.userOverrides?["pickup_location"] { address = text }
        let trimmed = address?.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed?.isEmpty == false ? trimmed : nil
    }
}
