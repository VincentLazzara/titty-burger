import Foundation
import SaverCore
import XCTest

/// WP-2.1 acceptance: sidebar filters, the grid and list toggle, and keyboard navigation (arrows,
/// Space for Quick Look, Return to open). Needs the local stack and Automation Mode
/// (`apple/SaverMac/README.md`). `MacLibraryFlowTests` runs the same steps without XCUITest.
final class MacLibraryUITests: XCTestCase {
    private var root: URL!

    override func setUp() {
        continueAfterFailure = false
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverMacLibraryUI-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    @MainActor
    func testSidebarFiltersListToggleAndKeyboard() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Studio Firefox")
        let image = try await peer.saveImage(title: "Lamp", source: "https://example.com/lamp", note: "For the hall")
        let note = EntityID()
        let bookmark = EntityID()
        try await peer.engine.write(.items, id: note, fields: ["type": .string("note"), "title": .string("Groceries")])
        try await peer.engine.write(
            .items, id: bookmark,
            fields: [
                "type": .string("bookmark"), "title": .string("Walnut tables"),
                "source_url": .string("https://example.com/tables"),
            ])
        try await peer.uploadBlobs()

        let app = XCUIApplication.saver()
        app.launchEnvironment = [
            "SAVER_SUPABASE_URL": stack.url.absoluteString, "SAVER_SUPABASE_ANON_KEY": stack.anonKey,
            "SAVER_STORE_ROOT": root.path, "SAVER_SESSION_STORAGE": "memory", "SAVER_DEVICE_NAME": "UI Test Mac",
            "SAVER_SKIP_ONBOARDING": "1",
        ]
        app.launch()
        signIn(app, user)
        // WP-9.3: a new window hides the inspector; Command-Option-I shows it.
        XCTAssertTrue(element(app, "toolbar.inspector").waitForExistence(timeout: 30))
        element(app, "toolbar.inspector").click()
        XCTAssertTrue(element(app, "card-image-\(image.itemID)").waitForExistence(timeout: 60))
        XCTAssertTrue(element(app, "card-\(note)").exists)
        XCTAssertTrue(element(app, "card-\(bookmark)").exists)

        // Sidebar filters.
        element(app, "sidebar.quickNotes").click()
        XCTAssertTrue(element(app, "card-\(note)").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "card-\(image.itemID)").waitForNonExistence(timeout: 5))
        XCTAssertFalse(element(app, "card-\(bookmark)").exists)
        element(app, "sidebar.images").click()
        XCTAssertTrue(element(app, "card-\(image.itemID)").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "card-\(note)").waitForNonExistence(timeout: 5))
        element(app, "sidebar.inbox").click()
        XCTAssertTrue(element(app, "card-\(bookmark)").waitForExistence(timeout: 5))
        element(app, "sidebar.all").click()
        XCTAssertTrue(element(app, "card-\(note)").waitForExistence(timeout: 5))

        // Grid and list, with the selection kept.
        element(app, "card-\(image.itemID)").clickCard()
        XCTAssertTrue(element(app, "detail.title").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "library.grid").exists)
        let layout = element(app, "toolbar.layout")
        layout.radioButtons.element(boundBy: 1).click()
        XCTAssertTrue(element(app, "library.list").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "card-\(image.itemID)").isSelected)
        layout.radioButtons.element(boundBy: 0).click()
        XCTAssertTrue(element(app, "library.grid").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "card-\(image.itemID)").isSelected)

        // Keyboard: arrows move the selection; Return opens; Escape goes back; Space previews.
        element(app, "card-\(image.itemID)").clickCard()
        let cards = [image.itemID, note, bookmark]
        app.typeKey(.rightArrow, modifierFlags: [])
        app.typeKey(.downArrow, modifierFlags: [])
        app.typeKey(.leftArrow, modifierFlags: [])
        app.typeKey(.upArrow, modifierFlags: [])
        let selected = cards.filter { element(app, "card-\($0)").isSelected }
        XCTAssertEqual(selected.count, 1, "one card stays selected while the arrows move")
        element(app, "card-\(image.itemID)").clickCard()
        app.typeKey(.return, modifierFlags: [])
        XCTAssertTrue(element(app, "toolbar.back").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "detail.image").waitForExistence(timeout: 60), "the original downloads when opened")
        element(app, "toolbar.back").click()
        XCTAssertTrue(element(app, "library.grid").waitForExistence(timeout: 5))
        element(app, "card-\(image.itemID)").clickCard()
        let windows = app.windows.count
        app.typeKey(.space, modifierFlags: [])
        XCTAssertTrue(
            expectation(for: NSPredicate { _, _ in app.windows.count > windows }, evaluatedWith: nil)
                .wait(timeout: 10), "Quick Look opens for an original on this Mac")
        app.typeKey(.space, modifierFlags: [])

        // Hover shows type, date and source on the card.
        element(app, "card-\(bookmark)").hover()
        XCTAssertTrue(element(app, "card-hover-\(bookmark)").waitForExistence(timeout: 5))

        await peer.close()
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

extension XCTestExpectation {
    fileprivate func wait(timeout: TimeInterval) -> Bool {
        XCTWaiter().wait(for: [self], timeout: timeout) == .completed
    }
}
