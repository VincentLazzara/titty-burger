import AppKit
import Foundation
import GRDB
import SaverCore
import XCTest

@testable import SaverMac

/// WP-3.6 on the Mac: the library read gives product and auction items their catalog values, the
/// grid decodes the polished file only while it is shown, Space shows a card's details, and
/// Return opens the full record. No server: rows go straight into the store.
@MainActor
final class CatalogCardFlowTests: XCTestCase {
    private var seed: LibrarySeed!

    override func setUp() async throws {
        seed = try LibrarySeed()
    }

    override func tearDown() async throws {
        await seed?.close()
    }

    func testReaderGivesThePolishedFileOnlyWhileItIsShown() async throws {
        let (product, polishedFile, thumbFile) = try seedProduct(polish: .ready)
        var snapshot = try await item(product)
        XCTAssertEqual(snapshot.catalog?.polishedFile, polishedFile)
        XCTAssertEqual(snapshot.cardFile, polishedFile)
        XCTAssertEqual(snapshot.gridAspect, 1, "catalog cards share one square frame")
        XCTAssertEqual(snapshot.catalog?.card.price, CardListing.Money(amount: 45, currency: "USD"))

        try await seed.engine.setUseOriginal(true, itemID: product)
        snapshot = try await item(product)
        XCTAssertNil(snapshot.catalog?.polishedFile)
        XCTAssertEqual(snapshot.cardFile, thumbFile, "Use original: the original's thumbnail")

        try await seed.store.pool.write { db in
            try db.execute(sql: "UPDATE product_details SET polish_state = 'pending', polish_params = NULL")
        }
        snapshot = try await item(product)
        XCTAssertEqual(snapshot.cardFile, thumbFile, "not ready: the original's thumbnail")
    }

    func testSpaceShowsTheDetailsOfOneCatalogCard() async throws {
        let (product, _, _) = try seedProduct(polish: .none)
        let note = EntityID()
        let seed = self.seed!
        try await seed.store.pool.write { db in try seed.insertItem(db, id: note, type: .note, title: "Note") }
        let items = try await LibraryReader.snapshots(engine: seed.engine)
        let productItem = try XCTUnwrap(items.first { $0.id == product })
        let noteItem = try XCTUnwrap(items.first { $0.id == note })
        let host = GridHost(seed: seed)
        defer { host.close() }
        await seed.library.reload()
        host.display()  // draws the catalog card once
        let context = LibraryContext(app: host.app, library: seed.library, browser: host.browser)
        let command = try XCTUnwrap(ItemsFeature().commands(context).first { $0.id == "items.details" })

        let space = try XCTUnwrap(
            NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
                characters: " ", charactersIgnoringModifiers: " ", isARepeat: false, keyCode: 49))
        XCTAssertTrue(command.shortcut?.matches(space) == true)
        XCTAssertTrue(command.isEnabled([productItem]))
        XCTAssertFalse(command.isEnabled([noteItem]), "Space stays Quick Look for other items")
        XCTAssertFalse(command.isEnabled([productItem, productItem]))

        command.perform([productItem])
        XCTAssertEqual(ItemCardReveal.shared.revealed, product)
        command.perform([productItem])
        XCTAssertNil(ItemCardReveal.shared.revealed, "Space again hides them")

        // Through the grid: Space on a note falls through to Quick Look; on the card it reveals.
        let coordinator = try XCTUnwrap(host.coordinator)
        host.browser.selection.click(note, .replace, order: host.browser.visibleIDs)
        XCTAssertTrue(coordinator.gridKey(space), "the disabled command leaves Space to Quick Look")
        XCTAssertNil(ItemCardReveal.shared.revealed)
        host.browser.selection.click(product, .replace, order: host.browser.visibleIDs)
        XCTAssertTrue(coordinator.gridKey(space))
        XCTAssertEqual(ItemCardReveal.shared.revealed, product)
        host.display()  // draws the revealed card
        command.perform([productItem])

        XCTAssertNotNil(ItemsFeature().openedView(productItem, context: context), "Return opens the record")
        XCTAssertNil(ItemsFeature().openedView(noteItem, context: context))
    }

    func testRecordModelStoresACorrection() async throws {
        let lot = EntityID()
        let seed = self.seed!
        try await seed.store.pool.write { db in
            try seed.insertItem(db, id: lot, type: .auction, title: "Credenza")
            try AuctionDetails(
                id: lot, kind: .timed, house: "Barn Auctions", currency: "USD", observedCurrentBid: 100,
                observedStatus: .open, observedBy: .capture
            ).insert(db)
        }
        let model = ListingRecordModel(itemID: lot, engine: seed.engine)
        await model.reload()
        XCTAssertEqual(model.record?.field(.endsAt)?.isUnknown, true)
        let corrected = Date(timeIntervalSince1970: 1_800_000_000)
        await model.set(.date(corrected), for: .endsAt)
        XCTAssertEqual(model.record?.field(.endsAt)?.value, .date(corrected))
        XCTAssertEqual(model.record?.field(.endsAt)?.isEdited, true)
        let snapshot = try await item(lot)
        XCTAssertEqual(snapshot.catalog?.card.auction?.endsAt, corrected, "the card's badge follows")
        XCTAssertEqual(ItemsText.value(.amount(100), key: .currentBid, currency: "USD"), "$100")
        XCTAssertEqual(ItemsText.value(.amount(100), key: .currentBid, currency: nil), "100 (currency not stated)")
    }

    // MARK: - Helpers

    private func item(_ id: EntityID) async throws -> ItemSnapshot {
        let snapshots = try await LibraryReader.snapshots(engine: seed.engine, itemID: id)
        return try XCTUnwrap(snapshots.first)
    }

    /// A product with a cover, its thumbnail and a polished image, all here.
    private func seedProduct(polish: PolishState) throws -> (EntityID, URL, URL) {
        let product = EntityID()
        let thumbSha = String(format: "%064x", 0xA1)
        let polishedSha = String(format: "%064x", 0xB2)
        for sha in [thumbSha, polishedSha] { try TestImage.png(width: 64, height: 64).write(to: seed.store.blobURL(sha256: sha)) }
        try seed.store.pool.write { db in
            try seed.insertItem(db, id: product, type: .product, title: "Lamp")
            let cover = try seed.insertAsset(db, item: product, role: .original, width: 800, height: 600, sha: nil)
            let thumb = try seed.insertAsset(db, item: product, role: .thumbnail, width: 512, height: 384, sha: thumbSha)
            let polished = try seed.insertAsset(db, item: product, role: .polished, width: 900, height: 900, sha: polishedSha)
            try db.execute(sql: "UPDATE items SET cover_asset_id = ? WHERE id = ?", arguments: [cover, product])
            for (asset, sha) in [(thumb, thumbSha), (polished, polishedSha)] {
                try db.execute(
                    sql: "INSERT INTO local_asset_cache (asset_id, path, bytes, last_used_at) VALUES (?, ?, 1, ?)",
                    arguments: [asset, "blobs/\(sha)", seed.clock.now])
            }
            try ProductDetails(id: product, site: .generic, price: 45, currency: "USD", polishState: polish).insert(db)
        }
        return (product, try seed.store.blobURL(sha256: polishedSha), try seed.store.blobURL(sha256: thumbSha))
    }
}
