import Foundation
import SaverCore
import XCTest

/// WP-2.3 acceptance (SYS-05, TEST-19): Delete moves an item to Trash; Trash shows the days left;
/// Restore brings it back; "Delete now" asks first and removes it; an item purged on another
/// device leaves Trash; a restore that reaches the server after a purge shows "Permanently
/// deleted on <date>". Needs the local stack and Automation Mode (`apple/SaverMac/README.md`).
/// `TrashFlowTests` runs the same steps without XCUITest.
final class TrashUITests: XCTestCase {
    private var root: URL!

    override func setUp() {
        continueAfterFailure = false
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverMacTrashUI-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    @MainActor
    func testDeleteRestoreDeleteNowAndPurgedMessage() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Studio Firefox")
        let lamp = EntityID()
        let chair = EntityID()
        let rug = EntityID()
        for (id, title) in [(lamp, "Lamp"), (chair, "Chair"), (rug, "Rug")] {
            try await peer.engine.write(.items, id: id, fields: ["type": .string("note"), "title": .string(title)])
        }
        try await peer.pushRows()

        let app = XCUIApplication.saver()
        app.launchEnvironment = [
            "SAVER_SUPABASE_URL": stack.url.absoluteString, "SAVER_SUPABASE_ANON_KEY": stack.anonKey,
            "SAVER_STORE_ROOT": root.path, "SAVER_SESSION_STORAGE": "memory", "SAVER_SESSION_CHECK_SECONDS": "0",
            "SAVER_DEVICE_NAME": "UI Test Mac", "SAVER_SKIP_ONBOARDING": "1",
        ]
        app.launch()
        signIn(app, user)
        XCTAssertTrue(element(app, "card-\(lamp)").waitForExistence(timeout: 60))

        // Delete moves the selected item to Trash.
        element(app, "card-\(lamp)").clickCard()
        app.typeKey(.delete, modifierFlags: [])
        XCTAssertTrue(element(app, "card-\(lamp)").waitForNonExistence(timeout: 10))
        element(app, "sidebar.trash").click()
        XCTAssertTrue(element(app, "trash-row-\(lamp)").waitForExistence(timeout: 10))
        XCTAssertEqual(text(element(app, "trash-days-\(lamp)")), "30 days left")
        XCTAssertTrue(element(app, "trash.explanation").exists)

        // Restore brings it back to the library.
        element(app, "trash-row-\(lamp)").click()
        element(app, "trash.restore").click()
        XCTAssertTrue(element(app, "trash-row-\(lamp)").waitForNonExistence(timeout: 10))
        element(app, "sidebar.all").click()
        XCTAssertTrue(element(app, "card-\(lamp)").waitForExistence(timeout: 10))

        // Delete now asks first; Cancel keeps the item, Delete Now removes it.
        element(app, "card-\(lamp)").clickCard()
        app.typeKey(.delete, modifierFlags: [])
        element(app, "sidebar.trash").click()
        element(app, "trash-row-\(lamp)").click()
        element(app, "trash.deleteNow").click()
        let cancel = app.sheets.buttons["Cancel"].firstMatch  // not the Touch Bar copy
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        cancel.click()
        XCTAssertTrue(element(app, "trash-row-\(lamp)").exists)
        element(app, "trash.deleteNow").click()
        let confirm = element(app, "trash.confirmDelete")
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        confirm.click()
        XCTAssertTrue(element(app, "trash-row-\(lamp)").waitForNonExistence(timeout: 10))

        // An item purged on another device leaves Trash here.
        element(app, "sidebar.all").click()
        element(app, "card-\(rug)").clickCard()
        app.typeKey(.delete, modifierFlags: [])
        element(app, "sidebar.trash").click()
        XCTAssertTrue(element(app, "trash-row-\(rug)").waitForExistence(timeout: 10))
        try await Self.waitForPeer(peer, deleted: rug)
        try await peer.engine.purge(itemID: rug)
        try await peer.pushRows()
        XCTAssertTrue(element(app, "trash-row-\(rug)").waitForNonExistence(timeout: 30))

        // A restore that comes too late. The session is revoked so this Mac stops syncing; another
        // device purges the chair; the restore here waits until the user signs in again.
        element(app, "sidebar.all").click()
        element(app, "card-\(chair)").clickCard()
        app.typeKey(.delete, modifierFlags: [])
        try await Self.waitForPeer(peer, deleted: chair)
        try await stack.revokeAllSessions(user)
        XCUIApplication(bundleIdentifier: "com.apple.finder").activate()
        app.activate()
        XCTAssertTrue(element(app, "banner.sessionExpired").waitForExistence(timeout: 30))
        let purger = try await PeerDevice.signIn(stack, user: user, name: "Studio iPhone")
        _ = try await purger.engine.sync()
        try await purger.engine.purge(itemID: chair)
        try await purger.pushRows()

        element(app, "sidebar.trash").click()
        element(app, "trash-row-\(chair)").click()
        element(app, "trash.restore").click()
        XCTAssertTrue(element(app, "trash-row-\(chair)").waitForNonExistence(timeout: 10))
        element(app, "banner.signIn").click()
        signIn(app, user)
        let message = element(app, "trash.purged-\(chair)")
        XCTAssertTrue(message.waitForExistence(timeout: 60))
        XCTAssertTrue(text(message).hasPrefix("Permanently deleted on "), text(message))
        XCTAssertTrue(text(message).hasSuffix("; it can't be restored."), text(message))
        element(app, "trash.dismissNotices").click()
        XCTAssertTrue(message.waitForNonExistence(timeout: 10))
        element(app, "sidebar.all").click()
        XCTAssertFalse(element(app, "card-\(chair)").exists, "the purged item does not come back")

        await purger.close()
        await peer.close()
        app.terminate()
    }

    /// Pulls on the peer until the app's delete of `id` has reached it.
    private static func waitForPeer(_ peer: PeerDevice, deleted id: EntityID) async throws {
        let deadline = Date().addingTimeInterval(30)
        while Date() < deadline {
            _ = try await peer.engine.sync()
            let deleted = try await peer.engine.store.pool.read { db in
                try String.fetchOne(db, sql: "SELECT deleted_at FROM items WHERE id = ?", arguments: [id])
            }
            if deleted != nil { return }
            try await Task.sleep(for: .milliseconds(500))
        }
        throw TestStackError("the delete of \(id) did not reach the peer")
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
