import Foundation
import XCTest

@testable import SaverCore

/// WP-3.8, SHOP-02: haversine values, miles or kilometers by locale, blank without positions, and
/// the geocoding queue (one request at a time, cached, backs off). The geocoder is a fake.
final class DistanceTests: XCTestCase {
    private let london = Coordinate(latitude: 51.5074, longitude: -0.1278)
    private let paris = Coordinate(latitude: 48.8566, longitude: 2.3522)
    private let us = Locale(identifier: "en_US")
    private let de = Locale(identifier: "de_DE")

    // MARK: - Haversine and text

    func testHaversine() {
        XCTAssertEqual(london.meters(to: paris), 343_500, accuracy: 1_500)
        XCTAssertEqual(london.meters(to: london), 0, accuracy: 0.001)
        XCTAssertEqual(london.meters(to: paris), paris.meters(to: london), accuracy: 0.001)
        let equator = Coordinate(latitude: 0, longitude: 0)
        XCTAssertEqual(equator.meters(to: Coordinate(latitude: 0, longitude: 1)), 111_195, accuracy: 10)
        XCTAssertEqual(
            Coordinate(latitude: 0, longitude: 0).meters(to: Coordinate(latitude: 0, longitude: 180)), 20_015_087,
            accuracy: 100, "antipodes: half the circumference")
        XCTAssertEqual(Coordinate(latitude: 90, longitude: 0).meters(to: Coordinate(latitude: -90, longitude: 0)), 20_015_087, accuracy: 100)
    }

    func testUnitsByLocale() throws {
        let twelveMiles = 12 * DistanceText.metersPerMile
        XCTAssertEqual(DistanceText.text(meters: twelveMiles, locale: us), "~12 mi")
        XCTAssertEqual(DistanceText.text(meters: twelveMiles, locale: Locale(identifier: "en_GB")), "~12 mi")
        XCTAssertEqual(DistanceText.text(meters: 19_312, locale: de), "~19 km")
        XCTAssertEqual(DistanceText.text(meters: 19_312, locale: Locale(identifier: "en_CA")), "~19 km")
        XCTAssertEqual(DistanceText.text(meters: 1_500_000, locale: us), "~932 mi")
        XCTAssertEqual(DistanceText.text(meters: 1_500_000, locale: de), "~1.500 km")
        XCTAssertEqual(DistanceText.text(meters: 120, locale: us), "<1 mi")
        XCTAssertEqual(DistanceText.text(meters: 120, locale: de), "<1 km")
        XCTAssertEqual(DistanceText.text(home: london, pickup: paris, locale: de), "~344 km")
        XCTAssertEqual(DistanceText.text(home: london, pickup: paris, locale: us), "~213 mi")
    }

    func testBlankWithoutCoordinates() {
        XCTAssertNil(DistanceText.text(home: nil, pickup: paris, locale: us))
        XCTAssertNil(DistanceText.text(home: london, pickup: nil, locale: us))
        XCTAssertNil(DistanceText.text(home: nil, pickup: nil, locale: us))
        XCTAssertNil(Coordinate(latitude: 51.5, longitude: nil))
        XCTAssertNil(Coordinate(latitude: nil, longitude: 2))
        XCTAssertNil(Coordinate(latitude: 91 as Double?, longitude: 0 as Double?), "not a place on Earth")
        XCTAssertNil(Coordinate(latitude: 0 as Double?, longitude: -181 as Double?))
        XCTAssertNotNil(Coordinate(latitude: 0 as Double?, longitude: 0 as Double?))
    }

    // MARK: - Queue

    func testNormalizeAddress() {
        XCTAssertEqual(GeocodingQueue.normalize("  12 Main St,\n  Springfield  IL "), "12 main st springfield il")
        XCTAssertEqual(GeocodingQueue.normalize("Zürich"), GeocodingQueue.normalize("zurich"))
        XCTAssertNil(GeocodingQueue.normalize("  , \n"))
    }

    func testQueueCachesByNormalizedAddress() async throws {
        let fake = FakeGeocoder(["12 main st springfield": paris])
        let queue = GeocodingQueue(geocoder: fake, clock: { Date() }, sleep: { _ in })
        let first = try await queue.coordinate(of: "12 Main St, Springfield")
        let second = try await queue.coordinate(of: "  12 main st  springfield ")
        XCTAssertEqual(first, paris)
        XCTAssertEqual(second, paris)
        let none = try await queue.coordinate(of: "Nowhere")
        let noneAgain = try await queue.coordinate(of: "nowhere")
        XCTAssertNil(none)
        XCTAssertNil(noneAgain)
        let blank = try await queue.coordinate(of: " ")
        XCTAssertNil(blank)
        XCTAssertEqual(fake.calls.count, 2, "one request per distinct address; a miss is cached; blank asks nothing")
    }

    func testQueueRunsOneRequestAtATime() async throws {
        let fake = FakeGeocoder(["a": london, "b": paris, "c": london], delay: 0.03)
        let slept = Locked<[TimeInterval]>([])
        let queue = GeocodingQueue(
            geocoder: fake, timing: .init(minInterval: 2), clock: { Date() }, sleep: { interval in slept.mutate { $0.append(interval) } })
        await withTaskGroup(of: Void.self) { group in
            for key in ["a", "b", "c"] { group.addTask { _ = try? await queue.coordinate(of: key) } }
        }
        XCTAssertEqual(fake.calls.count, 3)
        XCTAssertEqual(fake.maxConcurrent, 1)
        XCTAssertEqual(slept.value.count, 2, "a pause before every request but the first")
        XCTAssertTrue(slept.value.allSatisfy { $0 > 1.5 && $0 <= 2 })
    }

    func testQueueBacksOffAfterAFailure() async throws {
        let fake = FakeGeocoder(["a": paris], failures: 1)
        let now = Locked(Date(timeIntervalSince1970: 1_800_000_000))
        let queue = GeocodingQueue(
            geocoder: fake, timing: .init(minInterval: 0, firstBackoff: 30, maxBackoff: 600), clock: { now.value }, sleep: { _ in })
        do {
            _ = try await queue.coordinate(of: "a")
            XCTFail("the first request fails")
        } catch is FakeGeocoder.Failure {}
        do {
            _ = try await queue.coordinate(of: "a")
            XCTFail("waits")
        } catch let error as GeocodingError {
            XCTAssertEqual(error, .backingOff(until: now.value.addingTimeInterval(30)))
        }
        XCTAssertEqual(fake.calls.count, 1, "no request during the wait")
        now.mutate { $0.addTimeInterval(31) }
        let place = try await queue.coordinate(of: "a")
        XCTAssertEqual(place, paris)
    }

    func testQueueKeepsFoundPlacesBetweenLaunches() async throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("geo-\(UUID().uuidString).json")
        defer { try? FileManager.default.removeItem(at: file) }
        let first = GeocodingQueue(geocoder: FakeGeocoder(["a": paris]), cacheFile: file, sleep: { _ in })
        _ = try await first.coordinate(of: "A")
        let fake = FakeGeocoder([:])
        let second = GeocodingQueue(geocoder: fake, cacheFile: file, sleep: { _ in })
        let place = try await second.coordinate(of: "a")
        XCTAssertEqual(place, paris)
        XCTAssertTrue(fake.calls.isEmpty)
    }

    // MARK: - Items

    func testPickupPositionsAreStoredAndCleared() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("Distance-\(UUID().uuidString)")
        var transport = RecordingTransport(userID: EntityID(), recorder: Recorder())
        transport.feed = PullFeed()
        let store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: transport.userID)
        let engine = try SyncEngine(store: store, transport: transport, platform: .mac, deviceName: "mac")
        defer {
            try? store.close()
            try? FileManager.default.removeItem(at: root)
        }
        let lot = EntityID(), bare = EntityID(), nowhere = EntityID()
        for (id, pickup) in [(lot, "Dock 4, Springfield"), (bare, nil), (nowhere, "Nowhere")] {
            try await engine.write(.items, id: id, fields: ["type": .string("auction"), "title": .string("Lot")])
            var fields: JSONMap = ["kind": .string("timed")]
            if let pickup { fields["pickup_location"] = .string(pickup) }
            try await engine.write(.auctionDetails, id: id, fields: fields)
        }
        let fake = FakeGeocoder(["dock 4 springfield": paris, "nowhere": nil])
        let queue = GeocodingQueue(geocoder: fake, sleep: { _ in })

        let homeBefore = try await engine.geocodeHome(using: queue)
        XCTAssertNil(homeBefore, "no home address")
        try await engine.write(.userSettings, id: engine.userID, fields: ["home_label": .string("1 Home Rd")])
        let unfound = try await engine.geocodeHome(using: queue)
        XCTAssertNil(unfound)
        let homeFake = FakeGeocoder(["1 home rd": london])
        let home = try await engine.geocodeHome(using: GeocodingQueue(geocoder: homeFake, sleep: { _ in }))
        XCTAssertEqual(home, london)
        let storedHome = try await engine.homeCoordinate()
        XCTAssertEqual(storedHome, london)

        let stored = try await engine.geocodePickups(using: queue)
        XCTAssertEqual(stored, 1, "the item without a pickup text and the one the service cannot find stay blank")
        let record = try await XCTUnwrapAsync(try await engine.listingRecord(itemID: lot))
        XCTAssertEqual(record.pickupCoordinate, paris)
        XCTAssertEqual(record.distanceText(home: london, locale: de), "~344 km")
        let text = try await engine.pickupDistance(itemID: lot, locale: de)
        XCTAssertEqual(text, "~344 km")
        let none = try await engine.pickupDistance(itemID: bare, locale: de)
        XCTAssertNil(none)

        try await engine.setListingValue(.text("Elsewhere"), for: .pickupLocation, itemID: lot)
        let cleared = try await XCTUnwrapAsync(try await engine.listingRecord(itemID: lot))
        XCTAssertNil(cleared.pickupCoordinate, "a new pickup place clears the old position")
        let blank = try await engine.pickupDistance(itemID: lot, locale: de)
        XCTAssertNil(blank)
        let pending = try await engine.pickupsWithoutPosition()
        XCTAssertTrue(pending.contains { $0.itemID == lot && $0.address == "Elsewhere" })
    }
}

private final class Locked<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Value
    init(_ value: Value) { stored = value }
    var value: Value { lock.withLock { stored } }
    func mutate(_ body: (inout Value) -> Void) { lock.withLock { body(&stored) } }
}

private final class FakeGeocoder: AddressGeocoder, @unchecked Sendable {
    struct Failure: Error {}
    private let lock = NSLock()
    private let places: [String: Coordinate?]
    private let delay: TimeInterval
    private var failures: Int
    private var running = 0
    private(set) var maxConcurrent = 0
    private(set) var calls: [String] = []

    init(_ places: [String: Coordinate?], delay: TimeInterval = 0, failures: Int = 0) {
        self.places = places
        self.delay = delay
        self.failures = failures
    }

    func coordinate(of address: String) async throws -> Coordinate? {
        let failing = lock.withLock {
            calls.append(address)
            running += 1
            maxConcurrent = max(maxConcurrent, running)
            defer { if failures > 0 { failures -= 1 } }
            return failures > 0
        }
        if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
        lock.withLock { running -= 1 }
        if failing { throw Failure() }
        return places[GeocodingQueue.normalize(address) ?? ""] ?? nil
    }
}
