import AppKit
import Foundation
import SaverCore
import XCTest

@testable import SaverMac

/// WP-6.3 on the Mac: a catalog address from the Track Auction field, paste or drop goes to the
/// auction tracker (the app's adapter bundle says it is a catalog); a lot address still goes to
/// Track Listing; other links go to Import. No page is loaded.
@MainActor
final class TrackAuctionTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("TrackAuctionTests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        engine = try SyncEngine(store: store, transport: OfflineTransport(), platform: .mac, deviceName: "Auction Mac")
    }

    override func tearDown() async throws {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    func testTheFieldReadsACatalogAddress() {
        XCTAssertEqual(
            TrackListingInput.urls(in: " https://laughlin.hibid.com/catalog/701234/fall-estate \n").map(\.absoluteString),
            ["https://laughlin.hibid.com/catalog/701234/fall-estate"])
        XCTAssertEqual(TrackerIDs.catalogAuctionID(URL(string: "https://laughlin.hibid.com/catalog/701234/x")!), "701234")
    }

    func testCatalogsGoToTheTrackerAndLotsToTrackListing() async throws {
        let service = CatalogRefreshService.shared
        XCTAssertNotNil(service.puller(for: engine), "adapters.bundle.js is in the app")
        let catalog = try XCTUnwrap(URL(string: "https://bigredauctions.hibid.com/catalog/512398/spring-sale"))
        let lot = try XCTUnwrap(URL(string: "https://hibid.com/lot/322566408/kitchenaid-mixer-with-cover"))
        let article = try XCTUnwrap(URL(string: "https://news.example/catalog/1"))
        let isCatalog = await service.isCatalog(catalog, engine: engine)
        XCTAssertTrue(isCatalog)
        let lotIsCatalog = await service.isCatalog(lot, engine: engine)
        XCTAssertFalse(lotIsCatalog)
        let articleIsCatalog = await service.isCatalog(article, engine: engine)
        XCTAssertFalse(articleIsCatalog, "a /catalog/ path on a site without a catalog reader")
        let filler = try XCTUnwrap(TrackListingService.shared.filler(for: engine))
        let site = try await filler.match(catalog)
        XCTAssertNil(site, "Track Listing does not take catalog addresses")
    }

    func testAuctionsIsASidebarDestinationWithoutItems() {
        XCTAssertEqual(LibraryScope.shopping, [.auctions, .plan], "WP-7.3 adds the Priority List")
        XCTAssertEqual(LibraryScope.auctions.identifier, "sidebar.auctions")
        XCTAssertTrue(LibraryFeatures.all.contains { $0 is AuctionsFeature })
    }
}
