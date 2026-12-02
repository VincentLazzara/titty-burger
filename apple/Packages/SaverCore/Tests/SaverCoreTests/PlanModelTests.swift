import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-7.3: the tier list. Entries keep their order within a tier; moving between tiers places an
/// entry where it was dropped; bids and notes; set_by; entries of archived auctions leave.
@MainActor
final class PlanModelTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("plan-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "Test Mac")
    }

    override func tearDown() async throws {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    private func lots(_ count: Int, auction id: String = "1") async throws -> (EntityID, [EntityID]) {
        let auction = try await engine.trackAuction(
            url: URL(string: "https://hibid.com/catalog/\(id)")!, site: .hibid, siteAuctionID: id)
        var ids: [EntityID] = []
        for n in 1...count {
            let lot = TrackerIDs.lotID(auctionID: auction, key: "\(n)")
            try await engine.write(
                .auctionLots, id: lot,
                fields: ["auction_id": .string(auction.string), "lot_number": .string("\(n)"), "title": .string("Lot \(n)")])
            ids.append(lot)
        }
        return (auction, ids)
    }

    func testTiersOrderMovesAndBids() async throws {
        let (_, ids) = try await lots(4)
        let model = PlanModel(engine: engine)
        await model.move(.lot(ids[0]), to: "A", index: 0)
        await model.move(.lot(ids[1]), to: "A", index: 1)
        await model.move(.lot(ids[2]), to: "A", index: 0)
        XCTAssertEqual(model.tiers["A"]?.map(\.title), ["Lot 3", "Lot 1", "Lot 2"])
        await model.move(.lot(ids[1]), to: "S", index: 0)
        XCTAssertEqual(model.tiers["S"]?.map(\.title), ["Lot 2"])
        XCTAssertEqual(model.tiers["A"]?.map(\.title), ["Lot 3", "Lot 1"])
        await model.move(.lot(ids[3]), to: "A", index: 1)
        XCTAssertEqual(model.tiers["A"]?.map(\.title), ["Lot 3", "Lot 4", "Lot 1"], "dropped between two entries")
        await model.move(.lot(ids[2]), to: nil, index: 0)
        XCTAssertEqual(model.tiers["A"]?.map(\.title), ["Lot 4", "Lot 1"], "off the list")

        try await engine.setPlanBids(.lot(ids[1]), min: 20, max: 60, currency: "USD", note: "Worth the drive")
        await model.reload()
        let entry = try XCTUnwrap(model.tiers["S"]?.first?.entry)
        XCTAssertEqual(entry.maxBid, 60)
        XCTAssertEqual(entry.note, "Worth the drive")
        XCTAssertEqual(entry.setBy, "user")
        XCTAssertEqual(entry.id, PlanIDs.entryID(.lot(ids[1])), "one entry per lot on every device")
    }

    func testArchivedAuctionsAndTrashedItemsLeaveTheList() async throws {
        let (auction, ids) = try await lots(1)
        let item = EntityID()
        try await engine.write(.items, id: item, fields: ["type": .string("product"), "title": .string("Rug")])
        let model = PlanModel(engine: engine)
        await model.move(.lot(ids[0]), to: "B", index: 0)
        await model.move(.item(item), to: "B", index: 1)
        XCTAssertEqual(model.tiers["B"]?.map(\.title), ["Lot 1", "Rug"])
        XCTAssertEqual(model.tiers["B"]?.first?.auction?.id, auction)
        try await store.pool.write { db in
            try db.execute(sql: "UPDATE auctions SET state = 'archived' WHERE id = ?", arguments: [auction])
        }
        try await engine.delete(.items, id: item)
        await model.reload()
        XCTAssertEqual(model.tiers["B"]?.count, 0)
    }

    func testBudget() async throws {
        let item = EntityID()
        try await engine.write(.items, id: item, fields: ["type": .string("auction"), "title": .string("Mirror")])
        try await engine.setBudget(itemID: item, amount: 150, currency: "USD")
        let row = try await store.pool.read { db in try Item.fetchOne(db, key: item) }
        XCTAssertEqual(row?.budget, 150)
        XCTAssertEqual(row?.budgetCurrency, "USD")
    }
}
