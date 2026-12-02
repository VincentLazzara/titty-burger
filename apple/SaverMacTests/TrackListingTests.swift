import AppKit
import CryptoKit
import Foundation
import ImageIO
import SaverCore
import UniformTypeIdentifiers
import SwiftUI
import XCTest

@testable import SaverMac

/// WP-3.10 on the Mac: URLs from the Track Listing field, Paste and a `.webloc` drop; the app's
/// copy of the adapter bundle splits listings from other links (Import keeps those); a tracked page
/// is read in the app; the listing section shows values, "Unknown", edits and failure reasons.
/// Pasteboards are private named ones; pages come from a loopback server.
@MainActor
final class TrackListingTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var pasteboards: [NSPasteboard] = []

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("TrackListingTests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        engine = try SyncEngine(store: store, transport: OfflineTransport(), platform: .mac, deviceName: "Track Mac")
    }

    override func tearDown() async throws {
        await TrackListingService.shared.filler?.waitUntilIdle()
        for board in pasteboards { board.releaseGlobally() }
        pasteboards = []
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - Input

    func testURLsFromTheField() {
        let text = """
            https://hibid.com/lot/1/chair
            https://www.liveauctioneers.com/item/2_clock, notes ftp://files.example/x
            <https://hibid.com/lot/1/chair> https://www.proxibid.com/a/lotInformation/3
            """
        XCTAssertEqual(
            TrackListingInput.urls(in: text).map(\.absoluteString),
            [
                "https://hibid.com/lot/1/chair", "https://www.liveauctioneers.com/item/2_clock",
                "https://www.proxibid.com/a/lotInformation/3",
            ])
        XCTAssertEqual(TrackListingInput.urls(in: "hibid lot 1"), [])
    }

    func testWeblocGivesItsAddress() throws {
        let webloc = root.appendingPathComponent("Lot.webloc")
        let plist = try PropertyListSerialization.data(
            fromPropertyList: ["URL": "https://hibid.com/lot/9/lamp"], format: .xml, options: 0)
        try plist.write(to: webloc)
        XCTAssertEqual(TrackListingInput.webloc(webloc)?.absoluteString, "https://hibid.com/lot/9/lamp")
        let text = root.appendingPathComponent("notes.txt")
        try Data("https://hibid.com/lot/9/lamp".utf8).write(to: text)
        XCTAssertNil(TrackListingInput.webloc(text))
    }

    func testPasteAndDropReadOnlyWebAddresses() throws {
        let link = pasteboard()
        let item = NSPasteboardItem()
        item.setString("https://hibid.com/lot/5/vase", forType: .URL)
        item.setString("Vase | HiBid", forType: NSPasteboard.PasteboardType("public.url-name"))
        link.writeObjects([item])
        let url = try XCTUnwrap(URL(string: "https://hibid.com/lot/5/vase"))
        XCTAssertEqual(TrackListingInput.read(link), [.init(url: url, fallback: .webLink(url, title: "Vase | HiBid"))])

        let text = pasteboard()
        text.setString("  https://hibid.com/lot/5/vase\n", forType: .string)
        XCTAssertEqual(TrackListingInput.read(text), [.init(url: url, fallback: .webLink(url, title: nil))])

        let words = pasteboard()
        words.setString("see https://hibid.com/lot/5/vase", forType: .string)
        XCTAssertEqual(TrackListingInput.read(words), [], "text with words stays text for Import")

        let webloc = root.appendingPathComponent("Vase.webloc")
        try PropertyListSerialization.data(fromPropertyList: ["URL": url.absoluteString], format: .xml, options: 0)
            .write(to: webloc)
        let drop = pasteboard()
        drop.writeObjects([webloc as NSURL])
        XCTAssertEqual(TrackListingInput.read(drop), [.init(url: url, fallback: .file(webloc))])

        let other = root.appendingPathComponent("photo.txt")
        try Data("x".utf8).write(to: other)
        let mixed = pasteboard()
        mixed.writeObjects([webloc as NSURL, other as NSURL])
        XCTAssertEqual(TrackListingInput.read(mixed), [], "other files go to Import with the webloc")

        let image = pasteboard()
        image.declareTypes([.png, .URL], owner: nil)
        image.setData(Self.png, forType: .png)
        image.setString(url.absoluteString, forType: .URL)
        XCTAssertEqual(TrackListingInput.read(image), [], "image data is an image import")
        XCTAssertTrue(TrackListingInput.mayHoldLinks(text))
    }

    // MARK: - Registry in the app

    func testAppBundleSplitsListingsFromOtherLinks() async throws {
        let filler = try XCTUnwrap(TrackListingService.shared.filler(for: engine), "adapters.bundle.js is in the app")
        let hibid = try XCTUnwrap(URL(string: "https://hibid.com/lot/322566408/kitchenaid-mixer-with-cover"))
        let la = try XCTUnwrap(URL(string: "https://www.liveauctioneers.com/item/239806168_clock"))
        let article = try XCTUnwrap(URL(string: "https://news.example/story"))
        let candidates = [hibid, article, la].map { TrackListingInput.Candidate(url: $0, fallback: .webLink($0, title: nil)) }
        let split = await TrackListingService.partition(candidates) { (try? await filler.match($0)) != nil }
        XCTAssertEqual(split.listings, [hibid, la])
        XCTAssertEqual(split.others, [.webLink(article, title: nil)])
        let site = try await filler.match(hibid)
        XCTAssertEqual(site, .hibid)
    }

    func testTrackedPageIsReadInTheApp() async throws {
        let server = try ListingFixtureServer()
        try await server.start()
        defer { server.stop() }
        server.set(
            "/lots/7",
            .html(
                """
                <html><head><title>Lot 7: Oak chair</title></head><body>
                <h1>Lot 7: Oak chair</h1><div class="lot-images"><img src="/img/chair.png" width="600" height="400"></div>
                <p>Current bid: US$40</p><p>3 bids</p></body></html>
                """))
        server.set("/img/chair.png", .init(contentType: "image/png", body: Self.png))

        let url = server.url("/lots/7")
        let tracked = await TrackListingService.shared.track([url], engine: engine)
        XCTAssertTrue(tracked)
        let items = try await engine.rows(.items)
        let item = try XCTUnwrap(items.first)
        let id = try XCTUnwrap(item["id"]?.stringValue.flatMap(EntityID.init))
        await TrackListingService.shared.filler?.waitUntilIdle()

        let summary = try await engine.listingSummary(itemID: id)
        let values = try XCTUnwrap(summary)
        XCTAssertEqual(values.fill, .done)
        XCTAssertEqual(values.currentBid, ListingResult.Money(amount: 40, currency: "USD"))
        let rows = TrackListingText.rows(values)
        XCTAssertEqual(rows.first { $0.id == "currentBid" }?.value, Double(40).formatted(.currency(code: "USD")))
        XCTAssertEqual(rows.first { $0.id == "bids" }?.value, "3")
        XCTAssertNil(rows.first { $0.id == "ends" }?.value, "a missing end time shows Unknown")
        let saved = try await engine.row(.items, id: id)
        XCTAssertEqual(saved?["title"]?.stringValue, "Lot 7: Oak chair")
        XCTAssertNotEqual(saved?["cover_asset_id"] ?? .null, .null, "the cover bytes are in the blob store")
        // The inspector section starts its model when it appears, and then shows.
        let found = await RenderedIdentifiers.of(ListingSection(itemID: id, engine: engine), size: CGSize(width: 320, height: 400))
        XCTAssertTrue(found.contains("listing.section"), "\(found.sorted())")
    }

    // MARK: - Section texts

    func testRowsShowUnknownEditsAndFailureReasons() {
        var summary = ListingSummary()
        summary.isAuction = true
        summary.hasValues = true
        summary.currentBid = .init(amount: 100, currency: nil)
        summary.endsAt = Date(timeIntervalSince1970: 1_791_000_000)
        summary.timeZoneAssumed = true
        summary.house = "Smith Auctions"
        summary.edited = ["house"]
        let rows = TrackListingText.rows(summary, now: Date(timeIntervalSince1970: 1_790_900_000))
        XCTAssertEqual(rows.first { $0.id == "currentBid" }?.value, "100 (currency not stated)")
        XCTAssertEqual(rows.first { $0.id == "ends" }?.note, TrackListingText.timeZoneNotStated)
        XCTAssertEqual(rows.first { $0.id == "house" }?.note, TrackListingText.editedByYou)
        XCTAssertNil(rows.first { $0.id == "lot" }?.value)
        XCTAssertNil(rows.first { $0.id == "pickup" }?.value)

        var product = ListingSummary()
        product.price = .init(amount: 129, currency: "EUR")
        XCTAssertEqual(TrackListingText.rows(product).map(\.id), ["price", "shop"])

        let failures: [ListingReadFailure?] = [.http(403), .challenge, .noValues, .network, .adapter("x"), nil]
        let reasons = Set(failures.map(TrackListingText.reason))
        XCTAssertEqual(reasons.count, failures.count - 1, "adapter errors and unknown codes share one text")
        XCTAssertTrue(TrackListingText.reason(.http(403)).contains("403"))
    }

    // MARK: - Helpers

    private func pasteboard() -> NSPasteboard {
        let board = NSPasteboard(name: NSPasteboard.Name("TrackListingTests-\(UUID().uuidString)"))
        board.clearContents()
        pasteboards.append(board)
        return board
    }

    static let png: Data = {
        let context = CGContext(
            data: nil, width: 40, height: 30, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.setFillColor(red: 0.2, green: 0.5, blue: 0.3, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: 40, height: 30))
        let data = NSMutableData()
        let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, context.makeImage()!, nil)
        CGImageDestinationFinalize(destination)
        return data as Data
    }()
}
