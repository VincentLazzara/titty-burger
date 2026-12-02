import Foundation
import XCTest

@testable import SaverCore

/// WP-6.3: every case of `tools/fixtures/catalog-cadence-cases.json`, and the pickup line parser.
@MainActor
final class CatalogCadenceTests: XCTestCase {
    struct Fixture: Decodable {
        struct Case: Decodable {
            var name: String
            var endsInSeconds: Double?
            var sinceLastSeconds: Double?
            var hidden: Bool
            var state: String
            var failedSecondsAgo: Double?
            var expectDue: Bool
            var expectIntervalSeconds: Double?
        }

        var cases: [Case]
    }

    func testEveryCadenceCase() throws {
        let file = AdapterBundleTests.repository.appendingPathComponent("tools/fixtures/catalog-cadence-cases.json")
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        let fixture = try decoder.decode(Fixture.self, from: Data(contentsOf: file))
        XCTAssertGreaterThanOrEqual(fixture.cases.count, 10)
        let now = Date(timeIntervalSince1970: 1_790_000_000)
        for item in fixture.cases {
            let ends = item.endsInSeconds.map { now.addingTimeInterval($0) }
            XCTAssertEqual(
                CatalogCadence.interval(now: now, endsAt: ends), item.expectIntervalSeconds, "\(item.name): interval")
            XCTAssertEqual(
                CatalogCadence.isDue(
                    now: now, endsAt: ends, lastPulledAt: item.sinceLastSeconds.map { now.addingTimeInterval(-$0) },
                    hidden: item.hidden, state: AuctionTrackState(rawValue: item.state),
                    lastFailedAt: item.failedSecondsAgo.map { now.addingTimeInterval(-$0) }),
                item.expectDue, "\(item.name): due")
        }
    }

    func testPickupLines() throws {
        let zone = try XCTUnwrap(TimeZone(identifier: "America/New_York"))
        let reference = try XCTUnwrap(WireDate.date("2026-10-12T23:00:00Z"))
        func start(_ text: String) -> String? {
            PickupText.start(text, reference: reference, zone: zone).map(WireDate.string)
        }
        XCTAssertEqual(start("Thursday, October 15th from 1-6PM"), "2026-10-15T17:00:00.000Z")
        XCTAssertEqual(start("Pickup Oct 14 at 9:30 AM - noon"), "2026-10-14T13:30:00.000Z")
        XCTAssertEqual(start("Saturday, October 17 9AM-12PM"), "2026-10-17T13:00:00.000Z")
        XCTAssertEqual(start("January 3rd from 10-2"), "2027-01-03T15:00:00.000Z", "after the end: next year")
        XCTAssertNil(start("Pickup by appointment"))
        XCTAssertNil(start("October 15th or October 16th"), "two dates: unsure")
    }

    func testTrackerIDsMatchTheSharedFixture() throws {
        let file = AdapterBundleTests.repository.appendingPathComponent("tools/fixtures/uuid-namespaces.json")
        let object = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
        let namespaces = object["namespaces"] as! [String: String]
        XCTAssertEqual(namespaces["NS_AUCTION"], TrackerIDs.auctionNamespace.uuidString.lowercased())
        XCTAssertEqual(namespaces["NS_AUCTION_LOT"], TrackerIDs.lotNamespace.uuidString.lowercased())
        for item in object["cases"] as! [[String: String]] where item["namespace"]!.hasPrefix("NS_AUCTION") {
            let namespace = item["namespace"] == "NS_AUCTION" ? TrackerIDs.auctionNamespace : TrackerIDs.lotNamespace
            XCTAssertEqual(
                TagRules.uuidV5(namespace: namespace, name: item["name"]!).uuidString.lowercased(), item["uuid"])
        }
        XCTAssertEqual(TrackerIDs.catalogAuctionID(URL(string: "https://laughlin.hibid.com/catalog/701234/fall")!), "701234")
        XCTAssertNil(TrackerIDs.catalogAuctionID(URL(string: "https://hibid.com/lot/701234/x")!))
    }
}
