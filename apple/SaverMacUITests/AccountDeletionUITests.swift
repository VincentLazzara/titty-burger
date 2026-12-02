import Foundation
import SaverCore
import XCTest

/// WP-2.11 acceptance (SYS-05): Settings > Account > Delete Account shows what is removed; a wrong
/// email keeps the button off; the right email signs out and removes this account's data from this
/// Mac. Needs the local stack and Automation Mode (`apple/SaverMac/README.md`).
final class AccountDeletionUITests: XCTestCase {
    private var root: URL!

    override func setUp() {
        continueAfterFailure = false
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverMacDeleteUI-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    @MainActor
    func testConsequencesShownWrongEmailBlocksAndDeletionSignsOut() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let app = XCUIApplication.saver()
        app.launchEnvironment = [
            "SAVER_SUPABASE_URL": stack.url.absoluteString, "SAVER_SUPABASE_ANON_KEY": stack.anonKey,
            "SAVER_STORE_ROOT": root.path, "SAVER_SESSION_STORAGE": "memory", "SAVER_SKIP_ONBOARDING": "1",
            "SAVER_DEVICE_NAME": "UI Test Mac",
        ]
        app.launch()
        signIn(app, user)
        // WP-9.7: an empty All shows the quick-note cell in place of "No items yet".
        XCTAssertTrue(element(app, "composer").waitForExistence(timeout: 30))
        let directory = root.appendingPathComponent("accounts/\(user.id.string)")
        XCTAssertTrue(FileManager.default.fileExists(atPath: directory.path))

        app.typeKey(",", modifierFlags: .command)
        // Settings opens on the tab it showed last, which another test may have left on Storage.
        let tab = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Account'")).firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 15))
        tab.click()
        let delete = element(app, "account.delete")
        XCTAssertTrue(delete.waitForExistence(timeout: 15))
        delete.click()

        // What is removed, and the 30 days of backups.
        XCTAssertTrue(element(app, "delete.consequences").waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Backups keep this data for up to 30 days. After that, it is deleted."].exists)

        // A wrong email blocks the button.
        let email = element(app, "delete.email")
        email.click()
        email.typeKey("a", modifierFlags: .command)  // the sheet may already hold the email
        email.typeText("someone.else@test.local")
        let confirm = element(app, "delete.confirm")
        XCTAssertFalse(confirm.isEnabled)

        // The right email unblocks it. Deleting signs out and removes this account's data.
        email.typeKey("a", modifierFlags: .command)
        email.typeText(user.email)
        XCTAssertTrue(confirm.isEnabled)
        confirm.click()
        XCTAssertTrue(element(app, "signin.google").waitForExistence(timeout: 30))
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
        let registry = try String(contentsOf: root.appendingPathComponent("accounts.json"), encoding: .utf8)
        XCTAssertFalse(registry.contains(user.id.string))

        app.terminate()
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
}
