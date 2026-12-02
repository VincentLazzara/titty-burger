import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-10.11: `auction_details.house_color` (the house's brand color, `0022_bidwrangler_site.sql`).
/// A pulled row keeps it through the typed table and a local edit; a capture writes the color the
/// adapter read.
final class AuctionModelTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("auction-model-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "Test Mac")
    }

    override func tearDown() async throws {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    func testPulledHouseColorRoundTrips() async throws {
        let id = EntityID()
        let now = WireDate.string(Date())
        try await engine.applyPulledRows([
            (.items, [
                "id": .string(id.string), "type": .string("auction"), "captured_by": .string("extension"),
                "created_at": .string(now), "updated_at": .string(now), "seq": .number(1),
                "field_versions": .object([:]),
            ]),
            (.auctionDetails, [
                "id": .string(id.string), "house": .string("Enlisted Auctions"),
                "house_color": .string("#be1e2e"), "created_at": .string(now), "updated_at": .string(now),
                "seq": .number(2), "refresh_enabled": .bool(true), "field_versions": .object([:]),
            ]),
        ])

        let stored = try await store.pool.read { try AuctionDetails.fetchOne($0, key: id) }
        let details = try XCTUnwrap(stored)
        XCTAssertEqual(details.houseColor, "#be1e2e")
        let pulled = try await engine.row(.auctionDetails, id: id)
        XCTAssertEqual(pulled?["house_color"], .string("#be1e2e"))

        // A local edit of another field keeps the color.
        try await engine.write(.auctionDetails, id: id, fields: ["refresh_enabled": .bool(false)])
        let edited = try await engine.row(.auctionDetails, id: id) ?? [:]
        XCTAssertEqual(edited["house_color"], .string("#be1e2e"))
        XCTAssertEqual(edited["refresh_enabled"], .bool(false))
    }

    func testCaptureWritesTheHouseColor() throws {
        let json = """
            {"site": "bidwrangler", "kind": "auction", "url": "https://bid.enlistedauctions.com/ui/auctions/1/2",
             "listing_id": "2", "title": "Jack Stands", "images": [], "price": null, "shop": null,
             "condition": null, "variant": null, "category": null, "missing": [], "source": "adapter:bidwrangler",
             "auction": {"kind": null, "house": "Enlisted Auctions", "house_color": "#be1e2e",
               "auction_title": null, "lot_number": null, "starts_at": null, "ends_at": null, "tz_assumed": false,
               "current_bid": null, "starting_bid": null, "bid_count": null, "estimate_low": null,
               "estimate_high": null, "buyers_premium_pct": null, "pickup_location": null, "status": "open",
               "parent_url": null}}
            """
        let result = try ListingResult.decode(Data(json.utf8))
        XCTAssertEqual(result.auction?.houseColor, "#be1e2e")
        let fields = try XCTUnwrap(ListingRows.auctionCreate(result, observedAt: Date()))
        XCTAssertEqual(fields["house_color"], .string("#be1e2e"))

        var noColor = result
        noColor.auction?.houseColor = nil
        XCTAssertEqual(ListingRows.merge(noColor, over: result).auction?.houseColor, "#be1e2e")
    }

    /// A fill of an item whose `auction_details` row exists (a user override made it first) still
    /// writes the color, as it writes the other empty descriptive fields.
    func testFillOfAnExistingAuctionRowWritesTheHouseColor() async throws {
        let id = try await engine.trackListing(
            url: URL(string: "https://bid.enlistedauctions.com/ui/auctions/1/2")!, site: nil)
        let overrides: JSONValue = .object(["ends_at": .string("2026-10-05T01:00:00.000Z")])
        try await engine.write(.auctionDetails, id: id, fields: ["user_overrides": overrides])
        let before = try await engine.row(.auctionDetails, id: id)
        XCTAssertEqual(before?["house_color"] ?? .null, .null)

        let result = try ListingResult.decode(Data(Self.lotJSON.utf8))
        let written = try await engine.commitListingFill(itemID: id, result: result, cover: nil, coverFailed: false)
        XCTAssertTrue(written)

        let row = try await engine.row(.auctionDetails, id: id) ?? [:]
        XCTAssertEqual(row["house_color"], .string("#be1e2e"))
        XCTAssertEqual(row["house"], .string("Enlisted Auctions"))
        XCTAssertEqual(row["user_overrides"], overrides)
    }

    private static let lotJSON = """
        {"site": "bidwrangler", "kind": "auction", "url": "https://bid.enlistedauctions.com/ui/auctions/1/2",
         "listing_id": "2", "title": "Jack Stands", "images": [], "price": null, "shop": null,
         "condition": null, "variant": null, "category": null, "missing": [], "source": "adapter:bidwrangler",
         "auction": {"kind": null, "house": "Enlisted Auctions", "house_color": "#be1e2e",
           "auction_title": null, "lot_number": null, "starts_at": null, "ends_at": null, "tz_assumed": false,
           "current_bid": null, "starting_bid": null, "bid_count": null, "estimate_low": null,
           "estimate_high": null, "buyers_premium_pct": null, "pickup_location": null, "status": "open",
           "parent_url": null}}
        """
}

extension SyncEngine {
    /// Applies server rows as a pull does.
    fileprivate func applyPulledRows(_ rows: [(SyncEntity, JSONMap)]) throws {
        try dbWrite { db in
            for (entity, row) in rows { try applyIncoming(entity, row: row, db: db) }
        }
    }
}
