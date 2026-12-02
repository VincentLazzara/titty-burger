import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-7.3: past purchases from pasted CSV, with verdicts; the profile and the monthly cap.
final class PastPurchasesTests: XCTestCase {
    func testCSVWithQuotesVerdictsAndDates() {
        let csv = #"""
            Title,Category,House,Price,Date,Verdict,Note
            "Walnut side table, small",table,Laughlin,$45.00,9/12/2026,glad,"Great ""find"""
            Rattan lamp,Lamp,Big Red,30,2026-08-01,regret,Too big
            ,,,,,,
            Shovel mirror,mirror,,12,,,
            """#
        let rows = PastPurchaseImport.parse(csv)
        XCTAssertEqual(rows.count, 3)
        XCTAssertEqual(rows[0].title, "Walnut side table, small")
        XCTAssertEqual(rows[0].price, 45)
        XCTAssertEqual(rows[0].currency, "USD")
        XCTAssertEqual(rows[0].boughtAt, "2026-09-12")
        XCTAssertEqual(rows[0].verdict, "glad")
        XCTAssertEqual(rows[0].note, "Great \"find\"")
        XCTAssertEqual(rows[1].category, "lamp")
        XCTAssertEqual(rows[1].verdict, "regret")
        XCTAssertEqual(rows[2].verdict, "neutral")
        XCTAssertNil(rows[2].boughtAt)
        XCTAssertEqual(PastPurchaseImport.parse("Category,Price\nlamp,3"), [], "no title column")
    }

    func testRowsProfileAndSpend() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("past-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        defer { try? store.close() }
        let engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "Test Mac")
        let count = try await engine.addPastPurchases(PastPurchaseImport.parse("title,verdict\nLamp,regret\nRug,glad"))
        XCTAssertEqual(count, 2)
        let rows = try await store.pool.read { db in try PastPurchase.order(Column("title")).fetchAll(db) }
        XCTAssertEqual(rows.map(\.verdict), ["regret", "glad"])
        try await engine.setAssistantProfile(profile: "Mid-century, walnut, small rooms.", monthlyBudget: 35)
        let profile = try await store.pool.read { db in try AssistantProfile.fetchOne(db, key: engine.userID) }
        XCTAssertEqual(profile?.monthlyBudgetUsd, 35)
        try await store.pool.write { db in
            try AssistantCall(
                id: EntityID(), mode: .tag, model: "claude-haiku-5-5", inputTokens: 1, outputTokens: 1,
                costUsd: Decimal(string: "0.25")!, at: Date()
            ).insert(db)
        }
        let spend = try await engine.assistantSpendThisMonth()
        XCTAssertEqual(spend, Decimal(string: "0.25"))
    }
}
