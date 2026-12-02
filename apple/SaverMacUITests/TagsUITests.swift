import Foundation
import SaverCore
import XCTest

/// WP-2.6 acceptance (TEST-04 on the Mac): a rule tag shows "Added by rule: <rule>"; removing it
/// sticks on the other device; renaming a tag keeps every item tagged. Needs the local stack and
/// Automation Mode (`apple/SaverMac/README.md`). `TagsFlowTests` runs the same steps without
/// XCUITest.
final class TagsUITests: XCTestCase {
    private var root: URL!

    override func setUp() {
        continueAfterFailure = false
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverTagsUI-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    @MainActor
    func testRuleBadgeRemovalSticksAndRenameKeepsEveryItemTagged() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Studio Firefox")
        try await peer.engine.createTagRule(kind: .domain, value: "example.com", tag: "Example")
        let lamp = EntityID()
        try await peer.engine.write(
            .items, id: lamp,
            fields: [
                "type": .string("link"), "title": .string("Lamp"), "source_url": .string("https://shop.example.com/lamp"),
                "source_domain": .string("shop.example.com"),
            ])
        let chair = EntityID()
        let table = EntityID()
        try await peer.engine.write(.items, id: chair, fields: ["type": .string("note"), "title": .string("Chair")])
        try await peer.engine.write(.items, id: table, fields: ["type": .string("note"), "title": .string("Table")])
        try await peer.engine.addTag("Walnut", to: [chair, table])
        try await peer.pushRows()

        let app = XCUIApplication.saver()
        app.launchEnvironment = [
            "SAVER_SUPABASE_URL": stack.url.absoluteString, "SAVER_SUPABASE_ANON_KEY": stack.anonKey,
            "SAVER_STORE_ROOT": root.path, "SAVER_SESSION_STORAGE": "memory", "SAVER_DEVICE_NAME": "UI Test Mac",
            "SAVER_SKIP_ONBOARDING": "1",
        ]
        app.launch()
        signIn(app, user)
        let card = element(app, "card-\(lamp)")
        XCTAssertTrue(card.waitForExistence(timeout: 60))

        // The rule tag and its badge.
        card.clickCard()
        card.rightClickCard()
        app.menuItems["Edit Tags…"].click()
        let badge = element(app, "tag-badge-example")
        XCTAssertTrue(badge.waitForExistence(timeout: 10))
        XCTAssertEqual(text(badge), "Added by rule: Website is example.com")

        // Removal sticks: gone here, and the other device has no live rule tag after it syncs.
        element(app, "tag-remove-example").click()
        XCTAssertTrue(element(app, "tag-chip-example").waitForNonExistence(timeout: 10))
        element(app, "tags.done").click()
        try await eventually("the removal on the other device") {
            try await peer.pushRows()
            return try await peer.engine.tagState(itemIDs: [lamp]).labels[lamp]?.isEmpty ?? true
        }
        card.rightClickCard()
        app.menuItems["Edit Tags…"].click()
        XCTAssertTrue(element(app, "tags.field").waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "tag-chip-example").exists, "the rule does not add it again")
        element(app, "tags.done").click()

        // Rename keeps every item tagged, here and on the other device.
        let walnut = element(app, "sidebar.tag.walnut")
        XCTAssertTrue(walnut.waitForExistence(timeout: 10))
        walnut.rightClick()
        app.menuItems["Rename Tag…"].click()
        let name = element(app, "tags.rename.name")
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        name.click()
        name.typeKey("a", modifierFlags: .command)
        name.typeText("Oak")
        element(app, "tags.rename.confirm").click()
        let oak = element(app, "sidebar.tag.oak")
        XCTAssertTrue(oak.waitForExistence(timeout: 10))
        XCTAssertTrue(walnut.waitForNonExistence(timeout: 10))
        oak.click()
        XCTAssertTrue(element(app, "card-\(chair)").waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "card-\(table)").exists)
        try await eventually("Oak on the other device") {
            try await peer.pushRows()
            let state = try await peer.engine.tagState(itemIDs: [chair, table])
            return [chair, table].allSatisfy { state.labels[$0]?.map(\.display) == ["Oak"] }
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
