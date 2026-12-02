import Foundation
import SaverCore
import XCTest

/// WP-9.3 acceptance (LIB-05, LIB-07 and LIB-12, Rev 07): the search bar turns words into chips,
/// a saved search shows in the sidebar, P pins an item into the strip, Return opens the item over
/// the grid and the arrows page through it, and the quick-note cell saves a note. Needs the local
/// stack and Automation Mode (`apple/SaverMac/README.md`).
final class LibraryRefreshUITests: XCTestCase {
    private var root: URL!

    override func setUp() {
        continueAfterFailure = false
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverLibraryRefreshUI-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    @MainActor
    func testSearchBarPinsOverlayAndQuickNote() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Studio Firefox")
        let image = try await peer.saveImage(title: "Lamp", source: "https://example.com/lamp", note: "For the hall")
        let bookmark = EntityID()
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
        XCTAssertTrue(element(app, "card-\(image.itemID)").waitForExistence(timeout: 60))
        XCTAssertTrue(element(app, "card-\(bookmark)").exists)
        XCTAssertTrue(element(app, "search.searchBar").exists)
        XCTAssertTrue(element(app, "composer").exists, "the quick-note cell leads All")
        XCTAssertFalse(element(app, "inspector.single").exists, "the inspector starts hidden")

        // Chips: Return makes one; a type chip narrows the grid; Backspace removes it.
        app.typeKey("f", modifierFlags: .command)
        let field = element(app, "search.field")
        field.typeText("images\r")
        XCTAssertTrue(element(app, "search.chip.images").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "card-\(bookmark)").waitForNonExistence(timeout: 10))
        XCTAssertTrue(element(app, "card-\(image.itemID)").exists)
        XCTAssertFalse(element(app, "composer").exists, "no quick-note cell while searching")

        // Save the search; it shows in the sidebar and applies again from there.
        element(app, "search.save").click()
        // An alert's text field loses its identifier on macOS; the sheet has one field.
        let name = app.sheets.textFields.firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        name.typeText("Pictures\r")
        let saved = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH 'sidebar.savedSearch.'")
        ).firstMatch
        XCTAssertTrue(saved.waitForExistence(timeout: 5))
        field.click()
        field.typeKey(.delete, modifierFlags: [])
        XCTAssertTrue(element(app, "search.chip.images").waitForNonExistence(timeout: 5))
        XCTAssertTrue(element(app, "card-\(bookmark)").waitForExistence(timeout: 10))
        saved.click()
        XCTAssertTrue(element(app, "search.chip.images").waitForExistence(timeout: 5))
        element(app, "search.clearBar").click()
        XCTAssertTrue(element(app, "card-\(bookmark)").waitForExistence(timeout: 10))

        // P pins the selected item into the strip above the grid.
        element(app, "card-\(bookmark)").clickCard()
        app.typeKey("p", modifierFlags: [])
        XCTAssertTrue(element(app, "pins.tile.\(bookmark)").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "pins.strip").exists)

        // Return opens the item over the grid; Right pages; Escape closes.
        element(app, "card-\(image.itemID)").clickCard()
        app.typeKey(.return, modifierFlags: [])
        XCTAssertTrue(element(app, "overlay").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "detail.image").waitForExistence(timeout: 60), "the original downloads when opened")
        XCTAssertTrue(element(app, "library.grid").exists, "the grid stays under the overlay")
        app.typeKey(.rightArrow, modifierFlags: [])
        XCTAssertTrue(element(app, "overlay.previous").isEnabled)
        app.typeKey(.escape, modifierFlags: [])
        XCTAssertTrue(element(app, "overlay").waitForNonExistence(timeout: 5))

        // N focuses the quick-note cell; Command-Return saves one note.
        element(app, "card-\(image.itemID)").clickCard()
        app.typeKey("n", modifierFlags: [])
        let editor = element(app, "composer.editor")
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        editor.typeText("Call the framer")
        XCTAssertTrue(element(app, "composer.draft").waitForExistence(timeout: 5), "the draft is kept on this Mac")
        editor.typeKey(.return, modifierFlags: .command)
        // A card's text is a child element, not its label.
        let note = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'card-'"))
            .containing(NSPredicate(format: "value CONTAINS 'Call the framer'")).firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "composer.draft").exists)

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
