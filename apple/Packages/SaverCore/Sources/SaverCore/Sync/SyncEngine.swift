import CryptoKit
import Foundation
import GRDB

/// The sync client of `02` for one account on one install: local writes with outbox rows, push,
/// pull and full resync, merge on apply, acks and Needs attention, uploads and downloads, and the
/// triggers that start a sync. One instance per account; it never opens another account's store.
///
/// Every user action writes the local database and the outbox in one transaction first (`02` §2).
/// Network operations run one at a time; local writes may happen between their steps.
public actor SyncEngine {
    public static let pullLimit = 500
    public static let snapshotLimit = 500
    static let batchChanges = 200
    static let batchBytes = 900_000

    public nonisolated let userID: EntityID
    public nonisolated let deviceID: EntityID
    public nonisolated let store: LocalStore
    let transport: any SyncTransport
    let platform: DevicePlatform
    let deviceName: String
    let clock: @Sendable () -> Date
    var hlc: HybridLogicalClock
    /// Network reachability, set by the app (`NWPathMonitor`) or a test.
    public private(set) var online = true
    /// Ops of the push batch that is on the wire. Note coalescing never edits them.
    var inFlight: Set<EntityID> = []
    var uploading: Set<EntityID> = []
    /// Eviction keeps the blob cache at or below this many bytes (`setCacheBudget`).
    var cacheBudget = SyncEngine.defaultCacheBudget
    /// Download queue progress, for the UI.
    public nonisolated let downloadProgress = DownloadProgressFeed()
    var busy = false
    var waiters: [CheckedContinuation<Void, Never>] = []
    var triggers: Triggers?
    /// Called after `account_deleted` (`AccountSwitcher` signs the account out).
    var onStop: (@Sendable (String) async -> Void)?

    public init(
        store: LocalStore, transport: any SyncTransport, platform: DevicePlatform, deviceName: String,
        clock: @escaping @Sendable () -> Date = { Date() }
    ) throws {
        self.store = store
        self.userID = store.userID
        self.transport = transport
        self.platform = platform
        self.deviceName = deviceName
        self.clock = clock
        // An install makes one device id per account, the first time the account opens here.
        let state = try store.pool.write { db in
            var state = try SyncDatabase.state(db)
            if state.deviceId == nil {
                state.deviceId = EntityID()
                try state.save(db)
            }
            return state
        }
        let deviceID = state.deviceId!
        self.deviceID = deviceID
        hlc = HybridLogicalClock(deviceID: deviceID, stored: state.hlcLast)
    }

    public func setStopHandler(_ handler: @escaping @Sendable (String) async -> Void) {
        onStop = handler
    }

    public func setOnline(_ value: Bool) {
        let cameOnline = value && !online
        online = value
        if cameOnline { trigger(.online) }
    }

    // MARK: - Local writes (02 §2)

    /// `create` and `update`: one upsert in which every field (every key of a map field) gets one
    /// new version. A new item gets `captured_by` from the platform; a new tag or collection
    /// membership gets `added_at`; a tag gets `tag_norm`.
    public func write(_ entity: SyncEntity, id: EntityID, fields: JSONMap) throws {
        try dbWrite { db in try write(entity, id: id, fields: fields, db: db) }
        trigger(.localChange)
    }

    public func delete(_ entity: SyncEntity, id: EntityID) throws {
        try dbWrite { db in try record(entity, id: id, op: .delete, db: db) }
        trigger(.localChange)
    }

    /// Clears `deleted_at` of an item in Trash (last-writer-wins with delete).
    public func restore(itemID: EntityID) throws {
        try dbWrite { db in try record(.items, id: itemID, op: .restore, db: db) }
        trigger(.localChange)
    }

    /// "Delete now": the item becomes its tombstone, its local child rows go, op `purge` waits.
    public func purge(itemID: EntityID) throws {
        try dbWrite { db in
            var entry = OutboxEntry(entity: .items, entityId: itemID, op: .purge, createdAt: clock())
            try entry.insert(db)
            let row = try RowCodec.load(.items, id: itemID, in: db) ?? ["id": .string(itemID.string)]
            try RowCodec.save(.items, row: RowMerge.tombstone(row, now: nowText), in: db, now: clock())
            try deleteChildren(of: itemID, db: db)
        }
        trigger(.localChange)
    }

    public func addToCollection(itemID: EntityID, collectionID: EntityID, addID: EntityID = EntityID()) throws {
        try write(
            .itemCollections, id: addID,
            fields: ["item_id": .string(itemID.string), "collection_id": .string(collectionID.string)])
    }

    /// Tombstones every live add of the pair that this device holds, so a concurrent add made
    /// elsewhere survives (observed-remove set).
    public func removeFromCollection(itemID: EntityID, collectionID: EntityID) throws {
        try dbWrite { db in
            let ids = try EntityID.fetchAll(
                db,
                sql: "SELECT id FROM item_collections WHERE item_id = ? AND collection_id = ? AND deleted_at IS NULL",
                arguments: [itemID, collectionID])
            for id in ids { try record(.itemCollections, id: id, op: .delete, db: db) }
        }
        trigger(.localChange)
    }

    public func addTag(itemID: EntityID, tag: String, rowID: EntityID = EntityID()) throws {
        try write(
            .itemTags, id: rowID,
            fields: ["item_id": .string(itemID.string), "tag": .string(tag), "source": .string(TagSource.user.rawValue)])
    }

    /// Tombstones every live row of the tag on the item, rule rows included.
    public func removeTag(itemID: EntityID, tag: String) throws {
        try dbWrite { db in
            let ids = try EntityID.fetchAll(
                db, sql: "SELECT id FROM item_tags WHERE item_id = ? AND tag_norm = ? AND deleted_at IS NULL",
                arguments: [itemID, TagNormalization.normalize(tag)])
            for id in ids { try record(.itemTags, id: id, op: .delete, db: db) }
        }
        trigger(.localChange)
    }

    /// The note editor wrote `body`. This device's newest revision op of the item changes in place
    /// while it is unpushed (typing coalesces); otherwise a new revision whose parent is the
    /// displayed leaf. Unpushed means no push attempt was counted: the answer to a sent revision
    /// may be lost after the server applied it, and a replay is `already_applied` without the new
    /// body. Returns the revision written.
    @discardableResult
    public func editNote(itemID: EntityID, body: String, newRevisionID: EntityID = EntityID()) throws -> EntityID {
        let revision = try dbWrite { db -> EntityID in
            let newest = try SyncDatabase.ops(db, paused: false).last {
                $0.entity == .noteRevisions && $0.fields["item_id"]?.stringValue == itemID.string
                    && $0.fields["device_id"]?.stringValue == deviceID.string
            }
            if var entry = newest, entry.attempts == 0, !inFlight.contains(entry.clientChangeId) {
                entry.fields["body_md"] = .string(body)
                try entry.update(db)
                if var row = try RowCodec.load(.noteRevisions, id: entry.entityId, in: db) {
                    row["body_md"] = .string(body)
                    try RowCodec.save(.noteRevisions, row: row, in: db, now: clock())
                }
                try refreshNote(itemID.string, db: db)
                return entry.entityId
            }
            let parent = RowMerge.head(RowMerge.leaves(try revisions(of: itemID.string, db: db)))
            try write(
                .noteRevisions, id: newRevisionID,
                fields: [
                    "item_id": .string(itemID.string), "parent_rev_id": parent?["id"] ?? .null, "resolves": .array([]),
                    "device_id": .string(deviceID.string), "body_md": .string(body),
                ], db: db)
            return newRevisionID
        }
        trigger(.localChange)
        return revision
    }

    /// Keep one leaf (`keep`) or combine (`combine`): one revision whose parent and `resolves`
    /// together name every current leaf.
    public func resolveConflict(
        itemID: EntityID, keep: EntityID? = nil, combine: String? = nil, newRevisionID: EntityID = EntityID()
    ) throws {
        try dbWrite { db in
            let current = RowMerge.leaves(try revisions(of: itemID.string, db: db))
            let parent: JSONMap?
            let body: JSONValue?
            if let keep {
                parent = current.first { $0["id"]?.stringValue == keep.string }
                body = parent?["body_md"]
            } else {
                parent = RowMerge.head(current)
                body = combine.map(JSONValue.string)
            }
            guard let parent, let parentID = parent["id"]?.stringValue, let body else {
                throw SyncEngineError.noSuchLeaf
            }
            let resolves = current.compactMap { $0["id"]?.stringValue }.filter { $0 != parentID }.sorted()
            try write(
                .noteRevisions, id: newRevisionID,
                fields: [
                    "item_id": .string(itemID.string), "parent_rev_id": .string(parentID),
                    "resolves": .array(resolves.map(JSONValue.string)), "device_id": .string(deviceID.string),
                    "body_md": body,
                ], db: db)
        }
        trigger(.localChange)
    }

    /// Local bytes for an item: the bytes go to `blobs/<sha256>`, the asset row
    /// (`pending_upload`, this device as origin) is written and queued, and the asset joins the
    /// upload queue. `cover` then sets `items.cover_asset_id`, queued after the asset (`02` §1).
    public func attachAsset(
        itemID: EntityID, assetID: EntityID, role: AssetRole, acquisition: Acquisition, mime: String, data: Data,
        fields: JSONMap = [:], cover: Bool = false
    ) throws {
        let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        let file = try store.blobURL(sha256: sha)
        var row: JSONMap = [
            "item_id": .string(itemID.string), "role": .string(role.rawValue),
            "acquisition": .string(acquisition.rawValue), "mime": .string(mime), "bytes": .number(Double(data.count)),
            "sha256": .string(sha), "bucket": .string(role.bucket.rawValue),
            "storage_path": .string("\(userID.string)/\(sha)"), "state": .string(AssetState.pendingUpload.rawValue),
            "origin_device_id": .string(deviceID.string),
        ]
        row.merge(fields) { $1 }
        try dbWrite { db in
            // Written under the write lock: eviction deletes files inside its own transaction.
            if !FileManager.default.fileExists(atPath: file.path) { try data.write(to: file, options: .atomic) }
            try LocalAssetCacheEntry(assetId: assetID, path: "blobs/\(sha)", bytes: Int64(data.count), lastUsedAt: clock())
                .save(db)
            try SyncDatabase.queueUpload(db, assetID: assetID, at: clock())
            try write(.assets, id: assetID, fields: row, db: db)
            if cover { try write(.items, id: itemID, fields: ["cover_asset_id": .string(assetID.string)], db: db) }
        }
        trigger(.localChange)
    }

    // MARK: - Reads

    /// The local row in wire form, or nil.
    public func row(_ entity: SyncEntity, id: EntityID) throws -> JSONMap? {
        try dbRead { db in try RowCodec.load(entity, id: id, in: db) }
    }

    public func rows(_ entity: SyncEntity) throws -> [JSONMap] {
        try dbRead { db in try RowCodec.loadAll(entity, in: db) }
    }

    public func syncState() throws -> SyncState {
        try dbRead { db in try SyncDatabase.state(db) }
    }

    public func outbox() throws -> [OutboxEntry] {
        try dbRead { db in try SyncDatabase.ops(db) }
    }

    /// Assets waiting for their bytes to be uploaded from this device.
    public func uploadQueue() throws -> [EntityID] {
        try dbRead { db in try SyncDatabase.uploads(db) }
    }

    public func hasLocalBytes(assetID: EntityID) throws -> Bool {
        try dbRead { db in try hasBytes(assetID, db: db) }
    }

    /// The last `sync_push` answered with this clock difference; nil means no warning (`02` §6).
    public func clockSkewSeconds() throws -> Int? {
        try syncState().clockSkewSeconds
    }

    // MARK: - Internal writes

    /// GRDB's blocking write. In async code the plain `pool.write` call would pick GRDB's async
    /// overload, whose closure cannot touch actor state.
    func dbWrite<T>(_ body: (Database) throws -> T) throws -> T { try store.pool.write(body) }

    func dbRead<T>(_ body: (Database) throws -> T) throws -> T { try store.pool.read(body) }

    var nowText: String { WireDate.string(clock()) }

    func write(_ entity: SyncEntity, id: EntityID, fields: JSONMap, db: Database) throws {
        var fields = fields
        let isNew = try RowCodec.load(entity, id: id, in: db) == nil
        if entity == .items && isNew && fields["captured_by"] == nil {
            fields["captured_by"] = .string(Self.capturedBy(platform).rawValue)
        }
        if (entity == .itemTags || entity == .itemCollections) && isNew && fields["added_at"] == nil {
            fields["added_at"] = .string(nowText)
        }
        if entity == .itemTags, case let .string(tag)? = fields["tag"] {
            fields["tag_norm"] = .string(TagNormalization.normalize(tag))
        }
        try record(entity, id: id, op: .upsert, fields: fields, db: db)
        // Tag rules on the capturing client (`02` tag_rules; `Tags/SyncEngine+Tags.swift`).
        if isNew { try applyTagRules(created: entity, id: id, fields: fields, db: db) }
    }

    /// Appends one outbox op and applies it to the local row with the merge rules.
    func record(_ entity: SyncEntity, id: EntityID, op: OutboxOp, fields: JSONMap = [:], db: Database) throws {
        let version = try tick(db)
        var versions: [String: String] = [:]
        if op == .upsert {
            for (field, value) in fields {
                if RowMerge.mapFields.contains(field), case let .object(keys) = value {
                    for key in keys.keys { versions["\(field).\(key)"] = version }
                } else {
                    versions[field] = version
                }
            }
        } else {
            versions["deleted_at"] = version
        }
        var entry = OutboxEntry(
            entity: entity, entityId: id, op: op, fields: fields, versions: versions, createdAt: clock())
        try entry.insert(db)
        let current = try RowCodec.load(entity, id: id, in: db) ?? Self.emptyRow(id)
        let row = RowMerge.overlay(current, op: op, fields: fields, versions: versions, now: nowText)
        try RowCodec.save(entity, row: row, in: db, now: clock())
        if entity == .noteRevisions, let item = row["item_id"]?.stringValue { try refreshNote(item, db: db) }
    }

    func tick(_ db: Database) throws -> String {
        try followStoredClock(db)
        let version = hlc.tick(now: clock())
        try db.execute(sql: "UPDATE sync_state SET hlc_last = ? WHERE id = 1", arguments: [hlc.stored])
        return version
    }

    func saveClock(_ db: Database) throws {
        try followStoredClock(db)
        try db.execute(sql: "UPDATE sync_state SET hlc_last = ? WHERE id = 1", arguments: [hlc.stored])
    }

    /// The iPhone app and its share extension write this database with one device id, each with
    /// its own clock in memory. Inside the write transaction the clock first takes the stored
    /// `hlc_last`, so versions stay unique and ordered across both processes.
    private func followStoredClock(_ db: Database) throws {
        if let stored = try String.fetchOne(db, sql: "SELECT hlc_last FROM sync_state WHERE id = 1") {
            hlc.receive(version: stored)
        }
    }

    static func emptyRow(_ id: EntityID) -> JSONMap {
        ["id": .string(id.string), "deleted_at": .null, "field_versions": .object([:])]
    }

    static func capturedBy(_ platform: DevicePlatform) -> CapturedBy {
        switch platform {
        case .ios, .ipad: .ios
        case .firefox: .extension
        case .web: .web
        default: .mac
        }
    }

    func revisions(of itemID: String, db: Database) throws -> [JSONMap] {
        let ids = try EntityID.fetchAll(db, sql: "SELECT id FROM note_revisions WHERE item_id = ?", arguments: [itemID])
        return try ids.compactMap { try RowCodec.load(.noteRevisions, id: $0, in: db) }
    }

    /// Local `items.body_md` and `conflict` from the revisions this device holds.
    func refreshNote(_ itemID: String, db: Database) throws {
        let revisions = try revisions(of: itemID, db: db)
        guard !revisions.isEmpty, let id = EntityID(itemID), var item = try RowCodec.load(.items, id: id, in: db),
            (item["purged_at"] ?? .null) == .null
        else { return }
        let leaves = RowMerge.leaves(revisions)
        item["body_md"] = RowMerge.head(leaves)?["body_md"] ?? .null
        item["conflict"] = .bool(leaves.count > 1)
        try RowCodec.save(.items, row: item, in: db, now: clock())
    }

    func deleteChildren(of itemID: EntityID, db: Database) throws {
        for entity in RowMerge.childEntities {
            let column = RowMerge.detailEntities.contains(entity) ? "id" : "item_id"
            try db.execute(sql: "DELETE FROM \(entity.rawValue) WHERE \(column) = ?", arguments: [itemID])
        }
    }

    func hasBytes(_ assetID: EntityID, db: Database) throws -> Bool {
        guard let entry = try SyncDatabase.cacheEntry(db, assetID: assetID) else { return false }
        return FileManager.default.fileExists(atPath: store.directoryURL.appendingPathComponent(entry.path).path)
    }
}

public enum SyncEngineError: Error, Equatable, Sendable {
    case noSuchLeaf
    case registrationRejected(String)
    case unknownAckStatus(String)
}
