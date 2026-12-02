import Foundation
import GRDB
import WebKit
import XCTest

@testable import SaverCore

/// WP-3.3: the Mac runner (`05`). It reads lot pages in a hidden WKWebView on the account's data
/// store, with no Firefox involved, so it refreshes with Firefox closed. Recorded pages come from a
/// loopback server; `refresh_claim` is a fake that leases what it is asked for. The report ops and
/// the local rows are checked; pgtap:refresh_report covers what the server does with a report.
@MainActor
final class RefreshRunnerTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var server: ListingFixtureServer!
    private var claimer: FakeClaimer!
    private var runner: RefreshRunner!
    private var dataStoreID: UUID!
    private let lotPath = "/lot/322566408/kitchenaid-mixer-with-cover"

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("refresh-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "Test Mac")
        server = try ListingFixtureServer()
        try await server.start()
        claimer = FakeClaimer()
        claimer.url = server.url(lotPath)
        claimer.pagesLoaded = { [server, lotPath] in server!.received.filter { $0.path == lotPath }.count }
        dataStoreID = UUID()
        var options = AdapterOptions(timeZone: TimeZone(identifier: "America/New_York"))
        options.fixtureAliases = [server.host: "hibid"]
        runner = RefreshRunner(
            engine: engine, bridge: try ListingCaptureTests.bridge(), claimer: claimer,
            dataStore: WKWebsiteDataStore(forIdentifier: dataStoreID), options: options,
            timing: ListingPageReader.Timing(poll: 0.2, limit: 6), random: { 0 })
        runner.testRules = try await ListingCaptureTests.loopbackOnlyRules()
    }

    override func tearDown() async throws {
        await runner?.waitUntilIdle()
        runner = nil
        server?.stop()
        if let dataStoreID { try? await WKWebsiteDataStore.remove(forIdentifier: dataStoreID) }
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - Cadence

    func testCadenceFixture() throws {
        let file = AdapterBundleTests.repository.appendingPathComponent("tools/fixtures/refresh-cadence-cases.json")
        let cases = try XCTUnwrap(
            try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])["cases"] as? [[String: Any]]
        XCTAssertGreaterThanOrEqual(cases?.count ?? 0, 20)
        for c in cases ?? [] {
            func date(_ key: String) -> Date? { (c[key] as? String).flatMap(WireDate.date) }
            let step = RefreshCadence.step(
                kind: (c["kind"] as? String).map(AuctionKind.init(rawValue:)),
                status: (c["status"] as? String).map(AuctionStatus.init(rawValue:)), startsAt: date("starts_at"),
                endsAt: date("ends_at"), now: date("now")!)
            let name = c["name"] as? String ?? ""
            XCTAssertEqual(step.interval, (c["interval_seconds"] as? Double), name)
            XCTAssertEqual(step.next, date("next_refresh_at"), name)
        }
    }

    // MARK: - The Mac runner

    func testMacRunnerRefreshesAFixtureLotWithFirefoxClosed() async throws {
        try serveLot()
        let id = try await seedLot(due: true)

        let counts = await runner.runDue()
        XCTAssertEqual(counts, [.ok: 1])
        let request = try XCTUnwrap(claimer.requests.first)
        XCTAssertEqual(request.deviceID, engine.deviceID)
        XCTAssertEqual(request.itemIDs, [id])
        XCTAssertFalse(request.force, "an automatic run claims due items only")
        XCTAssertTrue(server.received.contains { $0.path == lotPath }, "the lot page was loaded")

        let report = try await lastOp()
        XCTAssertEqual(report.op, .report)
        XCTAssertEqual(report.entity, .auctionDetails)
        XCTAssertEqual(report.entityId, id)
        let observation = try XCTUnwrap(report.fields["observation"]?.objectValue)
        XCTAssertEqual(observation["status"], .string("ok"))
        XCTAssertEqual(observation["kind"], .string("refresh"))
        XCTAssertEqual(observation["source"], .string("adapter:hibid"))
        XCTAssertEqual(observation["lease_token"], .string("lease-\(id.string)"))
        let fields = try XCTUnwrap(observation["fields"]?.objectValue)
        XCTAssertEqual(fields["bid_count"], .number(46))
        XCTAssertEqual(fields["currency"], .string("USD"))
        XCTAssertEqual(fields["ends_at"]?.stringValue.flatMap(WireDate.date), WireDate.date("2026-10-13T00:11:10Z"))
        XCTAssertNotNil(fields["current_bid"])

        let row = try await auction(id)
        XCTAssertEqual(row.observedBidCount, 46, "the new value shows at once")
        XCTAssertEqual(row.observedBy, .refresh)
        XCTAssertEqual(row.refreshState, .ok)
        XCTAssertEqual(row.lastRefreshedBy, engine.deviceID, "this Mac is shown as the source")
        XCTAssertNotNil(row.lastRefreshedAt)
        XCTAssertEqual(row.userOverrides?["house"], .string("Mine"), "overrides are untouched")
        XCTAssertEqual(runner.challenges, [:])

        let candidates = try await engine.refreshCandidates(now: Date())
        XCTAssertEqual(candidates.first?.checkedSinceDue, true, "waits for the server's next time")
        let again = await runner.runDue()
        XCTAssertEqual(again, [:])
        XCTAssertEqual(claimer.requests.count, 1)
    }

    /// A read takes seconds, so each item is claimed just before its read: a lease of one batch claim
    /// would end while earlier items are read, and another device would read the item too.
    func testEachDueItemIsClaimedJustBeforeItsRead() async throws {
        try serveLot()
        let first = try await seedLot(due: true)
        let second = try await seedLot(due: true)
        let counts = await runner.runDue()
        XCTAssertEqual(counts, [.ok: 2])
        let claimed = claimer.requests.map { $0.itemIDs ?? [] }
        XCTAssertEqual(claimed.map(\.count), [1, 1], "one item per claim")
        XCTAssertEqual(Set(claimed.flatMap { $0 }), [first, second])
        XCTAssertEqual(claimer.requests.map(\.limit), [1, 1])
        XCTAssertEqual(claimer.pagesLoadedAtClaim, [0, 1], "the second claim comes after the first read")
    }

    func testChallengePageSetsChallengeAndOffersTheWindow() async throws {
        server.set(
            lotPath,
            .html(
                "<html><head><title>Just a moment...</title></head><body><div id=\"challenge-running\"></div></body></html>",
                status: 403))
        let id = try await seedLot(due: true)
        let before = try await auction(id)

        let counts = await runner.runDue()
        XCTAssertEqual(counts, [.challenge: 1])
        let op = try await lastOp()
        let observation = try XCTUnwrap(op.fields["observation"]?.objectValue)
        XCTAssertEqual(observation["status"], .string("challenge"))
        XCTAssertNil(observation["fields"])
        let row = try await auction(id)
        XCTAssertEqual(row.refreshState, .challenge)
        XCTAssertNotNil(row.lastCheckedAt)
        XCTAssertNil(row.lastRefreshedAt, "a failed check never moves last_refreshed_at")
        XCTAssertEqual(row.observedBidCount, before.observedBidCount, "the last values stay")
        XCTAssertEqual(row.observedAt, before.observedAt)
        XCTAssertEqual(runner.challenges[id], server.url(lotPath), "the window is offered")
        XCTAssertEqual(row.lastCheckError, "challenge")

        // 24 h pause for the site on this device.
        let pauses = try await engine.refreshPauses(now: Date())
        XCTAssertNotNil(pauses["hibid"])
        XCTAssertGreaterThan(pauses["hibid"]!, Date().addingTimeInterval(RefreshCadence.pause - 60))
        try await setNextRefresh(id, Date().addingTimeInterval(-30))
        _ = await runner.runDue()
        XCTAssertEqual(claimer.requests.count, 1, "the paused site is not claimed")

        // The user opens the window, passes the check, and clicks Read Listing.
        try serveLot()
        let webView = WKWebView(frame: .zero, configuration: runner.bridge.configuration(dataStore: runner.dataStore))
        try await load(server.url(lotPath), in: webView)
        let status = await runner.readOpenPage(webView, itemID: id, site: "hibid")
        XCTAssertEqual(status, .ok)
        XCTAssertNil(runner.challenges[id])
        let resumed = try await engine.refreshPauses(now: Date())
        XCTAssertNil(resumed["hibid"], "automatic checks of the site run again")
        let after = try await auction(id)
        XCTAssertEqual(after.refreshState, .ok)
        XCTAssertEqual(after.observedBidCount, 46)
    }

    func testBlockedSiteIsReportedAndPaused() async throws {
        server.set(lotPath, .html("<html><head><title>Access denied</title></head><body>Forbidden</body></html>", status: 403))
        let id = try await seedLot(due: true)
        let counts = await runner.runDue()
        XCTAssertEqual(counts, [.blocked: 1])
        let row = try await auction(id)
        XCTAssertEqual(row.refreshState, .blocked)
        XCTAssertEqual(row.lastCheckError, "http_403")
        XCTAssertNil(runner.challenges[id], "only a bot check offers the window")
        let pauses = try await engine.refreshPauses(now: Date())
        XCTAssertNotNil(pauses["hibid"])
    }

    func testRefreshNowReadsAnItemThatIsNotDue() async throws {
        try serveLot()
        let id = try await seedLot(due: false)
        let counts = await runner.runDue()
        XCTAssertEqual(counts, [:])
        XCTAssertTrue(claimer.requests.isEmpty, "nothing is due")

        let status = await runner.refreshNow(id)
        XCTAssertEqual(status, .ok)
        XCTAssertEqual(claimer.requests.last?.force, true)
        XCTAssertEqual(claimer.requests.last?.itemIDs, [id])

        claimer.refuse = true
        let refused = await runner.refreshNow(id)
        XCTAssertNil(refused, "another device holds the lease: nothing is read")
    }

    func testIPhoneForegroundTakesItemsDueWithinTheHour() async throws {
        try serveLot()
        let id = try await seedLot(due: false)
        try await setNextRefresh(id, Date().addingTimeInterval(1800))
        let counts = await runner.runDue(horizon: 3600)
        XCTAssertEqual(counts, [.ok: 1])
        XCTAssertEqual(claimer.requests.last?.force, true)
    }

    // MARK: - What is never refreshed unattended

    func testOnlyUnattendedItemsWithRefreshOnAreCandidates() async throws {
        let unattended = try await seedLot(due: true)
        let visitOnly = try await seedLot(due: true, capability: .visitOnly)
        let off = try await seedLot(due: true, refreshEnabled: false)
        let trashed = try await seedLot(due: true)
        try await engine.delete(.items, id: trashed)
        var ids = try await engine.refreshCandidates(now: Date()).map(\.itemID)
        XCTAssertEqual(ids, [unattended])
        XCTAssertFalse(ids.contains(visitOnly) || ids.contains(off))

        try await engine.write(.userSettings, id: engine.userID, fields: ["refresh_enabled": .bool(false)])
        ids = try await engine.refreshCandidates(now: Date()).map(\.itemID)
        XCTAssertEqual(ids, [], "refresh off for the account")
        let counts = await runner.runDue()
        XCTAssertEqual(counts, [:])
        XCTAssertTrue(claimer.requests.isEmpty)
    }

    func testJitterStaysUntilTheServerMovesTheTime() async throws {
        let id = try await seedLot(due: false)
        let next = Date().addingTimeInterval(5400).rounded()
        try await setNextRefresh(id, next)
        // The lot ends in 6 h (hourly cadence): up to 6 min of jitter.
        let first = try await candidate(random: 0.5)
        XCTAssertEqual(first.checkAt.timeIntervalSince(next), 180, accuracy: 0.01)
        let kept = try await candidate(random: 0)
        XCTAssertEqual(kept.checkAt, first.checkAt, "the drawn time stays")
        try await setNextRefresh(id, next.addingTimeInterval(3600))
        let moved = try await candidate(random: 0)
        XCTAssertEqual(moved.checkAt, next.addingTimeInterval(3600), "a new next_refresh_at draws again")
    }

    // MARK: - Helpers

    private func lastOp() async throws -> OutboxEntry {
        let ops = try await engine.outbox()
        return try XCTUnwrap(ops.last)
    }

    private func auction(_ id: EntityID) async throws -> AuctionDetails {
        let row = try await engine.auctionDetails(itemID: id)
        return try XCTUnwrap(row)
    }

    private func candidate(random: Double) async throws -> RefreshCandidate {
        let list = try await engine.refreshCandidates(now: Date(), random: { random })
        return try XCTUnwrap(list.first)
    }

    private func serveLot() throws {
        let folder = AdapterBundleTests.fixtures.appendingPathComponent("hibid/timed_lot", isDirectory: true)
        server.set(lotPath, .init(body: try Data(contentsOf: folder.appendingPathComponent("page.html"))))
    }

    /// An auction item as a capture leaves it (observed 2 h ago, bid 40, 10 bids, ends in 6 h,
    /// overrides of the bid and the house), with the server's next_refresh_at a minute ago or in 2 h.
    private func seedLot(
        due: Bool, capability: RefreshCapability = .unattended, refreshEnabled: Bool = true
    ) async throws -> EntityID {
        let id = EntityID()
        try await engine.write(
            .items, id: id,
            fields: ["type": .string("auction"), "source_url": .string(server.url(lotPath).absoluteString)])
        try await engine.write(.productDetails, id: id, fields: ["site": .string("hibid")])
        try await engine.write(
            .auctionDetails, id: id,
            fields: [
                "kind": .string("timed"), "currency": .string("USD"), "house": .string("Seller"),
                "refresh_capability": .string(capability.rawValue), "refresh_enabled": .bool(refreshEnabled),
                "observed_current_bid": .number(40), "observed_bid_count": .number(10),
                "observed_ends_at": .string(WireDate.string(Date().addingTimeInterval(6 * 3600))),
                "observed_status": .string("open"),
                "observed_at": .string(WireDate.string(Date().addingTimeInterval(-7200))),
                "observed_by": .string("capture"),
                "user_overrides": .object(["house": .string("Mine"), "current_bid": .number(55)]),
            ])
        try await setNextRefresh(id, Date().addingTimeInterval(due ? -60 : 7200))
        return id
    }

    /// The server's next_refresh_at, as a pull would bring it.
    private func setNextRefresh(_ id: EntityID, _ date: Date) async throws {
        try await store.pool.write { db in
            try db.execute(
                sql: "UPDATE auction_details SET next_refresh_at = ? WHERE id = ?", arguments: [StoreDate.text(date), id])
        }
    }

    private func load(_ url: URL, in webView: WKWebView) async throws {
        webView.load(URLRequest(url: url))
        let deadline = Date().addingTimeInterval(10)
        while webView.isLoading || webView.url == nil {
            guard Date() < deadline else { throw StackError("the page did not load") }
            try await Task.sleep(nanoseconds: 100_000_000)
        }
    }
}

/// `refresh_claim` that leases every requested item at the lot URL, unless told to refuse.
final class FakeClaimer: RefreshClaiming, @unchecked Sendable {
    private let lock = NSLock()
    private var recorded: [RefreshClaimRequest] = []
    private var refusing = false
    private var lotURL: URL?
    private var loadedAtClaim: [Int] = []
    /// Tests: the lot page loads so far, recorded at each claim.
    var pagesLoaded: (@Sendable () -> Int)?

    var requests: [RefreshClaimRequest] { lock.withLock { recorded } }
    var pagesLoadedAtClaim: [Int] { lock.withLock { loadedAtClaim } }
    var refuse: Bool {
        get { lock.withLock { refusing } }
        set { lock.withLock { refusing = newValue } }
    }
    var url: URL? {
        get { lock.withLock { lotURL } }
        set { lock.withLock { lotURL = newValue } }
    }

    func claimRefresh(_ request: RefreshClaimRequest) async throws -> RefreshClaimResponse {
        let loaded = pagesLoaded?() ?? 0
        let (refuse, url) = lock.withLock {
            recorded.append(request)
            loadedAtClaim.append(loaded)
            return (refusing, lotURL)
        }
        guard !refuse, let url else { return RefreshClaimResponse(items: []) }
        return RefreshClaimResponse(
            items: (request.itemIDs ?? []).map { id in
                RefreshLease(
                    itemID: id, url: url, site: .hibid, leaseToken: "lease-\(id.string)",
                    until: Date().addingTimeInterval(120))
            })
    }
}

extension Date {
    fileprivate func rounded() -> Date { Date(timeIntervalSince1970: timeIntervalSince1970.rounded()) }
}
