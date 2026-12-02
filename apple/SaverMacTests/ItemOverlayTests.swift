import AppKit
import SaverCore
import SwiftUI
import XCTest

@testable import SaverMac

/// WP-9.5 (LIB-05 Rev 07, LIB-08): the opened item shows over the grid; Left and Right page through
/// the grid's order and stop at its ends; the surface takes a little of the item's color.
@MainActor
final class ItemOverlayTests: XCTestCase {
    private var seed: LibrarySeed!
    private var browser: LibraryBrowser!

    override func setUp() async throws {
        seed = try LibrarySeed()
        let defaults = UserDefaults(suiteName: "ItemOverlay-\(UUID().uuidString)")!
        browser = LibraryBrowser(library: seed.library, defaults: defaults)
    }

    override func tearDown() async throws {
        await seed.close()
    }

    func testPagingFollowsTheGrid() async throws {
        try seed.seed(count: 5)
        await seed.library.reload()
        try await libraryEventually("items show") { browser.visibleIDs.count == 5 }
        let order = browser.visibleIDs

        browser.open(order[0])
        XCTAssertFalse(OverlayPaging.canMove(-1, from: order[0], in: order))
        XCTAssertFalse(browser.openAdjacent(-1), "the first item has no previous one")
        XCTAssertEqual(browser.opened, order[0])
        XCTAssertTrue(browser.openAdjacent(1))
        XCTAssertEqual(browser.opened, order[1])
        XCTAssertEqual(browser.selection.ids, [order[1]], "paging moves the selection too")
        browser.open(order[4])
        XCTAssertFalse(browser.openAdjacent(1))
        XCTAssertTrue(OverlayPaging.canMove(-1, from: order[4], in: order))
        XCTAssertFalse(OverlayPaging.canMove(1, from: EntityID(), in: order))
        browser.closeOpened()
        XCTAssertNil(browser.opened)
        XCTAssertFalse(browser.openAdjacent(1), "nothing opened")
    }

    func testInspectorStaysHiddenInANewWindow() async throws {
        try seed.seed(count: 2)
        await seed.library.reload()
        try await libraryEventually("items show") { browser.visibleIDs.count == 2 }
        browser.selection.click(browser.visibleIDs[0], .replace, order: browser.visibleIDs)
        XCTAssertFalse(browser.inspectorPresented, "WP-9.3: hidden until Command-Option-I")
        browser.showsInspector = true
        XCTAssertTrue(browser.inspectorPresented)
    }

    func testTint() {
        XCTAssertNotNil(OverlayTint.tint("#336699"))
        XCTAssertNil(OverlayTint.tint(nil))
        XCTAssertNil(OverlayTint.tint("336699"))
        XCTAssertNil(OverlayTint.tint("#33669"))
        XCTAssertLessThanOrEqual(OverlayTint.amount, 0.15, "a tint, not a fill")
    }

    func testSavedDate() {
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        let text = OverlayStrings.saved(now.addingTimeInterval(-3 * 86_400), now: now)
        XCTAssertTrue(text.hasPrefix("Saved "), text)
        XCTAssertTrue(text.contains("3"), text)
    }

    func testOverlayRendersEachStyle() async throws {
        try seed.seed(count: 11)
        await seed.library.reload()
        try await libraryEventually("items show") { browser.visibleIDs.count == 11 }
        let app = AppModel(environment: nil)
        let context = LibraryContext(app: app, library: seed.library, browser: browser)
        for item in seed.library.contents.items {
            let host = NSHostingView(rootView: ItemOverlay(item: item, context: context).environment(app))
            host.frame = CGRect(x: 0, y: 0, width: 1100, height: 700)
            host.layoutSubtreeIfNeeded()
            XCTAssertGreaterThan(host.fittingSize.width, 0, "\(item.item.type)")
        }
    }

    /// The overlay edits the note of an item whose opened view has no note editor; an opened view
    /// with one (the record of a product, the reader) keeps the only editor. "Open to Edit" would
    /// reopen the item that is open, so it never shows here.
    func testOverlayEditsTheNote() async throws {
        try seed.seed(count: 11)
        await seed.library.reload()
        try await libraryEventually("items show") { browser.visibleIDs.count == 11 }
        let app = AppModel(environment: nil)
        let context = LibraryContext(app: app, library: seed.library, browser: browser)
        let items = seed.library.contents.items
        for type in [ItemType.image, .bookmark, .file, .product] {
            let item = try XCTUnwrap(items.first { $0.item.type == type }, "\(type)")
            browser.open(item.id)
            let found = await RenderedIdentifiers.of(
                ItemOverlay(item: item, context: context).environment(app), size: CGSize(width: 1100, height: 900))
            XCTAssertFalse(found.contains("inspector.editNote"), "\(type): no Open to Edit in the overlay")
            let editors = ["detail.noteEditor", "note.editor"].filter(found.contains)
            XCTAssertEqual(editors.count, 1, "\(type): one note editor, found \(editors)")
        }
    }
}
