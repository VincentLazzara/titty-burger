import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// The shared library read and organization actions (WP-2.24): scopes, filters, Trash,
/// collections, tags, note versions, sort keys and color buckets. No server.
final class LibraryQueryTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private let now = Date(timeIntervalSince1970: 1_790_000_000)
    private let clock = TestClock()

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("library-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        clock.set(now)
        let clock = clock
        engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .ios, deviceName: "Test iPhone",
            clock: { clock.now })
    }

    override func tearDown() async throws {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    func testScopesInboxFavoritesCategoriesAndTrash() async throws {
        let image = try await item(.image, title: "Red lamp", color: "#e02020")
        let note = try await item(.note, title: "Shopping")
        let bookmark = try await item(.bookmark, title: "Recipe")
        let idea = try await item(.text, title: "Quote")
        let product = try await item(.product, title: "Chair")
        let article = try await item(.article, title: "Essay")
        let readable = try await item(.bookmark, title: "Long read")
        try await engine.write(.readingContent, id: readable, fields: ["state": .string("link_saved")])

        XCTAssertEqual(try ids(.all).count, 7)
        XCTAssertEqual(try ids(.inbox).count, 7, "every new item starts in Inbox")
        XCTAssertEqual(try ids(.category(.images)), [image])
        XCTAssertEqual(try ids(.category(.quickNotes)), [note])
        XCTAssertEqual(try Set(ids(.category(.bookmarks))), [bookmark, readable])
        XCTAssertEqual(try ids(.category(.ideas)), [idea])
        XCTAssertEqual(try ids(.category(.items)), [product])
        XCTAssertEqual(try Set(ids(.category(.reading))), [article, readable], "a readable bookmark is in Reading")

        let apartment = try await engine.createCollection(name: "Apartment")
        try await engine.updateCollections(itemID: note, add: [apartment], remove: [])
        try await engine.setArchived(true, itemIDs: [idea])
        try await engine.setFavorite(true, itemIDs: [image])
        XCTAssertFalse(try ids(.inbox).contains(note), "a filed item leaves Inbox")
        XCTAssertFalse(try ids(.inbox).contains(idea), "an archived item leaves Inbox")
        XCTAssertTrue(try ids(.all).contains(idea), "an archived item stays in All")
        XCTAssertEqual(try ids(.favorites), [image])
        XCTAssertEqual(try ids(.collection(apartment)), [note])

        try await engine.updateCollections(itemID: note, add: [], remove: [apartment])
        XCTAssertTrue(try ids(.inbox).contains(note), "removing the last collection returns the item to Inbox")

        clock.set(now.addingTimeInterval(3 * 86_400))
        try await engine.moveToTrash(itemIDs: [product])
        XCTAssertFalse(try ids(.all).contains(product))
        XCTAssertEqual(try ids(.trash), [product])
        let deleted = try XCTUnwrap(try page(.trash).items.first?.deletedAt)
        XCTAssertEqual(LibraryQuery.trashDaysLeft(deletedAt: deleted, now: deleted.addingTimeInterval(86_400 * 2.5)), 28)
        XCTAssertEqual(LibraryQuery.trashDaysLeft(deletedAt: deleted, now: deleted.addingTimeInterval(86_400 * 40)), 0)
        try await engine.restoreFromTrash(itemIDs: [product])
        XCTAssertTrue(try ids(.all).contains(product))
        XCTAssertTrue(try ids(.trash).isEmpty)
        let ops = try await engine.outbox().filter { $0.entityId == product }.map(\.op)
        XCTAssertEqual(ops, [.upsert, .delete, .restore])
    }

    func testFiltersCombine() async throws {
        clock.set(now.addingTimeInterval(-40 * 86_400))
        let old = try await item(.image, title: "Blue vase", color: "#2050e0")
        clock.set(now)
        let red = try await item(.image, title: "Red lamp", color: "#e02020")
        let note = try await item(.note, title: "Shopping")
        try await engine.editNote(itemID: note, body: "A walnut side table")
        try await engine.addTag(itemID: red, tag: "Kitchen")
        let kitchen = try await engine.createCollection(name: "Kitchen")
        try await engine.updateCollections(itemID: red, add: [kitchen], remove: [])
        try await engine.updateCollections(itemID: note, add: [kitchen], remove: [])

        XCTAssertEqual(try ids(.all, LibraryFilter(text: "walnut")), [note], "note text is searchable")
        XCTAssertEqual(try ids(.all, LibraryFilter(text: "kitch")), [red], "tags are searchable by prefix")
        XCTAssertEqual(try ids(.all, LibraryFilter(text: "!!")), [], "a query without words matches nothing")
        XCTAssertEqual(try ids(.all, LibraryFilter(colors: [.red])), [red])
        XCTAssertEqual(try ids(.all, LibraryFilter(colors: [.red, .blue])), [red, old])
        XCTAssertEqual(try ids(.all, LibraryFilter(types: [.note])), [note])
        XCTAssertEqual(try ids(.all, LibraryFilter(types: [.note], colors: [.red])), [], "filters combine")
        XCTAssertEqual(try ids(.all, LibraryFilter(collectionID: kitchen)), [note, red])
        XCTAssertEqual(try ids(.all, LibraryFilter(types: [.image], collectionID: kitchen)), [red])
        XCTAssertEqual(try ids(.all, LibraryFilter(dates: .pastMonth)), [note, red])
        XCTAssertEqual(try ids(.all, LibraryFilter(dates: .pastYear)), [note, red, old])
        XCTAssertEqual(try ids(.tag("kitchen")), [red])
        XCTAssertEqual(try ids(.category(.images), LibraryFilter(text: "lamp")), [red])

        try await engine.moveToTrash(itemIDs: [note])
        XCTAssertEqual(try ids(.all, LibraryFilter(text: "walnut")), [], "Trash is not searched from other scopes")
        XCTAssertEqual(try ids(.trash, LibraryFilter(text: "walnut")), [note])
        XCTAssertEqual(try page(.all).tagNames, [TagName(norm: "kitchen", display: "Kitchen", count: 1)])
    }

    func testCollectionsNestOrderAndDelete() async throws {
        let a = try await engine.createCollection(name: "A")
        let b = try await engine.createCollection(name: "B")
        let c = try await engine.createCollection(name: " C ")
        XCTAssertEqual(try names(), ["A", "B", "C"], "names are trimmed and new collections go last")
        try await engine.moveCollection(c, toIndex: 0)
        XCTAssertEqual(try names(), ["C", "A", "B"])
        try await engine.moveCollection(c, toIndex: 1)
        XCTAssertEqual(try names(), ["A", "C", "B"])
        try await engine.renameCollection(b, name: "Bee")
        XCTAssertEqual(try names(), ["A", "C", "Bee"])
        do {
            try await engine.renameCollection(b, name: "  ")
            XCTFail("an empty name was accepted")
        } catch LibraryError.emptyName {}

        let a1 = try await engine.createCollection(name: "A1", parentID: a)
        XCTAssertEqual(try names(), ["A", "A1", "C", "Bee"], "a subcollection follows its parent")
        do {
            try await engine.createCollection(name: "Too deep", parentID: a1)
            XCTFail("a third level was accepted")
        } catch LibraryError.nestingTooDeep {}

        let inA = try await item(.note, title: "In A")
        let inA1 = try await item(.note, title: "In A1")
        let inBoth = try await item(.note, title: "In A and C")
        try await engine.updateCollections(itemID: inA, add: [a], remove: [])
        try await engine.updateCollections(itemID: inA1, add: [a1], remove: [])
        try await engine.updateCollections(itemID: inBoth, add: [a, c], remove: [])
        try await engine.updateCollections(itemID: inBoth, add: [a], remove: [])
        XCTAssertEqual(try Set(ids(.collection(a))), [inA, inA1, inBoth], "a collection shows its subcollections")
        XCTAssertEqual(try ids(.collection(a1)), [inA1])
        XCTAssertEqual(try ids(.all).filter { $0 == inBoth }.count, 1, "an item in two collections shows once in All")
        let adds = try await engine.rows(.itemCollections).filter { $0["item_id"]?.stringValue == inBoth.string }
        XCTAssertEqual(adds.count, 2, "adding to a collection twice writes one membership row")

        try await engine.deleteCollection(a)
        XCTAssertEqual(try names(), ["C", "Bee", "A1"], "subcollections move to the top level, after the others")
        let a1Row = try await engine.row(.collections, id: a1)
        XCTAssertNotNil(a1Row)
        XCTAssertEqual(a1Row?["parent_id"] ?? .null, .null)
        XCTAssertEqual(try Set(ids(.inbox)), [inA], "items in no other collection return to Inbox")
        XCTAssertEqual(try ids(.collection(c)), [inBoth])
        let deleteOps = try await engine.outbox().filter { $0.op == .delete }.map(\.entity)
        XCTAssertEqual(deleteOps, [.itemCollections, .itemCollections, .collections], "memberships go before the collection")
    }

    func testTagLabelsMarkRuleTags() async throws {
        let item = try await item(.bookmark, title: "Lamp")
        let rule = EntityID()
        try await engine.write(
            .itemTags, id: EntityID(),
            fields: [
                "item_id": .string(item.string), "tag": .string("Shop"), "source": .string("rule"),
                "rule_id": .string(rule.string),
            ])
        clock.set(now.addingTimeInterval(10))
        try await engine.addTag(itemID: item, tag: "lighting")
        clock.set(now.addingTimeInterval(20))
        try await engine.write(
            .itemTags, id: EntityID(),
            fields: [
                "item_id": .string(item.string), "tag": .string("Lighting"), "source": .string("rule"),
                "rule_id": .string(rule.string),
            ])
        let labels = try XCTUnwrap(try page(.all).tags[item])
        XCTAssertEqual(
            labels,
            [
                TagLabel(norm: "shop", display: "Shop", addedByRule: true, ruleID: rule),
                TagLabel(norm: "lighting", display: "Lighting", addedByRule: false, ruleID: rule),
            ])
        try await engine.removeTag(itemID: item, tag: "SHOP")
        XCTAssertEqual(try page(.all).tags[item]?.map(\.norm), ["lighting"], "a rule tag is removable like any tag")
    }

    func testNoteVersionsListEveryLeafHeadFirst() async throws {
        let item = try await item(.note, title: "Plan")
        try await engine.editNote(itemID: item, body: "Mine")
        var versions = try await engine.noteVersions(itemID: item)
        XCTAssertEqual(versions.map(\.body), ["Mine"])
        XCTAssertEqual(versions.first?.isHead, true)

        clock.set(now.addingTimeInterval(60))
        let other = EntityID()
        try await engine.write(
            .noteRevisions, id: EntityID(),
            fields: [
                "item_id": .string(item.string), "parent_rev_id": .null, "resolves": .array([]),
                "device_id": .string(other.string), "body_md": .string("Theirs"),
            ])
        versions = try await engine.noteVersions(itemID: item)
        XCTAssertEqual(versions.map(\.body), ["Theirs", "Mine"], "the newest leaf is the head")
        XCTAssertEqual(versions.map(\.isHead), [true, false])
        XCTAssertEqual(try page(.all).items.first?.conflict, true)
    }

    func testSortKeysStayOrdered() {
        XCTAssertEqual(SortKey.between(nil, nil), "V")
        XCTAssertEqual(SortKey.between("V", nil), "l")
        XCTAssertEqual(SortKey.between(nil, "V"), "G")
        XCTAssertEqual(SortKey.between("V", "W"), "VV")
        XCTAssertEqual(SortKey.between("V", "V1"), "V0V")
        var generator = SystemRandomNumberGenerator()
        var keys = [SortKey.between(nil, nil)]
        for _ in 0..<500 {
            let index = Int.random(in: 0...keys.count, using: &generator)
            let key = SortKey.between(index > 0 ? keys[index - 1] : nil, index < keys.count ? keys[index] : nil)
            keys.insert(key, at: index)
        }
        for (lower, upper) in zip(keys, keys.dropFirst()) {
            XCTAssertTrue(Array(lower.utf8).lexicographicallyPrecedes(Array(upper.utf8)), "\(lower) < \(upper)")
        }
        XCTAssertFalse(keys.contains { $0.hasSuffix("0") })
        XCTAssertEqual(SortKey.sequence(after: "V", count: 3), ["l", "t", "x"])
        XCTAssertEqual(SortKey.between("a0", "b"), "a0V", "a foreign lower bound gets one more digit")
        XCTAssertEqual(SortKey.between("V", "V"), "VV", "equal bounds: after both, before the next key up")
    }

    func testSpreadKeysAreShortAndOrdered() {
        XCTAssertEqual(SortKey.spread(count: 0), [])
        XCTAssertEqual(SortKey.spread(count: 1), ["V"])
        for count in [3, 61, 62, 500, 4_000] {
            let keys = SortKey.spread(count: count)
            XCTAssertEqual(keys.count, count)
            XCTAssertLessThanOrEqual(keys.map(\.count).max() ?? 0, 4, "\(count) keys")
            for (lower, upper) in zip(keys, keys.dropFirst()) {
                XCTAssertTrue(Array(lower.utf8).lexicographicallyPrecedes(Array(upper.utf8)), "\(lower) < \(upper)")
            }
            XCTAssertFalse(keys.contains { $0.isEmpty || $0.hasSuffix("0") })
        }
    }

    func testColorBuckets() {
        let cases: [(String?, ColorBucket?)] = [
            ("#ff0000", .red), ("#ff2a00", .red), ("#ff8000", .orange), ("#ffff00", .yellow), ("#80ff00", .chartreuse),
            ("#00ff00", .green), ("#00ff80", .spring), ("#00ffff", .cyan), ("#0080ff", .azure), ("#0000ff", .blue),
            ("#8000ff", .violet), ("#ff00ff", .magenta), ("#ff0080", .rose), ("#ffffff", .white), ("#f5f5f0", .white),
            ("#000000", .black), ("#1a1a1a", .black), ("#808080", .grey), ("#7a7f85", .grey), ("#3b2a20", .orange),
            ("#e02020", .red), ("#2050e0", .blue), ("red", nil), (nil, nil), ("#12345g", nil),
        ]
        for (hex, bucket) in cases {
            XCTAssertEqual(ColorBucket.of(hex: hex), bucket, hex ?? "nil")
        }
        for bucket in ColorBucket.allCases {
            XCTAssertEqual(ColorBucket.of(hex: bucket.swatch), bucket, "the swatch of \(bucket) is in its bucket")
        }
    }

    // MARK: - Helpers

    /// A new item, one second after the previous write, so `created_at` orders them.
    private func item(_ type: ItemType, title: String, color: String? = nil) async throws -> EntityID {
        clock.set(clock.now.addingTimeInterval(1))
        let id = EntityID()
        var fields: JSONMap = ["type": .string(type.rawValue), "title": .string(title)]
        if let color { fields["dominant_color"] = .string(color) }
        try await engine.write(.items, id: id, fields: fields)
        return id
    }

    private func page(_ scope: LibraryScope, _ filter: LibraryFilter = LibraryFilter()) throws -> LibraryPage {
        let directory = store.directoryURL
        let now = clock.now
        return try store.pool.read { db in
            try LibraryQuery.fetch(db, scope: scope, filter: filter, directory: directory, now: now)
        }
    }

    private func ids(_ scope: LibraryScope, _ filter: LibraryFilter = LibraryFilter()) throws -> [EntityID] {
        try page(scope, filter).items.map(\.id)
    }

    private func names() throws -> [String] {
        try store.pool.read { db in try LibraryQuery.orderedCollections(db).map(\.name) }
    }
}

final class TestClock: @unchecked Sendable {
    private let lock = NSLock()
    private var value = Date()

    var now: Date { lock.withLock { value } }

    func set(_ date: Date) { lock.withLock { value = date } }
}
