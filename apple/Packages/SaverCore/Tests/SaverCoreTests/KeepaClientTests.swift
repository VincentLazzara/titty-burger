import Foundation
import XCTest

@testable import SaverCore

/// WP-4.7 (SHOP-06, DEC-08, `05` "Amazon and Keepa"): with a mocked Keepa API, the history of a saved
/// Amazon item is queued as `external` reports on its product_details row; without a key no
/// request is made.
final class KeepaClientTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private let key = String(repeating: "k", count: 64)

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("Keepa-\(UUID().uuidString)")
        let transport = RecordingTransport(userID: EntityID(), recorder: Recorder())
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: transport.userID)
        engine = try SyncEngine(store: store, transport: transport, platform: .mac, deviceName: "mac")
    }

    override func tearDown() {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    func testKeepaMinutesAndPrices() {
        // Keepa's own example (Product.csv javadoc): minute 411180 is 1318510800000 ms.
        XCTAssertEqual(KeepaClient.date(minute: 411_180), Date(timeIntervalSince1970: 1_318_510_800))
        let us = KeepaStore.of(sourceURL: "https://www.amazon.com/dp/B09B8V1LZ3")
        XCTAssertEqual(us, KeepaStore(id: 1, currency: "USD"))
        XCTAssertEqual(us?.amount(4900), 49)
        let jp = KeepaStore.of(sourceURL: "https://www.amazon.co.jp/dp/B09B8V1LZ3")
        XCTAssertEqual(jp, KeepaStore(id: 5, currency: "JPY"))
        XCTAssertEqual(jp?.amount(4900), 4900, "yen have no smaller unit")
        XCTAssertEqual(KeepaStore.of(sourceURL: "https://www.amazon.co.uk/dp/X")?.id, 2)
        XCTAssertEqual(KeepaStore.of(sourceURL: "https://www.amazon.it/dp/X")?.id, 8, "7 is a retired store")
        XCTAssertNil(KeepaStore.of(sourceURL: "https://www.amazon.com.au/dp/X"), "a store Keepa does not track")
        XCTAssertNil(KeepaStore.of(sourceURL: "https://hibid.com/lot/1"))

        let url = KeepaClient.url(key: key, asin: "B09B8V1LZ3", store: us!)
        let query = URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!
        XCTAssertEqual(url.host(), "api.keepa.com")
        XCTAssertEqual(url.path(), "/product")
        XCTAssertEqual(
            Dictionary(uniqueKeysWithValues: query.map { ($0.name, $0.value!) }),
            ["key": key, "domain": "1", "asin": "B09B8V1LZ3", "history": "1", "days": "365"])
    }

    func testNoKeyMeansNoCalls() async throws {
        let item = try await seedAmazon()
        let api = MockKeepa()
        let updater = updater(api: api, key: nil)

        let outcome = try await updater.updateIfDue(itemID: item)
        XCTAssertEqual(outcome, .noKey)
        do {
            _ = try await updater.client.history(asin: "B09B8V1LZ3", store: KeepaStore(id: 1, currency: "USD"))
            XCTFail("no key must throw")
        } catch KeepaError.noKey {}
        XCTAssertEqual(api.calls, 0, "no request without a key")
        let queued = try await reports()
        XCTAssertTrue(queued.isEmpty)
    }

    func testHistoryIsReportedAsExternal() async throws {
        let item = try await seedAmazon()
        let api = MockKeepa(body: Self.answer(amazon: [411_180, 4900, 411_240, -1, 411_300, 4500]))
        let fetches = InMemoryKeepaFetchLog()
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        let updater = updater(api: api, key: key, log: fetches, now: start)

        let outcome = try await updater.updateIfDue(itemID: item)
        XCTAssertEqual(outcome, .reported(2), "the -1 (no offer) entry is not a price")
        XCTAssertEqual(api.calls, 1)
        let query = URLComponents(url: try XCTUnwrap(api.urls.first), resolvingAgainstBaseURL: false)!.queryItems!
        XCTAssertTrue(query.contains(URLQueryItem(name: "asin", value: "B09B8V1LZ3")), "the item's ASIN")
        XCTAssertTrue(query.contains(URLQueryItem(name: "key", value: key)))

        let ops = try await reports()
        XCTAssertEqual(ops.count, 2)
        for op in ops {
            XCTAssertEqual(op.entity, .productDetails)
            XCTAssertEqual(op.entityId, item)
        }
        let observations = ops.compactMap { op -> JSONMap? in
            if case let .object(map)? = op.fields["observation"] { return map }
            return nil
        }
        XCTAssertEqual(observations.map { $0["kind"] }, [.string("external"), .string("external")])
        XCTAssertEqual(observations.map { $0["source"] }, [.string("keepa"), .string("keepa")])
        XCTAssertEqual(observations.map { $0["status"] }, [.string("ok"), .string("ok")])
        XCTAssertEqual(
            observations.map { $0["fields"] },
            [
                .object(["price": .number(49), "currency": .string("USD")]),
                .object(["price": .number(45), "currency": .string("USD")]),
            ])
        XCTAssertEqual(
            observations.map { $0["observed_at"] },
            [.string(WireDate.string(KeepaClient.date(minute: 411_180))), .string(WireDate.string(KeepaClient.date(minute: 411_300)))])
        let store = KeepaStore(id: 1, currency: "USD")
        XCTAssertEqual(
            observations.map { $0["id"] },
            [411_180, 411_300].map {
                .string(SyncEngine.keepaObservationID(itemID: item, asin: "B09B8V1LZ3", store: store, minute: $0).string)
            })

        // Pushed through RemoteSyncTransport, an op carries the observation at the top level (02).
        let wire = try JSONSerialization.jsonObject(with: JSONEncoder().encode(PushChange(ops[0]))) as? [String: Any]
        XCTAssertEqual(wire?["entity"] as? String, "product_details")
        XCTAssertEqual(wire?["op"] as? String, "report")
        XCTAssertEqual((wire?["observation"] as? [String: Any])?["kind"] as? String, "external")

        // Another item (another user's, or a second save) with the same ASIN gets other ids: ids are global.
        XCTAssertNotEqual(
            SyncEngine.keepaObservationID(itemID: EntityID(), asin: "B09B8V1LZ3", store: store, minute: 411_180),
            SyncEngine.keepaObservationID(itemID: item, asin: "B09B8V1LZ3", store: store, minute: 411_180))

        // Within a day the item is not read again.
        let again = try await updater.updateIfDue(itemID: item)
        XCTAssertEqual(again, .notDue)
        XCTAssertEqual(api.calls, 1)

        // A day later Keepa answers with one new price: only that one is queued, under a stable id.
        api.body = Self.answer(amazon: [411_180, 4900, 411_300, 4500, 411_400, 4700])
        let later = self.updater(api: api, key: key, log: fetches, now: start.addingTimeInterval(KeepaHistoryUpdater.interval))
        let next = try await later.updateIfDue(itemID: item)
        XCTAssertEqual(next, .reported(1))
        let all = try await reports()
        XCTAssertEqual(all.count, 3)
    }

    func testFallsBackToTheNewSeriesAndLimitsPoints() throws {
        let store = KeepaStore(id: 5, currency: "JPY")
        let onlyNew = try KeepaClient.parse(
            Self.answer(amazon: [411_180, -1], new: [411_200, 3980]), status: 200, asin: "B09B8V1LZ3", store: store)
        XCTAssertEqual(onlyNew.points, [KeepaPoint(minute: 411_200, amount: 3980)], "Amazon does not sell it: new offers")
        XCTAssertEqual(onlyNew.tokensLeft, 1199)

        var many: [Int] = []
        for i in 0..<(KeepaClient.maxPoints + 50) { many += [500_000 + i, 1000 + i] }
        let capped = try KeepaClient.parse(Self.answer(amazon: many), status: 200, asin: "B09B8V1LZ3", store: store)
        XCTAssertEqual(capped.points.count, KeepaClient.maxPoints)
        XCTAssertEqual(capped.points.first?.minute, 500_050, "the newest points are kept")
    }

    func testErrorsAndUnknownProducts() async throws {
        let store = KeepaStore(id: 1, currency: "USD")
        func parse(_ json: String, _ status: Int) throws -> KeepaHistory {
            try KeepaClient.parse(Data(json.utf8), status: status, asin: "B09B8V1LZ3", store: store)
        }
        XCTAssertThrowsError(try parse(#"{"error":{"type":"invalidKey","message":"x"}}"#, 400)) {
            XCTAssertEqual($0 as? KeepaError, .invalidKey)
        }
        XCTAssertThrowsError(try parse(#"{"tokensLeft":-5,"refillIn":4200}"#, 429)) {
            XCTAssertEqual($0 as? KeepaError, .notEnoughTokens(refillIn: 4200))
        }
        XCTAssertThrowsError(try parse("{}", 402)) { XCTAssertEqual($0 as? KeepaError, .paymentRequired) }
        XCTAssertThrowsError(try parse("<html>", 500)) { XCTAssertEqual($0 as? KeepaError, .http(500)) }
        XCTAssertThrowsError(try parse("not json", 200)) { XCTAssertEqual($0 as? KeepaError, .badResponse) }
        XCTAssertEqual(try parse(#"{"tokensLeft":10,"products":[]}"#, 200).points, [], "an unknown ASIN has no history")

        // A failed read queues nothing and is tried again on the next view.
        let item = try await seedAmazon()
        let api = MockKeepa(body: Data(#"{"error":{"type":"invalidKey"}}"#.utf8), status: 400)
        let updater = updater(api: api, key: key)
        do {
            _ = try await updater.updateIfDue(itemID: item)
            XCTFail("an invalid key must throw")
        } catch KeepaError.invalidKey {}
        XCTAssertNil(updater.log.lastFetch(itemID: item))
        let queued = try await reports()
        XCTAssertTrue(queued.isEmpty)
    }

    func testOnlyAmazonProductsWithAnASINInAKeepaStore() async throws {
        let api = MockKeepa(body: Self.answer(amazon: [411_180, 4900]))
        let updater = updater(api: api, key: key)
        let noASIN = try await seedAmazon(asin: nil)
        let otherStore = try await seedAmazon(url: "https://www.amazon.com.au/dp/B09B8V1LZ3")
        let notAmazon = try await seedAmazon(site: "hibid", url: "https://hibid.com/lot/1")
        let trashed = try await seedAmazon()
        try await engine.delete(.items, id: trashed)
        for item in [noASIN, otherStore, notAmazon, trashed] {
            let outcome = try await updater.updateIfDue(itemID: item)
            XCTAssertEqual(outcome, .notTracked)
        }
        XCTAssertEqual(api.calls, 0)
    }

    func testKeychainStoreKeepsOneTrimmedKey() throws {
        let keys = KeychainKeepaKeyStore(service: "com.saver.keepa.tests.\(UUID().uuidString)")
        defer { try? keys.setKey(nil) }
        do {
            try keys.setKey("  \(key)\n")
        } catch let error as KeychainError where error.status == errSecMissingEntitlement || error.status == -25308 {
            throw XCTSkip("no keychain in this test host (\(error.status))")
        }
        XCTAssertEqual(try keys.key(), key)
        try keys.setKey("other")
        XCTAssertEqual(try keys.key(), "other")
        try keys.setKey("   ")
        XCTAssertNil(try keys.key())
        XCTAssertFalse(keys.hasKey)
    }

    // MARK: - Helpers

    private func reports() async throws -> [OutboxEntry] {
        try await engine.outbox().filter { $0.op == .report }
    }

    private func updater(
        api: MockKeepa, key: String?, log: InMemoryKeepaFetchLog = InMemoryKeepaFetchLog(), now: Date = Date()
    ) -> KeepaHistoryUpdater {
        let client = KeepaClient(keys: InMemoryKeepaKeyStore(key: key), transport: api.transport)
        return KeepaHistoryUpdater(engine: engine, client: client, log: log, now: { now })
    }

    private func seedAmazon(
        site: String = "amazon", asin: String? = "B09B8V1LZ3", url: String = "https://www.amazon.com/dp/B09B8V1LZ3?th=1"
    ) async throws -> EntityID {
        let id = EntityID()
        try await engine.write(
            .items, id: id, fields: ["type": .string("product"), "title": .string("Echo Dot"), "source_url": .string(url)])
        var fields: JSONMap = ["site": .string(site), "price": .number(79.99), "currency": .string("USD")]
        if let asin { fields["listing_id"] = .string(asin) }
        try await engine.write(.productDetails, id: id, fields: fields)
        return id
    }

    /// A Keepa product answer: `csv[0]` Amazon, `csv[1]` new offers, as flat minute-price pairs.
    static func answer(amazon: [Int], new: [Int]? = nil) -> Data {
        let csv: [Any] = [amazon, new.map { $0 as Any } ?? NSNull()]
        let body: [String: Any] = [
            "timestamp": 1_800_000_000_000, "tokensLeft": 1199, "refillIn": 51_000, "refillRate": 20,
            "products": [["asin": "B09B8V1LZ3", "domainId": 1, "csv": csv]],
        ]
        return try! JSONSerialization.data(withJSONObject: body)
    }
}

/// Keepa's API as the tests answer it; counts the requests.
final class MockKeepa: @unchecked Sendable {
    private let lock = NSLock()
    private var _calls = 0
    private var _urls: [URL] = []
    private var _body: Data
    let status: Int

    init(body: Data = Data(), status: Int = 200) {
        _body = body
        self.status = status
    }

    var calls: Int { lock.withLock { _calls } }
    var urls: [URL] { lock.withLock { _urls } }
    var body: Data {
        get { lock.withLock { _body } }
        set { lock.withLock { _body = newValue } }
    }

    var transport: KeepaTransport {
        { [self] url in
            lock.withLock {
                _calls += 1
                _urls.append(url)
                return (_body, status)
            }
        }
    }
}
