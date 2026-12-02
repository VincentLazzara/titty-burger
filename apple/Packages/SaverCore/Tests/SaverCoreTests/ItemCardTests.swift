import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-3.6, TEST-09: the catalog card shows the polished image only when `polish_state` is `ready`
/// and "Use original" is off; otherwise the original. The same values reach both apps through
/// `LibraryQuery` (iPhone) and `CardListingRows` (Mac).
final class ItemCardTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("ItemCard-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        engine = try SyncEngine(store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "mac")
    }

    override func tearDown() {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    func testPolishedImageWhenReady() async throws {
        let seeded = try await seedProduct(polishState: .ready)
        let card = try card(seeded.item)
        XCTAssertEqual(card.polished?.id, seeded.newestPolished, "the newest polished asset")
        XCTAssertEqual(card.polishState, .ready)
        XCTAssertFalse(card.useOriginal)
    }

    func testOriginalUntilTheCutOutIsReady() async throws {
        for state in [PolishState.none, .waitingForInput, .pending, .failed, .disabled] {
            let seeded = try await seedProduct(polishState: state)
            XCTAssertNil(try card(seeded.item).polished, "\(state) shows the original")
        }
    }

    func testUseOriginalShowsTheOriginal() async throws {
        let seeded = try await seedProduct(polishState: .ready)
        try await engine.setUseOriginal(true, itemID: seeded.item)
        let op = try await engine.outbox().last { $0.entity == .productDetails }
        XCTAssertEqual(op?.fields["polish_params"], .object(["use_original": .bool(true)]))
        let card = try card(seeded.item)
        XCTAssertNil(card.polished)
        XCTAssertTrue(card.useOriginal)

        try await engine.setUseOriginal(false, itemID: seeded.item)
        XCTAssertEqual(try self.card(seeded.item).polished?.id, seeded.newestPolished, "switching back")
    }

    func testPolishedImageDownloadsLikeAThumbnail() async throws {
        let seeded = try await seedProduct(polishState: .ready)
        try await engine.refreshDownloadQueue()
        var queued = try await engine.downloadQueue().map(\.assetId)
        XCTAssertTrue(queued.contains(seeded.newestPolished))
        XCTAssertFalse(queued.contains(seeded.olderPolished), "only the newest")

        try await store.pool.write { db in try db.execute(sql: "DELETE FROM download_queue") }
        try await engine.setUseOriginal(true, itemID: seeded.item)
        try await engine.refreshDownloadQueue()
        queued = try await engine.downloadQueue().map(\.assetId)
        XCTAssertFalse(queued.contains(seeded.newestPolished), "not with Use original")
    }

    func testEvictionKeepsTheShownPolishedImage() async throws {
        let seeded = try await seedProduct(polishState: .ready)
        let directory = store.directoryURL
        try await store.pool.write { db in
            for id in [seeded.newestPolished, seeded.olderPolished] {
                let sha = try String.fetchOne(db, sql: "SELECT sha256 FROM assets WHERE id = ?", arguments: [id])!
                try Data("png".utf8).write(to: directory.appendingPathComponent("blobs/\(sha)"))
                try LocalAssetCacheEntry(assetId: id, path: "blobs/\(sha)", bytes: 3).insert(db)
            }
        }
        _ = try await engine.evict(toFit: 0)
        var cached = try await store.pool.read { db in try EntityID.fetchAll(db, sql: "SELECT asset_id FROM local_asset_cache") }
        XCTAssertEqual(cached, [seeded.newestPolished], "the shown polished image stays; an older one goes")

        try await engine.setUseOriginal(true, itemID: seeded.item)
        _ = try await engine.evict(toFit: 0)
        cached = try await store.pool.read { db in try EntityID.fetchAll(db, sql: "SELECT asset_id FROM local_asset_cache") }
        XCTAssertEqual(cached, [], "not shown: evictable")
    }

    func testCardValuesForProductsAndAuctions() async throws {
        let product = try await seedProduct(polishState: .none)
        let productCard = try card(product.item)
        XCTAssertFalse(productCard.isAuction)
        XCTAssertEqual(productCard.price, CardListing.Money(amount: 45, currency: "USD"))
        XCTAssertEqual(productCard.seller, "Lamp Shop")
        XCTAssertEqual(productCard.gallery, [product.second, product.cover], "product_details.gallery order")
        XCTAssertNil(productCard.auction)

        let lot = EntityID()
        try await engine.write(.items, id: lot, fields: ["type": .string("auction"), "title": .string("Credenza")])
        try await store.pool.write { db in
            try AuctionDetails(
                id: lot, kind: .timed, house: "Barn Auctions", currency: "USD",
                observedEndsAt: Date(timeIntervalSince1970: 1_800_000_000), observedCurrentBid: 100,
                observedStartingBid: 10, observedStatus: .open, observedAt: Date(), observedBy: .capture
            ).insert(db)
        }
        try await engine.setListingValue(.amount(120), for: .currentBid, itemID: lot)
        let lotCard = try card(lot)
        XCTAssertTrue(lotCard.isAuction)
        XCTAssertEqual(lotCard.price, CardListing.Money(amount: 120, currency: "USD"), "the effective bid")
        XCTAssertEqual(lotCard.seller, "Barn Auctions")
        XCTAssertEqual(lotCard.auction?.amount, CardListing.Money(amount: 120, currency: "USD"))
        XCTAssertEqual(lotCard.auction?.endsAt, Date(timeIntervalSince1970: 1_800_000_000))
        XCTAssertEqual(lotCard.auction?.kind, .timed)

        let note = EntityID()
        try await engine.write(.items, id: note, fields: ["type": .string("note")])
        let directory = store.directoryURL
        let page = try await store.pool.read { db in
            try LibraryQuery.fetch(db, scope: .all, filter: LibraryFilter(), directory: directory)
        }
        XCTAssertNil(page.listings[note], "not a listing")
        XCTAssertEqual(page.listings.count, 2)
    }

    // MARK: - Helpers

    private struct Seeded {
        let item: EntityID
        let cover: EntityID
        let second: EntityID
        let olderPolished: EntityID
        let newestPolished: EntityID
    }

    /// A product with a cover original, a second original, a thumbnail and two polished assets,
    /// as a pull from the server leaves them.
    private func seedProduct(polishState: PolishState) async throws -> Seeded {
        let item = EntityID()
        let ids = (cover: EntityID(), second: EntityID(), thumb: EntityID(), older: EntityID(), newer: EntityID())
        try await engine.write(.items, id: item, fields: ["type": .string("product"), "title": .string("Lamp")])
        try await store.pool.write { db in
            let base = Date(timeIntervalSince1970: 1_790_000_000)
            func asset(_ id: EntityID, _ role: AssetRole, _ minutes: Double, _ mime: String = "image/jpeg") throws {
                try Asset(
                    id: id, createdAt: base.addingTimeInterval(minutes * 60), itemId: item, role: role,
                    acquisition: role == .polished ? .worker : .pageLocal, mime: mime, width: 800, height: 600,
                    bytes: 10, sha256: String(repeating: "a", count: 63) + "\(Int(minutes) % 10)",
                    bucket: role.bucket, storagePath: "x", state: .uploaded
                ).insert(db)
            }
            try asset(ids.cover, .original, 0)
            try asset(ids.second, .original, 1)
            try asset(ids.thumb, .thumbnail, 2)
            try asset(ids.older, .polished, 3, "image/png")
            try asset(ids.newer, .polished, 4, "image/png")
            try db.execute(sql: "UPDATE items SET cover_asset_id = ? WHERE id = ?", arguments: [ids.cover, item])
            try ProductDetails(
                id: item, site: .generic, shop: "Lamp Shop", price: 45, currency: "USD",
                gallery: [ids.second, ids.cover], polishState: polishState
            ).insert(db)
        }
        return Seeded(item: item, cover: ids.cover, second: ids.second, olderPolished: ids.older, newestPolished: ids.newer)
    }

    /// The card as the iPhone's library page and the Mac's bulk read build it; both must agree.
    private func card(_ item: EntityID) throws -> CardListing {
        let directory = store.directoryURL
        let (page, mac) = try store.pool.read { db -> (LibraryPage, CardListing?) in
            let page = try LibraryQuery.fetch(db, itemID: item, directory: directory)
            let rows = try CardListingRows.fetch(db)
            let assets = try Asset.filter(Column("item_id") == item).order(Column("created_at")).fetchAll(db)
            return (page, CardListingRows.cards(page.items, rows: rows, assets: [item: assets])[item])
        }
        let card = try XCTUnwrap(page.listings[item])
        XCTAssertEqual(card, mac)
        return card
    }
}
