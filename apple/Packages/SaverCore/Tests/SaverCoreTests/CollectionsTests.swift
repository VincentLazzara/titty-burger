import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-2.4 (LIB-02, DEC-03, TEST-01): one level of nesting, delete returns items to Inbox, merge
/// moves memberships, an item in several collections shows once, and the destination picker.
/// Create, rename and reorder are in `LibraryQueryTests`. No server: the server's nesting rule is
/// in `merge_membership.test.sql`.
final class CollectionsTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private let clock = TestClock()

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("collections-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        clock.set(Date(timeIntervalSince1970: 1_790_000_000))
        let clock = clock
        engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "Test Mac",
            clock: { clock.now })
    }

    override func tearDown() async throws {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    func testNestingLimit() async throws {
        let home = try await engine.createCollection(name: "Home")
        let kitchen = try await engine.createCollection(name: "Kitchen", parentID: home)
        let garden = try await engine.createCollection(name: "Garden")
        let shed = try await engine.createCollection(name: "Shed")
        let before = try await engine.outbox().count

        await assertThrows(LibraryError.nestingTooDeep, "a third level on create") {
            try await self.engine.createCollection(name: "Drawer", parentID: kitchen)
        }
        await assertThrows(LibraryError.nestingTooDeep, "a parent that is a subcollection") {
            try await self.engine.setCollectionParent(garden, parentID: kitchen)
        }
        await assertThrows(LibraryError.nestingTooDeep, "a collection with subcollections under another") {
            try await self.engine.setCollectionParent(home, parentID: garden)
        }
        await assertThrows(CollectionError.sameCollection, "a collection under itself") {
            try await self.engine.setCollectionParent(garden, parentID: garden)
        }
        let after = try await engine.outbox().count
        XCTAssertEqual(after, before, "refused moves write nothing")

        try await engine.setCollectionParent(garden, parentID: home)
        XCTAssertEqual(try tree(), ["Home", "  Kitchen", "  Garden", "Shed"], "a nested collection goes last")
        try await engine.setCollectionParent(shed, parentID: home)
        XCTAssertEqual(try tree(), ["Home", "  Kitchen", "  Garden", "  Shed"])
        try await engine.setCollectionParent(kitchen, parentID: nil)
        XCTAssertEqual(try tree(), ["Home", "  Garden", "  Shed", "Kitchen"], "back to the top level, last")

        // The server rule: a collection whose subcollections are gone can get a parent.
        try await engine.deleteCollection(garden)
        try await engine.deleteCollection(shed)
        try await engine.setCollectionParent(home, parentID: kitchen)
        XCTAssertEqual(try tree(), ["Kitchen", "  Home"])
        let row = try await engine.row(.collections, id: home)
        XCTAssertEqual(row?["parent_id"], .string(kitchen.string), "the parent goes to the outbox like any field")
    }

    func testDeleteReturnsItemsToInbox() async throws {
        let apartment = try await engine.createCollection(name: "Apartment")
        let lamps = try await engine.createCollection(name: "Lamps")
        let onlyHere = try await item(.image, title: "Only in Apartment")
        let alsoLamps = try await item(.image, title: "Also in Lamps")
        let archived = try await item(.link, title: "Archived")
        try await engine.setMembership(true, itemIDs: [onlyHere, alsoLamps, archived], collectionID: apartment)
        try await engine.setMembership(true, itemIDs: [alsoLamps], collectionID: lamps)
        try await engine.setArchived(true, itemIDs: [archived])
        XCTAssertEqual(try ids(.inbox), [])

        let before = try await engine.outbox().count
        try await engine.deleteCollection(apartment)
        XCTAssertEqual(try ids(.inbox), [onlyHere], "items in no other collection return; archived items do not")
        XCTAssertEqual(try ids(.collection(lamps)), [alsoLamps])
        XCTAssertEqual(try ids(.all).count, 3, "deleting a collection deletes no item")
        let ops = try await engine.outbox().dropFirst(before).map { "\($0.entity.rawValue) \($0.op.rawValue)" }
        XCTAssertEqual(
            ops, Array(repeating: "item_collections delete", count: 3) + ["collections delete"],
            "the memberships are tombstoned, then the collection")

        // Another device added an item to the collection before it saw the delete. The pulled
        // membership names a deleted collection, so the item is in Inbox, not lost.
        let late = try await item(.bookmark, title: "Added elsewhere")
        try await store.pool.write { db in
            try db.execute(
                sql: """
                    INSERT INTO item_collections (id, created_at, updated_at, seq, item_id, collection_id, added_at)
                    VALUES (?, '2026-10-06T10:00:00.000Z', '2026-10-06T10:00:00.000Z', 90, ?, ?, '2026-10-06T10:00:00.000Z')
                    """, arguments: [EntityID(), late, apartment])
        }
        XCTAssertEqual(try ids(.inbox), [late, onlyHere])
    }

    func testMergeMovesMemberships() async throws {
        let apt = try await engine.createCollection(name: "Apt")
        let aptChairs = try await engine.createCollection(name: "Chairs", parentID: apt)
        let apartment = try await engine.createCollection(name: "Apartment")
        let rugs = try await engine.createCollection(name: "Rugs", parentID: apartment)
        let x = try await item(.image, title: "Only in Apt")
        let y = try await item(.image, title: "In both")
        let z = try await item(.image, title: "Only in Apartment")
        let chair = try await item(.image, title: "Chair")
        try await engine.setMembership(true, itemIDs: [x, y], collectionID: apt)
        try await engine.setMembership(true, itemIDs: [y, z], collectionID: apartment)
        try await engine.setMembership(true, itemIDs: [chair], collectionID: aptChairs)
        let rule = EntityID()
        try await engine.write(
            .tagRules, id: rule,
            fields: [
                "match_kind": .string("collection"), "match_value": .string(apt.string), "tag": .string("home"),
                "enabled": .bool(true),
            ])
        try await engine.rememberDestination(apt)
        let yAddsBefore = try liveAdds(item: y, collection: apartment)

        await assertThrows(CollectionError.sameCollection, "a merge into itself") {
            try await self.engine.mergeCollection(apt, into: apt)
        }
        let before = try await engine.outbox().count
        try await engine.mergeCollection(apt, into: apartment)

        XCTAssertEqual(Set(try ids(.collection(apartment))), [x, y, z, chair], "the target shows every item")
        XCTAssertEqual(try liveAdds(item: x, collection: apartment).count, 1)
        XCTAssertEqual(try liveAdds(item: y, collection: apartment), yAddsBefore, "an item in both keeps its membership")
        XCTAssertEqual(try liveAdds(item: x, collection: apt) + liveAdds(item: y, collection: apt), [])
        let source = try await engine.row(.collections, id: apt)
        XCTAssertNotEqual(source?["deleted_at"] ?? .null, .null, "the source is deleted")
        XCTAssertEqual(try tree(), ["Apartment", "  Rugs", "  Chairs"], "subcollections move under the target")
        XCTAssertEqual(try ids(.collection(aptChairs)), [chair], "a moved subcollection keeps its items")
        let ruleRow = try await engine.row(.tagRules, id: rule)
        XCTAssertEqual(ruleRow?["match_value"], .string(apartment.string), "collection rules follow")
        let destinations = try await engine.collectionDestinations()
        XCTAssertEqual(destinations.remembered, apartment, "the remembered destination follows")

        let ops = try await engine.outbox().dropFirst(before).map { "\($0.entity.rawValue) \($0.op.rawValue)" }
        XCTAssertEqual(ops.last, "collections delete", "the source is deleted last")
        XCTAssertEqual(
            ops.dropLast().sorted(),
            ["collections upsert", "item_collections delete", "item_collections delete", "item_collections upsert",
             "tag_rules upsert", "user_settings upsert"],
            "one batch: one add for the item that was only in the source, the source's adds tombstoned")
        _ = rugs
    }

    func testMergeIntoASubcollection() async throws {
        let rooms = try await engine.createCollection(name: "Rooms")
        let bath = try await engine.createCollection(name: "Bath", parentID: rooms)
        let bed = try await engine.createCollection(name: "Bed", parentID: rooms)
        let misc = try await engine.createCollection(name: "Misc")
        let shelf = try await engine.createCollection(name: "Shelf", parentID: misc)
        let towel = try await item(.image, title: "Towel")
        try await engine.setMembership(true, itemIDs: [towel], collectionID: rooms)

        // Into its own subcollection: Bath takes the place of Rooms, and Bed moves under Bath.
        try await engine.mergeCollection(rooms, into: bath)
        XCTAssertEqual(try tree(), ["Bath", "  Bed", "Misc", "  Shelf"])
        XCTAssertEqual(try ids(.collection(bath)), [towel])

        // Into another subcollection: Misc's subcollections go to the top level (one level).
        try await engine.mergeCollection(misc, into: bed)
        XCTAssertEqual(try tree(), ["Bath", "  Bed", "Shelf"])
        _ = shelf
    }

    func testAnItemInTwoCollectionsAppearsOnceInAll() async throws {
        let home = try await engine.createCollection(name: "Home")
        let kitchen = try await engine.createCollection(name: "Kitchen", parentID: home)
        let wishlist = try await engine.createCollection(name: "Wishlist")
        let kettle = try await item(.product, title: "Kettle")
        let other = try await item(.image, title: "Other")
        try await engine.setMembership(true, itemIDs: [kettle], collectionID: home)
        try await engine.setMembership(true, itemIDs: [kettle], collectionID: kitchen)
        try await engine.setMembership(true, itemIDs: [kettle], collectionID: wishlist)
        try await engine.setMembership(true, itemIDs: [kettle, other], collectionID: wishlist)

        XCTAssertEqual(try ids(.all), [other, kettle], "one card per item")
        XCTAssertEqual(try ids(.collection(home)), [kettle], "once in a parent that holds it twice")
        XCTAssertEqual(try ids(.collection(wishlist)), [other, kettle])
        XCTAssertEqual(try liveAdds(item: kettle, collection: wishlist).count, 1, "adding again writes no second row")
        XCTAssertEqual(try page(.all).memberships[kettle], [home, kitchen, wishlist])

        try await engine.setMembership(false, itemIDs: [kettle, other], collectionID: wishlist)
        XCTAssertEqual(try ids(.collection(wishlist)), [])
        XCTAssertEqual(try ids(.all), [other, kettle])
        XCTAssertEqual(try ids(.inbox), [other])
    }

    /// TEST-01: the chosen collection contains the saved page with its source and note intact.
    func testSaveAPageToApartmentAndAttachANote() async throws {
        let apartment = try await engine.createCollection(name: "Apartment")
        let page = EntityID()
        try await engine.write(
            .items, id: page,
            fields: [
                "type": .string("bookmark"), "title": .string("Walnut side table"),
                "source_url": .string("https://shop.example.com/tables/walnut"),
                "source_title": .string("Walnut side table | Example Shop"), "source_domain": .string("shop.example.com"),
            ])
        try await engine.editNote(itemID: page, body: "Measure the gap by the sofa")
        try await engine.setMembership(true, itemIDs: [page], collectionID: apartment)

        let shown = try self.page(.collection(apartment))
        XCTAssertEqual(shown.items.map(\.id), [page])
        let item = try XCTUnwrap(shown.items.first)
        XCTAssertEqual(item.sourceUrl, "https://shop.example.com/tables/walnut")
        XCTAssertEqual(item.sourceTitle, "Walnut side table | Example Shop")
        XCTAssertEqual(item.bodyMd, "Measure the gap by the sofa")
        XCTAssertEqual(shown.memberships[page], [apartment])
        XCTAssertEqual(try ids(.inbox), [], "a filed page leaves Inbox")
    }

    func testPickerOffersRememberedRecentAndSearch() async throws {
        let home = try await engine.createCollection(name: "Home")
        let kitchen = try await engine.createCollection(name: "Kitchen", parentID: home)
        let apartment = try await engine.createCollection(name: "Apartment")
        let gifts = try await engine.createCollection(name: "Gifts")
        let old = try await engine.createCollection(name: "Old")
        let a = try await item(.image, title: "A")
        try await engine.setMembership(true, itemIDs: [a], collectionID: old)
        clock.set(clock.now.addingTimeInterval(10))
        try await engine.setMembership(true, itemIDs: [a], collectionID: gifts)
        clock.set(clock.now.addingTimeInterval(10))
        try await engine.setMembership(true, itemIDs: [a], collectionID: kitchen)
        clock.set(clock.now.addingTimeInterval(10))
        try await engine.setMembership(false, itemIDs: [a], collectionID: kitchen)
        try await engine.rememberDestination(apartment)
        try await engine.deleteCollection(old)

        let destinations = try await engine.collectionDestinations(recentLimit: 5)
        XCTAssertEqual(destinations.remembered, apartment)
        XCTAssertEqual(destinations.recent, [kitchen, gifts], "newest first; a removed add counts; deleted collections go")
        XCTAssertEqual(destinations.collections.map(\.name), ["Home", "Kitchen", "Apartment", "Gifts"])
        XCTAssertEqual(destinations.collections[1].parentName, "Home")

        let empty = CollectionPickerSections(destinations, query: "  ")
        XCTAssertEqual(empty.remembered?.id, apartment)
        XCTAssertEqual(empty.recent.map(\.id), [kitchen, gifts])
        XCTAssertEqual(empty.collections.map(\.name), ["Home", "Kitchen", "Apartment", "Gifts"])
        XCTAssertFalse(empty.canCreate)

        let search = CollectionPickerSections(destinations, query: "ho")
        XCTAssertEqual(search.collections.map(\.name), ["Home", "Kitchen"], "names that start with it, then parents")
        XCTAssertNil(search.remembered)
        XCTAssertTrue(search.canCreate)
        let exact = CollectionPickerSections(destinations, query: "apartment ")
        XCTAssertEqual(exact.collections.map(\.id), [apartment])
        XCTAssertFalse(exact.canCreate, "no duplicate offered for an existing name")
        let mergeTargets = CollectionPickerSections(destinations, query: "", excluding: [apartment], topLevelOnly: true)
        XCTAssertNil(mergeTargets.remembered, "an excluded collection is not offered anywhere")
        XCTAssertEqual(mergeTargets.collections.map(\.name), ["Home", "Gifts"])

        try await engine.rememberDestination(nil)
        let cleared = try await engine.collectionDestinations()
        XCTAssertNil(cleared.remembered, "none means Inbox")
        try await engine.rememberDestination(gifts)
        try await engine.deleteCollection(gifts)
        let deleted = try await engine.collectionDestinations()
        XCTAssertNil(deleted.remembered, "a deleted remembered collection shows as none")
        let writes = try await engine.outbox().filter { $0.entity == .userSettings }.count
        try await engine.rememberDestination(nil)
        try await engine.rememberDestination(nil)
        let after = try await engine.outbox().filter { $0.entity == .userSettings }.count
        XCTAssertEqual(after, writes + 1, "remembering the current value writes nothing")
    }

    // MARK: - Helpers

    private func assertThrows<E: Error & Equatable, T>(
        _ expected: E, _ what: String, file: StaticString = #filePath, line: UInt = #line,
        _ body: @escaping () async throws -> T
    ) async {
        do {
            _ = try await body()
            XCTFail("accepted: \(what)", file: file, line: line)
        } catch let error as E {
            XCTAssertEqual(error, expected, what, file: file, line: line)
        } catch {
            XCTFail("\(what): \(error)", file: file, line: line)
        }
    }

    /// A new item, one second after the previous write, so `created_at` orders them.
    private func item(_ type: ItemType, title: String) async throws -> EntityID {
        clock.set(clock.now.addingTimeInterval(1))
        let id = EntityID()
        try await engine.write(.items, id: id, fields: ["type": .string(type.rawValue), "title": .string(title)])
        return id
    }

    private func page(_ scope: LibraryScope) throws -> LibraryPage {
        let directory = store.directoryURL
        return try store.pool.read { db in
            try LibraryQuery.fetch(db, scope: scope, filter: LibraryFilter(), directory: directory)
        }
    }

    private func ids(_ scope: LibraryScope) throws -> [EntityID] {
        try page(scope).items.map(\.id)
    }

    /// Collection names in sidebar order; subcollections are indented.
    private func tree() throws -> [String] {
        try store.pool.read { db in
            try LibraryQuery.orderedCollections(db).map { ($0.parentId == nil ? "" : "  ") + $0.name }
        }
    }

    private func liveAdds(item: EntityID, collection: EntityID) throws -> [EntityID] {
        try store.pool.read { db in
            try EntityID.fetchAll(
                db,
                sql: "SELECT id FROM item_collections WHERE item_id = ? AND collection_id = ? AND deleted_at IS NULL",
                arguments: [item, collection])
        }
    }
}
