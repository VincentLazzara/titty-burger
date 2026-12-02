import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-0.8a: migrations, FTS5, per-account isolation (TEST-20), two pools on one App Group file.
final class LocalStoreTests: XCTestCase {
    private var root: URL!
    private var container: StoreContainer!
    private let userA = EntityID()
    private let userB = EntityID()
    private let t0 = Date(timeIntervalSince1970: 1_759_424_400)

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory
            .appendingPathComponent("LocalStoreTests-\(UUID().uuidString)", isDirectory: true)
        container = StoreContainer(rootURL: root)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - Migrations

    func testMigrationsCreateTheSchemaOnce() throws {
        let store = try LocalStore.open(container: container, userID: userA)
        try store.pool.read { db in
            XCTAssertEqual(
                try Schema.migrator.appliedIdentifiers(db), ["v1", "v2", "listing_fills", "refresh_pauses", "tracker", "research", "pin_key", "house_color"])
            XCTAssertEqual(try String.fetchOne(db, sql: "PRAGMA journal_mode"), "wal")

            // The 26 entity names of change_log (supabase/migrations/0001_schema.sql, 0018_tracker.sql, 0019_research.sql).
            let serverEntities = [
                "items", "assets", "collections", "item_collections", "item_tags", "tag_rules", "note_revisions",
                "item_links", "product_details", "auction_details", "price_observations", "reminders",
                "reminder_deliveries", "reading_content", "transcripts", "devices", "user_settings",
                "reminder_schedule_state", "auctions", "auction_lots", "item_attributes", "assistant_calls",
                "research_reports", "plan_entries", "assistant_profile", "past_purchases",
            ]
            XCTAssertEqual(SyncedTables.all.map { $0.databaseTableName }, serverEntities)
            let clientTables = [
                "outbox", "drafts", "download_queue", "local_asset_cache", "offline_pins", "shelf",
                "refresh_schedule", "pending_notifications", "sync_state", "search_text", "search_docs",
                "item_search", "store_owner", "listing_fills", "refresh_pauses",
            ]
            for table in serverEntities + clientTables {
                XCTAssertTrue(try db.tableExists(table), table)
            }
            for table in serverEntities {
                let columns = Set(try db.columns(in: table).map(\.name))
                XCTAssertFalse(columns.contains("user_id"), "\(table) stores user_id")
                XCTAssertFalse(columns.contains("search"), "\(table) stores a server-only column")
            }
            XCTAssertFalse(try db.columns(in: "reading_content").contains { $0.name == "content_text" })
            XCTAssertFalse(try db.columns(in: "transcripts").contains { $0.name == "text" })

            let fts = try String.fetchOne(db, sql: "SELECT sql FROM sqlite_master WHERE name = 'item_search'")
            XCTAssertTrue(fts?.contains("fts5") == true)
            XCTAssertTrue(fts?.contains("porter unicode61 remove_diacritics 2") == true)

            XCTAssertEqual(try SyncState.fetchAll(db), [SyncState()])
            XCTAssertEqual(try EntityID.fetchOne(db, sql: "SELECT user_id FROM store_owner"), userA)
        }
        let item = Item(type: .note, title: "Kept", capturedBy: .mac)
        try store.pool.write { try item.insert($0) }
        try store.close()

        let reopened = try LocalStore.open(container: container, userID: userA)
        try reopened.pool.read { db in
            XCTAssertEqual(
                try Schema.migrator.appliedIdentifiers(db), ["v1", "v2", "listing_fills", "refresh_pauses", "tracker", "research", "pin_key", "house_color"])
            XCTAssertEqual(try Item.fetchOne(db, id: item.id), item)
        }
    }

    func testDatabaseMigratedByANewerBuildIsRejected() throws {
        let store = try LocalStore.open(container: container, userID: userA)
        try store.pool.write { try $0.execute(sql: "INSERT INTO grdb_migrations (identifier) VALUES ('v999')") }
        try store.close()
        XCTAssertThrowsError(try LocalStore.open(container: container, userID: userA)) { error in
            XCTAssertEqual(error as? LocalStoreError, .databaseTooNew)
        }
    }

    /// Every model encodes exactly its table's columns and reads back equal, so pulled rows,
    /// outbox payloads and local writes share one column vocabulary.
    func testEveryRecordRoundTripsThroughItsTable() throws {
        let store = try LocalStore.open(container: container, userID: userA)
        try store.pool.write { db in
            for record in Fixtures.everyRecord(t0: t0) {
                try record.check(db)
            }
        }
    }

    func testIdsAreLowercaseTextInColumnsAndJSON() throws {
        let upper = "0192F0C1-0000-7000-8000-00000000ABCD"
        XCTAssertEqual(EntityID(upper)?.string, upper.lowercased())
        XCTAssertEqual(EntityID(upper), EntityID(upper.lowercased()))

        let store = try LocalStore.open(container: container, userID: userA)
        let item = Item(id: EntityID(upper)!, type: .image, capturedBy: .mac)
        let parent = EntityID()
        let revision = NoteRevision(itemId: item.id, resolves: [parent, EntityID()], deviceId: EntityID(), bodyMd: "x")
        let asset = Fixtures.asset(item: item.id, user: userA)
        try store.pool.write { db in
            try item.insert(db)
            try revision.insert(db)
            try asset.insert(db)
        }
        try store.pool.read { db in
            XCTAssertEqual(try String.fetchOne(db, sql: "SELECT typeof(id) || ' ' || id FROM items"),
                           "text \(upper.lowercased())")
            XCTAssertNotNil(try Item.fetchOne(db, id: item.id))
            XCTAssertEqual(try Asset.filter(Column("item_id") == item.id).fetchCount(db), 1)
            XCTAssertEqual(try Int.fetchOne(db, sql: "SELECT count(*) FROM assets WHERE item_id = ?",
                                            arguments: [item.id]), 1)
            XCTAssertEqual(try Int.fetchOne(db, sql: """
                SELECT count(*) FROM note_revisions r, json_each(r.resolves) j WHERE j.value = ?
                """, arguments: [parent]), 1)
        }
    }

    func testNewIdsAreUUIDv7() {
        let now = Date(timeIntervalSince1970: 1_759_424_400.125)
        let id = EntityID(now: now)
        let hex = id.string.replacingOccurrences(of: "-", with: "")
        XCTAssertEqual(UInt64(hex.prefix(12), radix: 16), 1_759_424_400_125)
        XCTAssertEqual(Array(hex)[12], "7")
        XCTAssertTrue("89ab".contains(Array(hex)[16]))
        XCTAssertLessThan(EntityID(now: now), EntityID(now: now.addingTimeInterval(0.002)))
    }

    // MARK: - Full-text search

    func testFullTextSearchCoversEveryField() throws {
        let store = try LocalStore.open(container: container, userID: userA)
        let titled = Item(type: .image, title: "Walnut side table", capturedBy: .mac)
        let noted = Item(type: .note, bodyMd: "Remember the café on Rue Cler", capturedBy: .ios)
        let sourced = Item(
            type: .bookmark, sourceUrl: "https://shop.example.org/lamps/brass-floor", sourceTitle: "Brass floor lamp",
            sourceDomain: "shop.example.org", capturedBy: .extension)
        let tagged = Item(type: .image, title: "Untitled", capturedBy: .mac)
        let tag = ItemTag(itemId: tagged.id, tag: "Midcentury", tagNorm: "midcentury")
        let article = Item(type: .article, title: "Floors", capturedBy: .extension)
        let video = Item(type: .video, title: "Workshop", capturedBy: .extension)
        try store.pool.write { db in
            for item in [titled, noted, sourced, tagged, article, video] { try item.insert(db) }
            try tag.insert(db)
            try SearchText(itemId: article.id, article: "The history of terrazzo flooring").insert(db)
            try SearchText(itemId: video.id, transcript: "Today we are restoring a teak sideboard").insert(db)
        }

        func search(_ query: String, includeDeleted: Bool = false) throws -> Set<EntityID> {
            Set(try store.searchItemIDs(matching: query, includeDeleted: includeDeleted))
        }
        XCTAssertEqual(try search("walnut"), [titled.id], "title")
        XCTAssertEqual(try search("tables"), [titled.id], "porter stemming")
        XCTAssertEqual(try search("remem"), [noted.id], "notes, prefix")
        XCTAssertEqual(try search("cafe"), [noted.id], "diacritics removed")
        XCTAssertEqual(try search("CAFÉ"), [noted.id], "case and diacritics")
        XCTAssertEqual(try search("example.org"), [sourced.id], "source domain")
        XCTAssertEqual(try search("brass lamps"), [sourced.id], "source title and URL")
        XCTAssertEqual(try search("midcentury"), [tagged.id], "tags")
        XCTAssertEqual(try search("terrazzo"), [article.id], "article text")
        XCTAssertEqual(try search("restored teak"), [video.id], "transcript text")
        XCTAssertEqual(try search("walnut teak"), [], "every word must match")
        XCTAssertEqual(try search("\"walnut*("), [titled.id], "query syntax is not interpreted")
        XCTAssertEqual(try search("walnut OR teak"), [], "OR is a word, not an operator")
        XCTAssertEqual(try search("  "), [])

        try store.pool.write { db in
            var updated = titled
            updated.title = "Oak desk"
            try updated.update(db)
            var removedTag = tag
            removedTag.deletedAt = t0
            try removedTag.update(db)
            var trashed = noted
            trashed.deletedAt = t0
            try trashed.update(db)
            _ = try sourced.delete(db)
            _ = try SearchText.deleteOne(db, key: article.id)
        }
        XCTAssertEqual(try search("walnut"), [], "old title")
        XCTAssertEqual(try search("oak"), [titled.id], "new title")
        XCTAssertEqual(try search("midcentury"), [], "tombstoned tag")
        XCTAssertEqual(try search("cafe"), [], "item in Trash")
        XCTAssertEqual(try search("cafe", includeDeleted: true), [noted.id])
        XCTAssertEqual(try search("brass"), [], "hard-deleted item")
        XCTAssertEqual(try search("terrazzo"), [], "article text removed")
        try store.pool.read { db in
            XCTAssertEqual(try Int.fetchOne(db, sql: "SELECT count(*) FROM search_docs WHERE item_id = ?",
                                            arguments: [sourced.id]), 0)
        }
    }

    /// Pulls can deliver a tag before its item; the item is searchable by the tag once it lands.
    func testTagThatArrivesBeforeItsItemIsIndexed() throws {
        let store = try LocalStore.open(container: container, userID: userA)
        let item = Item(type: .link, title: "Lamp", capturedBy: .extension)
        try store.pool.write { db in
            try ItemTag(itemId: item.id, tag: "lighting", tagNorm: "lighting").insert(db)
        }
        XCTAssertEqual(try store.searchItemIDs(matching: "lighting"), [])
        try store.pool.write { try item.insert($0) }
        XCTAssertEqual(try store.searchItemIDs(matching: "lighting"), [item.id])
    }

    // MARK: - Accounts (TEST-20)

    func testAccountBDatabaseNeverContainsAccountARows() throws {
        let storeA = try LocalStore.open(container: container, userID: userA)
        let storeB = try LocalStore.open(container: container, userID: userB)
        XCTAssertNotEqual(storeA.databaseURL, storeB.databaseURL)
        XCTAssertEqual(storeA.databaseURL.path, root.appendingPathComponent("accounts/\(userA)/library.sqlite").path)
        XCTAssertEqual(storeB.blobsDirectory.path, root.appendingPathComponent("accounts/\(userB)/blobs").path)

        let itemA = Item(type: .image, title: "Alpha lamp", capturedBy: .mac)
        let tagA = ItemTag(itemId: itemA.id, tag: "alphatag", tagNorm: "alphatag")
        let assetA = Fixtures.asset(item: itemA.id, user: userA)
        let outboxA = OutboxEntry(entity: .items, entityId: itemA.id, op: .upsert, fields: ["title": .string("Alpha lamp")])
        let draftA = Draft(kind: .note, body: "alpha draft")
        try storeA.pool.write { db in
            try itemA.insert(db)
            try tagA.insert(db)
            try assetA.insert(db)
            var outbox = outboxA
            try outbox.insert(db)
            try draftA.insert(db)
            try SearchText(itemId: itemA.id, article: "alpha article").insert(db)
        }
        let itemB = Item(type: .image, title: "Beta chair", capturedBy: .ios)
        try storeB.pool.write { try itemB.insert($0) }

        let idsA = [itemA.id, tagA.id, assetA.id, outboxA.clientChangeId, draftA.id].map(\.string)
        try storeB.pool.read { db in
            XCTAssertEqual(try String.fetchAll(db, sql: "SELECT name FROM pragma_database_list"), ["main"])
            XCTAssertEqual(try EntityID.fetchOne(db, sql: "SELECT user_id FROM store_owner"), userB)
            let tables = try String.fetchAll(db, sql: """
                SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
                AND name NOT LIKE 'item_search%'
                """)
            for table in tables {
                for column in try db.columns(in: table) {
                    let hits = try Int.fetchOne(
                        db, sql: "SELECT count(*) FROM \(table) WHERE CAST(\(column.name) AS TEXT) IN (?, ?, ?, ?, ?)",
                        arguments: StatementArguments(idsA))
                    XCTAssertEqual(hits, 0, "\(table).\(column.name) holds an id of account A")
                }
            }
            XCTAssertEqual(try Item.fetchAll(db), [itemB])
            XCTAssertEqual(try OutboxEntry.fetchCount(db), 0)
        }
        XCTAssertEqual(try storeB.searchItemIDs(matching: "alpha"), [])
        XCTAssertEqual(try storeA.searchItemIDs(matching: "alpha"), [itemA.id])
        XCTAssertEqual(try storeB.searchItemIDs(matching: "beta"), [itemB.id])
        XCTAssertNotEqual(try storeA.blobURL(sha256: assetA.sha256), try storeB.blobURL(sha256: assetA.sha256))
    }

    /// Switching accounts leaves each account's pending work in its own database.
    func testSwitchingAccountsKeepsPendingWorkApart() throws {
        let registry = AccountRegistry(container: container)
        try registry.activate(userID: userA, email: "a@example.com")
        var store = try LocalStore.open(container: container, userID: try XCTUnwrap(registry.currentAccount()).userID)
        try store.pool.write { db in
            var pending = OutboxEntry(entity: .items, entityId: EntityID(), op: .upsert)
            try pending.insert(db)
        }
        try store.close()

        try registry.activate(userID: userB, email: "b@example.com")
        store = try LocalStore.open(container: container, userID: try XCTUnwrap(registry.currentAccount()).userID)
        XCTAssertEqual(store.userID, userB)
        XCTAssertEqual(try store.pool.read(OutboxEntry.fetchCount), 0)
        try store.close()

        try registry.activate(userID: userA)
        store = try LocalStore.open(container: container, userID: try XCTUnwrap(registry.currentAccount()).userID)
        XCTAssertEqual(try store.pool.read(OutboxEntry.fetchCount), 1)
        try store.close()
    }

    /// A database file that lands in another account's directory never opens as that account.
    func testMisplacedDatabaseFileIsRefused() throws {
        let storeA = try LocalStore.open(container: container, userID: userA)
        try storeA.pool.write { try Item(type: .note, capturedBy: .mac).insert($0) }
        _ = try storeA.pool.writeWithoutTransaction { try $0.checkpoint(.truncate) }
        try storeA.close()

        let target = container.databaseURL(for: userB)
        try FileManager.default.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: container.databaseURL(for: userA), to: target)
        XCTAssertThrowsError(try LocalStore.open(container: container, userID: userB)) { error in
            XCTAssertEqual(error as? LocalStoreError, .ownerMismatch(expected: userB, found: userA))
        }
    }

    func testAccountRegistryKeepsAccountsAndCurrent() throws {
        let registry = AccountRegistry(container: container)
        XCTAssertEqual(try registry.accounts(), [])
        XCTAssertNil(try registry.currentAccount())

        try registry.activate(userID: userA, email: "a@example.com", displayName: "A", now: t0)
        try registry.activate(userID: userB, email: "b@example.com", now: t0.addingTimeInterval(60))
        XCTAssertEqual(try registry.currentAccount()?.userID, userB)

        let other = AccountRegistry(container: container)
        XCTAssertEqual(try other.accounts().map(\.userID), [userB, userA])
        try other.activate(userID: userA, now: t0.addingTimeInterval(120))
        let accountA = try XCTUnwrap(registry.currentAccount())
        XCTAssertEqual(accountA.userID, userA)
        XCTAssertEqual(accountA.email, "a@example.com")
        XCTAssertEqual(accountA.addedAt, t0)

        let storeA = try LocalStore.open(container: container, userID: userA)
        try storeA.close()
        try registry.signOut()
        XCTAssertNil(try registry.currentAccount())
        XCTAssertEqual(try registry.accounts().count, 2)
        XCTAssertTrue(FileManager.default.fileExists(atPath: container.databaseURL(for: userA).path),
                      "signing out keeps the files")

        try registry.remove(userID: userA)
        XCTAssertFalse(FileManager.default.fileExists(atPath: container.accountDirectory(for: userA).path))
        XCTAssertEqual(try registry.accounts().map(\.userID), [userB])
        XCTAssertThrowsError(try registry.remove(userID: userA)) { error in
            XCTAssertEqual(error as? LocalStoreError, .unknownAccount(userA))
        }
    }

    // MARK: - App Group sharing

    /// The app and the share extension each open their own `DatabasePool` on the same file.
    func testTwoPoolWritersOnOneAppGroupFile() throws {
        let app = try LocalStore.open(container: container, userID: userA)
        let shareExtension = try LocalStore.open(container: container, userID: userA)
        XCTAssertFalse(app.pool === shareExtension.pool)

        let failures = Failures()
        DispatchQueue.concurrentPerform(iterations: 2) { worker in
            let store = worker == 0 ? app : shareExtension
            for index in 0..<100 {
                do {
                    try store.pool.write { db in
                        let item = Item(type: .image, title: "w\(worker)-\(index)", capturedBy: worker == 0 ? .ios : .share)
                        try item.insert(db)
                        var outbox = OutboxEntry(entity: .items, entityId: item.id, op: .upsert)
                        try outbox.insert(db)
                    }
                } catch {
                    failures.add(error)
                }
            }
        }
        XCTAssertEqual(failures.all.count, 0, "\(failures.all)")
        for store in [app, shareExtension] {
            try store.pool.read { db in
                XCTAssertEqual(try Item.fetchCount(db), 200)
                XCTAssertEqual(try Int.fetchOne(db, sql: "SELECT count(DISTINCT position) FROM outbox"), 200)
            }
        }

        // A writer that holds the lock makes the other pool wait (busy timeout), not fail.
        let started = DispatchSemaphore(value: 0)
        let finished = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            try? shareExtension.pool.write { db in
                try Item(type: .note, title: "slow", capturedBy: .share).insert(db)
                started.signal()
                Thread.sleep(forTimeInterval: 0.5)
            }
            finished.signal()
        }
        started.wait()
        try app.pool.write { try Item(type: .note, title: "waits", capturedBy: .ios).insert($0) }
        finished.wait()
        XCTAssertEqual(try app.pool.read(Item.fetchCount), 202)
    }

    /// A write in the share extension reaches the app's GRDB observation through the Darwin signal.
    @MainActor
    func testShareExtensionWriteReachesTheAppObservation() throws {
        let app = try LocalStore.open(container: container, userID: userA, role: .app)
        let shareExtension = try LocalStore.open(container: container, userID: userA, role: .shareExtension)

        let signal = expectation(description: "Darwin notification com.saver.db-changed.<uid>")
        signal.assertForOverFulfill = false
        let otherAccount = expectation(description: "no signal for another account")
        otherAccount.isInverted = true
        let observationA = DatabaseChangeSignal.observe(userA) { signal.fulfill() }
        let observationB = DatabaseChangeSignal.observe(userB) { otherAccount.fulfill() }

        let seen = expectation(description: "the app observation sees the shared item")
        seen.assertForOverFulfill = false
        let observation = ValueObservation.tracking { try Item.fetchCount($0) }
            .start(in: app.pool, scheduling: .async(onQueue: .main), onError: { XCTFail("\($0)") }) { count in
                if count == 1 { seen.fulfill() }
            }
        try shareExtension.pool.write { try Item(type: .link, title: "Shared", capturedBy: .share).insert($0) }
        wait(for: [signal, seen], timeout: 5)
        wait(for: [otherAccount], timeout: 0.5)
        observation.cancel()
        observationA.cancel()
        observationB.cancel()
        XCTAssertEqual(DatabaseChangeSignal.name(for: userA), "com.saver.db-changed.\(userA.string)")
    }

    func testBlobPathsAreContentAddressedPerAccount() throws {
        let store = try LocalStore.open(container: container, userID: userA)
        let sha = String(repeating: "ab", count: 32)
        XCTAssertEqual(try store.blobURL(sha256: sha).path, root.appendingPathComponent("accounts/\(userA)/blobs/\(sha)").path)
        var isDirectory: ObjCBool = false
        XCTAssertTrue(FileManager.default.fileExists(atPath: store.blobsDirectory.path, isDirectory: &isDirectory))
        XCTAssertTrue(isDirectory.boolValue)
        for bad in [sha.uppercased(), String(sha.dropLast()), "../" + String(sha.dropFirst(3)), ""] {
            XCTAssertThrowsError(try store.blobURL(sha256: bad), bad)
        }
    }
}

private final class Failures: @unchecked Sendable {
    private let lock = NSLock()
    private var errors: [any Error] = []
    func add(_ error: any Error) { lock.withLock { errors.append(error) } }
    var all: [any Error] { lock.withLock { errors } }
}

/// A record with every column set, plus the check that it round-trips.
private struct RoundTrip {
    let check: (Database) throws -> Void

    init<T: SaverRecord>(_ record: T) {
        check = { db in
            var record = record
            try record.save(db)
            let columns = Set(try db.columns(in: T.databaseTableName).map(\.name))
            let encoded = Set(try record.databaseDictionary.keys)
            XCTAssertEqual(encoded, columns, T.databaseTableName)
            XCTAssertEqual(try T.fetchAll(db), [record], T.databaseTableName)
        }
    }
}

private enum Fixtures {
    static func asset(item: EntityID, user: EntityID) -> Asset {
        let sha = String(repeating: "0f", count: 32)
        return Asset(
            itemId: item, role: .original, acquisition: .pageLocal, mime: "image/jpeg", bytes: 1024, sha256: sha,
            bucket: AssetRole.original.bucket, storagePath: "\(user)/\(sha)", state: .pendingUpload)
    }

    static func everyRecord(t0: Date) -> [RoundTrip] {
        let id = { EntityID() }
        let t1 = t0.addingTimeInterval(1)
        let versions = ["title": "001759424400000:00000:0192f0c1-0000-7000-8000-000000000001"]
        let item = id()
        return [
            RoundTrip(Item(
                id: item, createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 41, type: .product,
                title: "Walnut table", bodyMd: "note", sourceUrl: "https://example.com/t", sourceTitle: "T",
                sourceDomain: "example.com", capturedBy: .extension, dominantColor: "#aa8844", favorite: true,
                archived: true, coverAssetId: id(), conflict: true, purgedAt: t1, budget: 150, budgetCurrency: "USD")),
            RoundTrip(Asset(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 42, itemId: item,
                role: .thumbnail, acquisition: .backgroundFetch, sourceImageUrl: "https://example.com/i.jpg",
                mime: "image/jpeg", width: 512, height: 384, bytes: 2048, sha256: String(repeating: "1a", count: 32),
                bucket: .derived, storagePath: "u/1a", state: .uploaded, originDeviceId: id(), jobId: id())),
            RoundTrip(LibraryCollection(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 43, name: "Desk",
                parentId: id(), sortKey: "a0")),
            RoundTrip(CollectionMembership(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 44, itemId: item,
                collectionId: id(), addedAt: t1)),
            RoundTrip(ItemTag(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 45, itemId: item,
                tag: "Oak", tagNorm: "oak", source: .rule, ruleId: id(), addedAt: t1)),
            RoundTrip(TagRule(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 46,
                matchKind: .domain, matchValue: "example.com", tag: "shop", enabled: false)),
            RoundTrip(NoteRevision(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 47, itemId: item,
                parentRevId: id(), resolves: [id(), id()], deviceId: id(), bodyMd: "# Note")),
            RoundTrip(ItemLink(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 48, itemId: item,
                relatedItemId: id(), url: "https://example.com/other", relation: .sameVariant, note: "same")),
            RoundTrip(ProductDetails(
                id: item, createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 49, site: .amazon,
                listingId: "B000TEST", shop: "Shop", price: Decimal(string: "1234.50"), currency: "USD",
                condition: "new", variant: "brown", category: "furniture", gallery: [id(), id()],
                seenPrice: Decimal(string: "999.99"), seenAt: t1, polishState: .waitingForInput,
                polishParams: ["padding_pct": .number(8), "shadow": .bool(true)])),
            RoundTrip(AuctionDetails(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 50, kind: .timed,
                house: "House", auctionTitle: "Estate", lotNumber: "12A", parentUrl: "https://example.com/a",
                pickupLocation: "Dock 4", pickupLat: 40.7128, pickupLng: -74.006, buyersPremiumPct: Decimal(string: "18.5"),
                estimateLow: 100, estimateHigh: 250, currency: "USD", observedStartsAt: t0, observedEndsAt: t1,
                observedTzAssumed: true, observedCurrentBid: Decimal(string: "120.25"), observedStartingBid: 10,
                observedBidCount: 7, observedStatus: .closing, observedAt: t1, observedBy: .refresh,
                userOverrides: ["observed_ends_at": .string("2026-10-03T18:00:00Z")], refreshEnabled: false,
                refreshCapability: .openPageOnly, refreshState: .challenge, lastCheckedAt: t1, lastRefreshedAt: t1,
                lastCheckError: "challenge", lastRefreshedBy: id(), endsAtChangedAt: t1, nextRefreshAt: t1,
                rawSnapshot: .object(["lot": .array([.number(1), .null, .string("x")])]), pickupText: "Thu 1-6PM")),
            RoundTrip(PriceObservation(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 51, itemId: item,
                observedAt: t1, amount: Decimal(string: "19.99")!, currency: "EUR", kind: .visit, source: "amazon",
                deviceId: id())),
            RoundTrip(Reminder(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 52, itemId: item,
                kind: .relative, leadSeconds: 1800, fireAtRequested: t1, anchor: .endsAt, devices: [id()], fireAt: t1,
                occurrenceRev: 2, dispatchedRev: 1)),
            RoundTrip(ReminderDelivery(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 53,
                reminderId: id(), occurrenceRev: 2, deviceId: id(), channel: .apnsAlert, state: .skippedNoToken,
                error: "no token")),
            RoundTrip(ReadingContent(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 54,
                state: .available, extractedBy: .extensionDom, htmlAssetId: id(), wordCount: 1200, byline: "By",
                error: "none")),
            RoundTrip(Transcript(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 55,
                state: .available, source: .captions, language: "en", segmentsAssetId: id(), error: "none")),
            RoundTrip(Device(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 56, platform: .ios,
                name: "iPhone", apnsToken: "abcd", apnsEnv: .development, apnsTopic: "com.saver.ios",
                notifications: .allowed, protocolVersion: 1, appVersion: "1.0 (1)", lastSeenAt: t1, lastPullSeq: 1041)),
            RoundTrip(UserSettings(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 57,
                homeLabel: "Home", homeLat: 51.5, homeLng: -0.12, defaultCollectionId: id(),
                hoverSaveSites: ["example.com": false], minImagePx: 300, reminderDefaultLeadSeconds: 600,
                reminderDefaultDevices: [id()], refreshEnabled: false, serverRefresh: true)),
            RoundTrip(ReminderScheduleState(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 58,
                reminderId: id(), deviceId: id(), scheduledRev: 2, presentedRev: 1, openedRev: 1, scheduledAt: t0,
                presentedAt: t1, openedAt: t1)),
            RoundTrip(Auction(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 59, site: .hibid,
                url: "https://laughlin.hibid.com/catalog/701234", siteAuctionId: "701234", house: "Laughlin",
                title: "Estate", observedStartsAt: t0, observedEndsAt: t1, observedTzAssumed: false,
                pickupText: "Thu 1-6PM", pickupAt: t1, pickupLocation: "Edinburg, VA", pickupLat: 38.8,
                pickupLng: -78.5, lotCount: 1003, lastPulledAt: t1, lastPullError: "blocked", lastPulledBy: id(),
                hidden: true, state: .archived, archivedAt: t1)),
            RoundTrip(AuctionLot(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 60, auctionId: id(),
                lotNumber: "12A", siteLotId: "280112233", url: "https://laughlin.hibid.com/lot/280112233",
                title: "Walnut table", description: "Nice", imageUrls: ["https://cdn.hibid.com/a.jpg"],
                siteCategory: "Furniture", estimateLow: 50, estimateHigh: 100, currency: "USD",
                observedCurrentBid: Decimal(string: "40.5"), observedStartingBid: 5, observedBidCount: 3,
                observedEndsAt: t1, observedStatus: .removed, observedAt: t1, finalBid: 41,
                attributes: ["category": .string("table")], userOverrides: ["room": .string("bedroom")],
                userFlags: ["junk": .bool(true)], itemId: item)),
            RoundTrip(ItemAttributes(
                id: item, createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 61,
                attributes: ["finish": .array([.string("walnut")])], userOverrides: ["category": .string("desk")])),
            RoundTrip(AssistantCall(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 62, mode: .tag,
                model: "claude-haiku-5-5", inputTokens: 1200, outputTokens: 150, costUsd: Decimal(string: "0.0021")!,
                targetKind: "lot", targetId: id(), at: t1)),
            RoundTrip(ResearchReport(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 63,
                targetKind: "lot", lotId: id(), kind: "used", effort: "deep", status: "done", error: "none",
                label: "rare", scores: .array([.object(["key": .string("scarcity"), "score": .number(5)])]),
                summary: "Rare.", bodyMd: "# Report", estValueLow: 80, estValueHigh: 120, suggestedMaxBid: 95,
                currency: "USD", sources: .array([.object(["url": .string("https://example.com")])]),
                model: "claude-opus-5-5", inputTokens: 1000, outputTokens: 500, costUsd: Decimal(string: "0.014"))),
            RoundTrip(PlanEntry(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 64,
                targetKind: "item", itemId: item, tier: "S", sortKey: "a0", minBid: 50, maxBid: 95, currency: "USD",
                note: "Worth the drive", setBy: "assistant")),
            RoundTrip(AssistantProfile(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 65,
                profileMd: "We like walnut.", memoryMd: "Has four lamps.", monthlyBudgetUsd: 35)),
            RoundTrip(PastPurchase(
                id: id(), createdAt: t0, updatedAt: t1, deletedAt: t1, fieldVersions: versions, seq: 66,
                title: "Rattan lamp", category: "lamp", house: "Laughlin", pricePaid: 45, currency: "USD",
                boughtAt: "2026-09-12", verdict: "regret", note: "Too big", itemId: item)),
            RoundTrip(OutboxEntry(
                clientChangeId: id(), entity: .items, entityId: item, op: .upsert,
                fields: ["title": .string("Walnut"), "favorite": .bool(true)], versions: versions, createdAt: t0,
                attempts: 2, lastError: "timeout", paused: "invalid", detail: ["field": .string("title")])),
            RoundTrip(Draft(
                id: id(), kind: .snip, context: DraftContext(url: "https://example.com", title: "Page", tab: "3"),
                body: "draft", assetRefs: [String(repeating: "2b", count: 32)], createdAt: t0, updatedAt: t1)),
            RoundTrip(DownloadQueueEntry(assetId: id(), priority: 1, state: .downloading, attempts: 1, enqueuedAt: t0)),
            RoundTrip(LocalAssetCacheEntry(assetId: id(), path: "blobs/2b", bytes: 4096, lastUsedAt: t1)),
            RoundTrip(OfflinePin.library(pinnedAt: t0)),
            RoundTrip(ShelfEntry(itemId: item, position: 3)),
            RoundTrip(RefreshScheduleEntry(itemId: item, nextCheckAt: t1)),
            RoundTrip(PendingNotification(identifier: "reminder.1.2", reminderId: id(), rev: 2)),
            RoundTrip(SyncState(
                cursor: 1044, snapshotSeq: 1000, snapshotEntity: "assets", snapshotAfterId: id(),
                hlcLast: versions["title"], lastServerTime: t1, clockSkewSeconds: -3600, deviceId: id(),
                registered: true, hasCursor: true, fullResyncs: 2, stopped: "upgrade_required", snapshotLimit: 3)),
            RoundTrip(SearchText(itemId: item, article: "article", transcript: "transcript", updatedAt: t1)),
        ]
    }
}
