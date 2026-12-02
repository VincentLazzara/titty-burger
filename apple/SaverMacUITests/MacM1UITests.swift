import Foundation
import SaverCore
import XCTest

/// WP-1.2 acceptance (TEST-24, TEST-26 on the Mac): sign in a local test user; an item pushed by
/// another driver appears; the arriving placeholder becomes the image; the expiry banner shows
/// and clears. Needs the local stack and Automation Mode (`apple/SaverMac/README.md`).
final class MacM1UITests: XCTestCase {
    private var root: URL!

    override func setUp() {
        continueAfterFailure = false
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverMacUI-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    @MainActor
    func testItemArrivesImageCompletesExpiryBannerClears() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let app = XCUIApplication.saver()
        app.launchEnvironment = [
            "SAVER_SUPABASE_URL": stack.url.absoluteString, "SAVER_SUPABASE_ANON_KEY": stack.anonKey,
            "SAVER_STORE_ROOT": root.path, "SAVER_SESSION_STORAGE": "memory", "SAVER_SESSION_CHECK_SECONDS": "0",
            "SAVER_DEVICE_NAME": "UI Test Mac", "SAVER_SKIP_ONBOARDING": "1",
        ]
        app.launch()

        signIn(app, user)
        // WP-9.3: a new window hides the inspector; Command-Option-I shows it.
        XCTAssertTrue(element(app, "toolbar.inspector").waitForExistence(timeout: 30))
        element(app, "toolbar.inspector").click()
        // WP-9.7: an empty All shows the quick-note cell in place of "No items yet".
        XCTAssertTrue(element(app, "composer").waitForExistence(timeout: 30))

        // Another driver pushes the rows; the bytes are still on that device.
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Studio Firefox")
        let saved = try await peer.saveImage(title: "Lamp", source: "https://example.com/lamp", note: "For the hall")
        try await peer.pushRows()
        XCTAssertTrue(element(app, "card-arriving-\(saved.itemID)").waitForExistence(timeout: 30))
        XCTAssertEqual(text(element(app, "card-status-\(saved.itemID)")), "Image still arriving")

        element(app, "card-\(saved.itemID)").clickCard()
        let arriving = element(app, "detail.arriving")
        XCTAssertTrue(arriving.waitForExistence(timeout: 15))
        XCTAssertTrue(text(arriving).hasPrefix("Image still arriving from Studio Firefox"), text(arriving))

        // The upload finishes: the placeholders become the thumbnail and the original image.
        try await peer.uploadBlobs()
        XCTAssertTrue(element(app, "card-image-\(saved.itemID)").waitForExistence(timeout: 60))
        XCTAssertTrue(element(app, "detail.image").waitForExistence(timeout: 60))
        XCTAssertFalse(element(app, "detail.arriving").exists)
        XCTAssertEqual(text(element(app, "detail.note")), "For the hall")
        XCTAssertTrue(element(app, "detail.source").exists)

        // Sessions revoked elsewhere: the banner shows on activation and clears after sign-in.
        try await stack.revokeAllSessions(user)
        XCUIApplication(bundleIdentifier: "com.apple.finder").activate()
        app.activate()
        let banner = element(app, "banner.sessionExpired")
        XCTAssertTrue(banner.waitForExistence(timeout: 30))
        element(app, "banner.signIn").click()
        signIn(app, user)
        XCTAssertTrue(banner.waitForNonExistence(timeout: 30))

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
