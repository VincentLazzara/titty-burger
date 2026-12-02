import Foundation
import SaverCore
import XCTest

/// WP-6.5: the Auctions sidebar entry shows the tracker; a tracked auction from another device
/// shows its house, its lots and how fresh they are; junk is tucked away behind "Show hidden".
/// Needs the local stack and Automation Mode (`apple/SaverMac/README.md`). `AuctionsModelTests`
/// covers the same rules without XCUITest.
final class AuctionsUITests: XCTestCase {
    private var root: URL!

    override func setUp() {
        continueAfterFailure = false
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverMacAuctionsUI-\(UUID().uuidString)")
    }

    override func tearDown() {
        try? FileManager.default.removeItem(at: root)
    }

    @MainActor
    func testTrackedLotsShowWithJunkTuckedAway() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Other Mac")
        let auction = try await peer.engine.trackAuction(
            url: URL(string: "https://laughlin.hibid.com/catalog/701234")!, site: .hibid, siteAuctionID: "701234")
        try await peer.engine.write(
            .auctions, id: auction,
            fields: [
                "house": .string("Laughlin Auctions"), "pickup_text": .string("Thursday, October 15th from 1-6PM"),
                "observed_ends_at": .string(ISO8601DateFormatter().string(from: Date().addingTimeInterval(86_400 * 2))),
            ])
        let page = AuctionCatalogPage(
            site: .hibid, url: "https://laughlin.hibid.com/catalog/701234", siteAuctionId: "701234", page: 1,
            pageSize: 100, total: 2, hasMore: false, auction: nil,
            lots: [("1", "Walnut side table"), ("2", "Box of linens")].map { number, title in
                AuctionCatalogPage.Lot(
                    siteLotId: number, lotNumber: number, url: "https://laughlin.hibid.com/lot/\(number)", title: title,
                    description: nil, imageUrls: [], category: nil, estimateLow: nil, estimateHigh: nil,
                    currentBid: nil, bidCount: nil, endsAt: nil, tzAssumed: false, status: .open)
            })
        let lots = try await peer.engine.commitCatalogPage(auctionID: auction, page: page)
        try await peer.engine.write(.auctionLots, id: lots[1], fields: ["attributes": .object(["junk": .bool(true)])])
        try await peer.engine.finishCatalogPull(auctionID: auction, seen: Set(lots), complete: true)
        try await peer.pushRows()

        let app = XCUIApplication.saver()
        app.launchEnvironment = [
            "SAVER_SUPABASE_URL": stack.url.absoluteString, "SAVER_SUPABASE_ANON_KEY": stack.anonKey,
            "SAVER_STORE_ROOT": root.path, "SAVER_SESSION_STORAGE": "memory", "SAVER_SESSION_CHECK_SECONDS": "0",
            "SAVER_DEVICE_NAME": "UI Test Mac", "SAVER_SKIP_ONBOARDING": "1",
        ]
        app.launch()
        signIn(app, user)
        element(app, "sidebar.auctions").click()
        XCTAssertTrue(element(app, "auctions.view").waitForExistence(timeout: 60))
        XCTAssertTrue(element(app, "auctions.lot.1").waitForExistence(timeout: 60))
        XCTAssertFalse(element(app, "auctions.lot.2").exists, "junk is tucked away")
        XCTAssertTrue(element(app, "auctions.freshness").exists)
        element(app, "auctions.showHidden").click()
        XCTAssertTrue(element(app, "auctions.lot.2").waitForExistence(timeout: 10))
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
