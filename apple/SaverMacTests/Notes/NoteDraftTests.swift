import AppKit
import GRDB
import SaverCore
import XCTest

@testable import SaverMac

/// WP-2.5 acceptance (CAP-05, TEST-03 on the Mac): a new note is a draft until Save. Cancel
/// creates no item; a restart restores the draft (its window reopens with the text); Save creates
/// exactly one item, also when it runs again. No server.
@MainActor
final class NoteDraftTests: XCTestCase {
    private var root: URL!
    private var userID: EntityID!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var windows: [NoteDraftWindows] = []

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("NoteDraft-\(UUID().uuidString)")
        userID = EntityID()
        try open()
    }

    override func tearDown() async throws {
        for controller in windows {
            for window in controller.windows.values { window.detach() }
        }
        try? store?.close()
        try? FileManager.default.removeItem(at: root)
    }

    /// Opens the account store and an engine, as a launch does.
    private func open() throws {
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: userID)
        engine = try SyncEngine(store: store, transport: OfflineTransport(), platform: .mac, deviceName: "Note Mac")
    }

    private func restart() async throws {
        await engine.stop()
        try store.close()
        try open()
    }

    private func controller() async -> NoteDraftWindows {
        let engine = engine
        let controller = NoteDraftWindows { engine }
        windows.append(controller)
        controller.accountChanged()
        await controller.settle()
        return controller
    }

    func testCancelCreatesNoItem() async throws {
        let controller = await controller()
        controller.newNote()
        let window = try await opened(controller, count: 1).first!
        window.editor.edit("# Groceries\n- milk")
        await window.editor.flush()
        let kept = try await NoteDrafts(engine: engine).pending()
        XCTAssertEqual(kept.map(\.body), ["# Groceries\n- milk"], "the draft is in the database before Save")
        XCTAssertEqual(try itemCount(), 0, "a draft is not an item")

        await window.editor.cancel()
        XCTAssertEqual(window.editor.outcome, .cancelled)
        XCTAssertEqual(try itemCount(), 0)
        let outbox = try await engine.outbox()
        XCTAssertEqual(outbox.count, 0, "nothing to sync")
        let left = try await NoteDrafts(engine: engine).pending()
        XCTAssertEqual(left, [])

        // Nothing comes back after a restart either.
        try await restart()
        let after = await self.controller()
        XCTAssertTrue(after.windows.isEmpty)
        XCTAssertEqual(try itemCount(), 0)
    }

    func testRestartRestoresTheDraft() async throws {
        let first = await controller()
        first.newNote()
        let window = try await opened(first, count: 1).first!
        let draftID = window.editor.draftID
        window.editor.edit("Call the framer")
        try await Task.sleep(for: .milliseconds(600))
        window.editor.edit("Call the framer about the **oak** frame")
        // The app quits before the delayed write: the quit handler writes it.
        first.flushAllBeforeExit()

        try await restart()
        let second = await controller()
        let reopened = try XCTUnwrap(second.windows[draftID], "the unfinished draft reopens")
        XCTAssertEqual(reopened.editor.text, "Call the framer about the **oak** frame")
        XCTAssertTrue(reopened.window.isVisible)
        XCTAssertEqual(try itemCount(), 0)

        // Closing the window keeps the draft; the sidebar offers it again.
        reopened.window.close()
        XCTAssertEqual(second.closedDrafts, [draftID])
        let stillThere = try await NoteDrafts(engine: engine).pending()
        XCTAssertEqual(stillThere.map(\.id), [draftID])
        second.reopenClosed()
        let again = try await opened(second, count: 1)
        XCTAssertEqual(again.first?.editor.draftID, draftID)
        XCTAssertEqual(second.closedDrafts, [])
    }

    /// Closing the window writes the typed text at once, so a quit or "Unfinished notes" right
    /// after the close reads all of it.
    func testClosingTheWindowWritesTheTypedTextAtOnce() async throws {
        let controller = await controller()
        controller.newNote()
        let window = try await opened(controller, count: 1).first!
        let draftID = window.editor.draftID
        window.editor.edit("Hang the mirror")
        window.window.close()
        // Read at once, in the same main-actor turn as the close.
        XCTAssertEqual(try draftBody(draftID), "Hang the mirror")
        XCTAssertEqual(controller.closedDrafts, [draftID])
    }

    func testSaveCreatesExactlyOneItem() async throws {
        let collection = EntityID()
        try await engine.write(.collections, id: collection, fields: ["name": .string("Apartment"), "sort_key": .string("a0")])
        try await engine.write(.userSettings, id: userID, fields: ["default_collection_id": .string(collection.string)])
        let controller = await controller()
        controller.newNote()
        let window = try await opened(controller, count: 1).first!
        let draftID = window.editor.draftID
        XCTAssertFalse(window.editor.canSave, "a blank note cannot be saved")
        window.editor.edit("Measure the hallway")
        XCTAssertTrue(window.editor.canSave)

        let saved = await window.editor.save()
        XCTAssertTrue(saved)
        XCTAssertEqual(window.editor.outcome, .saved)
        XCTAssertEqual(try itemCount(), 1)
        let item = try await engine.row(.items, id: draftID)
        XCTAssertEqual(item?["type"], .string("note"))
        XCTAssertEqual(item?["body_md"], .string("Measure the hallway"))
        XCTAssertEqual(item?["captured_by"], .string("mac"))
        XCTAssertEqual(item?["title"] ?? .null, .null, "no title is made up")
        let revisions = try await engine.rows(.noteRevisions)
        XCTAssertEqual(revisions.count, 1)
        let memberships = try await engine.rows(.itemCollections)
        XCTAssertEqual(memberships.map { $0["collection_id"] }, [.string(collection.string)], "the default collection")
        let pending = try await NoteDrafts(engine: engine).pending()
        XCTAssertEqual(pending, [], "the draft went with the Save")
        try await waitUntil("the window closes", timeout: 5) { controller.windows[draftID] == nil }

        // A second Save of the same draft (a retry) never makes a second item.
        let again = await window.editor.save()
        XCTAssertFalse(again)
        let created = try await engine.saveNoteDraft(draftID, body: "Measure the hallway")
        XCTAssertFalse(created)
        XCTAssertEqual(try itemCount(), 1)
        let after = try await engine.rows(.noteRevisions)
        XCTAssertEqual(after.count, 1, "the same body adds no revision")

        // Saved drafts do not reopen after a restart.
        try await restart()
        let next = await self.controller()
        XCTAssertTrue(next.windows.isEmpty)
        XCTAssertEqual(try itemCount(), 1)
    }

    func testSavedNoteOpensInTheEditorWithAutosave() async throws {
        let drafts = NoteDrafts(engine: engine)
        let draft = try await drafts.create()
        try await drafts.save(draft.id, body: "first")
        let editor = NoteEditor(itemID: draft.id, engine: engine, writeDelay: .milliseconds(10), push: { _ in })
        await editor.start()
        XCTAssertEqual(editor.text, "first")
        editor.edit("first\n\n## Then")
        await editor.close()
        let item = try await engine.row(.items, id: draft.id)
        XCTAssertEqual(item?["body_md"], .string("first\n\n## Then"))
        let ops = try await engine.outbox().filter { $0.entity == .noteRevisions }
        XCTAssertEqual(ops.count, 1, "unpushed typing edits the first revision in place")
    }

    // MARK: - Helpers

    private func opened(_ controller: NoteDraftWindows, count: Int) async throws -> [NoteDraftWindow] {
        let deadline = Date().addingTimeInterval(10)
        while controller.windows.count < count {
            if Date() > deadline { throw TestStackError("timed out waiting for \(count) draft windows") }
            try await Task.sleep(for: .milliseconds(20))
        }
        return Array(controller.windows.values)
    }

    private func draftBody(_ id: EntityID) throws -> String? {
        try store.pool.read { db in try Draft.fetchOne(db, key: id)?.body }
    }

    private func itemCount() throws -> Int {
        try store.pool.read { db in try Int.fetchOne(db, sql: "SELECT count(*) FROM items") ?? 0 }
    }
}
