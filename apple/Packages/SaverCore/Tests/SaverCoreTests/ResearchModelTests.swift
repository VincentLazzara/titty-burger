import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-7.3: a research report is saved first (running), streams from `assistant-research` (a fake
/// transport here) and is written into the same row; the badge comes from the target's newest
/// report; a report running for more than 10 minutes shows as failed; a new report supersedes.
@MainActor
final class ResearchModelTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!

    final class FakeStream: AssistantTransport, @unchecked Sendable {
        let lock = NSLock()
        var sse: String
        var bodies: [[String: Any]] = []
        init(_ sse: String) { self.sse = sse }

        func post(_ function: String, body: Data) async throws -> (status: Int, data: Data) {
            let object = try JSONSerialization.jsonObject(with: body) as! [String: Any]
            return (200, Data(record(object).utf8))
        }

        private func record(_ object: [String: Any]) -> String {
            lock.lock()
            defer { lock.unlock() }
            bodies.append(object)
            return sse
        }
    }

    static let report = """
        event: status
        data: {"phase":"searching"}

        event: report
        data: {"label":"pass","summary":"Plentiful.","scores":[{"key":"scarcity","score":1,"reason":"Every week."}],"body_md":"## Plentiful","est_value_low":40,"est_value_high":60,"suggested_max_bid":55,"currency":"USD","sources":[{"title":"Comp","url":"https://comps.example/1"}],"kind":"used","effort":"deep","model":"claude-opus-5-5","input_tokens":5000,"output_tokens":900,"cost_usd":0.068}


        """

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("research-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "Test Mac")
    }

    override func tearDown() async throws {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    private func lot(bid: Double) async throws -> EntityID {
        let auction = try await engine.trackAuction(
            url: URL(string: "https://hibid.com/catalog/1")!, site: .hibid, siteAuctionID: "1")
        let lot = TrackerIDs.lotID(auctionID: auction, key: "9")
        try await engine.write(
            .auctionLots, id: lot,
            fields: [
                "auction_id": .string(auction.string), "lot_number": .string("9"), "title": .string("Shovel mirror"),
                "observed_current_bid": .number(bid),
            ])
        return lot
    }

    func testAReportIsSavedFirstThenFilledAndShownAsTheBadge() async throws {
        let lot = try await lot(bid: 45)
        let transport = FakeStream(Self.report)
        let runner = ResearchRunner(engine: engine, client: AssistantClient(transport: transport))
        let phases = Locked<[String]>([])
        let id = try await runner.start(.lot(lot)) { status in
            phases.withLock { $0.append(status["phase"]?.stringValue ?? "") }
        }
        XCTAssertEqual(phases.withLock { $0 }, ["searching"])
        let body = try XCTUnwrap(transport.bodies.first)
        XCTAssertEqual(body["effort"] as? String, "deep", "a $45 lot is worth deep research")
        XCTAssertEqual(body["kind"] as? String, "used")
        let ops = try await engine.outbox().filter { $0.entity == .researchReports }
        XCTAssertEqual(ops.first?.fields["status"], .string("running"), "saved before the report")
        let row = try await store.pool.read { db in try ResearchReport.fetchOne(db, key: id) }!
        XCTAssertEqual(row.status, "done")
        XCTAssertEqual(row.label, "pass")
        XCTAssertEqual(row.effort, "deep")
        XCTAssertEqual(row.suggestedMaxBid, 55)
        XCTAssertEqual(row.costUsd, Decimal(string: "0.068"))
        XCTAssertNil(ops.last?.fields["effort"], "effort is set once, at create")

        let badges = ResearchBadges(engine: engine)
        await badges.reload()
        XCTAssertEqual(badges.badge(for: lot)?.state, .done(label: "pass"))
    }

    func testACheapItemGetsAQuickReportAndAFailureIsRecorded() async throws {
        let item = EntityID()
        try await engine.write(.items, id: item, fields: ["type": .string("product"), "title": .string("Linen spray")])
        try await engine.write(.productDetails, id: item, fields: ["price": .number(12)])
        let transport = FakeStream("event: error\ndata: {\"error\":\"model_output_invalid\"}\n\n")
        let runner = ResearchRunner(engine: engine, client: AssistantClient(transport: transport))
        do {
            try await runner.start(.item(item), kind: "essential")
            XCTFail("expected a failure")
        } catch {
            XCTAssertEqual(error as? AssistantError, .invalidOutput)
        }
        XCTAssertEqual(transport.bodies.first?["effort"] as? String, "quick")
        let row = try await store.pool.read { db in try ResearchReport.filter(Column("item_id") == item).fetchOne(db) }
        XCTAssertEqual(row?.status, "failed")
        XCTAssertEqual(row?.error, "model_output_invalid")
        XCTAssertEqual(row?.kind, "essential")
    }

    func testTheNewestReportDecidesAndAStaleRunIsFailed() {
        let target = EntityID()
        let t0 = Date(timeIntervalSince1970: 1_790_000_000)
        let old = ResearchReport(
            createdAt: t0, targetKind: "item", itemId: target, kind: "new", effort: "quick", status: "done", label: "buy")
        let newer = ResearchReport(
            createdAt: t0.addingTimeInterval(60), targetKind: "item", itemId: target, kind: "new", effort: "deep")
        XCTAssertEqual(ResearchBadges.badges([old], now: t0)[target]?.state, .done(label: "buy"))
        XCTAssertEqual(ResearchBadges.badges([newer, old], now: t0.addingTimeInterval(120))[target]?.state, .running)
        XCTAssertEqual(
            ResearchBadges.badges([old, newer], now: t0.addingTimeInterval(60 + 601))[target]?.state,
            .failed(reason: "not_finished"))
        var done = newer
        done.status = "done"
        done.label = "wait"
        XCTAssertEqual(ResearchBadges.badges([old, done], now: t0)[target]?.state, .done(label: "wait"), "a re-run supersedes")
    }
}
