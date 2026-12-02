import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-3.6, TEST-06: unknown listing values are marked, never invented; a correction is stored as a
/// `user_overrides` key and stays the shown value after a refresh brings new observed values
/// (`05` "Observed values versus user corrections"). The transport answers like the server.
final class ItemDetailTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var feed: PullFeed!
    private let endsAt = Date(timeIntervalSince1970: 1_800_000_000)
    private let corrected = Date(timeIntervalSince1970: 1_800_003_600)

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("ItemDetail-\(UUID().uuidString)")
        feed = PullFeed()
        var transport = RecordingTransport(userID: EntityID(), recorder: Recorder())
        transport.feed = feed
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: transport.userID)
        engine = try SyncEngine(store: store, transport: transport, platform: .mac, deviceName: "mac")
    }

    override func tearDown() {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    func testUnknownValuesAreMarked() async throws {
        let lot = try await seedLot()
        let record = try await XCTUnwrapAsync(try await engine.listingRecord(itemID: lot))
        XCTAssertTrue(record.card.isAuction)
        XCTAssertEqual(record.fields.map(\.key), ListingField.Key.auction)
        let unknown = Set(record.fields.filter(\.isUnknown).map(\.key))
        XCTAssertEqual(
            unknown,
            [.startingBid, .startsAt, .auctionTitle, .pickupLocation, .buyersPremiumPct, .estimateLow, .estimateHigh],
            "only the values the page did not give")
        XCTAssertEqual(record.field(.currentBid)?.value, .amount(100))
        XCTAssertEqual(record.field(.endsAt)?.value, .date(endsAt))
        XCTAssertEqual(record.field(.status)?.value, .text("open"))
        XCTAssertFalse(record.fields.contains { $0.isEdited })
        XCTAssertTrue(record.timeZoneAssumed)

        let product = EntityID()
        try await engine.write(.items, id: product, fields: ["type": .string("product"), "title": .string("Lamp")])
        let bare = try await XCTUnwrapAsync(try await engine.listingRecord(itemID: product))
        XCTAssertEqual(bare.fields.map(\.key), ListingField.Key.product)
        XCTAssertTrue(bare.fields.allSatisfy(\.isUnknown), "a product with no listing row: every value unknown")

        let note = EntityID()
        try await engine.write(.items, id: note, fields: ["type": .string("note")])
        let none = try await engine.listingRecord(itemID: note)
        XCTAssertNil(none)
    }

    func testCorrectionIsStoredAsAnOverride() async throws {
        let lot = try await seedLot()
        try await engine.setListingValue(.date(corrected), for: .endsAt, itemID: lot)
        try await engine.setListingValue(.text("Dock 4, Springfield"), for: .pickupLocation, itemID: lot)

        let ops = try await engine.outbox().filter { $0.entity == .auctionDetails }
        XCTAssertEqual(
            ops.last?.fields,
            ["user_overrides": .object(["pickup_location": .string("Dock 4, Springfield")]), "pickup_lat": .null, "pickup_lng": .null])
        XCTAssertEqual(ops.dropLast().last?.fields, ["user_overrides": .object(["ends_at": .string(WireDate.string(corrected))])])
        let row = try await engine.row(.auctionDetails, id: lot)
        XCTAssertEqual(row?["observed_ends_at"]?.stringValue.flatMap(WireDate.date), endsAt, "observed value kept")

        let record = try await XCTUnwrapAsync(try await engine.listingRecord(itemID: lot))
        let ends = try XCTUnwrap(record.field(.endsAt))
        XCTAssertEqual(ends.value, .date(corrected))
        XCTAssertEqual(ends.site, .date(endsAt))
        XCTAssertTrue(ends.isEdited)
        XCTAssertTrue(ends.offersSiteValue)
        XCTAssertFalse(record.timeZoneAssumed, "a corrected time has a zone")
        let pickup = try XCTUnwrap(record.field(.pickupLocation))
        XCTAssertTrue(pickup.isEdited)
        XCTAssertFalse(pickup.offersSiteValue, "the site gave no value to go back to")
        XCTAssertEqual(record.card.auction?.endsAt, corrected, "the badge counts to the corrected time")

        // Product values: the column changes (product_details has no override map).
        let product = EntityID()
        try await engine.write(.items, id: product, fields: ["type": .string("product")])
        try await engine.setListingValue(.amount(19.5), for: .price, itemID: product)
        try await engine.setListingValue(.text("Corner Shop"), for: .shop, itemID: product)
        let productRow = try await engine.row(.productDetails, id: product)
        XCTAssertEqual(productRow?["price"], .number(19.5))
        XCTAssertEqual(productRow?["shop"], .string("Corner Shop"))
        try await engine.setListingValue(nil, for: .shop, itemID: product)
        let cleared = try await engine.listingRecord(itemID: product)?.field(.shop)
        XCTAssertEqual(cleared?.isUnknown, true)
    }

    func testCorrectionSurvivesARefresh() async throws {
        let lot = try await seedLot()
        try await engine.setListingValue(.date(corrected), for: .endsAt, itemID: lot)

        // A refresh pulled before the correction was pushed: the pending op stays on top.
        feed.add(refresh(lot, bid: 130, endsAt: endsAt.addingTimeInterval(120), overrides: nil, seq: 10))
        _ = try await pullOnly()
        var record = try await XCTUnwrapAsync(try await engine.listingRecord(itemID: lot))
        XCTAssertEqual(record.field(.endsAt)?.value, .date(corrected))

        // Pushed; then the server reports new observed values and keeps the override (`report`
        // never writes user_overrides).
        _ = try await engine.sync()
        let pending = try await engine.outbox()
        XCTAssertEqual(pending.count, 0)
        let newEnd = endsAt.addingTimeInterval(300)
        feed.add(refresh(lot, bid: 150, endsAt: newEnd, overrides: ["ends_at": .string(WireDate.string(corrected))], seq: 20))
        _ = try await engine.sync()

        record = try await XCTUnwrapAsync(try await engine.listingRecord(itemID: lot))
        let ends = try XCTUnwrap(record.field(.endsAt))
        XCTAssertEqual(ends.value, .date(corrected), "the correction stays the shown value")
        XCTAssertEqual(ends.site, .date(newEnd), "the refreshed site value is known")
        XCTAssertTrue(ends.isEdited)
        XCTAssertTrue(ends.offersSiteValue)
        XCTAssertEqual(record.field(.currentBid)?.value, .amount(150), "values without a correction follow the site")
        XCTAssertEqual(record.lastRefreshedAt, Date(timeIntervalSince1970: 1_799_990_000))

        // "Use site value" removes the key; the refreshed value shows.
        try await engine.useSiteValue(.endsAt, itemID: lot)
        let op = try await engine.outbox().last
        XCTAssertEqual(op?.fields, ["user_overrides": .object(["ends_at": .null])])
        record = try await XCTUnwrapAsync(try await engine.listingRecord(itemID: lot))
        XCTAssertEqual(record.field(.endsAt)?.value, .date(newEnd))
        XCTAssertEqual(record.field(.endsAt)?.isEdited, false)
    }

    func testEditingWaitsForTheReadOnThisDevice() async throws {
        let lot = try await seedLot()
        try await store.pool.write { db in
            try ListingFill(itemId: lot, url: "https://example.com/lot", state: .reading, updatedAt: Date()).insert(db)
        }
        let reading = try await engine.listingRecord(itemID: lot)
        XCTAssertEqual(reading?.isEditable, false)
        try await store.pool.write { db in try db.execute(sql: "UPDATE listing_fills SET state = 'done'") }
        let done = try await engine.listingRecord(itemID: lot)
        XCTAssertEqual(done?.isEditable, true)
    }

    func testTypedCorrectionsAreRead() {
        let us = Locale(identifier: "en_US")
        XCTAssertEqual(ListingField.Key.currentBid.parse("$1,250.50", locale: us), .value(.amount(Decimal(string: "1250.5")!)))
        XCTAssertEqual(ListingField.Key.currentBid.parse("120", locale: us), .value(.amount(120)))
        XCTAssertEqual(ListingField.Key.currentBid.parse("12,5", locale: Locale(identifier: "de_DE")), .value(.amount(Decimal(string: "12.5")!)))
        XCTAssertEqual(ListingField.Key.currentBid.parse("abc", locale: us), .invalid)
        XCTAssertEqual(ListingField.Key.bidCount.parse("7", locale: us), .value(.integer(7)))
        XCTAssertEqual(ListingField.Key.bidCount.parse("seven", locale: us), .invalid)
        XCTAssertEqual(ListingField.Key.house.parse("  Barn Auctions ", locale: us), .value(.text("Barn Auctions")))
        XCTAssertEqual(ListingField.Key.house.parse("   ", locale: us), .value(nil), "empty text clears")
        XCTAssertEqual(ListingField.Key.currentBid.editableText(.amount(1250.5), locale: us), "1250.5")
    }

    // MARK: - Helpers

    /// A HiBid lot as a capture leaves it: some values known, the rest missing.
    private func seedLot() async throws -> EntityID {
        let lot = EntityID()
        try await engine.write(.items, id: lot, fields: ["type": .string("auction"), "title": .string("Credenza")])
        try await engine.write(
            .auctionDetails, id: lot,
            fields: [
                "kind": .string("timed"), "house": .string("Barn Auctions"), "lot_number": .string("12A"),
                "currency": .string("USD"), "observed_ends_at": .string(WireDate.string(endsAt)),
                "observed_tz_assumed": .bool(true), "observed_current_bid": .number(100),
                "observed_bid_count": .number(7), "observed_status": .string("open"),
                "observed_at": .string(WireDate.string(Date())), "observed_by": .string("capture"),
            ])
        return lot
    }

    /// The `auction_details` row a pull delivers after a server `report`.
    private func refresh(_ lot: EntityID, bid: Double, endsAt: Date, overrides: JSONMap?, seq: Int) -> String {
        let version = HybridLogicalClock.format(ms: 1_999_999_999_999, counter: seq, device: "server")
        let refreshedAt = WireDate.string(Date(timeIntervalSince1970: 1_799_990_000))
        var row: JSONMap = [
            "id": .string(lot.string), "seq": .number(Double(seq)), "kind": .string("timed"),
            "house": .string("Barn Auctions"), "lot_number": .string("12A"), "currency": .string("USD"),
            "observed_ends_at": .string(WireDate.string(endsAt)), "observed_tz_assumed": .bool(false),
            "observed_current_bid": .number(bid), "observed_bid_count": .number(9), "observed_status": .string("open"),
            "observed_at": .string(refreshedAt), "observed_by": .string("refresh"),
            "last_refreshed_at": .string(refreshedAt), "refresh_state": .string("ok"),
            "refresh_enabled": .bool(true),
            "field_versions": .object([
                "observed_ends_at": .string(version), "observed_current_bid": .string(version),
                "observed_bid_count": .string(version),
            ]),
        ]
        if let overrides { row["user_overrides"] = .object(overrides) }
        let data = try! JSONEncoder().encode(JSONValue.object(row))
        let text = String(decoding: data, as: UTF8.self)
        return #"{"seq": \#(seq), "entity": "auction_details", "id": "\#(lot.string)", "op": "upsert", "row": \#(text)}"#
    }

    /// One pull without a push, so the correction is still pending.
    private func pullOnly() async throws -> SyncOutcome {
        try await engine.pull()
    }
}

/// `XCTUnwrap` for an async expression.
func XCTUnwrapAsync<T>(_ value: @autoclosure () async throws -> T?, file: StaticString = #filePath, line: UInt = #line)
    async throws -> T
{
    let result = try await value()
    return try XCTUnwrap(result, file: file, line: line)
}
