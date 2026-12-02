import CryptoKit
import Foundation
import XCTest

@testable import SaverCore

/// The client side of the merge rules (`02` §6, §7) and tag normalization, without a server.
final class SyncMergeTests: XCTestCase {
    private let device = EntityID("0192f0c1-0000-7000-8000-000000000001")

    func testTagNormalizationFixture() throws {
        let url = ScenarioRunner.directory.deletingLastPathComponent().appendingPathComponent("tag-norm-cases.json")
        struct Fixture: Decodable {
            struct Case: Decodable {
                let name: String
                let input: String
                let tag_norm: String
            }
            let cases: [Case]
        }
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        XCTAssertFalse(fixture.cases.isEmpty)
        for item in fixture.cases {
            XCTAssertEqual(TagNormalization.normalize(item.input), item.tag_norm, item.name)
        }
    }

    /// Phase 8: which failed asset rows Needs attention lists (`attention-asset-cases.json`, shared
    /// with the extension and tools/syncsim). A website's preview or icon is looked up again.
    func testAttentionAssetFixture() throws {
        let url = ScenarioRunner.directory.deletingLastPathComponent().appendingPathComponent("attention-asset-cases.json")
        struct Fixture: Decodable {
            struct Case: Decodable {
                let name: String
                let role: String
                let state: String
                let asset_failed: Bool
            }
            let cases: [Case]
        }
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
        XCTAssertEqual(Set(fixture.cases.map(\.asset_failed)), [true, false])
        for item in fixture.cases {
            XCTAssertEqual(SyncEngine.assetNeedsAttention(role: item.role, state: item.state), item.asset_failed, item.name)
        }
    }

    func testClockTicksReceivesAndCompares() {
        var clock = HybridLogicalClock(deviceID: device)
        let now = Date(timeIntervalSince1970: 1_759_424_400)
        let first = clock.tick(now: now)
        XCTAssertEqual(first, "001759424400000:00000:\(device.string)")
        XCTAssertEqual(clock.tick(now: now), "001759424400000:00001:\(device.string)")
        clock.receive(version: "001759424460000:00007:server")
        XCTAssertEqual(clock.tick(now: now), "001759424460000:00008:\(device.string)")
        XCTAssertEqual(HybridLogicalClock(deviceID: device, stored: clock.stored), clock)
        XCTAssertTrue(HybridLogicalClock.newer(first, than: nil))
        XCTAssertFalse(HybridLogicalClock.newer(nil, than: first))
        XCTAssertTrue(HybridLogicalClock.newer("001759424400000:00000:b", than: "001759424400000:00000:a"))
    }

    func testOverlayIsLastWriterWinsPerFieldAndPerMapKey() {
        let old = "001759424400000:00000:a"
        let new = "001759424500000:00000:b"
        let row: JSONMap = [
            "id": .string(device.string), "title": .string("Server"), "user_overrides": .object(["ends_at": .string("x")]),
            "field_versions": .object(["title": .string(new), "user_overrides.ends_at": .string(old)]),
        ]
        let merged = RowMerge.overlay(
            row, op: .upsert,
            fields: ["title": .string("Older"), "user_overrides": .object(["ends_at": .null, "house": .string("H")])],
            versions: ["title": old, "user_overrides.ends_at": new, "user_overrides": new], now: "now")
        XCTAssertEqual(merged["title"], .string("Server"), "an older version loses")
        XCTAssertEqual(merged["user_overrides"], .object(["house": .string("H")]), "null removes a key")
        XCTAssertEqual(RowMerge.fieldVersions(of: merged)["user_overrides.ends_at"], new, "a removed key keeps its version")

        let deleted = RowMerge.overlay(merged, op: .delete, fields: [:], versions: ["deleted_at": new], now: "now")
        XCTAssertEqual(deleted["deleted_at"], .string("now"))
        let restored = RowMerge.overlay(deleted, op: .restore, fields: [:], versions: ["deleted_at": old], now: "later")
        XCTAssertEqual(restored["deleted_at"], .string("now"), "an older restore loses to the delete")
    }

    func testKeepAsNewItemCopiesTheEditedItemAndClearsNeedsAttention() async throws {
        let (engine, store) = try makeEngine { change in
            change.fields["title"] == .string("Edited") ? "target_deleted" : "applied"
        }
        defer { try? store.close() }
        let item = EntityID()
        let photo = EntityID()
        try await engine.write(.items, id: item, fields: ["type": .string("image"), "title": .string("Lamp")])
        try await engine.attachAsset(
            itemID: item, assetID: photo, role: .original, acquisition: .pageLocal, mime: "image/jpeg",
            data: Data("lamp".utf8), cover: true)
        try await engine.editNote(itemID: item, body: "my note")
        _ = try await engine.sync()
        try await engine.write(.items, id: item, fields: ["title": .string("Edited")])
        _ = try await engine.sync()
        let paused = try await engine.attention()
        XCTAssertEqual(paused.map(\.kind), ["target_deleted"])
        XCTAssertEqual(paused.first?.detail?["status"], .string("target_deleted"))

        let copy = try await engine.keepAsNewItem(item)
        let attention = try await engine.attention()
        XCTAssertEqual(attention, [])
        let row = try await engine.row(.items, id: copy)
        XCTAssertEqual(row?["title"], .string("Edited"))
        XCTAssertEqual(row?["type"], .string("image"))
        let assets = try await engine.rows(.assets).filter { $0["item_id"]?.stringValue == copy.string }
        XCTAssertEqual(assets.count, 1)
        XCTAssertEqual(row?["cover_asset_id"], assets.first?["id"])
        XCTAssertNotEqual(assets.first?["id"], .string(photo.string))
        XCTAssertEqual(assets.first?["state"], .string("pending_upload"))
        let notes = try await engine.rows(.noteRevisions).filter { $0["item_id"]?.stringValue == copy.string }
        XCTAssertEqual(notes.map { $0["body_md"] }, [.string("my note")])
        let queue = try await engine.uploadQueue()
        let copiedAsset = try XCTUnwrap(assets.first?["id"]?.stringValue.flatMap(EntityID.init))
        XCTAssertTrue(queue.contains(copiedAsset), "the copy's bytes are queued for upload")
        let outbox = try await engine.outbox()
        XCTAssertTrue(outbox.allSatisfy { $0.paused == nil })
    }

    /// The usual order: the same sync that gets `target_deleted` pulls the purge, so the local
    /// item is already its tombstone and its note and asset rows are gone when the user chooses.
    func testKeepAsNewItemAfterThePurgeReachedThisDevice() async throws {
        let feed = PullFeed()
        var transport = RecordingTransport(userID: EntityID(), recorder: Recorder())
        transport.status = { $0.fields["title"] == .string("Edited") ? "target_deleted" : "applied" }
        transport.feed = feed
        let (engine, store) = try makeEngine(transport: transport)
        defer { try? store.close() }
        let item = EntityID()
        let photo = EntityID()
        try await engine.write(.items, id: item, fields: ["type": .string("image"), "title": .string("Lamp")])
        try await engine.attachAsset(
            itemID: item, assetID: photo, role: .original, acquisition: .pageLocal, mime: "image/jpeg",
            data: Data("lamp".utf8), cover: true)
        let revision = try await engine.editNote(itemID: item, body: "my note")
        _ = try await engine.sync()

        // Another device empties the Trash: children purged, then the item's tombstone.
        let at = WireDate.string(Date())
        feed.add(#"{"seq": 901, "entity": "assets", "id": "\#(photo.string)", "op": "purge"}"#)
        feed.add(#"{"seq": 902, "entity": "note_revisions", "id": "\#(revision.string)", "op": "purge"}"#)
        feed.add(
            #"{"seq": 903, "entity": "items", "id": "\#(item.string)", "op": "upsert", "row": {"id": "\#(item.string)", "seq": 903, "deleted_at": "\#(at)", "purged_at": "\#(at)"}}"#
        )
        try await engine.write(.items, id: item, fields: ["title": .string("Edited")])
        _ = try await engine.sync()
        let tombstone = try await engine.row(.items, id: item)
        XCTAssertNotEqual(tombstone?["purged_at"] ?? .null, .null, "the pull delivered the tombstone")
        let attention = try await engine.attention()
        XCTAssertEqual(attention.map(\.kind), ["target_deleted"])

        let copy = try await engine.keepAsNewItem(item)
        let row = try await engine.row(.items, id: copy)
        XCTAssertEqual(row?["type"], .string("image"))
        XCTAssertEqual(row?["title"], .string("Edited"))
        XCTAssertEqual(row?["captured_by"], .string("mac"))
        let assets = try await engine.rows(.assets).filter { $0["item_id"]?.stringValue == copy.string }
        XCTAssertEqual(assets.count, 1)
        XCTAssertEqual(row?["cover_asset_id"], assets.first?["id"])
        let sha = SHA256.hash(data: Data("lamp".utf8)).map { String(format: "%02x", $0) }.joined()
        XCTAssertEqual(assets.first?["sha256"], .string(sha))
        let copiedAsset = try XCTUnwrap(assets.first?["id"]?.stringValue.flatMap(EntityID.init))
        let held = try await engine.hasLocalBytes(assetID: copiedAsset)
        XCTAssertTrue(held)
        let notes = try await engine.rows(.noteRevisions).filter { $0["item_id"]?.stringValue == copy.string }
        XCTAssertEqual(notes.map { $0["body_md"] }, [.string("my note")])
        let after = try await engine.attention()
        XCTAssertEqual(after, [])
        let kept = try await store.pool.read { try Int.fetchOne($0, sql: "SELECT count(*) FROM sync_kept") }
        XCTAssertEqual(kept, 0, "kept rows go once the item has no pending work")
        let created = try await engine.outbox().first { $0.entity == .items && $0.entityId == copy }
        XCTAssertEqual(created?.fields["type"], .string("image"), "the copy's create names its type")
    }

    /// WP-10.11: collection pages (`page_blocks`, `collection_places`, `0024_collection_pages.sql`)
    /// are web-only for now. The Mac keeps no table for them, so their upserts and purges in a pull
    /// are skipped (no stored row, no base) and the rest of the page still applies.
    func testPullSkipsEntitiesTheMacDoesNotStore() async throws {
        let feed = PullFeed()
        var transport = RecordingTransport(userID: EntityID(), recorder: Recorder())
        transport.feed = feed
        let (engine, store) = try makeEngine(transport: transport)
        defer { try? store.close() }
        _ = try await engine.sync()

        let collection = EntityID()
        let block = EntityID()
        let place = EntityID()
        let item = EntityID()
        let at = WireDate.string(Date())
        feed.add(
            #"{"seq": 1, "entity": "page_blocks", "id": "\#(block.string)", "op": "upsert", "row": {"id": "\#(block.string)", "seq": 1, "collection_id": "\#(collection.string)", "kind": "text"}}"#
        )
        feed.add(
            #"{"seq": 2, "entity": "collection_places", "id": "\#(place.string)", "op": "upsert", "row": {"id": "\#(place.string)", "seq": 2, "collection_id": "\#(collection.string)", "item_id": "\#(item.string)"}}"#
        )
        feed.add(#"{"seq": 3, "entity": "collection_places", "id": "\#(place.string)", "op": "purge"}"#)
        feed.add(#"{"seq": 4, "entity": "page_blocks", "id": "\#(EntityID().string)", "op": "purge"}"#)
        feed.add(
            #"{"seq": 5, "entity": "items", "id": "\#(item.string)", "op": "upsert", "row": {"id": "\#(item.string)", "seq": 5, "type": "note", "captured_by": "web", "title": "Board", "created_at": "\#(at)", "updated_at": "\#(at)", "field_versions": {}}}"#
        )
        let outcome = try await engine.sync()
        XCTAssertEqual(outcome, .completed)
        let pulled = try await engine.row(.items, id: item)
        XCTAssertEqual(pulled?["title"], .string("Board"), "the rest of the pull applies")
        let bases = try await store.pool.read {
            try Int.fetchOne($0, sql: "SELECT count(*) FROM sync_base WHERE entity IN ('page_blocks', 'collection_places')")
        }
        XCTAssertEqual(bases, 0)
        let cursor = try await engine.syncState().cursor
        XCTAssertEqual(cursor, 5)
    }

    /// A push whose answer was lost may have applied (`already_applied` on replay, without new
    /// fields), so the next note edit must not change that revision in place.
    func testNoteEditAfterALostAckGoesIntoANewRevision() async throws {
        let recorder = Recorder()
        let drop = DropFlag()
        var transport = RecordingTransport(userID: EntityID(), recorder: recorder)
        transport.dropNextAck = drop
        let (engine, store) = try makeEngine(transport: transport)
        defer { try? store.close() }
        let item = EntityID()
        try await engine.write(.items, id: item, fields: ["type": .string("note")])
        let first = try await engine.editNote(itemID: item, body: "first")
        drop.set()
        let lost = try await engine.sync()
        guard case .networkError = lost else { return XCTFail("expected a lost answer, got \(lost)") }
        let sent = Set(recorder.pushed[transport.userID]?.map(\.clientChangeID) ?? [])

        let second = try await engine.editNote(itemID: item, body: "first, then more")
        XCTAssertNotEqual(second, first, "the sent revision was edited in place")
        let completed = try await engine.sync()
        XCTAssertEqual(completed, .completed)
        let carrying = recorder.pushed[transport.userID]?
            .filter { $0.fields["body_md"] == .string("first, then more") } ?? []
        XCTAssertEqual(carrying.count, 1)
        XCTAssertFalse(carrying.contains { sent.contains($0.clientChangeID) }, "the new body rode a replayed change")
        XCTAssertEqual(carrying.first?.fields["parent_rev_id"], .string(first.string))
    }

    func testUpgradeRequiredStopsSyncUntilANewerProtocol() async throws {
        var transport = RecordingTransport(userID: EntityID(), recorder: Recorder())
        transport.upgradeRequired = true
        let (engine, store) = try makeEngine(transport: transport)
        defer { try? store.close() }
        try await engine.write(.items, id: EntityID(), fields: ["type": .string("note")])
        let first = try await engine.sync()
        XCTAssertEqual(first, .stopped("upgrade_required"))
        let state = try await engine.syncState()
        XCTAssertEqual(state.stopped, "upgrade_required:\(SyncProtocol.version)")
        let again = try await engine.push()
        XCTAssertEqual(again, .stopped("upgrade_required"))
        let outbox = try await engine.outbox()
        XCTAssertEqual(outbox.count, 1, "work stays on this device")

        // A build with another protocol version tries again.
        try await store.pool.write { try $0.execute(sql: "UPDATE sync_state SET stopped = 'upgrade_required:0'") }
        let retried = try await engine.push()
        XCTAssertEqual(retried, .stopped("upgrade_required"), "the server answered again")
    }

    private func makeEngine(status: @escaping @Sendable (PushChange) -> String) throws -> (SyncEngine, LocalStore) {
        var transport = RecordingTransport(userID: EntityID(), recorder: Recorder())
        transport.status = status
        return try makeEngine(transport: transport)
    }

    private func makeEngine(transport: RecordingTransport) throws -> (SyncEngine, LocalStore) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("SyncMerge-\(UUID().uuidString)")
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: transport.userID)
        return (try SyncEngine(store: store, transport: transport, platform: .mac, deviceName: "mac"), store)
    }

    func testLeavesAndDisplayedLeaf() {
        func revision(_ id: String, parent: String?, resolves: [String] = [], version: String) -> JSONMap {
            [
                "id": .string(id), "parent_rev_id": parent.map(JSONValue.string) ?? .null,
                "resolves": .array(resolves.map(JSONValue.string)), "body_md": .string(id),
                "field_versions": .object(["body_md": .string(version)]),
            ]
        }
        let revisions = [
            revision("p", parent: nil, version: "1"), revision("a", parent: "p", version: "3"),
            revision("b", parent: "p", version: "2"), revision("c", parent: "x", version: "3"),
        ]
        let leaves = RowMerge.leaves(revisions)
        XCTAssertEqual(Set(leaves.compactMap { $0["id"]?.stringValue }), ["a", "b", "c"])
        XCTAssertEqual(RowMerge.head(leaves)?["id"], .string("c"), "equal versions break on the higher id")
        let resolved = RowMerge.leaves(revisions + [revision("r", parent: "a", resolves: ["b", "c"], version: "4")])
        XCTAssertEqual(resolved.compactMap { $0["id"]?.stringValue }, ["r"])
    }
}
