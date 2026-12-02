import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-2.5: the note editor's autosave (`02` coalescing: one revision per push, pushed at most
/// every interval and on close), a pulled version never replaces typed text, and resolutions that
/// name only the leaves the user saw. No server: `RecordingTransport` acks every push and
/// `PullFeed` delivers another device's revisions.
@MainActor
final class NoteEditorTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var feed: PullFeed!
    private var recorder: Recorder!
    private let otherDevice = EntityID()
    private var seq: Int64 = 100

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("NoteEditor-\(UUID().uuidString)")
        feed = PullFeed()
        recorder = Recorder()
        var transport = RecordingTransport(userID: EntityID(), recorder: recorder)
        transport.feed = feed
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: transport.userID)
        engine = try SyncEngine(store: store, transport: transport, platform: .mac, deviceName: "mac")
    }

    override func tearDown() async throws {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    func testTypingCoalescesIntoOneRevisionAndPushesOnClose() async throws {
        let item = try await note("")
        let pushes = Counter()
        let editor = NoteEditor(
            itemID: item, engine: engine, writeDelay: .milliseconds(20), pushInterval: .seconds(60),
            push: { _ in pushes.increment() })
        await editor.start()
        for text in ["S", "So", "Sof", "Sofa", "Sofa\n- legs"] {
            editor.edit(text)
            try await Task.sleep(for: .milliseconds(40))
        }
        await editor.flush()
        let ops = try await revisionOps(item)
        XCTAssertEqual(ops.count, 1, "typing before a push edits one revision in place")
        XCTAssertEqual(ops.first?.fields["body_md"], .string("Sofa\n- legs"))
        let row = try await engine.row(.items, id: item)
        XCTAssertEqual(row?["body_md"], .string("Sofa\n- legs"), "saved locally at once")
        XCTAssertEqual(pushes.value, 0, "no push before the interval")
        await editor.close()
        try await waitFor { pushes.value == 1 }
        XCTAssertFalse(editor.hasUnsavedText)
    }

    func testPushesAtMostEveryIntervalAndThenStartsANewRevision() async throws {
        let item = try await note("")
        let pushes = Counter()
        let editor = NoteEditor(
            itemID: item, engine: engine, writeDelay: .milliseconds(10), pushInterval: .milliseconds(300),
            push: { _ in pushes.increment() })
        await editor.start()
        editor.edit("one")
        await editor.flush()
        editor.edit("one two")
        await editor.flush()
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(pushes.value, 0)
        try await waitFor { pushes.value == 1 }

        // The push went out: the next edit is a new revision whose parent is the pushed one.
        let first = try XCTUnwrap(editor.base)
        _ = try await engine.sync()
        editor.edit("one two three")
        await editor.flush()
        let second = try XCTUnwrap(editor.base)
        XCTAssertNotEqual(second, first)
        let row = try await engine.row(.noteRevisions, id: second)
        XCTAssertEqual(row?["parent_rev_id"], .string(first.string))
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(pushes.value, 1, "the next push waits for the interval")
        try await waitFor { pushes.value == 2 }
        await editor.close()
    }

    /// The user types while another device's edit of the same version arrives. The typed text is
    /// written as a child of the leaf it was typed over, so both versions stay (TEST-18).
    func testPulledVersionNeverReplacesTypedText() async throws {
        let item = try await note("socks")
        _ = try await engine.sync()
        let editor = NoteEditor(itemID: item, engine: engine, writeDelay: .seconds(60), pushInterval: .seconds(60), push: { _ in })
        await editor.start()
        let original = try XCTUnwrap(editor.base)
        XCTAssertEqual(editor.text, "socks")

        editor.edit("socks, shirts")
        let remote = EntityID()
        feed.add(revisionChange(remote, item: item, parent: original, body: "socks, charger"))
        _ = try await engine.sync()
        await editor.reload()

        XCTAssertTrue(editor.isConflicted)
        XCTAssertEqual(Set(editor.versions.map(\.body)), ["socks, shirts", "socks, charger"])
        let mine = try XCTUnwrap(editor.versions.first { $0.body == "socks, shirts" })
        let row = try await engine.row(.noteRevisions, id: mine.id)
        XCTAssertEqual(row?["parent_rev_id"], .string(original.string), "typed over the original, not the pulled leaf")
        let itemRow = try await engine.row(.items, id: item)
        XCTAssertEqual(itemRow?["conflict"], .bool(true))
        await editor.close()
    }

    /// The note was empty when the editor opened. Another device's first version arrives before
    /// the typed text is written: the typed text becomes a second first version, so both stay.
    func testTypingOverAnEmptyNoteNeverHidesAPulledFirstVersion() async throws {
        let item = try await note("")
        _ = try await engine.sync()
        let editor = NoteEditor(itemID: item, engine: engine, writeDelay: .seconds(60), pushInterval: .seconds(60), push: { _ in })
        await editor.start()
        XCTAssertNil(editor.base)

        editor.edit("lamp")
        feed.add(revisionChange(EntityID(), item: item, parent: nil, body: "mirror"))
        _ = try await engine.sync()
        await editor.reload()

        XCTAssertTrue(editor.isConflicted, "the pulled version stays a leaf")
        XCTAssertEqual(Set(editor.versions.map(\.body)), ["lamp", "mirror"])
        let mine = try XCTUnwrap(editor.versions.first { $0.body == "lamp" })
        let row = try await engine.row(.noteRevisions, id: mine.id)
        XCTAssertEqual(row?["parent_rev_id"] ?? .null, .null, "typed over nothing, not over the pulled version")
        await editor.close()
    }

    /// A double click on Keep, or Keep A then Keep B on the same banner: one resolution only.
    func testASecondKeepOnTheSameBannerAddsNoRevision() async throws {
        let (item, editor) = try await conflictedNote()
        let shown = editor.versions.map(\.id)
        let keep = try XCTUnwrap(editor.versions.first { $0.body == "book, mug" }).id
        let other = try XCTUnwrap(editor.versions.first { $0.body != "book, mug" }).id
        try await editor.keep(keep, shown: shown)
        try await editor.keep(keep, shown: shown)
        try await editor.keep(other, shown: shown)

        XCTAssertFalse(editor.isConflicted)
        XCTAssertEqual(editor.versions.map(\.body), ["book, mug"])
        let resolutions = try await engine.rows(.noteRevisions).filter {
            $0["item_id"]?.stringValue == item.string && ($0["resolves"] ?? .array([])) != .array([])
        }
        XCTAssertEqual(resolutions.count, 1)
        let itemRow = try await engine.row(.items, id: item)
        XCTAssertEqual(itemRow?["conflict"], .bool(false))
        await editor.close()
    }

    func testKeepNamesOnlyTheLeavesTheUserSaw() async throws {
        let (item, editor) = try await conflictedNote()
        let shown = editor.versions.map(\.id)
        let keep = try XCTUnwrap(editor.versions.first { $0.body == "book, mug" }).id
        let other = try XCTUnwrap(editor.versions.first { $0.body != "book, mug" }).id

        // A third version arrives after the user looked at the two.
        let late = EntityID()
        feed.add(revisionChange(late, item: item, parent: nil, body: "late"))
        _ = try await engine.sync()
        try await editor.keep(keep, shown: shown)

        XCTAssertEqual(editor.versions.count, 2, "the late version stays a leaf")
        XCTAssertTrue(editor.versions.contains { $0.id == late })
        let resolution = try XCTUnwrap(editor.versions.first { $0.id != late })
        XCTAssertEqual(resolution.body, "book, mug")
        let row = try await engine.row(.noteRevisions, id: resolution.id)
        XCTAssertEqual(row?["parent_rev_id"], .string(keep.string))
        XCTAssertEqual(row?["resolves"], .array([.string(other.string)]))
        await editor.close()
    }

    func testCombineResolvesEveryShownLeafWithTheWrittenText() async throws {
        let (item, editor) = try await conflictedNote()
        let shown = editor.versions.map(\.id)
        try await editor.combine("book, scarf, mug", shown: shown)
        XCTAssertFalse(editor.isConflicted)
        XCTAssertEqual(editor.text, "book, scarf, mug")
        let row = try await engine.row(.noteRevisions, id: try XCTUnwrap(editor.base))
        guard case let .array(resolves)? = row?["resolves"] else { return XCTFail("no resolves") }
        XCTAssertEqual(Set(resolves.compactMap(\.stringValue)), Set(shown.map(\.string)))
        let itemRow = try await engine.row(.items, id: item)
        XCTAssertEqual(itemRow?["conflict"], .bool(false))
        XCTAssertEqual(itemRow?["body_md"], .string("book, scarf, mug"))

        // After the resolution the editor edits the resolved note again.
        editor.edit("book, scarf, mug, pen")
        await editor.flush()
        let after = try await engine.row(.items, id: item)
        XCTAssertEqual(after?["body_md"], .string("book, scarf, mug, pen"))
        XCTAssertEqual(after?["conflict"], .bool(false))
        await editor.close()
    }

    func testResolveRejectsAVersionThatWasNotShown() async throws {
        let (_, editor) = try await conflictedNote()
        do {
            try await editor.keep(EntityID(), shown: editor.versions.map(\.id))
            XCTFail("expected noSuchLeaf")
        } catch {
            XCTAssertEqual(error as? SyncEngineError, .noSuchLeaf)
        }
        XCTAssertTrue(editor.isConflicted, "nothing changed")
        await editor.close()
    }

    // MARK: - Helpers

    private func note(_ body: String) async throws -> EntityID {
        let item = EntityID()
        try await engine.write(.items, id: item, fields: ["type": .string("note")])
        if !body.isEmpty { try await engine.editNote(itemID: item, body: body) }
        return item
    }

    /// A note with two leaves: this Mac's "book, scarf" and another device's "book, mug".
    private func conflictedNote() async throws -> (EntityID, NoteEditor) {
        let item = try await note("book")
        _ = try await engine.sync()
        let versions = try await engine.noteVersions(itemID: item)
        let original = try XCTUnwrap(versions.first?.id)
        try await engine.editNote(itemID: item, body: "book, scarf")
        feed.add(revisionChange(EntityID(), item: item, parent: original, body: "book, mug"))
        _ = try await engine.sync()
        let editor = NoteEditor(itemID: item, engine: engine, push: { _ in })
        await editor.start()
        XCTAssertEqual(Set(editor.versions.map(\.body)), ["book, scarf", "book, mug"])
        return (item, editor)
    }

    private func revisionOps(_ item: EntityID) async throws -> [OutboxEntry] {
        try await engine.outbox().filter { $0.entity == .noteRevisions && $0.fields["item_id"]?.stringValue == item.string }
    }

    private func revisionChange(_ id: EntityID, item: EntityID, parent: EntityID?, body: String) -> String {
        seq += 1
        let now = WireDate.string(Date())
        let version = HybridLogicalClock.format(
            ms: Int64(Date().timeIntervalSince1970 * 1000) + 60_000, counter: Int(seq), device: otherDevice.string)
        let parentJSON = parent.map { "\"\($0.string)\"" } ?? "null"
        return #"{"seq": \#(seq), "entity": "note_revisions", "id": "\#(id.string)", "op": "upsert", "row": {"id": "\#(id.string)", "seq": \#(seq), "created_at": "\#(now)", "updated_at": "\#(now)", "deleted_at": null, "item_id": "\#(item.string)", "parent_rev_id": \#(parentJSON), "resolves": [], "device_id": "\#(otherDevice.string)", "body_md": "\#(body)", "field_versions": {"body_md": "\#(version)"}}}"#
    }

    private func waitFor(_ condition: () -> Bool) async throws {
        let deadline = Date().addingTimeInterval(5)
        while !condition() {
            if Date() > deadline { return XCTFail("timed out") }
            try await Task.sleep(for: .milliseconds(20))
        }
    }
}
