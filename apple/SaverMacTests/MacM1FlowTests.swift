import CryptoKit
import Foundation
import SaverCore
import XCTest

@testable import SaverMac

/// WP-1.2: the `MacM1UITests` steps through the app's models, against the local stack. It runs
/// where XCUITest cannot (no Automation Mode): sign in a test user; an item pushed by another
/// driver appears as arriving; the placeholder becomes the image; the expiry banner shows and clears.
@MainActor
final class MacM1FlowTests: XCTestCase {
    private var root: URL!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("MacM1Flow-\(UUID().uuidString)")
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: root)
    }

    func testPeerItemArrivesThenCompletesAndExpiryBannerClears() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let app = AppModel(
            environment: AppEnvironment(
                remote: stack.configuration, container: StoreContainer(rootURL: root), inMemorySessions: true,
                deviceName: "Test Mac", sessionCheckInterval: 0))
        await app.start()
        XCTAssertEqual(app.phase, .signedOut)
        await app.signIn(email: user.email, password: user.password)
        XCTAssertEqual(app.phase, .signedIn)
        XCTAssertEqual(app.session, .valid)
        let library = try XCTUnwrap(app.library)

        // An item pushed by another driver appears; its image is still arriving.
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Studio Firefox")
        let saved = try await peer.saveImage(title: "Lamp", source: "https://example.com/lamp", note: "For the hall")
        try await peer.pushRows()
        let arriving = try await waitFor("the arriving card") {
            library.items.first { $0.id == saved.itemID && $0.status.isArriving }
        }
        XCTAssertEqual(arriving.status.cardText, "Image still arriving")
        XCTAssertNil(arriving.thumbnailFile)
        let detail = ItemDetailModel(itemID: saved.itemID, engine: library.engine)
        await detail.start()
        let text = try XCTUnwrap(detail.snapshot?.status.contentText())
        XCTAssertTrue(text.hasPrefix("Image still arriving from Studio Firefox"), text)

        // The placeholder becomes the image: the thumbnail in the grid, the original in the detail.
        try await peer.uploadBlobs()
        let card = try await waitFor("the thumbnail") {
            library.items.first { $0.id == saved.itemID && $0.thumbnailFile != nil }
        }
        XCTAssertFalse(card.status.isArriving)
        let original = try await waitFor("the original") { detail.snapshot?.primaryFile }
        let peerOriginal = try await peer.engine.row(.assets, id: saved.originalID)
        XCTAssertEqual(Self.sha256(try Data(contentsOf: original)), peerOriginal?["sha256"]?.stringValue)
        let complete = try XCTUnwrap(detail.snapshot)
        XCTAssertEqual(complete.status.content, .complete)
        XCTAssertEqual(complete.item.bodyMd, "For the hall")
        XCTAssertEqual(complete.item.sourceUrl, "https://example.com/lamp")
        detail.stop()

        // The expiry banner shows after the sessions are revoked, and clears after sign-in.
        try await stack.revokeAllSessions(user)
        await app.appBecameActive()
        _ = try await waitFor("the expired session") { app.session == .expired ? true : nil }
        await app.signIn(email: user.email, password: user.password)
        XCTAssertEqual(app.session, .valid)
        XCTAssertTrue(app.library === library, "the same account's library resumes")

        await peer.close()
        await app.shutDown()
    }

    /// Polls `value` on the main actor until it is not nil.
    private func waitFor<T>(_ what: String, timeout: TimeInterval = 45, _ value: () -> T?) async throws -> T {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let found = value() { return found }
            try await Task.sleep(for: .milliseconds(200))
        }
        throw TestStackError("timed out waiting for \(what)")
    }

    static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
