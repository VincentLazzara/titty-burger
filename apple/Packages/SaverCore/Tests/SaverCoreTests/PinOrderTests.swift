import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-9.1 (LIB-12): pins go after the last pin, a move lands between its neighbors, unpin clears the
/// key, the order is the key bytewise with ties by id, Trash hides a pin and Restore brings it back.
/// The server side is `pins.test.sql`; two devices are `pin_two_devices.json`.
final class PinOrderTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("pins-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "Test Mac")
    }

    override func tearDown() async throws {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    private func items(_ titles: [String]) async throws -> [EntityID] {
        var ids: [EntityID] = []
        for title in titles {
            let id = EntityID()
            try await engine.write(.items, id: id, fields: ["type": .string("image"), "title": .string(title)])
            ids.append(id)
        }
        return ids
    }

    private func key(_ id: EntityID) async throws -> String? {
        try await store.pool.read { db in try Item.fetchOne(db, key: id)?.pinKey }
    }

    func testPinAppendsInOrderAndSkipsPinnedItems() async throws {
        let ids = try await items(["Lamp", "Chair", "Rug"])
        try await engine.pin(itemIDs: [ids[1], ids[0]])
        try await engine.pin(itemIDs: [ids[2], ids[1]])
        let pinned = try await engine.pinnedItemIDs()
        XCTAssertEqual(pinned, [ids[1], ids[0], ids[2]])
        for id in ids {
            let key = try await key(id)
            XCTAssertTrue(key.map { $0.range(of: "^[0-9A-Za-z]{1,64}$", options: .regularExpression) != nil } ?? false,
                "\(key ?? "nil") passes the server's check")
        }
    }

    func testMoveLandsBetweenNeighbors() async throws {
        let ids = try await items(["A", "B", "C", "D"])
        try await engine.pin(itemIDs: ids)
        try await engine.movePin(ids[3], toIndex: 0)
        var pinned = try await engine.pinnedItemIDs()
        XCTAssertEqual(pinned, [ids[3], ids[0], ids[1], ids[2]], "to the front")
        try await engine.movePin(ids[3], toIndex: 2)
        pinned = try await engine.pinnedItemIDs()
        XCTAssertEqual(pinned, [ids[0], ids[1], ids[3], ids[2]], "between two pins")
        try await engine.movePin(ids[0], toIndex: 99)
        pinned = try await engine.pinnedItemIDs()
        XCTAssertEqual(pinned, [ids[1], ids[3], ids[2], ids[0]], "past the end goes last")
    }

    func testMovePinsAnUnpinnedItem() async throws {
        let ids = try await items(["A", "B", "C"])
        try await engine.pin(itemIDs: [ids[0], ids[1]])
        try await engine.movePin(ids[2], toIndex: 1)
        let pinned = try await engine.pinnedItemIDs()
        XCTAssertEqual(pinned, [ids[0], ids[2], ids[1]])
    }

    func testUnpinTrashAndRestore() async throws {
        let ids = try await items(["A", "B"])
        try await engine.pin(itemIDs: ids)
        try await engine.unpin(itemIDs: [ids[0]])
        let unpinned = try await key(ids[0])
        XCTAssertNil(unpinned)
        try await engine.moveToTrash(itemIDs: [ids[1]])
        var pinned = try await engine.pinnedItemIDs()
        XCTAssertEqual(pinned, [], "the strip shows live items only")
        let kept = try await key(ids[1])
        XCTAssertNotNil(kept, "Trash keeps the key")
        try await engine.restoreFromTrash(itemIDs: [ids[1]])
        pinned = try await engine.pinnedItemIDs()
        XCTAssertEqual(pinned, [ids[1]], "Restore brings the pin back")
    }

    func testEqualKeysOrderByIDAndAMoveBetweenThemStillLands() async throws {
        let ids = try await items(["A", "B", "C"])
        // Two devices picked the same key for A and B.
        try await store.pool.write { db in
            for id in ids.prefix(2) {
                try db.execute(sql: "UPDATE items SET pin_key = 'V' WHERE id = ?", arguments: [id])
            }
        }
        let tied = ids.prefix(2).sorted { $0.string < $1.string }
        var pinned = try await engine.pinnedItemIDs()
        XCTAssertEqual(pinned, tied)
        try await engine.movePin(ids[2], toIndex: 1)
        pinned = try await engine.pinnedItemIDs()
        XCTAssertEqual(pinned.count, 3)
        XCTAssertEqual(pinned.first, tied[0])
    }

    /// A drop between two equal keys lands after both and before the next pin, not at the end.
    func testMoveBetweenEqualKeysStaysBeforeLaterPins() async throws {
        let ids = try await items(["A", "B", "C", "D"])
        try await store.pool.write { db in
            for (id, key) in zip(ids, ["V", "V", "c", "x"]) {
                try db.execute(sql: "UPDATE items SET pin_key = ? WHERE id = ?", arguments: [key, id])
            }
        }
        let tied = ids.prefix(2).sorted { $0.string < $1.string }
        try await engine.movePin(ids[3], toIndex: 1)
        let pinned = try await engine.pinnedItemIDs()
        XCTAssertEqual(pinned, tied + [ids[3], ids[2]])
    }

    /// Hundreds of drops at one end keep every key within the server's 64 characters.
    func testKeysStayWithinTheServerLimit() async throws {
        let ids = try await items(["A", "B", "C"])
        try await engine.pin(itemIDs: ids)
        for round in 0..<600 {
            try await engine.movePin(ids[round % 2], toIndex: 0)
        }
        let pinned = try await engine.pinnedItemIDs()
        XCTAssertEqual(pinned, [ids[1], ids[0], ids[2]])
        for id in ids {
            let key = try await key(id)
            XCTAssertTrue(key.map { $0.range(of: "^[0-9A-Za-z]{1,64}$", options: .regularExpression) != nil } ?? false,
                "\(key ?? "nil") passes the server's check")
        }
    }

    /// An item that is not here (purged, or never pulled) is neither pinned nor made into a row.
    func testPinSkipsItemsThatAreNotHere() async throws {
        let ids = try await items(["A", "B"])
        try await engine.purge(itemID: ids[1])
        let missing = EntityID()
        let before = try await engine.outbox().count
        try await engine.pin(itemIDs: [missing, ids[1], ids[0]])
        try await engine.movePin(missing, toIndex: 0)
        try await engine.movePin(ids[1], toIndex: 0)
        try await engine.unpin(itemIDs: [missing, ids[1]])
        let pinned = try await engine.pinnedItemIDs()
        XCTAssertEqual(pinned, [ids[0]])
        let outbox = try await engine.outbox().count
        XCTAssertEqual(outbox, before + 1, "only A's pin")
        let row = try await store.pool.read { db in try Item.fetchOne(db, key: missing) }
        XCTAssertNil(row, "no row for an item that is not here")
    }

    func testOutboxCarriesTheField() async throws {
        let ids = try await items(["A"])
        let before = try await engine.outbox().count
        try await engine.pin(itemIDs: ids)
        var outbox = try await engine.outbox()
        XCTAssertEqual(outbox.count, before + 1)
        XCTAssertEqual(outbox.last?.fields.keys.sorted(), ["pin_key"])
        XCTAssertNotNil(outbox.last?.versions["pin_key"])
        try await engine.unpin(itemIDs: ids)
        outbox = try await engine.outbox()
        XCTAssertEqual(outbox.count, before + 2)
        XCTAssertEqual(outbox.last?.fields["pin_key"], .null, "unpin pushes null")
    }
}
