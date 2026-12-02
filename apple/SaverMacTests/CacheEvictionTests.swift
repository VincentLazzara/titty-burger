import Foundation
import GRDB
import SaverCore
import XCTest

@testable import SaverMac

/// WP-2.9 (SYS-04, DEC-02): "Clear cache" and eviction never remove a file that a pin, an upload,
/// an outbox op or a kept row needs. No stack: a real store and engine, with cached files on disk.
@MainActor
final class CacheEvictionTests: XCTestCase {
    private var seed: LibrarySeed!
    private var counter = 0

    override func setUp() async throws {
        seed = try LibrarySeed()
        counter = 0
    }

    override func tearDown() async throws {
        await seed.close()
    }

    /// One item of each protection reason, and the files that nothing protects.
    private struct Library {
        var pinnedItem = EntityID()
        var pinnedThumbnail = EntityID()
        var inPinnedCollection = EntityID()
        var inSubcollection = EntityID()
        var parent = EntityID()
        var child = EntityID()
        var plain = EntityID()
        var plainThumbnail = EntityID()
        var pending = EntityID()
        var failed = EntityID()
        var outboxOp = EntityID()
        var queued = EntityID()
        var kept = EntityID()
        var trashedPinned = EntityID()
        var shared = EntityID()
        var orphanSha = ""
        /// Cache file (sha256) by name, for asset checks on disk.
        var files: [String: String] = [:]
        var evictable: Set<String> = []
    }

    private func file(_ db: Database, _ library: inout Library, name: String, asset: EntityID, bytes: Int, used: Int,
                      protected: Bool, sha: String? = nil) throws {
        counter += 1
        let sha = sha ?? String(format: "%064x", 0x1000 + counter)
        try Data(count: bytes).write(to: seed.store.blobURL(sha256: sha))
        try LocalAssetCacheEntry(
            assetId: asset, path: "blobs/\(sha)", bytes: Int64(bytes),
            lastUsedAt: Date(timeIntervalSince1970: 1_790_000_000 + Double(used))
        ).save(db)
        try db.execute(sql: "UPDATE assets SET sha256 = ? WHERE id = ?", arguments: [sha, asset])
        library.files[name] = sha
        if !protected { library.evictable.insert(name) }
    }

    private func makeLibrary() throws -> Library {
        var library = Library()
        let seed = seed!
        try seed.store.pool.write { db in
            func item(_ title: String, deleted: Bool = false) throws -> EntityID {
                let id = EntityID()
                try seed.insertItem(db, id: id, type: .image, title: title, deleted: deleted)
                return id
            }
            func asset(_ item: EntityID, _ role: AssetRole = .original, state: String = "uploaded") throws -> EntityID {
                let id = try seed.insertAsset(db, item: item, role: role, width: 10, height: 10, sha: nil)
                if state != "uploaded" {
                    try db.execute(sql: "UPDATE assets SET state = ? WHERE id = ?", arguments: [state, id])
                }
                return id
            }
            library.parent = try seed.insertCollection(db, name: "Apartment", sortKey: "a")
            library.child = try seed.insertCollection(db, name: "Kitchen", parent: library.parent, sortKey: "b")

            let pinned = try item("pinned")
            try file(db, &library, name: "pinned", asset: try asset(pinned), bytes: 100, used: 1, protected: true)
            library.pinnedThumbnail = try asset(pinned, .thumbnail)
            try file(db, &library, name: "pinned.thumb", asset: library.pinnedThumbnail, bytes: 10, used: 1, protected: true)
            library.pinnedItem = pinned

            library.inPinnedCollection = try item("in pinned collection")
            try seed.insertMembership(db, item: library.inPinnedCollection, collection: library.parent)
            try file(
                db, &library, name: "collection", asset: try asset(library.inPinnedCollection), bytes: 200, used: 2,
                protected: true)

            library.inSubcollection = try item("in subcollection")
            try seed.insertMembership(db, item: library.inSubcollection, collection: library.child)
            try file(
                db, &library, name: "subcollection", asset: try asset(library.inSubcollection), bytes: 300, used: 3,
                protected: true)

            library.plain = try item("plain")
            try file(db, &library, name: "plain", asset: try asset(library.plain), bytes: 400, used: 4, protected: false)
            library.plainThumbnail = try asset(library.plain, .thumbnail)
            try file(db, &library, name: "plain.thumb", asset: library.plainThumbnail, bytes: 20, used: 4, protected: true)

            library.pending = try item("pending")
            try file(
                db, &library, name: "pending", asset: try asset(library.pending, state: "pending_upload"), bytes: 500,
                used: 5, protected: true)

            library.failed = try item("failed")
            try file(
                db, &library, name: "failed", asset: try asset(library.failed, state: "failed"), bytes: 510, used: 5,
                protected: true)

            library.outboxOp = try item("outbox")
            let opAsset = try asset(library.outboxOp)
            var op = OutboxEntry(entity: .assets, entityId: opAsset, op: .upsert, fields: [:])
            try op.insert(db)
            try file(db, &library, name: "outbox", asset: opAsset, bytes: 600, used: 6, protected: true)

            library.queued = try item("queued")
            let queuedAsset = try asset(library.queued)
            try db.execute(
                sql: "INSERT INTO upload_queue (asset_id, enqueued_at) VALUES (?, ?)",
                arguments: [queuedAsset, seed.clock.now])
            try file(db, &library, name: "queued", asset: queuedAsset, bytes: 700, used: 7, protected: true)

            library.kept = try item("kept")
            let keptAsset = try asset(library.kept)
            try db.execute(
                sql: "INSERT INTO sync_kept (entity, id, item_id, row) VALUES ('assets', ?, ?, '{}')",
                arguments: [keptAsset, library.kept])
            try file(db, &library, name: "kept", asset: keptAsset, bytes: 800, used: 8, protected: true)

            library.trashedPinned = try item("trashed", deleted: true)
            try file(
                db, &library, name: "trashed", asset: try asset(library.trashedPinned), bytes: 900, used: 9,
                protected: false)

            // The same bytes under a pinned item and an unpinned one: the file stays.
            library.shared = try item("shares a file with the pinned item")
            try file(
                db, &library, name: "shared", asset: try asset(library.shared), bytes: 100, used: 1, protected: true,
                sha: library.files["pinned"])
            // An entry whose asset row is gone: nothing needs it.
            let gone = EntityID()
            try file(db, &library, name: "orphan", asset: gone, bytes: 50, used: 0, protected: false)
        }
        try seed.store.pool.write { db in
            try OfflinePin(targetKind: .item, targetId: library.pinnedItem).save(db)
            try OfflinePin(targetKind: .item, targetId: library.trashedPinned).save(db)
            try OfflinePin(targetKind: .collection, targetId: library.parent).save(db)
        }
        return library
    }

    private func exists(_ library: Library, _ name: String) throws -> Bool {
        FileManager.default.fileExists(atPath: try seed.store.blobURL(sha256: library.files[name]!).path)
    }

    private func cacheRows(_ name: String, _ library: Library) throws -> Int {
        let sha = library.files[name]!
        return try seed.store.pool.read { db in
            try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM local_asset_cache WHERE path = ?", arguments: ["blobs/\(sha)"]) ?? 0
        }
    }

    // MARK: - Clear cache

    func testClearCacheRemovesOnlyUploadedUnpinnedFiles() async throws {
        let library = try makeLibrary()
        let before = try await seed.engine.cacheBreakdown()
        XCTAssertEqual(before.cacheBytes, 400 + 900 + 50, "the evictable files: plain, the trashed item, the orphan")

        let freed = try await seed.engine.clearCache()
        XCTAssertEqual(freed, 400 + 900 + 50)
        for name in library.files.keys.sorted() {
            let expected = !library.evictable.contains(name)
            XCTAssertEqual(try exists(library, name), expected, "\(name) \(expected ? "stays" : "goes")")
            XCTAssertEqual(try cacheRows(name, library) > 0, expected, "cache entry of \(name)")
        }
        let after = try await seed.engine.cacheBreakdown()
        XCTAssertEqual(after.cacheBytes, 0)
        XCTAssertEqual(after.bytes, before.bytes - freed)
        let again = try await seed.engine.clearCache()
        XCTAssertEqual(again, 0, "a second clear removes nothing")
    }

    func testBreakdownGroupsAddUpAndMatchTheProtectedBytes() async throws {
        let library = try makeLibrary()
        let usage = try await seed.engine.cacheUsage()
        let breakdown = try await seed.engine.cacheBreakdown()
        XCTAssertEqual(
            breakdown.pinnedBytes + breakdown.unsyncedBytes + breakdown.thumbnailBytes + breakdown.cacheBytes,
            breakdown.bytes)
        XCTAssertEqual(breakdown.bytes, usage.bytes)
        XCTAssertEqual(breakdown.bytes - breakdown.cacheBytes, usage.protectedBytes)
        XCTAssertEqual(breakdown.files, usage.files)
        // pinned: the item and its thumbnail, the collection's and the subcollection's items, the shared file
        XCTAssertEqual(breakdown.pinnedBytes, 100 + 10 + 200 + 300)
        XCTAssertEqual(breakdown.unsyncedBytes, 500 + 510 + 600 + 700 + 800)
        XCTAssertEqual(breakdown.thumbnailBytes, 20)
        XCTAssertEqual(breakdown.cacheBytes, 400 + 900 + 50)

        let byID = Dictionary(uniqueKeysWithValues: breakdown.collections.map { ($0.id, $0) })
        XCTAssertEqual(byID[library.parent]?.bytes, 200)
        XCTAssertEqual(byID[library.child]?.bytes, 300)
        XCTAssertEqual(byID[library.parent]?.pinnedBytes, 200)
        XCTAssertEqual(breakdown.uncollectedBytes, breakdown.bytes - 200 - 300)
    }

    func testUnpinningMakesFilesEvictableAndThumbnailsStay() async throws {
        let library = try makeLibrary()
        try await seed.engine.unpin(.item, id: library.pinnedItem)
        try await seed.engine.unpin(.collection, id: library.parent)
        try await seed.engine.clearCache()
        XCTAssertFalse(try exists(library, "collection"))
        XCTAssertFalse(try exists(library, "subcollection"), "a subcollection follows its parent's pin")
        XCTAssertFalse(try exists(library, "pinned"), "no pin, upload or op needs the shared file any more")
        XCTAssertTrue(try exists(library, "pinned.thumb"), "thumbnails always stay")
        XCTAssertTrue(try exists(library, "plain.thumb"))
        XCTAssertTrue(try exists(library, "pending"))
    }

    func testLibraryPinKeepsEveryLiveItemAndNotTheTrash() async throws {
        let library = try makeLibrary()
        try await seed.engine.pin(.library)
        let freed = try await seed.engine.clearCache()
        XCTAssertEqual(freed, 900 + 50, "the trashed item's file and the orphan; the plain item is pinned now")
        XCTAssertTrue(try exists(library, "plain"))
        XCTAssertFalse(try exists(library, "trashed"))
        let pins = try await seed.engine.pins()
        XCTAssertTrue(pins.library)
        XCTAssertEqual(pins.items, [library.pinnedItem, library.trashedPinned])
    }

    // MARK: - Eviction to a budget

    func testEvictionToABudgetRemovesLeastRecentlyUsedFilesAndNeverProtectedOnes() async throws {
        let library = try makeLibrary()
        let total = try await seed.engine.cacheUsage()
        // Everything that nothing protects is oldest-first: the orphan, then plain (4), then trashed (9).
        let freed = try await seed.engine.evict(toFit: total.bytes - 50)
        XCTAssertEqual(freed, 50, "the orphan entry goes first")
        XCTAssertTrue(try exists(library, "plain"))
        let more = try await seed.engine.evict(toFit: total.bytes - 50 - 400)
        XCTAssertEqual(more, 400, "then the least recently used evictable file")
        XCTAssertFalse(try exists(library, "plain"))
        XCTAssertTrue(try exists(library, "trashed"))
        // A budget below what is protected removes every evictable file and no protected one.
        try await seed.engine.evict(toFit: 1)
        for name in library.files.keys {
            XCTAssertEqual(try exists(library, name), !library.evictable.contains(name), name)
        }
        let usage = try await seed.engine.cacheUsage()
        XCTAssertEqual(usage.bytes, usage.protectedBytes, "only protected files are left")
    }

    func testAnEvictedFileComesBackAsNotDownloaded() async throws {
        let library = try makeLibrary()
        try await seed.engine.clearCache()
        await seed.library.reload()
        let plain = try XCTUnwrap(seed.library.items.first { $0.id == library.plain })
        XCTAssertEqual(plain.status.content, .notDownloaded, "the item stays; its original needs a download")
        XCTAssertNil(plain.primaryFile)
        let pinned = try XCTUnwrap(seed.library.items.first { $0.id == library.pinnedItem })
        XCTAssertEqual(pinned.status.content, .complete)
        XCTAssertNotNil(pinned.primaryFile)
    }

    // MARK: - Storage model

    func testStorageModelShowsBytesPerCollectionAndClearsTheCache() async throws {
        let library = try makeLibrary()
        let model = StorageModel(engine: seed.engine)
        await model.reload()
        XCTAssertEqual(model.collections.map(\.name), ["Apartment", "Kitchen"])
        XCTAssertEqual(model.collections.map(\.isChild), [false, true])
        XCTAssertEqual(model.collections.map(\.bytes), [200, 300])
        XCTAssertEqual(model.collections.map(\.kept), [true, false])
        XCTAssertEqual(model.breakdown.cacheBytes, 1350)

        await model.clearCache()
        XCTAssertEqual(model.cleared, 1350)
        XCTAssertEqual(model.breakdown.cacheBytes, 0)
        XCTAssertNil(model.failureMessage)
        XCTAssertTrue(try exists(library, "collection"))

        await model.setCollectionKept(library.parent, false)
        XCTAssertEqual(model.collections.map(\.kept), [false, false])
        await model.setLibraryKept(true)
        XCTAssertTrue(model.pins.library)
        await model.setItemsKept([library.plain], true)
        XCTAssertTrue(model.pins.items.contains(library.plain))
        await model.setLibraryKept(false)
        XCTAssertFalse(model.pins.library)
        model.stop()
    }

    func testOfflineCommandsToggleByTheSelection() async throws {
        let library = try makeLibrary()
        await seed.library.reload()
        let host = GridHost(seed: seed)
        defer { host.close() }
        let context = LibraryContext(app: host.app, library: seed.library, browser: host.browser)
        let feature = OfflineFeature()

        host.browser.selection.click(library.plain, .replace, order: host.browser.visibleIDs)
        XCTAssertEqual(feature.commands(context).map(\.title), ["Keep Offline"])
        feature.commands(context)[0].perform(context.selectedItems)
        try await waitUntil("the item pin") { (try? await self.seed.engine.pins())?.items.contains(library.plain) == true }
        XCTAssertEqual(feature.commands(context).map(\.title), ["Don't Keep Offline"])
        feature.commands(context)[0].perform(context.selectedItems)
        try await waitUntil("the item unpin") { (try? await self.seed.engine.pins())?.items.contains(library.plain) == false }

        let collection = feature.sidebarCommands(.collection(library.child), context: context)
        XCTAssertEqual(collection.map(\.title), ["Keep Collection Offline"])
        collection[0].perform([])
        try await waitUntil("the collection pin") { (try? await self.seed.engine.pins())?.collections.contains(library.child) == true }
        XCTAssertEqual(
            feature.sidebarCommands(.collection(library.child), context: context).map(\.title),
            ["Don't Keep Collection Offline"])
        XCTAssertTrue(feature.sidebarCommands(.all, context: context).isEmpty)
    }
}
