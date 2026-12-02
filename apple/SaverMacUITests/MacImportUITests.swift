import AppKit
import Foundation
import SaverCore
import XCTest

/// WP-2.8 acceptance (CAP-11): Command-V puts a copied file into the library, in an empty library
/// and next to other items. Needs the local stack and Automation Mode (`apple/SaverMac/README.md`).
/// `ImportTests` covers every input kind without XCUITest; this test covers the keystroke. The
/// test process writes the copied file to the general pasteboard, as Finder does for Copy.
final class MacImportUITests: XCTestCase {
    private var root: URL!

    override func setUp() {
        continueAfterFailure = false
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverMacImportUI-\(UUID().uuidString)")
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    @MainActor
    func testCommandVImportsACopiedFileIntoAnEmptyAndAFilledLibrary() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let first = root.appendingPathComponent("Plan.pdf")
        let second = root.appendingPathComponent("Lease.pdf")
        try Data("%PDF-1.4 plan".utf8).write(to: first)
        try Data("%PDF-1.4 lease".utf8).write(to: second)

        let app = XCUIApplication.saver()
        app.launchEnvironment = [
            "SAVER_SUPABASE_URL": stack.url.absoluteString, "SAVER_SUPABASE_ANON_KEY": stack.anonKey,
            "SAVER_STORE_ROOT": root.appendingPathComponent("store").path, "SAVER_SESSION_STORAGE": "memory",
            "SAVER_DEVICE_NAME": "UI Test Mac", "SAVER_SKIP_ONBOARDING": "1",
        ]
        app.launch()
        signIn(app, user)
        XCTAssertTrue(element(app, "toolbar.import").waitForExistence(timeout: 60), "the library window is open")
        XCTAssertEqual(cards(app).count, 0, "the library is empty")

        // Empty library: click the empty area so it has focus, then paste.
        copy(first)
        app.windows.firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.5)).click()
        app.typeKey("v", modifierFlags: .command)
        // A text's string is its value on macOS; the summary changes once the save finishes.
        let saved = app.staticTexts.matching(
            NSPredicate(format: "identifier == 'import.status' AND value == %@", "Saved 1 item to your library."))
        XCTAssertTrue(saved.firstMatch.waitForExistence(timeout: 15))
        XCTAssertTrue(waitForCount(app, 1))

        // With items: the grid has focus after a click on a card.
        element(app, "import.dismiss").click()
        XCTAssertTrue(element(app, "import.status").waitForNonExistence(timeout: 5))
        cards(app).firstMatch.clickCard()
        copy(second)
        app.typeKey("v", modifierFlags: .command)
        XCTAssertTrue(element(app, "import.status").waitForExistence(timeout: 15))
        XCTAssertTrue(waitForCount(app, 2))

        // A folder is reported and nothing is saved for it.
        element(app, "import.dismiss").click()
        let folder = root.appendingPathComponent("Photos", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        copy(folder)
        cards(app).firstMatch.clickCard()
        app.typeKey("v", modifierFlags: .command)
        XCTAssertTrue(element(app, "import.status").waitForExistence(timeout: 15))
        XCTAssertEqual(element(app, "import.status").value as? String, "Nothing was saved. These could not be imported:")
        XCTAssertEqual(cards(app).count, 2)
        app.terminate()
    }

    @MainActor
    private func copy(_ url: URL) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.writeObjects([url as NSURL])
    }

    @MainActor
    private func cards(_ app: XCUIApplication) -> XCUIElementQuery {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'card-' AND NOT identifier BEGINSWITH 'card-status' AND NOT identifier BEGINSWITH 'card-image' AND NOT identifier BEGINSWITH 'card-arriving' AND NOT identifier BEGINSWITH 'card-hover'"))
    }

    @MainActor
    private func waitForCount(_ app: XCUIApplication, _ count: Int) -> Bool {
        let done = expectation(for: NSPredicate { _, _ in self.cards(app).count == count }, evaluatedWith: nil)
        return XCTWaiter().wait(for: [done], timeout: 20) == .completed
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
