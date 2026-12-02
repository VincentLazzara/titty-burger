import Foundation
import SaverCore
import XCTest

/// WP-9.8 (TEST-33): the REFRESH checklist of `docs/dev-plan/19-phase-9.md` run against the real
/// app. A `PeerDevice` signed in to the same account stands in for the second Mac. Needs the
/// local stack and Automation Mode (`apple/SaverMac/README.md`).
final class RefreshAcceptanceUITests: XCTestCase {
    private var root: URL!
    private var otherRoot: URL!

    override func setUp() {
        continueAfterFailure = false
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverRefreshAcceptance-\(UUID().uuidString)")
        otherRoot = root.appendingPathExtension("other")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
        try? FileManager.default.removeItem(at: otherRoot)
    }

    /// REFRESH-01, REFRESH-02 and REFRESH-05: chips narrow by type and date; the saved search and
    /// the unfinished quick note are there after quit and relaunch; Command-Return saves one note.
    @MainActor
    func testChipsSavedSearchAndDraftSurviveRelaunch() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Mac B")
        let image = try await peer.saveImage(title: "Lamp", source: "https://example.com/lamp", note: "For the hall")
        let bookmark = try await bookmark(peer, "Walnut tables")
        try await peer.uploadBlobs()

        let app = launch(stack)
        signIn(app, user)
        XCTAssertTrue(element(app, "card-\(image.itemID)").waitForExistence(timeout: 60))
        XCTAssertTrue(element(app, "card-\(bookmark)").exists)

        // REFRESH-01: `images` leaves the image; `today` keeps it; `last week` leaves nothing.
        app.typeKey("f", modifierFlags: .command)
        let field = element(app, "search.field")
        field.typeText("images\r")
        XCTAssertTrue(element(app, "search.chip.images").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "card-\(bookmark)").waitForNonExistence(timeout: 10))
        field.typeText("today\r")
        XCTAssertTrue(element(app, "search.chip.today").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "card-\(image.itemID)").exists, "saved today")
        field.typeKey(.delete, modifierFlags: [])
        XCTAssertTrue(element(app, "search.chip.today").waitForNonExistence(timeout: 5))
        field.typeText("last week\r")
        XCTAssertTrue(element(app, "search.chip.last week").waitForExistence(timeout: 5))
        XCTAssertTrue(element(app, "card-\(image.itemID)").waitForNonExistence(timeout: 10), "not saved last week")

        // REFRESH-02 (first half): save the search.
        element(app, "search.save").click()
        // An alert's text field loses its identifier on macOS; the sheet has one field.
        let name = app.sheets.textFields.firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        name.typeText("Last week's images\r")
        XCTAssertTrue(savedSearch(app).waitForExistence(timeout: 5))
        element(app, "search.clearBar").click()
        XCTAssertTrue(element(app, "card-\(bookmark)").waitForExistence(timeout: 10))

        // REFRESH-05 (first half): N, type, quit before saving.
        element(app, "card-\(image.itemID)").clickCard()
        app.typeKey("n", modifierFlags: [])
        var editor = element(app, "composer.editor")
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        editor.typeText("Call the framer")
        XCTAssertTrue(element(app, "composer.draft").waitForExistence(timeout: 5), "the draft is kept on this Mac")
        app.terminate()

        // Relaunch on the same store.
        let again = launch(stack)
        // The library opens from this Mac's store; the session was in memory, so it asks to sign in again.
        let banner = element(again, "banner.signIn")
        XCTAssertTrue(banner.waitForExistence(timeout: 30))
        banner.click()
        signIn(again, user)
        XCTAssertTrue(element(again, "card-\(image.itemID)").waitForExistence(timeout: 60))
        let saved = savedSearch(again)
        XCTAssertTrue(saved.waitForExistence(timeout: 10), "the saved search is still in the sidebar")
        saved.click()
        XCTAssertTrue(element(again, "search.chip.images").waitForExistence(timeout: 5))
        XCTAssertTrue(element(again, "search.chip.last week").exists)
        element(again, "search.clearBar").click()

        editor = element(again, "composer.editor")
        XCTAssertTrue(editor.waitForExistence(timeout: 10))
        XCTAssertTrue(element(again, "composer.draft").waitForExistence(timeout: 10), "the draft came back")
        XCTAssertEqual(editor.value as? String, "Call the framer")
        editor.click()
        editor.typeKey(.return, modifierFlags: .command)
        XCTAssertTrue(notes(again).firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(notes(again).count, 1, "one note")
        XCTAssertFalse(element(again, "composer.draft").exists)

        again.terminate()

        // REFRESH-02 (second half): another Mac on the same account has the note but not the search.
        let other = launch(stack, root: otherRoot, device: "Mac C")
        signIn(other, user)
        XCTAssertTrue(notes(other).firstMatch.waitForExistence(timeout: 60), "the note syncs")
        XCTAssertTrue(element(other, "card-\(bookmark)").exists)
        XCTAssertFalse(savedSearch(other).exists, "saved searches stay on the Mac that saved them")

        await peer.close()
        other.terminate()
    }

    /// REFRESH-03: three items pinned on this Mac and reordered on the other device show in the
    /// same order on both; REFRESH-04: Right three times pages to each next item, and the grid
    /// keeps the selection on the item shown last.
    @MainActor
    func testPinOrderFromAnotherDeviceAndOverlayPaging() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Mac B")
        var ids: [EntityID] = []
        for title in ["Oak chair", "Linen shade", "Brass hook", "Clay vase", "Wool rug"] {
            ids.append(try await bookmark(peer, title))
        }
        try await peer.pushRows()

        let app = launch(stack)
        signIn(app, user)
        for id in ids { XCTAssertTrue(element(app, "card-\(id)").waitForExistence(timeout: 60)) }

        // Mac A: P on three items, one at a time.
        let pinned = Array(ids.prefix(3))
        for id in pinned {
            element(app, "card-\(id)").clickCard()
            app.typeKey("p", modifierFlags: [])
            XCTAssertTrue(element(app, "pins.tile.\(id)").waitForExistence(timeout: 10))
        }
        XCTAssertEqual(tileOrder(app, pinned), pinned)

        // Mac B: pull, move the first pin last, push.
        try await waitFor("the pins reach Mac B") {
            try await peer.pushRows()
            return try await peer.engine.pinnedItemIDs() == pinned
        }
        try await peer.engine.movePin(pinned[0], toIndex: 2)
        try await peer.pushRows()
        let moved = [pinned[1], pinned[2], pinned[0]]
        let peerOrder = try await peer.engine.pinnedItemIDs()
        XCTAssertEqual(peerOrder, moved)
        try await waitFor("Mac A shows the order of Mac B") { self.tileOrder(app, pinned) == moved }

        // REFRESH-04: open the first card of the grid, Right three times, Escape.
        let order = gridOrder(app, ids)
        let titles = ["Oak chair", "Linen shade", "Brass hook", "Clay vase", "Wool rug"]
        let title = Dictionary(uniqueKeysWithValues: zip(ids, titles))
        element(app, "card-\(order[0])").clickCard()
        app.typeKey(.return, modifierFlags: [])
        let overlay = element(app, "overlay")
        XCTAssertTrue(overlay.waitForExistence(timeout: 5))
        XCTAssertTrue(overlay.staticTexts[title[order[0]]!].waitForExistence(timeout: 5))
        for step in 1...3 {
            app.typeKey(.rightArrow, modifierFlags: [])
            XCTAssertTrue(overlay.staticTexts[title[order[step]]!].waitForExistence(timeout: 5), "step \(step)")
        }
        app.typeKey(.escape, modifierFlags: [])
        XCTAssertTrue(overlay.waitForNonExistence(timeout: 5))
        XCTAssertTrue(element(app, "card-\(order[3])").isSelected, "the grid keeps the item shown last selected")
        XCTAssertFalse(element(app, "card-\(order[0])").isSelected)

        await peer.close()
        app.terminate()
    }

    // MARK: - Helpers

    @MainActor
    private func launch(_ stack: TestStack, root: URL? = nil, device: String = "Mac A") -> XCUIApplication {
        let app = XCUIApplication.saver()
        app.launchEnvironment = [
            "SAVER_SUPABASE_URL": stack.url.absoluteString, "SAVER_SUPABASE_ANON_KEY": stack.anonKey,
            "SAVER_STORE_ROOT": (root ?? self.root).path, "SAVER_SESSION_STORAGE": "memory", "SAVER_DEVICE_NAME": device,
            "SAVER_SKIP_ONBOARDING": "1",
        ]
        app.launch()
        return app
    }

    @MainActor
    private func bookmark(_ peer: PeerDevice, _ title: String) async throws -> EntityID {
        let id = EntityID()
        try await peer.engine.write(
            .items, id: id,
            fields: [
                "type": .string("bookmark"), "title": .string(title),
                "source_url": .string("https://example.com/\(id)"),
            ])
        return id
    }

    /// The pinned tiles of `ids`, left to right.
    @MainActor
    private func tileOrder(_ app: XCUIApplication, _ ids: [EntityID]) -> [EntityID] {
        ids.map { ($0, element(app, "pins.tile.\($0)").frame.minX) }.sorted { $0.1 < $1.1 }.map(\.0)
    }

    /// The cards of `ids` in reading order.
    @MainActor
    private func gridOrder(_ app: XCUIApplication, _ ids: [EntityID]) -> [EntityID] {
        let frames: [(id: EntityID, frame: CGRect)] = ids.map { ($0, element(app, "card-\($0)").frame) }
        return frames.sorted { lhs, rhs in
            let a = lhs.frame
            let b = rhs.frame
            if abs(a.minY - b.minY) > 4 { return a.minY < b.minY }
            return a.minX < b.minX
        }.map(\.id)
    }

    @MainActor
    private func notes(_ app: XCUIApplication) -> XCUIElementQuery {
        // A card's text is a child element, not its label.
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'card-'"))
            .containing(NSPredicate(format: "value CONTAINS 'Call the framer'"))
    }

    @MainActor
    private func savedSearch(_ app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'sidebar.savedSearch.'"))
            .firstMatch
    }

    @MainActor
    private func waitFor(_ what: String, _ condition: @MainActor () async throws -> Bool) async throws {
        let deadline = Date().addingTimeInterval(30)
        while Date() < deadline {
            if try await condition() { return }
            try await Task.sleep(for: .milliseconds(250))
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
}
