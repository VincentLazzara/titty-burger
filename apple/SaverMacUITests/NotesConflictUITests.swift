import Foundation
import SaverCore
import XCTest

/// WP-2.5 acceptance (TEST-18): a note edited on this Mac and on another device before either
/// syncs shows both versions; Keep A, Keep B and Combine each clear the conflict here and on the
/// other device. Needs the local stack and Automation Mode (`apple/SaverMac/README.md`).
/// `NotesConflictFlowTests` runs the same checks without XCUITest.
final class NotesConflictUITests: XCTestCase {
    private enum Resolution { case keepA, keepB, combine }

    private var root: URL!

    override func setUp() {
        continueAfterFailure = false
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverNotesUI-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    @MainActor
    func testForkShowsBothVersionsAndEachResolutionClearsIt() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Studio iPhone")
        var notes: [(EntityID, Resolution)] = []
        for resolution in [Resolution.keepA, .keepB, .combine] {
            let id = EntityID()
            try await peer.engine.write(.items, id: id, fields: ["type": .string("note")])
            try await peer.engine.editNote(itemID: id, body: "Hall: lamp")
            notes.append((id, resolution))
        }
        try await peer.pushRows()

        let app = XCUIApplication.saver()
        app.launchEnvironment = [
            "SAVER_SUPABASE_URL": stack.url.absoluteString, "SAVER_SUPABASE_ANON_KEY": stack.anonKey,
            "SAVER_STORE_ROOT": root.path, "SAVER_SESSION_STORAGE": "memory", "SAVER_DEVICE_NAME": "UI Test Mac",
            "SAVER_SKIP_ONBOARDING": "1",
        ]
        app.launch()
        signIn(app, user)

        for (note, resolution) in notes {
            XCTAssertTrue(element(app, "card-\(note)").waitForExistence(timeout: 60))
            element(app, "card-\(note)").clickCard()
            app.typeKey(.return, modifierFlags: [])
            let editor = element(app, "note.editor")
            XCTAssertTrue(editor.waitForExistence(timeout: 10))
            XCTAssertEqual(text(editor), "Hall: lamp")

            // Both devices edit the same version before either syncs.
            editor.click()
            app.typeKey(.downArrow, modifierFlags: .command)
            editor.typeText(", rug")
            try await Task.sleep(for: .seconds(2))
            try await peer.engine.editNote(itemID: note, body: "Hall: lamp, mirror")
            try await peer.pushRows()

            // The pull brings the other version: the banner shows both.
            XCTAssertTrue(element(app, "note.conflict").waitForExistence(timeout: 60))
            let bodies = Set([text(element(app, "note.version.0")), text(element(app, "note.version.1"))])
            XCTAssertEqual(bodies, ["Hall: lamp, rug", "Hall: lamp, mirror"])
            XCTAssertFalse(editor.exists, "no editor while the versions wait for a choice")

            let expected: String
            switch resolution {
            case .keepA:
                expected = text(element(app, "note.version.0"))
                element(app, "note.keep.0").click()
            case .keepB:
                expected = text(element(app, "note.version.1"))
                element(app, "note.keep.1").click()
            case .combine:
                expected = "Hall: lamp, rug, mirror"
                element(app, "note.combine").click()
                let combined = element(app, "note.combine.editor")
                XCTAssertTrue(combined.waitForExistence(timeout: 10))
                XCTAssertTrue(element(app, "note.combine.version.0").exists)
                XCTAssertTrue(element(app, "note.combine.version.1").exists)
                combined.click()
                app.typeKey("a", modifierFlags: .command)
                combined.typeText(expected)
                element(app, "note.combine.save").click()
            }

            // Cleared here: the editor is back with the chosen text.
            XCTAssertTrue(editor.waitForExistence(timeout: 30))
            XCTAssertFalse(element(app, "note.conflict").exists)
            XCTAssertEqual(text(editor), expected)

            // Cleared on the other device after it syncs.
            try await eventually("the resolution on the other device") {
                try await peer.pushRows()
                let leaves = try await peer.engine.noteVersions(itemID: note)
                let row = try await peer.engine.row(.items, id: note)
                return leaves.map(\.body) == [expected] && row?["conflict"] == .bool(false)
            }
            element(app, "toolbar.back").click()
        }

        await peer.close()
        app.terminate()
    }

    @MainActor
    private func eventually(_ what: String, timeout: TimeInterval = 60, _ condition: () async throws -> Bool) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if try await condition() { return }
            try await Task.sleep(for: .seconds(1))
        }
        XCTFail("timed out waiting for \(what)")
    }

    @MainActor
    private func signIn(_ app: XCUIApplication, _ user: TestStack.User) {
        let email = element(app, "signin.email")
        XCTAssertTrue(email.waitForExistence(timeout: 30))
        email.click()
        email.typeKey("a", modifierFlags: .command)  // the sheet may already hold the email
        email.typeText(user.email)
        let password = element(app, "signin.password")
        password.click()
        password.typeText(user.password)
        element(app, "signin.submit").click()
    }

    @MainActor
    private func element(_ app: XCUIApplication, _ identifier: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: identifier).firstMatch
    }

    @MainActor
    private func text(_ element: XCUIElement) -> String {
        (element.value as? String).flatMap { $0.isEmpty ? nil : $0 } ?? element.label
    }
}
