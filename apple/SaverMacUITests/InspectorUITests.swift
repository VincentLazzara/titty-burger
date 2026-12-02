import Foundation
import SaverCore
import XCTest

/// WP-2.2 acceptance: the inspector shows the fields of each type, and a batch edit applies to
/// every selected item. Needs the local stack and Automation Mode (`apple/SaverMac/README.md`).
/// `InspectorFlowTests` runs the same checks without XCUITest; `DragOutTests` covers drag-out.
final class InspectorUITests: XCTestCase {
    private var root: URL!

    override func setUp() {
        continueAfterFailure = false
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverInspectorUI-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    @MainActor
    func testFieldsPerTypeAndBatchEdit() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Studio Firefox")
        let image = try await peer.saveImage(title: "Lamp", source: "https://example.com/lamp", note: "For the hall")
        let note = EntityID()
        let bookmark = EntityID()
        try await peer.engine.write(.items, id: note, fields: ["type": .string("note"), "title": .string("Groceries")])
        try await peer.engine.editNote(itemID: note, body: "Milk")
        try await peer.engine.write(
            .items, id: bookmark,
            fields: [
                "type": .string("bookmark"), "title": .string("Walnut tables"),
                "source_url": .string("https://example.com/tables"),
            ])
        try await peer.pushRows()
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

        // An image: the original, its label, dimensions, format, dates, source, note, status.
        element(app, "card-\(image.itemID)").clickCard()
        XCTAssertTrue(element(app, "inspector.single").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "detail.image").waitForExistence(timeout: 60), "the original downloads")
        XCTAssertEqual(text(element(app, "detail.title")), "Lamp")
        XCTAssertEqual(text(element(app, "inspector.acquisition")), "Saved image")
        XCTAssertEqual(text(element(app, "inspector.dimensions")), "640 × 400 pixels")
        for identifier in [
            "inspector.format", "inspector.size", "inspector.saved", "inspector.modified", "inspector.capturedBy",
            "detail.sync", "detail.source", "inspector.tags", "inspector.collections", "inspector.favorite",
            "inspector.archived", "inspector.copyOriginal",
        ] {
            XCTAssertTrue(element(app, identifier).exists, identifier)
        }
        XCTAssertEqual(text(element(app, "detail.note")), "For the hall")

        // A quick note: its text, no image rows.
        element(app, "card-\(note)").clickCard()
        XCTAssertTrue(element(app, "inspector.text").waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "inspector.dimensions").exists)
        XCTAssertFalse(element(app, "inspector.acquisition").exists)
        XCTAssertFalse(element(app, "inspector.copyOriginal").exists)

        // A bookmark: its link.
        element(app, "card-\(bookmark)").clickCard()
        XCTAssertTrue(element(app, "inspector.link").waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "inspector.dimensions").exists)

        // Batch edit: select all three, add a tag, add to favorites, archive.
        element(app, "card-\(image.itemID)").clickCard()
        app.typeKey("a", modifierFlags: .command)
        XCTAssertTrue(element(app, "inspector.multiple").waitForExistence(timeout: 10))
        let field = element(app, "inspector.tags.add")
        field.click()
        field.typeText("Walnut\r")
        XCTAssertTrue(element(app, "inspector.tag.walnut").waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "inspector.tag.walnut.addAll").exists, "on every selected item")
        element(app, "inspector.favorite").click()
        element(app, "inspector.archived").click()

        for id in [image.itemID, note, bookmark] {
            element(app, "card-\(id)").clickCard()
            XCTAssertTrue(element(app, "inspector.single").waitForExistence(timeout: 10))
            XCTAssertTrue(element(app, "inspector.tag.walnut").waitForExistence(timeout: 10), "\(id)")
            XCTAssertEqual(element(app, "inspector.favorite").value as? Int, 1, "\(id)")
            XCTAssertEqual(element(app, "inspector.archived").value as? Int, 1, "\(id)")
        }

        // The other device gets the edit for every item.
        let deadline = Date().addingTimeInterval(60)
        var synced = false
        while Date() < deadline, !synced {
            try await peer.pushRows()
            let rows = try await peer.engine.rows(.itemTags).filter { ($0["deleted_at"] ?? .null) == .null }
            synced = Set(rows.compactMap { $0["item_id"]?.stringValue }) == Set([image.itemID, note, bookmark].map(\.string))
            if !synced { try await Task.sleep(for: .seconds(2)) }
        }
        XCTAssertTrue(synced, "the tag reached the other device on every item")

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

    @MainActor
    private func text(_ element: XCUIElement) -> String {
        (element.value as? String).flatMap { $0.isEmpty ? nil : $0 } ?? element.label
    }
}
