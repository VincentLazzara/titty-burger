import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-6.5: the tracker model. Auctions by house, soonest end first; lots in natural order; filters
/// by category and room; junk and hidden lots tucked away with a count; seen on open; ended
/// auctions in the archive; hidden auctions and withdrawn lots left out; library items by category.
@MainActor
final class AuctionsModelTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var model: AuctionsModel!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("auctions-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "Test Mac")
        model = AuctionsModel(engine: engine)
    }

    override func tearDown() async throws {
        model.stop()
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    private func auction(_ id: String, house: String, endsIn hours: Double) async throws -> EntityID {
        let auctionID = try await engine.trackAuction(
            url: URL(string: "https://hibid.com/catalog/\(id)")!, site: .hibid, siteAuctionID: id)
        try await engine.write(
            .auctions, id: auctionID,
            fields: [
                "house": .string(house),
                "observed_ends_at": .string(WireDate.string(Date().addingTimeInterval(hours * 3_600))),
            ])
        return auctionID
    }

    private func lots(_ auctionID: EntityID, _ specs: [(String, String, JSONMap)]) async throws -> [EntityID] {
        let page = AuctionCatalogPage(
            site: .hibid, url: "https://hibid.com/catalog/x", siteAuctionId: "x", page: 1, pageSize: 100,
            total: specs.count, hasMore: false, auction: nil,
            lots: specs.map { number, title, _ in
                AuctionCatalogPage.Lot(
                    siteLotId: "\(auctionID)-\(number)", lotNumber: number, url: "https://hibid.com/lot/\(number)",
                    title: title, description: nil, imageUrls: [], category: nil, estimateLow: nil, estimateHigh: nil,
                    currentBid: nil, bidCount: nil, endsAt: nil, tzAssumed: false, status: .open)
            })
        let ids = try await engine.commitCatalogPage(auctionID: auctionID, page: page)
        for (id, spec) in zip(ids, specs) where !spec.2.isEmpty {
            try await engine.write(.auctionLots, id: id, fields: ["attributes": .object(spec.2)])
        }
        return ids
    }

    func testGroupsFiltersAndTucksJunk() async throws {
        let laughlin = try await auction("1", house: "Laughlin", endsIn: 48)
        let bigRed = try await auction("2", house: "Big Red", endsIn: 5)
        let laughlinLots = try await lots(laughlin, [
            ("10", "Walnut table", ["category": .string("table"), "room": .string("living")]),
            ("2", "Brass lamp", ["category": .string("lamp"), "room": .string("living")]),
            ("12A", "Box of linens", ["category": .string("linens"), "junk": .bool(true)]),
        ])
        _ = try await lots(bigRed, [("1", "Mirror", ["category": .string("mirror"), "room": .string("entry")])])
        await model.reload()

        XCTAssertEqual(model.houses.map(\.house), ["Big Red", "Laughlin"], "soonest end first")
        let group = try XCTUnwrap(model.houses.last?.auctions.first)
        XCTAssertEqual(group.lots.map(\.lot.lotNumber), ["2", "10"], "natural order; junk tucked away")
        XCTAssertEqual(group.tuckedCount, 1)
        XCTAssertEqual(model.tuckedCount, 1)
        XCTAssertEqual(model.categories, ["lamp", "linens", "mirror", "table"])
        XCTAssertEqual(model.rooms, ["entry", "living"])

        model.filter.showTucked = true
        XCTAssertEqual(model.houses.last?.auctions.first?.lots.map(\.lot.lotNumber), ["2", "10", "12A"])

        model.filter.showTucked = false
        model.filter.room = "living"
        XCTAssertEqual(model.houses.map(\.house), ["Big Red", "Laughlin"])
        XCTAssertEqual(model.houses.first?.auctions.first?.lots.count, 0, "Big Red's mirror is in the entry")
        model.filter.room = nil
        model.filter.category = "lamp"
        XCTAssertEqual(model.houses.last?.auctions.first?.lots.map(\.lot.title), ["Brass lamp"])

        // The user's junk flag wins over the suggestion, both ways.
        try await engine.setLotFlags(laughlinLots[2], ["junk": .bool(false)])
        try await engine.setLotFlags(laughlinLots[1], ["junk": .bool(true)])
        model.filter.category = nil
        await model.reload()
        XCTAssertEqual(model.houses.last?.auctions.first?.lots.map(\.lot.lotNumber), ["10", "12A"])
    }

    func testSeenStarredAndOverrides() async throws {
        let laughlin = try await auction("1", house: "Laughlin", endsIn: 48)
        let ids = try await lots(laughlin, [("1", "Rug", ["category": .string("rug")]), ("2", "Chair", [:])])
        await model.reload()
        XCTAssertEqual(model.houses.first?.auctions.first?.lots.map(\.seen), [false, false])
        await model.markSeen([ids[0]])
        await model.markSeen([ids[0]])
        try await engine.setLotFlags(ids[1], ["starred": .bool(true)])
        try await engine.write(.auctionLots, id: ids[0], fields: ["user_overrides": .object(["category": .string("runner")])])
        await model.reload()
        let rows = try XCTUnwrap(model.houses.first?.auctions.first?.lots)
        XCTAssertEqual(rows.map(\.seen), [true, false])
        XCTAssertEqual(rows.map(\.starred), [false, true])
        XCTAssertEqual(rows[0].category, "runner", "the user's value wins")
        XCTAssertNil(rows[1].category, "not categorized")
        let seenOps = try await engine.outbox().filter { $0.fields["user_flags"]?.objectValue?["seen_at"] != nil }
        XCTAssertEqual(seenOps.count, 1, "a lot is marked seen once")

        model.filter.starredOnly = true
        XCTAssertEqual(model.houses.first?.auctions.first?.lots.map(\.lot.title), ["Chair"])
        model.filter.starredOnly = false
        model.filter.unseenOnly = true
        XCTAssertEqual(model.houses.first?.auctions.first?.lots.map(\.lot.title), ["Chair"])
        model.filter.unseenOnly = false
        model.filter.text = "rug"
        XCTAssertEqual(model.houses.first?.auctions.first?.lots.map(\.lot.title), ["Rug"])
    }

    func testArchiveHiddenAuctionsAndWithdrawnLots() async throws {
        let open = try await auction("1", house: "Laughlin", endsIn: 48)
        let ended = try await auction("2", house: "Laughlin", endsIn: -48)
        let hidden = try await auction("3", house: "Green Valley", endsIn: 10)
        let ids = try await lots(open, [("1", "Table", [:]), ("2", "Gone", [:])])
        _ = try await lots(ended, [("1", "Old lamp", [:])])
        _ = try await lots(hidden, [("1", "Hidden", [:])])
        try await engine.write(.auctionLots, id: ids[1], fields: ["observed_status": .string("removed")])
        try await engine.setAuctionHidden(hidden, hidden: true)
        // archive_auctions on the server; here the pulled state.
        try await store.pool.write { db in
            try db.execute(sql: "UPDATE auctions SET state = 'archived' WHERE id = ?", arguments: [ended])
        }
        await model.reload()
        XCTAssertEqual(model.houses.flatMap { $0.auctions.map(\.auction.id) }, [open], "open, not hidden, not ended")
        XCTAssertEqual(model.houses.first?.auctions.first?.lots.map(\.lot.title), ["Table"], "withdrawn lots leave")
        XCTAssertEqual(model.archivedCount, 1)
        model.filter.archive = true
        XCTAssertEqual(model.houses.flatMap { $0.auctions.map(\.auction.id) }, [ended])
    }

    func testFreshnessAndLibraryItemsByCategory() async throws {
        let id = try await auction("1", house: "Laughlin", endsIn: 48)
        var auction = try await store.pool.read { db in try Auction.fetchOne(db, key: id)! }
        XCTAssertEqual(AuctionFreshness(auction), .neverRead)
        try await engine.finishCatalogPull(auctionID: id, seen: [], complete: false)
        auction = try await store.pool.read { db in try Auction.fetchOne(db, key: id)! }
        let read = AuctionFreshness(auction)
        guard case let .read(date, failed) = read else { return XCTFail("read") }
        XCTAssertNil(failed)
        XCTAssertFalse(read.isStale(auction, now: date.addingTimeInterval(3_600)))
        XCTAssertTrue(read.isStale(auction, now: date.addingTimeInterval(13 * 3_600)), "two 6 h intervals passed")
        try await engine.failCatalogPull(auctionID: id, code: "challenge")
        auction = try await store.pool.read { db in try Auction.fetchOne(db, key: id)! }
        XCTAssertEqual(AuctionFreshness(auction), .read(date, failed: "challenge"))

        let lamp = EntityID()
        let chair = EntityID()
        try await engine.write(.items, id: lamp, fields: ["type": .string("product"), "title": .string("Lamp")])
        try await engine.write(.items, id: chair, fields: ["type": .string("product"), "title": .string("Chair")])
        try await engine.write(.itemAttributes, id: lamp, fields: ["attributes": .object(["category": .string("lamp")])])
        try await engine.write(
            .itemAttributes, id: chair,
            fields: ["attributes": .object(["category": .string("lamp")]), "user_overrides": .object(["category": .string("chair")])])
        let matches = await model.libraryItems(category: "lamp")
        XCTAssertEqual(matches.map(\.id), [lamp], "the user's category wins")
    }
}
