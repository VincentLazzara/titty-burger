import AppKit
import Foundation
import SaverCore
import SwiftUI
import XCTest

@testable import SaverMac

/// WP-2.4 on the Mac: the sidebar row menu of a collection, the window after merge and delete,
/// and the reusable picker (membership marks, destinations, create). Offline engine; the
/// SaverCore behavior is in `CollectionsTests`.
@MainActor
final class CollectionsFeatureTests: XCTestCase {
    private var seed: LibrarySeed!
    private var host: GridHost!
    private let feature = CollectionsFeature()

    override func setUp() async throws {
        seed = try LibrarySeed()
        host = GridHost(seed: seed)
    }

    override func tearDown() async throws {
        host.close()
        await seed.close()
    }

    private var engine: SyncEngine { seed.engine }
    private var context: LibraryContext { LibraryContext(app: host.app, library: seed.library, browser: host.browser) }

    func testSidebarMenuOfACollection() async throws {
        let home = try await engine.createCollection(name: "Home")
        let kitchen = try await engine.createCollection(name: "Kitchen", parentID: home)
        let garden = try await engine.createCollection(name: "Garden")
        await seed.library.reload()

        let top = commands(.collection(home))
        XCTAssertEqual(
            top.map(\.id),
            ["collections.new", "collections.newSubcollection", "collections.rename", "collections.moveUp",
             "collections.moveDown", "collections.nest", "collections.remember", "collections.merge",
             "collections.delete"])
        XCTAssertFalse(enabled(top, "collections.moveUp"), "the first collection cannot move up")
        XCTAssertTrue(enabled(top, "collections.moveDown"))
        XCTAssertFalse(enabled(top, "collections.nest"), "a collection with subcollections cannot go into another")

        let sub = commands(.collection(kitchen))
        XCTAssertFalse(sub.contains { $0.id == "collections.newSubcollection" }, "no third level")
        XCTAssertTrue(sub.contains { $0.id == "collections.unnest" })
        XCTAssertTrue(commands(.collection(garden)).contains { $0.id == "collections.nest" })
        XCTAssertTrue(commands(.inbox).isEmpty)

        // Move Down, Move Into, Move to Top Level and Use for New Saves through the menu.
        perform(commands(.collection(home)), "collections.moveDown")
        await feature.running?.value
        await seed.library.reload()
        XCTAssertEqual(names(), ["Garden", "Home", "  Kitchen"])
        perform(commands(.collection(kitchen)), "collections.unnest")
        await feature.running?.value
        await seed.library.reload()
        XCTAssertEqual(names(), ["Garden", "Home", "Kitchen"])
        perform(commands(.collection(garden)), "collections.remember")
        await feature.running?.value
        XCTAssertEqual(try engine.rememberedDestination(), garden)
        XCTAssertTrue(commands(.collection(garden)).contains { $0.id == "collections.forget" })

        // Menus that ask first open a prompt in this window.
        perform(commands(.collection(garden)), "collections.delete")
        XCTAssertEqual(feature.prompt(for: host.browser), .delete(garden))
        perform(commands(.collection(garden)), "collections.merge")
        XCTAssertEqual(feature.prompt(for: host.browser), .merge(garden))
    }

    func testMergeAndDeleteMoveTheWindowOffTheRemovedCollection() async throws {
        let apt = try await engine.createCollection(name: "Apt")
        let apartment = try await engine.createCollection(name: "Apartment")
        let item = try await newItem("Lamp")
        try await engine.setMembership(true, itemIDs: [item], collectionID: apt)
        let actions = CollectionActions(engine: engine, browser: host.browser)
        await seed.library.reload()

        host.browser.destination = .collection(apt)
        XCTAssertEqual(host.browser.destination, .collection(apt))
        try await actions.merge(apt, into: apartment)
        XCTAssertEqual(host.browser.destination, .collection(apartment), "the window shows the target")
        await seed.library.reload()
        XCTAssertEqual(LibraryScope.collection(apartment).filter(seed.library.contents).map(\.id), [item])

        try await actions.delete(apartment)
        XCTAssertEqual(host.browser.destination, .inbox)
        await seed.library.reload()
        XCTAssertEqual(LibraryScope.inbox.filter(seed.library.contents).map(\.id), [item], "the item is back in Inbox")

        let created = try await actions.create(name: "Desk", parentID: nil)
        XCTAssertEqual(host.browser.destination, .collection(created), "a new collection opens")
        XCTAssertEqual(
            CollectionActions.message(for: LibraryError.nestingTooDeep).isEmpty, false, "every failure has a message")
    }

    func testPickerMarksMembershipForSeveralItems() async throws {
        let home = try await engine.createCollection(name: "Home")
        let kitchen = try await engine.createCollection(name: "Kitchen", parentID: home)
        let a = try await newItem("A")
        let b = try await newItem("B")
        try await engine.setMembership(true, itemIDs: [a], collectionID: kitchen)
        try await engine.rememberDestination(home)

        let model = CollectionPickerModel(engine: engine, mode: .membership([a, b]))
        await model.load()
        XCTAssertEqual(model.groups.map(\.title), ["Default for new saves", "Recent", "All collections"])
        XCTAssertEqual(model.groups[2].rows.map(model.label), ["Home", "Home › Kitchen"])
        XCTAssertEqual(model.mark(kitchen), .partial)
        XCTAssertEqual(model.mark(home), CollectionPickerModel.Mark.empty)

        let kitchenRow = try XCTUnwrap(model.rows.first { $0.id == "all.\(kitchen)" })
        let added = await model.activate(kitchenRow)
        XCTAssertEqual(added, .stayed, "membership mode stays open")
        XCTAssertEqual(model.mark(kitchen), .all)
        let removed = await model.activate(kitchenRow)
        XCTAssertEqual(removed, .stayed)
        XCTAssertEqual(model.mark(kitchen), CollectionPickerModel.Mark.empty, "a pick when all are in it removes every item")

        model.query = "Desk"
        XCTAssertEqual(model.rows.map(\.id), ["create.Desk"], "a new name offers Create")
        XCTAssertEqual(model.highlighted, "create.Desk")
        _ = await model.activate(try XCTUnwrap(model.highlightedRow))
        let desk = try XCTUnwrap(model.destinations.collections.first { $0.name == "Desk" })
        XCTAssertEqual(model.mark(desk.id), .all, "Create adds the items to the new collection")
        XCTAssertEqual(model.query, "")
        XCTAssertEqual(model.groups[1].rows.first?.id, "recent.\(desk.id)", "the newest destination is recent first")
    }

    func testPickerChoosesOneDestination() async throws {
        let home = try await engine.createCollection(name: "Home")
        let kitchen = try await engine.createCollection(name: "Kitchen", parentID: home)
        let garden = try await engine.createCollection(name: "Garden")

        let model = CollectionPickerModel(engine: engine, mode: .destination(allowsInbox: true))
        await model.load()
        XCTAssertEqual(model.rows.map(\.id), ["inbox", "all.\(home)", "all.\(kitchen)", "all.\(garden)"])
        model.moveHighlight(1)
        model.moveHighlight(1)
        XCTAssertEqual(model.highlighted, "all.\(kitchen)", "Down moves the highlight")
        model.moveHighlight(-5)
        XCTAssertEqual(model.highlighted, "inbox")
        let inbox = await model.activate(try XCTUnwrap(model.highlightedRow))
        XCTAssertEqual(inbox, .picked(nil), "Inbox means no collection")
        model.query = "kit"
        let picked = await model.activate(try XCTUnwrap(model.highlightedRow))
        XCTAssertEqual(picked, .picked(kitchen))

        let targets = CollectionPickerModel(
            engine: engine, mode: .destination(allowsInbox: false), excluding: [garden], topLevelOnly: true,
            allowsCreate: false)
        await targets.load()
        XCTAssertEqual(targets.rows.map(\.id), ["all.\(home)"], "move into: other top-level collections only")
        targets.query = "Nothing like it"
        XCTAssertEqual(targets.rows, [], "no Create where it is not allowed")
    }

    func testPickerAndNameSheetLayOut() async throws {
        let home = try await engine.createCollection(name: "Home")
        try await engine.rememberDestination(home)
        let views: [NSView] = [
            NSHostingView(
                rootView: CollectionPicker(
                    engine: engine, mode: .destination(allowsInbox: true), title: "Pick", onClose: {})),
            NSHostingView(rootView: CollectionNameSheet(title: "New", actionTitle: "Create", initial: "", onSave: { _ in })),
        ]
        for view in views {
            view.frame = CGRect(x: 0, y: 0, width: 400, height: 440)
            view.layoutSubtreeIfNeeded()
            XCTAssertGreaterThan(view.fittingSize.width, 0)
        }
    }

    // MARK: - Helpers

    private func commands(_ scope: LibraryScope) -> [LibraryCommand] {
        feature.sidebarCommands(scope, context: context)
    }

    private func enabled(_ commands: [LibraryCommand], _ id: String) -> Bool {
        commands.first { $0.id == id }?.isEnabled([]) ?? false
    }

    private func perform(_ commands: [LibraryCommand], _ id: String) {
        guard let command = commands.first(where: { $0.id == id }) else { return XCTFail("no command \(id)") }
        command.perform([])
    }

    private func names() -> [String] {
        seed.library.contents.collections.map { ($0.parentID == nil ? "" : "  ") + $0.name }
    }

    private func newItem(_ title: String) async throws -> EntityID {
        let id = EntityID()
        try await engine.write(.items, id: id, fields: ["type": .string("image"), "title": .string(title)])
        return id
    }
}
