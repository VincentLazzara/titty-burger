import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-6.4: suggested attributes through `assistant-tag` (a fake transport here). They go into
/// `attributes` only: never item tags or the user's overrides; an override wins; a re-read of the
/// catalog keeps them; the month's cap stops a run.
final class AttributeTaggingTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private let auctionID = TrackerIDs.auctionID(site: .hibid, siteAuctionID: "778664")

    final class FakeTransport: AssistantTransport, @unchecked Sendable {
        let lock = NSLock()
        var bodies: [[String: Any]] = []
        var status = 200
        var answer: [String: Any] = [
            "status": "ok",
            "attributes": [
                "category": "side table", "room": "living", "style": ["mid-century"], "finish": ["walnut"],
                "color": ["brown"], "visual_weight": 2, "junk": false, "wish_suggested": false, "confidence": 0.9,
                "model": "claude-haiku-5-5", "tagged_at": "2026-10-16T12:00:00.000Z",
            ],
        ]

        func post(_ function: String, body: Data) async throws -> (status: Int, data: Data) {
            let object = try JSONSerialization.jsonObject(with: body) as! [String: Any]
            let status = record(object)
            var reply: [String: Any] = answer
            if status != 200 {
                let code = status == 402 ? "budget_exhausted" : "x"
                reply = ["error": code]
            }
            return (status, try JSONSerialization.data(withJSONObject: reply))
        }

        private func record(_ object: [String: Any]) -> Int {
            lock.lock()
            defer { lock.unlock() }
            bodies.append(object)
            return status
        }
    }

    struct FakeImages: ImageLoading {
        let png: Data
        func data(from url: URL) async throws -> Data {
            guard url.host() == "cdn.hibid.com" else { throw URLError(.badURL) }
            return png
        }
    }

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("tagging-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "Test Mac")
        try await engine.trackAuction(
            url: URL(string: "https://hibid.com/catalog/778664")!, site: .hibid, siteAuctionID: "778664")
    }

    override func tearDown() async throws {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    private func page(_ lots: [(String, String)]) -> AuctionCatalogPage {
        AuctionCatalogPage(
            site: .hibid, url: "https://hibid.com/catalog/778664", siteAuctionId: "778664", page: 1, pageSize: 100,
            total: lots.count, hasMore: false, auction: nil,
            lots: lots.map { id, title in
                AuctionCatalogPage.Lot(
                    siteLotId: id, lotNumber: id, url: "https://hibid.com/lot/\(id)", title: title, description: nil,
                    imageUrls: ["https://cdn.hibid.com/\(id).jpg", "https://cdn.hibid.com/\(id)b.jpg",
                                "https://cdn.hibid.com/\(id)c.jpg"],
                    category: nil, estimateLow: nil, estimateHigh: nil, currentBid: nil, bidCount: 0, endsAt: nil,
                    tzAssumed: false, status: .open)
            })
    }

    private static func png() -> Data {
        let context = CGContext(
            data: nil, width: 1600, height: 1200, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.setFillColor(CGColor(red: 0.5, green: 0.3, blue: 0.1, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 1600, height: 1200))
        let out = NSMutableData()
        let destination = CGImageDestinationCreateWithData(out, "public.png" as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, context.makeImage()!, nil)
        CGImageDestinationFinalize(destination)
        return out as Data
    }

    func testTagsUntaggedLotsWithTwoSmallImagesAndWritesOnlyAttributes() async throws {
        let ids = try await engine.commitCatalogPage(auctionID: auctionID, page: page([("1", "Walnut table"), ("2", "Lamp")]))
        let transport = FakeTransport()
        let tagger = AttributeTagger(
            engine: engine, client: AssistantClient(transport: transport), images: FakeImages(png: Self.png()))
        let before = try await engine.outbox().count
        let count = await tagger.tagLots(ids)
        XCTAssertEqual(count, 2)
        XCTAssertEqual(transport.bodies.count, 2)
        let images = try XCTUnwrap(transport.bodies.first?["images"] as? [[String: String]])
        XCTAssertEqual(images.count, AttributeTagger.maxImages, "at most two images")
        let small = try XCTUnwrap(Data(base64Encoded: images[0]["data"]!))
        let source = CGImageSourceCreateWithData(small as CFData, nil)!
        let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as! [CFString: Any]
        XCTAssertLessThanOrEqual(props[kCGImagePropertyPixelWidth] as! Int, 512)
        XCTAssertEqual(images[0]["media_type"], "image/jpeg")
        XCTAssertNil(transport.bodies.first?["image_urls"], "listing image URLs never reach the server")

        let ops = try await engine.outbox().dropFirst(before)
        XCTAssertEqual(Set(ops.map(\.entity)), [.auctionLots])
        XCTAssertEqual(Set(ops.flatMap(\.fields.keys)), ["attributes"], "never tags, overrides or listing values")
        let lot = try await engine.row(.auctionLots, id: ids[0])
        XCTAssertEqual(lot?["attributes"]?.objectValue?["category"], .string("side table"))
        XCTAssertNil(lot?["attributes"]?.objectValue?["rug"], "a key the suggestion lacks is removed")

        let again = await tagger.tagLots(ids)
        XCTAssertEqual(again, 0, "tagged lots are not asked again")
        let forced = await tagger.tagLots([ids[0]], force: true)
        XCTAssertEqual(forced, 1, "Suggest Again asks again")
    }

    func testOverrideWinsAndACatalogReReadKeepsTheSuggestions() async throws {
        let ids = try await engine.commitCatalogPage(auctionID: auctionID, page: page([("1", "Walnut table")]))
        let tagger = AttributeTagger(
            engine: engine, client: AssistantClient(transport: FakeTransport()), images: FakeImages(png: Self.png()))
        await tagger.tagLots(ids)
        try await engine.write(.auctionLots, id: ids[0], fields: ["user_overrides": .object(["category": .string("nightstand")])])
        try await engine.commitCatalogPage(auctionID: auctionID, page: page([("1", "Walnut table, read again")]))
        await tagger.tagLots(ids, force: true)
        let lot = try await engine.store.pool.read { db in try AuctionLot.fetchOne(db, key: ids[0]) }!
        let effective = EffectiveAttributes(suggested: lot.attributes, overrides: lot.userOverrides)
        XCTAssertEqual(effective.text(AttributeKey.category), "nightstand", "the user's value wins")
        XCTAssertTrue(effective.isOverride(AttributeKey.category))
        XCTAssertEqual(effective.text(AttributeKey.room), "living")
        XCTAssertEqual(lot.title, "Walnut table, read again")
        XCTAssertEqual(lot.attributes?["category"], .string("side table"))
        let tags = try await engine.rows(.itemTags)
        XCTAssertTrue(tags.isEmpty)
    }

    func testTheMonthlyCapStopsTheRun() async throws {
        let ids = try await engine.commitCatalogPage(
            auctionID: auctionID, page: page((1...12).map { ("\($0)", "Lot \($0)") }))
        let transport = FakeTransport()
        transport.status = 402
        let tagger = AttributeTagger(
            engine: engine, client: AssistantClient(transport: transport), images: FakeImages(png: Self.png()))
        let count = await tagger.tagLots(ids)
        XCTAssertEqual(count, 0)
        let exhausted = await tagger.budgetExhausted
        XCTAssertTrue(exhausted)
        XCTAssertLessThanOrEqual(transport.bodies.count, AttributeTagger.concurrency, "no new request after a 402")
        let lot = try await engine.row(.auctionLots, id: ids[0])
        XCTAssertNil(lot?["attributes"]?.objectValue, "a failure leaves the lot not categorized")
    }

    func testItemTaggingWritesItemAttributes() async throws {
        let itemID = EntityID()
        try await engine.write(.items, id: itemID, fields: ["type": .string("product"), "title": .string("Brass lamp")])
        let transport = FakeTransport()
        let tagger = AttributeTagger(engine: engine, client: AssistantClient(transport: transport))
        try await tagger.tagItem(itemID)
        let row = try await engine.row(.itemAttributes, id: itemID)
        XCTAssertEqual(row?["attributes"]?.objectValue?["category"], .string("side table"))
        XCTAssertEqual((transport.bodies.first?["target"] as? [String: String])?["kind"], "item")
        let tags = try await engine.rows(.itemTags)
        XCTAssertTrue(tags.isEmpty)
    }
}
