import Foundation
import SaverCore
import XCTest

/// WP-2.9 acceptance (SYS-04, TEST-17, TEST-24): the status strings in their states, the Needs
/// attention list with Retry, the expired-session banner with work waiting, and the Storage
/// screen. Needs the local stack and Automation Mode (`apple/SaverMac/README.md`).
/// `StatusFlowTests` and `StatusStackFlowTests` run the same steps through the models and the
/// engine, including "Saved on this device" and "Syncing", which need controlled timing.
final class StatusUITests: XCTestCase {
    private var root: URL!

    override func setUp() {
        continueAfterFailure = false
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverMacStatusUI-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    /// The Mac's store, written before the app starts: work that never synced, and a change that
    /// the server refused because a membership came before its collection.
    private static func seedMacStore(
        root: URL, _ stack: TestStack, _ user: TestStack.User
    ) async throws -> (waiting: EntityID, refused: EntityID) {
        let container = StoreContainer(rootURL: root)
        let auth = AccountAuth(
            configuration: stack.configuration, registry: AccountRegistry(container: container), role: .standalone,
            sessionStorage: InMemorySessionStorage())
        let remote = try await auth.signIn(email: user.email, password: user.password)
        let store = try LocalStore.open(container: container, userID: remote.userID)
        let engine = try SyncEngine(
            store: store, transport: RemoteSyncTransport(account: remote, transfers: .makeForeground()),
            platform: .mac, deviceName: "UI Test Mac")
        let refused = EntityID()
        let collection = EntityID()
        try await engine.write(.items, id: refused, fields: ["type": .string("note"), "title": .string("Shopping list")])
        try await engine.write(
            .itemCollections, id: EntityID(),
            fields: ["item_id": .string(refused.string), "collection_id": .string(collection.string)])
        try await engine.write(.collections, id: collection, fields: ["name": .string("Lists"), "sort_key": .string("a0")])
        let outcome = try await engine.sync()
        XCTAssertEqual(outcome, .completed)
        let paused = try await engine.attention()
        XCTAssertEqual(paused.map(\.kind), ["forbidden_reference"])
        let waiting = EntityID()
        try await engine.write(.items, id: waiting, fields: ["type": .string("note"), "title": .string("Written offline")])
        await engine.stop()
        try store.close()
        await remote.close()
        return (waiting, refused)
    }

    @MainActor
    private func launch(_ stack: TestStack) -> XCUIApplication {
        let app = XCUIApplication.saver()
        app.launchEnvironment = [
            "SAVER_SUPABASE_URL": stack.url.absoluteString, "SAVER_SUPABASE_ANON_KEY": stack.anonKey,
            "SAVER_STORE_ROOT": root.path, "SAVER_SESSION_STORAGE": "memory", "SAVER_DEVICE_NAME": "UI Test Mac",
            "SAVER_SKIP_ONBOARDING": "1",
        ]
        app.launch()
        return app
    }

    @MainActor
    func testStatusStringsAttentionListRetryAndSignInAgain() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let (waiting, refused) = try await Self.seedMacStore(root: root, stack, user)
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Studio Firefox")
        let image = try await peer.saveImage(title: "Lamp", source: "https://example.com/lamp", note: "For the hall")
        try await peer.pushRows()

        // The Mac starts with its session gone (TEST-24): the banner shows and the work waits.
        let app = launch(stack)
        XCTAssertTrue(element(app, "banner.sessionExpired").waitForExistence(timeout: 60))
        XCTAssertEqual(text(element(app, "card-status-\(waiting)")), "Waiting to sync")
        XCTAssertEqual(text(element(app, "card-status-\(refused)")), "Needs attention")

        // Needs attention: the refused change, with Retry, Discard and Export diagnostics.
        let toolbar = element(app, "toolbar.attention")
        XCTAssertTrue(toolbar.waitForExistence(timeout: 30))
        XCTAssertTrue(text(toolbar).contains("Needs attention: 1"), text(toolbar))
        toolbar.click()
        XCTAssertTrue(element(app, "attention.list").waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Couldn't sync this change."].exists)
        XCTAssertTrue(element(app, "attention.discard").exists)
        XCTAssertTrue(element(app, "attention.exportDiagnostics").exists)
        element(app, "attention.retry").click()
        XCTAssertTrue(element(app, "attention.empty").waitForExistence(timeout: 10), "Retry cleared the failure")
        element(app, "attention.done").click()
        XCTAssertTrue(toolbar.waitForNonExistence(timeout: 10))
        XCTAssertEqual(text(element(app, "card-status-\(refused)")), "Waiting to sync")

        // Sign in again: the same account keeps its work, which syncs.
        element(app, "banner.signIn").click()
        signIn(app, user)
        // WP-9.3: a new window hides the inspector; Command-Option-I shows it.
        XCTAssertTrue(element(app, "toolbar.inspector").waitForExistence(timeout: 30))
        element(app, "toolbar.inspector").click()
        XCTAssertTrue(element(app, "banner.sessionExpired").waitForNonExistence(timeout: 30))

        // An image from another device (pulled once signed in): arriving, then synced and here.
        let arriving = element(app, "card-status-\(image.itemID)")
        XCTAssertTrue(arriving.waitForExistence(timeout: 60))
        XCTAssertEqual(text(arriving), "Image still arriving")
        try await peer.uploadBlobs()
        let synced = NSPredicate { _, _ in
            self.text(self.element(app, "card-status-\(waiting)")) == "Synced"
                && self.text(self.element(app, "card-status-\(refused)")) == "Synced"
        }
        let done = expectation(for: synced, evaluatedWith: nil)
        await fulfillment(of: [done], timeout: 60)
        element(app, "card-\(image.itemID)").clickCard()
        XCTAssertTrue(element(app, "detail.image").waitForExistence(timeout: 60))
        XCTAssertEqual(text(element(app, "detail.content")), "Available offline here")
        XCTAssertEqual(text(element(app, "detail.sync")), "Synced")

        await peer.close()
        app.terminate()
    }

    @MainActor
    func testStorageScreenShowsBytesClearsTheCacheAndKeepsTheLibraryOffline() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Studio Firefox")
        let image = try await peer.saveImage(title: "Lamp", source: "https://example.com/lamp", note: "For the hall")
        try await peer.pushRows()
        try await peer.uploadBlobs()

        let app = launch(stack)
        signIn(app, user)
        // WP-9.3: a new window hides the inspector; Command-Option-I shows it.
        XCTAssertTrue(element(app, "toolbar.inspector").waitForExistence(timeout: 30))
        element(app, "toolbar.inspector").click()
        element(app, "card-\(image.itemID)").clickCard()
        XCTAssertTrue(element(app, "detail.image").waitForExistence(timeout: 60), "the original downloads when opened")

        app.typeKey(",", modifierFlags: .command)
        let tab = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Storage'")).firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 15))
        tab.click()
        XCTAssertTrue(element(app, "storage.total").waitForExistence(timeout: 10))
        let clear = element(app, "storage.clearCache")
        XCTAssertTrue(clear.isEnabled, "the opened original is cache: it is on the server and not kept offline")
        clear.click()
        XCTAssertTrue(element(app, "storage.cleared").waitForExistence(timeout: 10))
        XCTAssertFalse(clear.isEnabled, "nothing is left to clear")

        // Keep entire library offline: the toggle stays on.
        let keep = element(app, "storage.keepLibrary")
        keep.click()
        XCTAssertEqual((keep.value as? NSNumber)?.intValue, 1, "a switch's value is a number")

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
