import SaverCore
import XCTest

@testable import SaverMac

/// WP-9.6 (LIB-12): P pins the selection, or unpins it when every selected item is pinned; the
/// strip shows the pins in their synced order on All and Inbox without a search; a drop moves a
/// pin to the tile it lands on.
@MainActor
final class PinnedStripTests: XCTestCase {
    private var seed: LibrarySeed!
    private var browser: LibraryBrowser!
    private var context: LibraryContext!

    override func setUp() async throws {
        seed = try LibrarySeed()
        let defaults = UserDefaults(suiteName: "PinnedStrip-\(UUID().uuidString)")!
        browser = LibraryBrowser(library: seed.library, defaults: defaults)
        context = LibraryContext(app: AppModel(environment: nil), library: seed.library, browser: browser)
    }

    override func tearDown() async throws {
        await seed.close()
    }

    /// Reloads the library until `condition` holds: P writes from a task of its own.
    private func reloaded(_ what: String, _ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(10)
        while Date() < deadline {
            await seed.library.reload()
            if condition() { return }
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTFail("timed out waiting for \(what)")
    }

    func testStripRules() {
        XCTAssertTrue(PinRules.showsStrip(destination: .all, searching: false, pins: 1))
        XCTAssertTrue(PinRules.showsStrip(destination: .inbox, searching: false, pins: 3))
        XCTAssertFalse(PinRules.showsStrip(destination: .all, searching: false, pins: 0))
        XCTAssertFalse(PinRules.showsStrip(destination: .all, searching: true, pins: 2))
        XCTAssertFalse(PinRules.showsStrip(destination: .favorites, searching: false, pins: 2))
        XCTAssertFalse(PinRules.showsStrip(destination: .trash, searching: false, pins: 2))
        XCTAssertFalse(PinRules.unpins([]))
    }

    func testDropIndex() {
        let ids = (0..<4).map { _ in EntityID() }
        XCTAssertEqual(PinRules.dropIndex(moving: ids[0], onto: ids[2], in: ids), 2)
        XCTAssertEqual(PinRules.dropIndex(moving: ids[3], onto: ids[1], in: ids), 1)
        XCTAssertNil(PinRules.dropIndex(moving: ids[1], onto: ids[1], in: ids))
        XCTAssertNil(PinRules.dropIndex(moving: EntityID(), onto: ids[1], in: ids), "not a pin")
    }

    func testDropFromTheGrid() {
        let pins = (0..<3).map { _ in EntityID() }
        let card = EntityID()
        var drop = PinRules.drop([card], onto: nil, pins: pins)
        XCTAssertEqual(drop.pin, [card], "a card dropped on the strip is pinned last")
        XCTAssertEqual(drop.moves, [])
        XCTAssertEqual(drop.order, pins + [card])

        drop = PinRules.drop([card, pins[2], card], onto: pins[1], pins: pins)
        XCTAssertEqual(drop.pin, [card], "a pin is not pinned again")
        XCTAssertEqual(drop.order, [pins[0], card, pins[2], pins[1]])
        XCTAssertEqual(drop.moves.first, PinRules.Drop.Move(id: card, index: 1), "a new pin takes the tile's place")

        drop = PinRules.drop([pins[0]], onto: nil, pins: pins)
        XCTAssertEqual(drop, PinRules.Drop(order: pins), "a pin dropped on the strip stays where it is")
        XCTAssertEqual(PinRules.drop([pins[0]], onto: pins[2], pins: pins).order, [pins[1], pins[2], pins[0]])
    }

    func testItemDragCarriesTheID() async throws {
        let id = EntityID()
        let item = ItemDrag.pasteboardItem(id)
        XCTAssertEqual(ItemDrag.id(item.data(forType: ItemDrag.pasteboardType)), id)
        XCTAssertNil(item.string(forType: .string), "no text, so a text field does not take the id")
        XCTAssertNil(ItemDrag.id(Data("not an id".utf8)))

        let ids = await ItemDrag.ids([ItemDrag.provider(id), NSItemProvider(object: "text" as NSString), ItemDrag.provider(id)])
        XCTAssertEqual(ids, [id])
    }

    func testPinReorderAndUnpin() async throws {
        let seeded = try seed.seed(count: 6)
        await seed.library.reload()
        try await libraryEventually("items show") { browser.visibleIDs.count == 6 }
        let ids = seeded.map(\.id)

        try await seed.engine.pin(itemIDs: [ids[0], ids[1], ids[2]])
        await seed.library.reload()
        try await libraryEventually("three pins") { browser.pinnedItems.count == 3 }
        XCTAssertEqual(browser.pinnedItems.map(\.id), [ids[0], ids[1], ids[2]], "in the order they were pinned")
        XCTAssertEqual(browser.visibleIDs.count, 6, "pinned items stay in the grid")

        // A drop of the first pin on the third tile.
        let order = browser.pinnedItems.map(\.id)
        let index = try XCTUnwrap(PinRules.dropIndex(moving: ids[0], onto: ids[2], in: order))
        try await seed.engine.movePin(ids[0], toIndex: index)
        await seed.library.reload()
        try await libraryEventually("moved") { browser.pinnedItems.map(\.id) == [ids[1], ids[2], ids[0]] }

        // P: a mixed selection pins the rest; an all-pinned selection unpins.
        browser.selection.selectAll([ids[2], ids[3]])
        var command = try XCTUnwrap(PinsFeature().commands(context).first { $0.id == "pins.toggle" })
        XCTAssertEqual(command.title, PinStrings.pin)
        XCTAssertEqual(command.shortcut, LibraryShortcut("p"))
        command.perform(browser.selectedItems)
        try await reloaded("four pins") { browser.pinnedItems.count == 4 }
        XCTAssertEqual(browser.pinnedItems.last?.id, ids[3], "a new pin goes last")

        browser.selection.selectAll([ids[1], ids[3]])
        command = try XCTUnwrap(PinsFeature().commands(context).first { $0.id == "pins.toggle" })
        XCTAssertEqual(command.title, PinStrings.unpin)
        command.perform(browser.selectedItems)
        try await reloaded("two pins") { browser.pinnedItems.map(\.id) == [ids[2], ids[0]] }

        browser.destination = .trash
        XCTAssertTrue(PinsFeature().commands(context).isEmpty, "no pins in Trash")
    }
}
