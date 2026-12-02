import Foundation
import WebKit
import XCTest

@testable import SaverCore

/// WP-3.3 against the local stack (in `APPLE_STACK_TESTS`): a capture gets `next_refresh_at` from
/// the server; "Refresh now" claims through `refresh_claim`, reads a recorded lot page in the hidden
/// web view and pushes a `report`; the pull brings the server's values, `refresh_state` and the
/// price observation. A bot check comes back as `challenge` and keeps `last_refreshed_at`.
@MainActor
final class RefreshStackTests: XCTestCase {
    private var fixture: StackFixture!
    private var server: ListingFixtureServer!
    private var store: LocalStore?
    private var dataStoreID = UUID()
    private let lotPath = "/lot/322566408/kitchenaid-mixer-with-cover"

    override func setUp() async throws {
        fixture = try StackFixture()
        server = try ListingFixtureServer()
        try await server.start()
    }

    override func tearDown() async throws {
        server?.stop()
        try? store?.close()
        try? await WKWebsiteDataStore.remove(forIdentifier: dataStoreID)
        fixture?.tearDown()
    }

    func testRefreshNowThroughTheServer() async throws {
        let stack = fixture.stack
        let user = try await stack.createUser()
        let auth = fixture.auth()
        let account = try await auth.signIn(email: user.email, password: user.password)
        let store = try LocalStore.open(container: fixture.container, userID: account.userID)
        self.store = store
        let engine = try SyncEngine(
            store: store, transport: RemoteSyncTransport(account: account), platform: .mac, deviceName: "Stack Mac")
        let id = EntityID()
        try await engine.write(
            .items, id: id,
            fields: ["type": .string("auction"), "source_url": .string(server.url(lotPath).absoluteString)])
        try await engine.write(.productDetails, id: id, fields: ["site": .string("hibid")])
        try await engine.write(
            .auctionDetails, id: id,
            fields: [
                "kind": .string("timed"), "currency": .string("USD"), "refresh_capability": .string("unattended"),
                "observed_current_bid": .number(40), "observed_bid_count": .number(10),
                "observed_ends_at": .string(WireDate.string(Date().addingTimeInterval(2 * 3600))),
                "observed_status": .string("open"),
                "observed_at": .string(WireDate.string(Date().addingTimeInterval(-3600))),
                "observed_by": .string("capture"),
            ])
        _ = try await engine.sync()
        let captured = try await auction(engine, id)
        XCTAssertNotNil(captured.nextRefreshAt, "the server scheduled the first check at capture")
        XCTAssertNil(captured.lastRefreshedAt)

        var options = AdapterOptions(timeZone: TimeZone(identifier: "America/New_York"))
        options.fixtureAliases = [server.host: "hibid"]
        let claimer = try XCTUnwrap(engine.refreshClaimer)
        let runner = RefreshRunner(
            engine: engine, bridge: try ListingCaptureTests.bridge(), claimer: claimer,
            dataStore: WKWebsiteDataStore(forIdentifier: dataStoreID), options: options,
            timing: ListingPageReader.Timing(poll: 0.2, limit: 6))
        runner.testRules = try await ListingCaptureTests.loopbackOnlyRules()

        let folder = AdapterBundleTests.fixtures.appendingPathComponent("hibid/timed_lot", isDirectory: true)
        server.set(lotPath, .init(body: try Data(contentsOf: folder.appendingPathComponent("page.html"))))
        let status = await runner.refreshNow(id)
        XCTAssertEqual(status, .ok)
        _ = try await engine.sync()
        let ops = try await engine.outbox()
        XCTAssertEqual(ops, [], "the report was applied")
        let refreshed = try await auction(engine, id)
        XCTAssertEqual(refreshed.refreshState, .ok)
        XCTAssertEqual(refreshed.observedBidCount, 46)
        XCTAssertEqual(refreshed.observedBy, .refresh)
        XCTAssertEqual(refreshed.lastRefreshedBy, engine.deviceID)
        XCTAssertNotNil(refreshed.lastRefreshedAt)
        let fixtureEnd = try XCTUnwrap(WireDate.date("2026-10-13T00:11:10Z"))
        XCTAssertEqual(refreshed.observedEndsAt, fixtureEnd)
        if Date() < fixtureEnd.addingTimeInterval(30 * 60) {
            XCTAssertNotNil(refreshed.nextRefreshAt)
        } else {
            // The recorded lot ended over 30 minutes ago: the server schedules no more checks (0015 refresh_cadence).
            XCTAssertNil(refreshed.nextRefreshAt)
        }
        let observations = try await engine.rows(.priceObservations).filter { $0["item_id"]?.stringValue == id.string }
        XCTAssertEqual(observations.count, 1)
        XCTAssertEqual(observations.first?["kind"], .string("own_refresh"))
        XCTAssertEqual(observations.first?["device_id"], .string(engine.deviceID.string))

        server.set(
            lotPath,
            .html("<html><head><title>Just a moment...</title></head><body><div id=\"challenge-running\"></div></body></html>",
                status: 403))
        let challenged = await runner.refreshNow(id)
        XCTAssertEqual(challenged, .challenge)
        _ = try await engine.sync()
        let after = try await auction(engine, id)
        XCTAssertEqual(after.refreshState, .challenge, "the server set refresh_state from the report")
        XCTAssertEqual(after.lastCheckError, "challenge")
        XCTAssertEqual(after.lastRefreshedAt, refreshed.lastRefreshedAt, "a failed check keeps the last update time")
        XCTAssertEqual(after.observedBidCount, 46)
        XCTAssertNotNil(runner.challenges[id])
    }

    private func auction(_ engine: SyncEngine, _ id: EntityID) async throws -> AuctionDetails {
        let row = try await engine.auctionDetails(itemID: id)
        return try XCTUnwrap(row)
    }
}
