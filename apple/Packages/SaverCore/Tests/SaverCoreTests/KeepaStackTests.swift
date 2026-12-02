import Foundation
import XCTest

@testable import SaverCore

/// WP-4.7 against the local stack (in `APPLE_STACK_TESTS`): Keepa prices from a mocked API, pushed as
/// `external` reports on product_details, come back as `external` price observations with
/// `seen_price` from the newest; a second read of the same history adds no rows; this app's own
/// observation count does not include them (TEST-08). Uses `MockKeepa` and `KeepaClientTests.answer`.
final class KeepaStackTests: XCTestCase {
    private var fixture: StackFixture!
    private var store: LocalStore?

    override func setUp() async throws {
        fixture = try StackFixture()
    }

    override func tearDown() async throws {
        try? store?.close()
        fixture?.tearDown()
    }

    func testExternalReportsThroughTheServer() async throws {
        let user = try await fixture.stack.createUser()
        let account = try await fixture.auth().signIn(email: user.email, password: user.password)
        let store = try LocalStore.open(container: fixture.container, userID: account.userID)
        self.store = store
        let engine = try SyncEngine(
            store: store, transport: RemoteSyncTransport(account: account), platform: .mac, deviceName: "Stack Mac")
        let id = EntityID()
        try await engine.write(
            .items, id: id,
            fields: [
                "type": .string("product"), "title": .string("AA batteries"),
                "source_url": .string("https://www.amazon.co.uk/dp/B00NTCH52W"),
            ])
        try await engine.write(
            .productDetails, id: id,
            fields: [
                "site": .string("amazon"), "listing_id": .string("B00NTCH52W"), "price": .number(8.37),
                "currency": .string("USD"),
            ])
        _ = try await engine.sync()

        // Minutes 7_000_000 and 7_100_000 are in 2024 (before the server's now).
        let api = MockKeepa(body: KeepaClientTests.answer(amazon: [7_000_000, 999, 7_050_000, -1, 7_100_000, 849]))
        let updater = KeepaHistoryUpdater(
            engine: engine, client: KeepaClient(keys: InMemoryKeepaKeyStore(key: "k"), transport: api.transport),
            log: InMemoryKeepaFetchLog())
        let first = try await updater.updateIfDue(itemID: id)
        XCTAssertEqual(first, .reported(2))
        _ = try await engine.sync()
        let left = try await engine.outbox()
        XCTAssertEqual(left, [], "the server applied both reports")

        let rows = try await observations(engine, id)
        XCTAssertEqual(rows.map(\.kind), [.external, .external])
        XCTAssertEqual(rows.map(\.amount), [Decimal(string: "9.99")!, Decimal(string: "8.49")!])
        XCTAssertEqual(rows.map(\.currency), ["GBP", "GBP"], "the Keepa store's currency")
        XCTAssertEqual(rows.map(\.source), ["keepa", "keepa"])
        XCTAssertEqual(rows.map(\.observedAt), [KeepaClient.date(minute: 7_000_000), KeepaClient.date(minute: 7_100_000)])
        let product = try await details(engine, id)
        XCTAssertEqual(product.seenPrice, Decimal(string: "8.49"), "seen_price is the newest external price")
        XCTAssertEqual(product.seenAt, KeepaClient.date(minute: 7_100_000))
        XCTAssertEqual(product.price, Decimal(string: "8.37"), "the saved price is not changed")

        // The same history read again (another device, or after the local log was lost) adds no rows.
        let again = KeepaHistoryUpdater(
            engine: engine, client: updater.client, log: InMemoryKeepaFetchLog())
        let second = try await again.updateIfDue(itemID: id)
        XCTAssertEqual(second, .reported(0))
        _ = try await engine.sync()
        let after = try await observations(engine, id)
        XCTAssertEqual(after.count, 2)

        // TEST-08: Keepa's prices are not this app's observations.
        let page = try await engine.observationsPage(itemID: id)
        XCTAssertEqual(page?.history.recorded, 0)
        XCTAssertEqual(page?.history.coverage, .tooFew)
        XCTAssertEqual(page?.external(online: true), .keepa(KeepaChart.url(asin: "B00NTCH52W", sourceURL: "https://www.amazon.co.uk/dp/B00NTCH52W")!))
    }

    private func observations(_ engine: SyncEngine, _ id: EntityID) async throws -> [PriceObservation] {
        try await engine.store.pool.read { db in
            try PriceObservation.fetchAll(
                db, sql: "SELECT * FROM price_observations WHERE item_id = ? ORDER BY observed_at", arguments: [id])
        }
    }

    private func details(_ engine: SyncEngine, _ id: EntityID) async throws -> ProductDetails {
        let row = try await engine.store.pool.read { db in try ProductDetails.fetchOne(db, key: id) }
        return try XCTUnwrap(row)
    }
}
