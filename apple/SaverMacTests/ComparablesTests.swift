import Foundation
import GRDB
import SaverCore
import XCTest

@testable import SaverMac

/// WP-3.7 (DEC-08): "Compare with…" links an item to a saved item or a web address, typed same
/// variant, alternative or comparable (`item_links` through the outbox); a link shows on both
/// items; a click opens the related item in the library window, or the address in the browser.
/// No server: rows go straight into the store.
@MainActor
final class ComparablesTests: XCTestCase {
    private var seed: LibrarySeed!
    private let lamp = EntityID()
    private let twin = EntityID()
    private let lot = EntityID()
    private let other = EntityID()

    override func setUp() async throws {
        seed = try LibrarySeed()
        let seed = self.seed!
        let (lamp, twin, lot, other) = (lamp, twin, lot, other)
        try await seed.store.pool.write { db in
            try seed.insertItem(db, id: lamp, type: .product, title: "Brass lamp", domain: "www.amazon.com")
            try seed.insertItem(db, id: twin, type: .product, title: "Brass lamp, black shade", domain: "www.amazon.com")
            try seed.insertItem(db, id: lot, type: .auction, title: "Pair of brass lamps", domain: "hibid.com")
            try seed.insertItem(db, id: other, type: .note, title: "Shopping list")
        }
    }

    override func tearDown() async throws {
        await seed?.close()
    }

    func testLinksOfEachRelationType() async throws {
        let engine = seed.engine
        let model = ObservationsModel(itemID: lamp, engine: engine)
        await model.reload()
        XCTAssertEqual(model.page?.comparisons, [], "no comparisons yet")

        var saved = await model.compare(with: twin, relation: .sameVariant, note: nil)
        XCTAssertTrue(saved)
        saved = await model.compare(with: lot, relation: .alternative, note: "  ")
        XCTAssertTrue(saved)
        saved = await model.compare(withAddress: "shop.example/lamp-42", relation: .comparable, note: "Cheaper")
        XCTAssertTrue(saved)

        let ops = try await engine.outbox().filter { $0.entity == .itemLinks }
        XCTAssertEqual(ops.count, 3)
        XCTAssertEqual(
            ops[0].fields,
            [
                "item_id": .string(lamp.string), "related_item_id": .string(twin.string),
                "relation": .string("same_variant"), "note": .null,
            ])
        XCTAssertEqual(ops[1].fields["relation"], .string("alternative"))
        XCTAssertEqual(ops[1].fields["note"], .null, "a blank note is no note")
        XCTAssertEqual(
            ops[2].fields,
            [
                "item_id": .string(lamp.string), "url": .string("https://shop.example/lamp-42"),
                "relation": .string("comparable"), "note": .string("Cheaper"),
            ])

        let links = try XCTUnwrap(model.page?.comparisons)
        XCTAssertEqual(links.map(\.relation), [.sameVariant, .alternative, .comparable], "grouped in relation order")
        XCTAssertEqual(links[0].target, .item(twin, title: "Brass lamp, black shade", type: .product, state: .live))
        XCTAssertEqual(links[1].target, .item(lot, title: "Pair of brass lamps", type: .auction, state: .live))
        XCTAssertEqual(links[2].target, .url(URL(string: "https://shop.example/lamp-42")!))
        XCTAssertEqual(links[2].note, "Cheaper")
        XCTAssertEqual(model.page?.comparisons(.alternative).count, 1)

        // The link shows on the related item too; adding it again from there changes its relation.
        let reverse = try await engine.comparisons(itemID: twin)
        XCTAssertEqual(reverse.map(\.id), [links[0].id])
        XCTAssertEqual(reverse.first?.target, .item(lamp, title: "Brass lamp", type: .product, state: .live))
        let again = try await engine.addComparison(itemID: twin, relatedItemID: lamp, relation: .comparable)
        XCTAssertEqual(again, links[0].id, "one link per pair")
        await model.reload()
        XCTAssertEqual(model.page?.comparisons(.comparable).count, 2)

        // Change and remove from the row menu.
        await model.setRelation(.alternative, of: links[2].id)
        XCTAssertEqual(model.page?.comparisons.first { $0.id == links[2].id }?.relation, .alternative)
        await model.remove(links[1].id)
        let last = try await engine.outbox().last
        XCTAssertEqual(last?.op, .delete)
        XCTAssertEqual(last?.entityId, links[1].id)
        XCTAssertFalse(model.page?.comparisons.contains { $0.id == links[1].id } ?? true)
        let lotStays = try await engine.row(.items, id: lot)
        XCTAssertNil(lotStays?["deleted_at"]?.stringValue, "removing a link keeps the related item")

        // Refused input.
        saved = await model.compare(withAddress: "ftp://shop.example/x", relation: .comparable, note: nil)
        XCTAssertFalse(saved)
        XCTAssertEqual(model.writeError, .invalidURL)
        XCTAssertEqual(ObservationsText.error(.invalidURL), "Enter a web address, for example https://example.com/item.")
        saved = await model.compare(with: lamp, relation: .comparable, note: nil)
        XCTAssertFalse(saved)
        XCTAssertEqual(model.writeError, .sameItem)
        XCTAssertNil(ComparisonURL.parse("not an address"))
        XCTAssertEqual(ComparisonURL.parse("HTTPS://Shop.example/x")?.host(), "Shop.example")

        // "Compare with…" offers other live items that are not linked yet.
        let offered = await model.candidates(matching: "")
        XCTAssertEqual(offered.map(\.id), [lot, other], "not the item itself or linked items; products and auctions first")
        await model.remove(links[0].id)
        let byTitle = await model.candidates(matching: "black")
        XCTAssertEqual(byTitle.map(\.id), [twin])
        let byDomain = await model.candidates(matching: "hibid")
        XCTAssertEqual(byDomain.map(\.id), [lot])
        let literal = await model.candidates(matching: "%")
        XCTAssertEqual(literal, [], "a percent sign matches only itself")

        XCTAssertEqual(ObservationsText.relationName(.sameVariant), "Same variant")
        XCTAssertEqual(ObservationsText.relationName(.alternative), "Alternative")
        XCTAssertEqual(ObservationsText.relationName(.comparable), "Comparable")
    }

    func testRelatedItemsOpen() async throws {
        let engine = seed.engine
        let twinLink = try await engine.addComparison(itemID: lamp, relatedItemID: twin, relation: .sameVariant)
        let lotLink = try await engine.addComparison(itemID: lot, relatedItemID: lamp, relation: .comparable)
        let address = try XCTUnwrap(URL(string: "https://shop.example/lamp"))
        let urlLink = try await engine.addComparison(itemID: lamp, url: address, relation: .alternative)

        let host = GridHost(seed: seed)
        defer { host.close() }
        await seed.library.reload()
        let browser = host.browser
        var opened: [URL] = []
        let opener = ComparisonOpener(openItem: { browser.open($0) }, openURL: { opened.append($0) })
        let context = LibraryContext(app: host.app, library: seed.library, browser: browser)
        var links = try await engine.comparisons(itemID: lamp)

        browser.open(lamp)
        XCTAssertTrue(opener.open(try XCTUnwrap(links.first { $0.id == twinLink })))
        XCTAssertEqual(browser.opened, twin, "the related item opens in place of the record")
        let twinItem = try XCTUnwrap(browser.item(twin))
        XCTAssertNotNil(ItemsFeature().openedView(twinItem, context: context), "as its own record")

        XCTAssertTrue(opener.open(try XCTUnwrap(links.first { $0.id == lotLink })))
        XCTAssertEqual(browser.opened, lot, "a link made from the other item opens too")

        XCTAssertTrue(opener.open(try XCTUnwrap(links.first { $0.id == urlLink })))
        XCTAssertEqual(opened, [address], "a web address opens in the browser")
        XCTAssertEqual(browser.opened, lot)

        // In Trash: marked, still opens. Purged: marked gone, nothing opens.
        try await engine.delete(.items, id: lot)
        links = try await engine.comparisons(itemID: lamp)
        let trashed = try XCTUnwrap(links.first { $0.id == lotLink })
        XCTAssertEqual(trashed.target, .item(lot, title: "Pair of brass lamps", type: .auction, state: .inTrash))
        XCTAssertTrue(opener.open(trashed))
        XCTAssertEqual(browser.opened, lot)

        let (twinID, now) = (twin, seed.clock.now)
        try await seed.store.pool.write { db in
            try db.execute(sql: "UPDATE items SET purged_at = ?, deleted_at = ? WHERE id = ?", arguments: [now, now, twinID])
        }
        links = try await engine.comparisons(itemID: lamp)
        let gone = try XCTUnwrap(links.first { $0.id == twinLink })
        XCTAssertEqual(gone.target, .item(twin, title: nil, type: nil, state: .gone))
        XCTAssertFalse(opener.open(gone))
        XCTAssertEqual(browser.opened, lot, "nothing opens for a purged item")
    }
}
