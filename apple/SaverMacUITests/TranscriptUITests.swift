import Foundation
import SaverCore
import XCTest

/// WP-4.4 acceptance (READ-03, TEST-11 on the Mac): a saved video opens as paragraphs with
/// timestamp links and the "Text only" label; search marks the hit paragraphs; a video with no
/// text says why and keeps its link. The worker is the test runner with the service role. Needs
/// the local stack and Automation Mode (`apple/SaverMac/README.md`). `TranscriptFlowTests` runs
/// the same steps without XCUITest.
final class TranscriptUITests: XCTestCase {
    private var root: URL!
    private let watch = "https://www.youtube.com/watch?v=abc123"

    override func setUp() {
        continueAfterFailure = false
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverTranscriptUI-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    private let transcript = Data(
        """
        {"version":1,"source":"captions","language":"en","segments":[
        {"start":0,"end":3,"text":"Welcome to the workshop."},{"start":3.5,"end":6,"text":"Today we build a walnut table."},
        {"start":12,"end":15,"text":"First, plane the boards."},{"start":75,"end":78,"text":"Next, the legs."}]}
        """.utf8)

    @MainActor
    func testParagraphsLinksSearchAndReason() async throws {
        let stack = try TestStack.load()
        let worker = try TranscriptWorker.load(stack)
        let user = try await stack.createUser()
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Studio Firefox")
        let ready = try await Self.saveVideo(peer, title: "Table workshop")
        let blocked = try await Self.saveVideo(peer, title: "Private talk")
        try await worker.complete(
            item: ready, file: transcript,
            text: "Welcome to the workshop. Today we build a walnut table. First, plane the boards. Next, the legs.")
        try await worker.markUnsupported(item: blocked, reason: "This video is private.")

        let app = XCUIApplication.saver()
        app.launchEnvironment = [
            "SAVER_SUPABASE_URL": stack.url.absoluteString, "SAVER_SUPABASE_ANON_KEY": stack.anonKey,
            "SAVER_STORE_ROOT": root.path, "SAVER_SESSION_STORAGE": "memory", "SAVER_DEVICE_NAME": "UI Test Mac",
            "SAVER_SKIP_ONBOARDING": "1",
        ]
        app.launch()
        signIn(app, user)

        let card = element(app, "card-\(ready)")
        XCTAssertTrue(card.waitForExistence(timeout: 60))
        card.doubleClickCard()
        XCTAssertEqual(text(element(app, "transcript.label")), "Text only — the video is not saved")
        let first = element(app, "transcript.paragraph.0")
        XCTAssertTrue(first.waitForExistence(timeout: 60), "the text version did not arrive")
        XCTAssertEqual(text(first), "Welcome to the workshop. Today we build a walnut table.")
        XCTAssertEqual(text(element(app, "transcript.paragraph.1")), "First, plane the boards.")
        XCTAssertTrue(element(app, "transcript.time.2").exists)
        XCTAssertTrue(element(app, "transcript.source").exists)

        let search = element(app, "transcript.search")
        search.click()
        search.typeText("walnut")
        XCTAssertTrue(element(app, "transcript.hit.0").waitForExistence(timeout: 10))
        XCTAssertFalse(element(app, "transcript.paragraph.1").exists)
        XCTAssertEqual(text(element(app, "transcript.hitCount")), "Matches: 1")

        app.typeKey(.escape, modifierFlags: [])
        let other = element(app, "card-\(blocked)")
        XCTAssertTrue(other.waitForExistence(timeout: 30))
        other.doubleClickCard()
        XCTAssertTrue(element(app, "transcript.unsupported").waitForExistence(timeout: 30))
        XCTAssertTrue(app.staticTexts["This video is private. The video link is saved."].waitForExistence(timeout: 10))
        XCTAssertTrue(element(app, "transcript.source").exists, "the link to the video stays")
    }

    private static func saveVideo(_ peer: PeerDevice, title: String) async throws -> EntityID {
        let id = EntityID()
        try await peer.engine.write(
            .items, id: id,
            fields: [
                "type": .string("video"), "title": .string(title), "source_url": .string("https://www.youtube.com/watch?v=abc123"),
                "source_domain": .string("www.youtube.com"),
            ])
        try await peer.pushRows()
        return id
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
