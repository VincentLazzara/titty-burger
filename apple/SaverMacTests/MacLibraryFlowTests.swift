import AppKit
import Foundation
import GRDB
import SaverCore
import XCTest

@testable import SaverMac

/// WP-2.1: the `MacLibraryUITests` steps through the grid's collection view and models, in an
/// offscreen window. It runs where XCUITest cannot (no Automation Mode): sidebar filters, the
/// list toggle, clicks, arrow keys, Return, Space and hover overlays.
@MainActor
final class MacLibraryFlowTests: XCTestCase {
    private var seed: LibrarySeed!

    override func setUp() async throws {
        seed = try LibrarySeed()
    }

    override func tearDown() async throws {
        await seed.close()
    }

    /// One item of every kind the sidebar sorts, with collections, tags, reading rows, archived,
    /// favorite and trashed items.
    private struct Fixture {
        var ids: [String: EntityID] = [:]
        var parent = EntityID()
        var child = EntityID()
        var gone = EntityID()
    }

    private func makeFixture() throws -> Fixture {
        var fixture = Fixture()
        let seed = seed!
        fixture = try seed.store.pool.write { [fixture] db in
            var fixture = fixture
            func item(_ name: String, _ type: ItemType, favorite: Bool = false, archived: Bool = false,
                      deleted: Bool = false) throws {
                let id = EntityID()
                try seed.insertItem(
                    db, id: id, type: type, title: name, favorite: favorite, archived: archived, deleted: deleted,
                    domain: "example.com")
                fixture.ids[name] = id
            }
            try item("image", .image)
            try item("snip", .snip, favorite: true)
            try item("note", .note)
            try item("idea", .text)
            try item("bookmark", .bookmark)
            try item("readable", .bookmark)
            try item("link", .link, archived: true)
            try item("file", .file)
            try item("product", .product)
            try item("auction", .auction, favorite: true)
            try item("article", .article)
            try item("video", .video)
            try item("trashed", .image, deleted: true)
            try item("filed", .image)
            try item("subfiled", .note)
            try item("orphan", .link)
            fixture.parent = try seed.insertCollection(db, name: "Apartment", sortKey: "b")
            fixture.child = try seed.insertCollection(db, name: "Kitchen", parent: fixture.parent, sortKey: "a")
            fixture.gone = try seed.insertCollection(db, name: "Gone", sortKey: "c")
            try db.execute(sql: "UPDATE collections SET deleted_at = updated_at WHERE id = ?", arguments: [fixture.gone])
            try seed.insertMembership(db, item: fixture.ids["filed"]!, collection: fixture.parent)
            try seed.insertMembership(db, item: fixture.ids["subfiled"]!, collection: fixture.child)
            try seed.insertMembership(db, item: fixture.ids["image"]!, collection: fixture.parent, deleted: true)
            // A live membership in a deleted collection does not count: the item is in Inbox (`02`, WP-2.4).
            try seed.insertMembership(db, item: fixture.ids["orphan"]!, collection: fixture.gone)
            try seed.insertMembership(db, item: fixture.ids["trashed"]!, collection: fixture.parent)
            try seed.insertTag(db, item: fixture.ids["image"]!, tag: "Walnut")
            try seed.insertTag(db, item: fixture.ids["note"]!, tag: "walnut ")
            try seed.insertTag(db, item: fixture.ids["trashed"]!, tag: "Only in trash")
            try seed.insertReading(db, item: fixture.ids["readable"]!)
            return fixture
        }
        return fixture
    }

    // MARK: - Sidebar

    func testSidebarScopesMatchTheSharedLibraryQuery() async throws {
        let fixture = try makeFixture()
        await seed.library.reload()
        let contents = seed.library.contents
        XCTAssertEqual(contents.collections.map(\.name), ["Apartment", "Kitchen"])
        XCTAssertEqual(contents.tags.map(\.display), ["walnut "], "one tag per name, latest spelling, live items")

        let scopes: [LibraryScope] =
            LibraryScope.library + LibraryScope.types
            + [.collection(fixture.parent), .collection(fixture.child), .tag("walnut"), .trash]
        let counts = LibraryScope.counts(contents)
        for scope in scopes {
            let shown = scope.filter(contents).map(\.id)
            let expected = try await seed.store.pool.read { db in
                try LibraryQuery.items(db, scope: scope, filter: LibraryFilter()).map(\.id)
            }
            XCTAssertEqual(shown, expected, "\(scope)")
            XCTAssertEqual(counts[scope] ?? 0, expected.count, "count of \(scope)")
        }

        func names(_ scope: LibraryScope) -> Set<String> {
            let ids = Set(scope.filter(contents).map(\.id))
            return Set(fixture.ids.filter { ids.contains($0.value) }.keys)
        }
        XCTAssertEqual(
            names(.inbox),
            ["image", "snip", "note", "idea", "bookmark", "readable", "file", "product", "auction", "article", "video",
             "orphan"])
        XCTAssertEqual(names(.all).count, 15, "archived items too, not Trash")
        XCTAssertEqual(names(.favorites), ["snip", "auction"])
        XCTAssertEqual(names(.category(.images)), ["image", "snip", "filed"])
        XCTAssertEqual(names(.category(.ideas)), ["idea"])
        XCTAssertEqual(names(.category(.items)), ["product", "auction"])
        XCTAssertEqual(names(.category(.reading)), ["readable", "article", "video"])
        XCTAssertEqual(names(.collection(fixture.parent)), ["filed", "subfiled"])
        XCTAssertEqual(names(.collection(fixture.child)), ["subfiled"])
        XCTAssertEqual(names(.tag("walnut")), ["image", "note"])
        XCTAssertEqual(names(.trash), ["trashed"])
    }

    func testSidebarChoiceFiltersTheGrid() async throws {
        let fixture = try makeFixture()
        await seed.library.reload()
        let host = GridHost(seed: seed, size: CGSize(width: 1800, height: 1400))
        defer { host.close() }
        host.display()
        XCTAssertEqual(host.visibleCards.count, 15)
        host.browser.destination = .category(.quickNotes)
        host.display()
        XCTAssertEqual(Set(host.visibleCards.map(\.snapshot.id)), [fixture.ids["note"]!, fixture.ids["subfiled"]!])
        host.browser.destination = .trash
        host.display()
        XCTAssertEqual(host.visibleCards.map(\.snapshot.id), [fixture.ids["trashed"]!])
        // A collection that is deleted elsewhere sends the window back to All.
        host.browser.destination = .collection(fixture.child)
        try await seed.store.pool.write { db in
            try db.execute(sql: "UPDATE collections SET deleted_at = updated_at WHERE id = ?", arguments: [fixture.child])
        }
        await seed.library.reload()
        try await libraryEventually("back to All") { host.browser.destination == .all }
    }

    // MARK: - Grid input

    func testListToggleKeepsTheSelectionInView() async throws {
        let items = try seed.seed(count: 400)
        await seed.library.reload()
        let host = GridHost(seed: seed)
        defer { host.close() }
        host.display()
        let collection = try XCTUnwrap(host.collection)
        XCTAssertEqual(collection.accessibilityIdentifier(), "library.grid")
        let target = items[100].id
        host.browser.selection.click(target, .replace, order: host.browser.visibleIDs)

        host.browser.mode = .list
        host.display()
        try await libraryEventually("the selected row on screen") {
            host.display()
            return host.visibleCards.contains { $0.snapshot.id == target && $0.selected }
        }
        XCTAssertEqual(collection.accessibilityIdentifier(), "library.list")
        XCTAssertTrue(host.visibleCards.allSatisfy { $0.mode == .list })
        let layout = try XCTUnwrap(collection.libraryLayout?.current())
        XCTAssertEqual(layout.columns.count, 1)

        host.browser.mode = .grid
        host.browser.thumbnailSize = 380
        host.display()
        try await libraryEventually("the selected card on screen") {
            host.display()
            return host.visibleCards.contains { $0.snapshot.id == target && $0.selected }
        }
        XCTAssertEqual(host.browser.selectedItems.map(\.id), [target])
    }

    func testClicksArrowKeysReturnAndEscape() async throws {
        try seed.seed(count: 80)
        await seed.library.reload()
        let host = GridHost(seed: seed)
        defer { host.close() }
        host.display()
        let collection = try XCTUnwrap(host.collection)
        let layout = try XCTUnwrap(collection.libraryLayout?.current())
        let ids = host.browser.visibleIDs

        click(collection, layout.frames[0])
        XCTAssertEqual(host.browser.selection.ids, [ids[0]])
        XCTAssertTrue(host.window.firstResponder === collection)
        click(collection, layout.frames[3], modifiers: .command)
        XCTAssertEqual(host.browser.selection.ids, [ids[0], ids[3]])
        click(collection, layout.frames[5], modifiers: .shift)
        XCTAssertEqual(host.browser.selection.ids, Set(ids[3...5]))
        click(collection, layout.frames[0])

        key(collection, 124)
        let right = try XCTUnwrap(layout.neighbor(of: 0, .right))
        XCTAssertEqual(host.browser.selection.ids, [ids[right]])
        key(collection, 125)
        let below = try XCTUnwrap(layout.neighbor(of: right, .down))
        XCTAssertEqual(host.browser.selection.ids, [ids[below]])
        key(collection, 123, modifiers: .shift)
        let left = try XCTUnwrap(layout.neighbor(of: below, .left))
        XCTAssertEqual(host.browser.selection.ids, Set(ids[min(left, below)...max(left, below)]))
        key(collection, 125)
        XCTAssertEqual(host.browser.selection.ids.count, 1)

        collection.selectAll(nil)
        XCTAssertEqual(host.browser.selection.ids.count, ids.count)
        key(collection, 53)
        XCTAssertTrue(host.browser.selection.ids.isEmpty, "Escape clears the selection")

        click(collection, layout.frames[2])
        key(collection, 36)
        XCTAssertEqual(host.browser.opened, ids[2], "Return opens the item")
        host.browser.closeOpened()
        click(collection, layout.frames[4], count: 2)
        XCTAssertEqual(host.browser.opened, ids[4], "a double-click opens the item")
        host.browser.closeOpened()

        // A click on empty space clears the selection.
        click(collection, CGRect(x: 2, y: 2, width: 4, height: 4))
        XCTAssertTrue(host.browser.selection.ids.isEmpty)
    }

    func testSpaceShowsQuickLookForFilesHere() async throws {
        let saved = EntityID()
        try await seed.engine.write(.items, id: saved, fields: ["type": .string("image"), "title": .string("Here")])
        try await seed.engine.attachAsset(
            itemID: saved, assetID: EntityID(), role: .original, acquisition: .pageLocal, mime: "image/png",
            data: TestImage.png(width: 64, height: 48), fields: ["width": .number(64), "height": .number(48)])
        await seed.library.reload()
        let host = GridHost(seed: seed)
        defer { host.close() }
        host.display()
        let collection = try XCTUnwrap(host.collection)
        let coordinator = try XCTUnwrap(host.coordinator)
        host.browser.selection.click(saved, .replace, order: host.browser.visibleIDs)
        host.display()
        let item = try XCTUnwrap(host.browser.selectedItems.first)
        let blob = try XCTUnwrap(item.primaryFile)
        // WP-2.2: Space shows a named copy of the original (`Here.png`), so Quick Look knows the type.
        let context = LibraryContext(app: host.app, library: seed.library, browser: host.browser)
        let named = try XCTUnwrap(InspectorFeature().previewURL(item, context: context))
        XCTAssertEqual(coordinator.previewItems, [named], "Space previews the original on this Mac")
        XCTAssertEqual(named.lastPathComponent, "Here.png")
        XCTAssertEqual(try Data(contentsOf: named), try Data(contentsOf: blob), "the copy holds the original's bytes")
        XCTAssertTrue(collection.acceptsPreviewPanelControl(nil))
    }

    func testHoverShowsTypeDateAndSourceOnlyOnTheHoveredCard() async throws {
        try seed.seed(count: 30)
        await seed.library.reload()
        let host = GridHost(seed: seed)
        defer { host.close() }
        host.display()
        let collection = try XCTUnwrap(host.collection)
        let layout = try XCTUnwrap(collection.libraryLayout?.current())
        XCTAssertFalse(host.visibleCards.contains { $0.hovered })

        let point = CGPoint(x: layout.frames[1].midX, y: layout.frames[1].midY)
        collection.mouseMoved(with: mouse(.mouseMoved, at: point, in: collection))
        let hovered = host.visibleCards.filter(\.hovered)
        XCTAssertEqual(hovered.map(\.snapshot.id), [host.browser.visibleIDs[1]])
        collection.mouseExited(with: mouse(.mouseExited, at: point, in: collection))
        XCTAssertFalse(host.visibleCards.contains { $0.hovered })
    }

    // MARK: - Events

    private func click(
        _ view: LibraryCollectionView, _ frame: CGRect, modifiers: NSEvent.ModifierFlags = [], count: Int = 1
    ) {
        let point = CGPoint(x: frame.midX, y: frame.midY)
        view.mouseDown(with: mouse(.leftMouseDown, at: point, in: view, modifiers: modifiers, count: count))
        view.mouseUp(with: mouse(.leftMouseUp, at: point, in: view, modifiers: modifiers, count: count))
    }

    private func mouse(
        _ type: NSEvent.EventType, at point: CGPoint, in view: NSView, modifiers: NSEvent.ModifierFlags = [],
        count: Int = 1
    ) -> NSEvent {
        let location = view.convert(point, to: nil)
        if type == .mouseExited || type == .mouseEntered {
            return NSEvent.enterExitEvent(
                with: type, location: location, modifierFlags: modifiers, timestamp: 0,
                windowNumber: view.window?.windowNumber ?? 0, context: nil, eventNumber: 0, trackingNumber: 0,
                userData: nil)!
        }
        return NSEvent.mouseEvent(
            with: type, location: location, modifierFlags: modifiers, timestamp: 0,
            windowNumber: view.window?.windowNumber ?? 0, context: nil, eventNumber: 0, clickCount: count,
            pressure: 1)!
    }

    private func key(_ view: NSView, _ code: UInt16, modifiers: NSEvent.ModifierFlags = []) {
        let characters: [UInt16: String] = [
            123: "\u{F702}", 124: "\u{F703}", 125: "\u{F701}", 126: "\u{F700}", 36: "\r", 53: "\u{1B}", 49: " ",
        ]
        let event = NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: modifiers, timestamp: 0,
            windowNumber: view.window?.windowNumber ?? 0, context: nil, characters: characters[code] ?? "",
            charactersIgnoringModifiers: characters[code] ?? "", isARepeat: false, keyCode: code)!
        view.keyDown(with: event)
    }
}
