import Foundation
import GRDB

extension SyncEngine {
    // MARK: - Needs attention (02 Acknowledgements)

    /// A failed asset the user hears about (`asset_failed`): not a website's preview image or site
    /// icon. link-preview stores those, so no device holds their bytes; when the object is lost,
    /// the client that uploads the row marks it failed and the preview is looked up again (phase 8,
    /// `tools/fixtures/attention-asset-cases.json`).
    public static func assetNeedsAttention(role: String, state: String) -> Bool {
        state == "failed" && role != "preview" && role != "icon"
    }

    /// Paused ops (their ack status), dropped restores (`purged`) and assets in state `failed`
    /// (`asset_failed`) other than website previews and icons (`assetNeedsAttention`), oldest first.
    public func attention() throws -> [AttentionEntry] {
        try dbRead { db in
            var entries = try SyncDatabase.ops(db, paused: true).map {
                AttentionEntry(
                    kind: $0.paused ?? "", entity: $0.entity, entityID: $0.entityId, clientChangeID: $0.clientChangeId,
                    detail: $0.detail)
            }
            entries += try SyncDatabase.notices(db)
            let failed = try Row.fetchAll(db, sql: "SELECT id, role, state FROM assets WHERE state = 'failed' ORDER BY id")
            entries += failed.filter {
                Self.assetNeedsAttention(role: $0["role"] ?? "", state: $0["state"] ?? "")
            }.map {
                AttentionEntry(kind: "asset_failed", entity: .assets, entityID: $0["id"], clientChangeID: nil, detail: nil)
            }
            return entries
        }
    }

    /// Discard: drops the paused ops (and notices) of `kind`, or all. Each affected row returns to
    /// the server's last row with the remaining pending ops on top; a row the server never had
    /// goes. Nothing else is dropped.
    public func discard(kind: String? = nil) throws {
        try dbWrite { db in
            let dropped = try SyncDatabase.ops(db, paused: true).filter { kind == nil || $0.paused == kind }
            try discard(dropped, db: db)
            try SyncDatabase.clearNotices(db, kind: kind)
            try SyncDatabase.dropUnusedKept(db)
        }
    }

    /// Retry: every paused op goes with the next push.
    public func retry() throws {
        try dbWrite { db in
            try db.execute(sql: "UPDATE outbox SET paused = NULL, detail = NULL WHERE paused IS NOT NULL")
        }
        trigger(.localChange)
    }

    /// "Keep as new item" for an item edited here and deleted elsewhere: copies the local item,
    /// its note and its local assets into a new item with a new id, then discards the item's
    /// paused ops. Once the server purge has reached this device, the copy comes from the rows
    /// kept before the purge removed them. Returns the new item's id.
    @discardableResult
    public func keepAsNewItem(_ itemID: EntityID, newItemID: EntityID = EntityID()) throws -> EntityID {
        try dbWrite { db in
            let keptItem = try SyncDatabase.kept(db, entity: .items, itemID: itemID.string).first
            guard var item = try keptItem ?? RowCodec.load(.items, id: itemID, in: db) else { return }
            for op in try SyncDatabase.ops(db, entity: .items, id: itemID) where op.op == .upsert {
                item = RowMerge.overlay(item, op: op.op, fields: op.fields, versions: op.versions, now: nowText)
            }
            let serverOwned: Set<String> = [
                "id", "user_id", "created_at", "updated_at", "deleted_at", "field_versions", "seq", "body_md",
                "conflict", "purged_at", "cover_asset_id",
            ]
            try write(.items, id: newItemID, fields: item.filter { !serverOwned.contains($0.key) && !$0.value.isNull }, db: db)
            let keptRevisions = try SyncDatabase.kept(db, entity: .noteRevisions, itemID: itemID.string)
            let notes = try keptRevisions.isEmpty ? revisions(of: itemID.string, db: db) : keptRevisions
            let note = RowMerge.head(RowMerge.leaves(notes))?["body_md"]
            if let note, !note.isNull {
                try write(
                    .noteRevisions, id: EntityID(),
                    fields: [
                        "item_id": .string(newItemID.string), "parent_rev_id": .null, "resolves": .array([]),
                        "device_id": .string(deviceID.string), "body_md": note,
                    ], db: db)
            }
            let keptAssets = try SyncDatabase.kept(db, entity: .assets, itemID: itemID.string)
            let assets = try keptAssets.isEmpty
                ? EntityID.fetchAll(db, sql: "SELECT id FROM assets WHERE item_id = ?", arguments: [itemID])
                    .compactMap { try RowCodec.load(.assets, id: $0, in: db) }
                : keptAssets
            for var asset in assets {
                guard let assetID = asset["id"]?.stringValue.flatMap(EntityID.init), try hasBytes(assetID, db: db),
                    let cache = try SyncDatabase.cacheEntry(db, assetID: assetID)
                else { continue }
                let copy = EntityID()
                let keep: Set<String> = [
                    "role", "acquisition", "source_image_url", "mime", "width", "height", "bytes", "sha256", "bucket",
                    "storage_path",
                ]
                asset = asset.filter { keep.contains($0.key) && !$0.value.isNull }
                asset["item_id"] = .string(newItemID.string)
                asset["state"] = .string(AssetState.pendingUpload.rawValue)
                asset["origin_device_id"] = .string(deviceID.string)
                try LocalAssetCacheEntry(assetId: copy, path: cache.path, bytes: cache.bytes, lastUsedAt: clock()).save(db)
                try SyncDatabase.queueUpload(db, assetID: copy, at: clock())
                try write(.assets, id: copy, fields: asset, db: db)
                if item["cover_asset_id"]?.stringValue == assetID.string {
                    try write(.items, id: newItemID, fields: ["cover_asset_id": .string(copy.string)], db: db)
                }
            }
            let paused = try SyncDatabase.ops(db, paused: true).filter { try opItem($0, db: db) == itemID.string }
            try discard(paused, db: db)
            try SyncDatabase.dropUnusedKept(db)
        }
        trigger(.localChange)
        return newItemID
    }

    func discard(_ ops: [OutboxEntry], db: Database) throws {
        var rows = Set<RowKey>()
        for op in ops {
            try op.delete(db)
            rows.insert(RowKey(entity: op.entity, id: op.entityId))
        }
        for key in rows.sorted() where SyncedTables.type(for: key.entity) != nil {
            let base = try SyncDatabase.base(db, entity: key.entity, id: key.id)
            if key.entity == .items, (base?["purged_at"] ?? .null) != .null { continue }
            try rebuild(key.entity, id: key.id, base: base, db: db)
        }
    }

    /// The item an outbox op belongs to.
    func opItem(_ op: OutboxEntry, db: Database) throws -> String? {
        if op.entity == .jobs { return op.fields["item_id"]?.stringValue }
        if op.entity == .items || RowMerge.detailEntities.contains(op.entity) { return op.entityId.string }
        if let item = op.fields["item_id"]?.stringValue { return item }
        guard SyncedTables.type(for: op.entity) != nil else { return nil }
        return try RowCodec.load(op.entity, id: op.entityId, in: db)?["item_id"]?.stringValue
    }
}

struct RowKey: Hashable, Comparable {
    let entity: SyncEntity
    let id: EntityID

    static func < (lhs: RowKey, rhs: RowKey) -> Bool {
        (lhs.entity.rawValue, lhs.id.string) < (rhs.entity.rawValue, rhs.id.string)
    }
}
