import AppKit
import SaverCore
import SwiftUI
import XCTest

@testable import SaverMac

/// WP-2.5: the `NotesConflictUITests` steps without XCUITest (no Automation Mode), against the
/// local stack (TEST-18). Two devices edit the same note offline, then sync: both versions
/// survive, the Mac's note shows every version (no editor) and Combine shows them side by side,
/// and Keep A, Keep B and Combine each clear the conflict on both devices. Nothing pushes until the test syncs, so each fork is
/// deterministic. An empty outbox after each sync shows the server accepted the resolution.
@MainActor
final class NotesConflictFlowTests: XCTestCase {
    private var mac: PeerDevice!
    private var phone: PeerDevice!

    override func setUp() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        mac = try await PeerDevice.signIn(stack, user: user, name: "Test Mac")
        phone = try await PeerDevice.signIn(stack, user: user, name: "Studio iPhone")
    }

    override func tearDown() async throws {
        await mac?.close()
        await phone?.close()
    }

    func testKeepAClearsTheConflictOnEveryDevice() async throws {
        let fork = try await makeFork()
        let kept = fork.editor.versions[0]
        try await fork.editor.keep(kept.id, shown: fork.editor.versions.map(\.id))
        try await expectResolved(fork, body: kept.body)
    }

    func testKeepBClearsTheConflictOnEveryDevice() async throws {
        let fork = try await makeFork()
        let kept = fork.editor.versions[1]
        try await fork.editor.keep(kept.id, shown: fork.editor.versions.map(\.id))
        try await expectResolved(fork, body: kept.body)
    }

    func testCombineClearsTheConflictOnEveryDevice() async throws {
        let fork = try await makeFork()
        let combined = "# Hall\n- lamp\n- rug\n- mirror"
        try await fork.editor.combine(combined, shown: fork.editor.versions.map(\.id))
        let resolves = try await resolution(fork.item)
        XCTAssertEqual(resolves, Set(fork.versions.map(\.id.string)), "Combine resolves every leaf")
        try await expectResolved(fork, body: combined)
    }

    /// A resolution made on the other device clears the banner on this Mac.
    func testResolutionOnAnotherDeviceClearsTheBannerHere() async throws {
        let fork = try await makeFork()
        let theirs = try XCTUnwrap(fork.versions.first { $0.deviceID == phone.engine.deviceID })
        try await phone.engine.resolveNote(itemID: fork.item, keep: theirs.id, shown: fork.versions.map(\.id))
        try await phone.pushRows()
        try await mac.pushRows()
        await fork.editor.reload()
        XCTAssertFalse(fork.editor.isConflicted)
        XCTAssertEqual(fork.editor.text, theirs.body)
        try await expectResolved(fork, body: theirs.body)
    }

    // MARK: - Helpers

    private struct Fork {
        let item: EntityID
        let editor: NoteEditor
        /// The leaves the user saw, head first.
        let versions: [NoteVersion]
    }

    /// A note with one version on both devices, then an offline edit on each and a sync.
    private func makeFork() async throws -> Fork {
        let item = EntityID()
        try await phone.engine.write(.items, id: item, fields: ["type": .string("note")])
        try await phone.engine.editNote(itemID: item, body: "# Hall\n- lamp")
        try await phone.pushRows()
        try await mac.pushRows()

        let editor = NoteEditor(itemID: item, engine: mac.engine, writeDelay: .milliseconds(10), push: { _ in })
        await editor.start()
        XCTAssertEqual(editor.text, "# Hall\n- lamp")
        XCTAssertFalse(editor.isConflicted)

        // Offline on both devices: each edits the same version.
        editor.edit("# Hall\n- lamp\n- rug")
        await editor.flush()
        try await phone.engine.editNote(itemID: item, body: "# Hall\n- lamp\n- mirror")

        // Reconnect.
        try await phone.pushRows()
        try await mac.pushRows()
        try await phone.pushRows()
        try await expectOutboxEmpty()

        await editor.reload()
        XCTAssertTrue(editor.isConflicted, "both versions survive")
        XCTAssertEqual(Set(editor.versions.map(\.body)), ["# Hall\n- lamp\n- rug", "# Hall\n- lamp\n- mirror"])
        for device in [mac!, phone!] {
            let leaves = try await device.engine.noteVersions(itemID: item)
            XCTAssertEqual(Set(leaves.map(\.id)), Set(editor.versions.map(\.id)), "\(device.engine.deviceID)")
            let row = try await device.engine.row(.items, id: item)
            XCTAssertEqual(row?["conflict"], .bool(true))
        }

        // The note on screen: the versions wait for a choice, so there is no editor.
        let section = try await render(NoteSection(itemID: item, engine: mac.engine, style: .document))
        XCTAssertNil(section["note.editor"], "no editor while the note is conflicted")
        let labels = LabeledNoteVersion.label(editor.versions, thisDevice: mac.engine.deviceID)
        XCTAssertEqual(labels.map(\.letter), ["A", "B"])
        XCTAssertTrue(labels.contains { $0.device == String(localized: "This Mac", table: "Notes") })
        XCTAssertTrue(labels.contains { $0.device == "Studio iPhone" }, "\(labels.map(\.device))")

        // Combine shows every version side by side, read-only, and an editor that starts with A.
        let combine = try await render(NoteCombineView(versions: labels, editor: editor), wait: .milliseconds(300))
        XCTAssertEqual(combine["note.combine.version.0"], labels[0].version.body)
        XCTAssertEqual(combine["note.combine.version.1"], labels[1].version.body)
        XCTAssertEqual(combine["note.combine.editor"], labels[0].version.body)
        return Fork(item: item, editor: editor, versions: editor.versions)
    }

    /// Both devices sync and hold one leaf with `body`, and no conflict.
    private func expectResolved(_ fork: Fork, body: String, file: StaticString = #filePath, line: UInt = #line) async throws {
        try await mac.pushRows()
        try await phone.pushRows()
        try await mac.pushRows()
        try await expectOutboxEmpty(file: file, line: line)
        for device in [mac!, phone!] {
            let leaves = try await device.engine.noteVersions(itemID: fork.item)
            XCTAssertEqual(leaves.map(\.body), [body], file: file, line: line)
            let row = try await device.engine.row(.items, id: fork.item)
            XCTAssertEqual(row?["conflict"], .bool(false), file: file, line: line)
            XCTAssertEqual(row?["body_md"], .string(body), file: file, line: line)
        }
        await fork.editor.reload()
        XCTAssertFalse(fork.editor.isConflicted, file: file, line: line)
        XCTAssertEqual(fork.editor.text, body, file: file, line: line)
        await fork.editor.close()
        // The note on screen: the editor is back with the chosen text.
        let section = try await render(
            NoteSection(itemID: fork.item, engine: mac.engine, style: .document), wait: .seconds(5),
            until: { $0["note.editor"] == body })
        XCTAssertEqual(section["note.editor"], body, file: file, line: line)
    }

    private func expectOutboxEmpty(file: StaticString = #filePath, line: UInt = #line) async throws {
        for device in [mac!, phone!] {
            let left = try await device.engine.outbox()
            XCTAssertEqual(left.map(\.entity), [], "the server accepted every op", file: file, line: line)
        }
    }

    /// The `resolves` ids of the item's one resolution revision on this Mac.
    private func resolution(_ item: EntityID) async throws -> Set<String> {
        let revisions = try await mac.engine.rows(.noteRevisions).filter { $0["item_id"]?.stringValue == item.string }
        let lists = revisions.compactMap { row -> [JSONValue]? in
            guard case let .array(ids) = row["resolves"] ?? .null, !ids.isEmpty else { return nil }
            return ids
        }
        XCTAssertEqual(lists.count, 1, "one resolution revision")
        return Set(lists.first?.compactMap(\.stringValue) ?? [])
    }

    /// The text views of `view` hosted in a window, by accessibility identifier, after `wait`
    /// or as soon as `until` holds. The SwiftUI parts expose no accessibility tree without an
    /// assistive client, so only the AppKit text views are read.
    private func render(
        _ view: some View, wait: Duration = .seconds(1), until: (([String: String]) -> Bool)? = nil
    ) async throws -> [String: String] {
        let window = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: 900, height: 600), styleMask: [.titled], backing: .buffered,
            defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        window.contentView = NSHostingView(rootView: view.frame(width: 900, height: 600))
        window.orderFrontRegardless()
        func textViews() -> [String: String] {
            var found: [String: String] = [:]
            func visit(_ view: NSView) {
                if let text = view as? NSTextView, !text.accessibilityIdentifier().isEmpty {
                    found[text.accessibilityIdentifier()] = text.string
                }
                view.subviews.forEach(visit)
            }
            window.contentView.map(visit)
            return found
        }
        let deadline = ContinuousClock.now + wait
        while ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(50))
            if let until, until(textViews()) { break }
        }
        return textViews()
    }
}
