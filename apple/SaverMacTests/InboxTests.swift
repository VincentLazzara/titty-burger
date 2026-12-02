import AppKit
import Foundation
import GRDB
import SaverCore
import XCTest

@testable import SaverMac

/// WP-2.3 (LIB-06): Inbox membership follows the organization keys. C files items in a collection,
/// E archives, Delete moves to Trash; F and T leave items in Inbox. Batch selections change every
/// selected item. The in-memory Inbox filter and the shared `LibraryQuery` agree after each step,
/// and each key writes only membership rows, last-writer-wins fields or the `delete` op.
@MainActor
final class InboxTests: XCTestCase {
    private var seed: LibrarySeed!
    private var host: GridHost!
    private var ids: [String: EntityID] = [:]
    private var kitchen = EntityID()

    private var browser: LibraryBrowser { host.browser }
    private var feature: OrganizeFeature { LibraryFeatures.all.lazy.compactMap { $0 as? OrganizeFeature }.first! }

    override func setUp() async throws {
        seed = try LibrarySeed()
        let seed = seed!
        let names = ["lamp", "chair", "rug", "vase", "desk", "shelf"]
        (ids, kitchen) = try await seed.store.pool.write { db in
            var ids: [String: EntityID] = [:]
            for name in names {
                let id = EntityID()
                try seed.insertItem(db, id: id, type: .image, title: name, domain: "example.com")
                ids[name] = id
            }
            let kitchen = try seed.insertCollection(db, name: "Kitchen", sortKey: "a")
            return (ids, kitchen)
        }
        await seed.library.reload()
        host = GridHost(seed: seed)
        browser.destination = .inbox
        host.display()
        host.window.makeFirstResponder(host.collection)
    }

    override func tearDown() async throws {
        host.close()
        await seed.close()
    }

    func testInboxFollowsFilingArchivingAndDeleting() async throws {
        try await assertInbox(["lamp", "chair", "rug", "vase", "desk", "shelf"])

        // C: the chooser opens for the selection; filing removes the item from Inbox only.
        select("lamp")
        press("c")
        XCTAssertEqual(feature.prompt(for: browser), .collection([ids["lamp"]!]))
        try await OrganizeActions(engine: seed.engine).setMembership([ids["lamp"]!], collection: kitchen, member: true)
        feature.present(nil, for: browser)
        let fileOp = try await outbox().last
        XCTAssertEqual(fileOp?.entity, .itemCollections, "filing writes a membership row")
        XCTAssertEqual(fileOp?.fields["collection_id"], .string(kitchen.string))
        try await assertInbox(["chair", "rug", "vase", "desk", "shelf"])
        XCTAssertEqual(names(.collection(kitchen)), ["lamp"])
        XCTAssertTrue(names(.all).contains("lamp"))

        // E with a batch selection: both leave Inbox, stay in All, and the op changes `archived` only.
        select("chair", "rug")
        let before = try await outbox()
        press("e")
        await feature.running?.value
        try await assertInbox(["vase", "desk", "shelf"])
        XCTAssertTrue(Set(names(.all)).isSuperset(of: ["chair", "rug"]))
        let archiveOps = try await outbox().dropFirst(before.count)
        XCTAssertEqual(archiveOps.count, 2)
        for op in archiveOps {
            XCTAssertEqual(op.entity, .items)
            XCTAssertEqual(op.op, .upsert)
            XCTAssertEqual(Array(op.fields.keys), ["archived"])
            XCTAssertEqual(op.fields["archived"], .bool(true))
        }

        // Delete: the item goes to Trash with the `delete` op.
        select("vase")
        press(delete: true)
        await feature.running?.value
        try await assertInbox(["desk", "shelf"])
        XCTAssertEqual(names(.trash), ["vase"])
        XCTAssertFalse(names(.all).contains("vase"))
        let deleteOp = try await outbox().last
        XCTAssertEqual(deleteOp?.op, .delete)
        XCTAssertEqual(deleteOp?.entityId, ids["vase"])

        // F and T leave the item in Inbox.
        select("desk")
        press("f")
        await feature.running?.value
        press("t")
        XCTAssertEqual(feature.prompt(for: browser), .tag([ids["desk"]!]))
        let added = try await OrganizeActions(engine: seed.engine).addTag(
            " Walnut ", to: [ids["desk"]!], existing: seed.library.contents.tagsByItem)
        XCTAssertTrue(added)
        feature.present(nil, for: browser)
        try await assertInbox(["desk", "shelf"])
        XCTAssertEqual(names(.favorites), ["desk"])
        XCTAssertEqual(names(.tag("walnut")), ["desk"])

        // The way back: unarchive (E again on an all-archived selection), restore, unfile.
        browser.destination = .all
        host.display()
        select("chair", "rug")
        press("e")
        await feature.running?.value
        try await TrashModel(library: seed.library).restore(seed.library.contents.items.filter { $0.id == ids["vase"] })
        try await OrganizeActions(engine: seed.engine).setMembership([ids["lamp"]!], collection: kitchen, member: false)
        browser.destination = .inbox
        try await assertInbox(["lamp", "chair", "rug", "vase", "desk", "shelf"])
    }

    func testKeysNeedASelectionAndStayOutOfTrash() async throws {
        let before = try await outbox().count
        browser.selection.clear()
        press("e")
        press(delete: true)
        press("c")
        await feature.running?.value
        XCTAssertNil(feature.prompt(for: browser), "no selection: no prompt")
        let after = try await outbox().count
        XCTAssertEqual(after, before, "no selection: nothing written")

        browser.destination = .trash
        XCTAssertTrue(feature.commands(LibraryContext(app: host.app, library: seed.library, browser: browser)).isEmpty)
    }

    func testFavoriteAndArchiveToggleOnMixedSelections() async throws {
        let actions = OrganizeActions(engine: seed.engine)
        try await seed.engine.setFavorite(true, itemIDs: [ids["lamp"]!])
        await seed.library.reload()
        try await actions.toggleFavorite(snapshots("lamp", "chair"))
        await seed.library.reload()
        XCTAssertEqual(Set(names(.favorites)), ["lamp", "chair"], "a mixed selection becomes favorites")
        try await actions.toggleFavorite(snapshots("lamp", "chair"))
        await seed.library.reload()
        XCTAssertEqual(names(.favorites), [], "an all-favorite selection is cleared")

        let context = LibraryContext(app: host.app, library: seed.library, browser: browser)
        select("lamp")
        let titles = Dictionary(uniqueKeysWithValues: feature.commands(context).map { ($0.id, $0.title) })
        XCTAssertEqual(titles["organize.favorite"], String(localized: "Add to Favorites", table: "Organize"))
        XCTAssertEqual(titles["organize.archive"], String(localized: "Archive", table: "Organize"))
    }

    func testChooserMatchesAndMembershipMarks() async throws {
        let child = try await seed.store.pool.write { [seed, kitchen] db in
            try seed!.insertCollection(db, name: "Pantry Shelf", parent: kitchen, sortKey: "a")
        }
        try await OrganizeActions(engine: seed.engine).setMembership([ids["lamp"]!], collection: kitchen, member: true)
        await seed.library.reload()
        let contents = seed.library.contents
        XCTAssertEqual(CollectionMatch.matches("", in: contents.collections).map(\.path), ["Kitchen", "Kitchen › Pantry Shelf"])
        XCTAssertEqual(CollectionMatch.matches("pantry KIT", in: contents.collections).map(\.id), [child])
        XCTAssertEqual(OrganizeMembership.state(of: kitchen, [ids["lamp"]!], contents), .all)
        XCTAssertEqual(OrganizeMembership.state(of: kitchen, [ids["lamp"]!, ids["rug"]!], contents), .some)
        XCTAssertEqual(OrganizeMembership.state(of: child, [ids["lamp"]!], contents), .none)

        let added = try await OrganizeActions(engine: seed.engine).addTag(
            "   ", to: [ids["lamp"]!], existing: contents.tagsByItem)
        XCTAssertFalse(added, "a tag that is empty after normalization is not written")
        let tags = [TagEntry(norm: "walnut", display: "Walnut"), TagEntry(norm: "oak", display: "Oak")]
        XCTAssertEqual(TagPrompt.suggestions("WAL", tags: tags, excluding: []).map(\.norm), ["walnut"])
        XCTAssertEqual(TagPrompt.suggestions("", tags: tags, excluding: ["oak"]).map(\.norm), ["walnut"])
    }

    // MARK: - Helpers

    private func select(_ names: String...) {
        browser.selection = GridSelection(ids: Set(names.map { ids[$0]! }), focus: ids[names[0]])
        host.display()
    }

    private func snapshots(_ names: String...) -> [ItemSnapshot] {
        let wanted = Set(names.map { ids[$0]! })
        return seed.library.contents.items.filter { wanted.contains($0.id) }
    }

    private func names(_ scope: LibraryScope) -> [String] {
        let byID = Dictionary(uniqueKeysWithValues: ids.map { ($1, $0) })
        return scope.filter(seed.library.contents).compactMap { byID[$0.id] }
    }

    /// Reloads, then checks Inbox in the browser, the sidebar count and `LibraryQuery`.
    private func assertInbox(_ expected: Set<String>, file: StaticString = #filePath, line: UInt = #line) async throws {
        await seed.library.reload()
        try await libraryEventually("Inbox \(expected.sorted())") {
            browser.counts[.inbox] == expected.count
        }
        XCTAssertEqual(Set(names(.inbox)), expected, file: file, line: line)
        let byID = Dictionary(uniqueKeysWithValues: ids.map { ($1, $0) })
        let queried = try await seed.store.pool.read { db in
            try LibraryQuery.items(db, scope: .inbox, filter: LibraryFilter()).map(\.id)
        }
        XCTAssertEqual(Set(queried.compactMap { byID[$0] }), expected, "LibraryQuery agrees", file: file, line: line)
        if browser.destination == .inbox {
            XCTAssertEqual(Set(browser.visibleItems.compactMap { byID[$0.id] }), expected, file: file, line: line)
        }
    }

    private func outbox() async throws -> [OutboxEntry] {
        try await seed.store.pool.read { db in try OutboxEntry.order(Column("position")).fetchAll(db) }
    }

    /// A key press as the grid's collection view receives it.
    private func press(_ character: String = "", delete: Bool = false) {
        let characters = delete ? "\u{7F}" : character
        let event = NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0,
            windowNumber: host.window.windowNumber, context: nil, characters: characters,
            charactersIgnoringModifiers: characters, isARepeat: false, keyCode: delete ? 51 : 0)!
        host.collection?.keyDown(with: event)
    }
}
