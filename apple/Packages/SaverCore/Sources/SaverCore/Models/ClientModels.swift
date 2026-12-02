import Foundation
import GRDB

// Client-only tables (`02`). They never sync.

/// `outbox`: pending changes, pushed FIFO by `position`.
public struct OutboxEntry: SaverRecord {
    public static let databaseTableName = "outbox"
    /// Local FIFO order; nil until inserted.
    public var position: Int64?
    public var clientChangeId: EntityID
    public var entity: SyncEntity
    /// The target row id (`id` in the `sync_push` change).
    public var entityId: EntityID
    public var op: OutboxOp
    /// Op payload. `upsert`: the changed fields. `report`: `{"observation": …}`.
    /// `rerun`: `{"item_id", "kind", "params"}`.
    public var fields: JSONMap
    /// `{"<field>": "<hlc>"}`; `delete` and `restore` carry `deleted_at`.
    public var versions: [String: String]
    public var createdAt: Date
    public var attempts: Int
    public var lastError: String?
    /// The ack status that paused this op (`target_deleted`, `invalid`, ...); nil while active.
    public var paused: String?
    /// The ack that paused the op (`field`, `detail`, dates), for Needs attention diagnostics.
    public var detail: JSONMap?

    public init(
        position: Int64? = nil, clientChangeId: EntityID = EntityID(), entity: SyncEntity, entityId: EntityID,
        op: OutboxOp, fields: JSONMap = [:], versions: [String: String] = [:], createdAt: Date = .storeNow,
        attempts: Int = 0, lastError: String? = nil, paused: String? = nil, detail: JSONMap? = nil
    ) {
        self.position = position
        self.clientChangeId = clientChangeId
        self.entity = entity
        self.entityId = entityId
        self.op = op
        self.fields = fields
        self.versions = versions
        self.createdAt = createdAt
        self.attempts = attempts
        self.lastError = lastError
        self.paused = paused
        self.detail = detail
    }

    public mutating func didInsert(_ inserted: InsertionSuccess) {
        position = inserted.rowID
    }
}

/// Where a draft was started.
public struct DraftContext: Codable, Hashable, Sendable {
    public var url: String?
    public var title: String?
    public var tab: String?

    public init(url: String? = nil, title: String? = nil, tab: String? = nil) {
        self.url = url
        self.title = title
        self.tab = tab
    }
}

/// `drafts`: captures with a confirmation step. Save turns a draft into an item; Cancel deletes it.
public struct Draft: SaverRecord, PersistableRecord, Identifiable {
    public static let databaseTableName = "drafts"
    public var id: EntityID
    public var kind: DraftKind
    public var context: DraftContext?
    public var body: String?
    /// Local blob references (sha256) for snip and quick-capture images.
    public var assetRefs: [String]
    public var createdAt: Date
    public var updatedAt: Date

    public init(
        id: EntityID = EntityID(), kind: DraftKind, context: DraftContext? = nil, body: String? = nil,
        assetRefs: [String] = [], createdAt: Date = .storeNow, updatedAt: Date = .storeNow
    ) {
        self.id = id
        self.kind = kind
        self.context = context
        self.body = body
        self.assetRefs = assetRefs
        self.createdAt = createdAt
        self.updatedAt = updatedAt
    }
}

/// `download_queue`: thumbnails, then pinned, then on demand (lower `priority` first).
public struct DownloadQueueEntry: SaverRecord, PersistableRecord {
    public static let databaseTableName = "download_queue"
    public var assetId: EntityID
    public var priority: Int
    public var state: DownloadState
    public var attempts: Int
    public var enqueuedAt: Date

    public init(
        assetId: EntityID, priority: Int, state: DownloadState = .queued, attempts: Int = 0,
        enqueuedAt: Date = .storeNow
    ) {
        self.assetId = assetId
        self.priority = priority
        self.state = state
        self.attempts = attempts
        self.enqueuedAt = enqueuedAt
    }
}

/// `local_asset_cache`: blobs on this device; eviction is LRU over `last_used_at`.
public struct LocalAssetCacheEntry: SaverRecord, PersistableRecord {
    public static let databaseTableName = "local_asset_cache"
    public var assetId: EntityID
    /// Relative to the account directory, for example `blobs/<sha256>`.
    public var path: String
    public var bytes: Int64
    public var lastUsedAt: Date

    public init(assetId: EntityID, path: String, bytes: Int64, lastUsedAt: Date = .storeNow) {
        self.assetId = assetId
        self.path = path
        self.bytes = bytes
        self.lastUsedAt = lastUsedAt
    }
}

/// `offline_pins`: content the user keeps available offline.
public struct OfflinePin: SaverRecord, PersistableRecord {
    public static let databaseTableName = "offline_pins"
    /// The `target_id` of a `library` pin.
    public static let libraryTarget: EntityID = "00000000-0000-0000-0000-000000000000"
    public var targetKind: PinTarget
    public var targetId: EntityID
    public var pinnedAt: Date

    public init(targetKind: PinTarget, targetId: EntityID, pinnedAt: Date = .storeNow) {
        self.targetKind = targetKind
        self.targetId = targetId
        self.pinnedAt = pinnedAt
    }

    public static func library(pinnedAt: Date = .storeNow) -> OfflinePin {
        OfflinePin(targetKind: .library, targetId: libraryTarget, pinnedAt: pinnedAt)
    }
}

/// `shelf`: the Mac shelf, ordered by `position`.
public struct ShelfEntry: SaverRecord, PersistableRecord {
    public static let databaseTableName = "shelf"
    public var itemId: EntityID
    public var position: Int64

    public init(itemId: EntityID, position: Int64) {
        self.itemId = itemId
        self.position = position
    }
}

/// `refresh_schedule`: next local listing check per item.
public struct RefreshScheduleEntry: SaverRecord, PersistableRecord {
    public static let databaseTableName = "refresh_schedule"
    public var itemId: EntityID
    public var nextCheckAt: Date

    public init(itemId: EntityID, nextCheckAt: Date) {
        self.itemId = itemId
        self.nextCheckAt = nextCheckAt
    }
}

/// `pending_notifications`: local notifications scheduled on this device.
public struct PendingNotification: SaverRecord, PersistableRecord {
    public static let databaseTableName = "pending_notifications"
    /// `UNNotificationRequest` identifier.
    public var identifier: String
    public var reminderId: EntityID
    public var rev: Int

    public init(identifier: String, reminderId: EntityID, rev: Int) {
        self.identifier = identifier
        self.reminderId = reminderId
        self.rev = rev
    }
}

/// `sync_state`: one row (`id = 1`).
public struct SyncState: SaverRecord, PersistableRecord {
    public static let databaseTableName = "sync_state"
    public var id: Int
    /// Highest seq applied from pulls.
    public var cursor: Int64
    /// Full resync in progress: `snapshot_seq`, then the keyset position.
    public var snapshotSeq: Int64?
    public var snapshotEntity: String?
    public var snapshotAfterId: EntityID?
    public var hlcLast: String?
    public var lastServerTime: Date?
    /// From the last `sync_push`; non-nil shows the clock warning (`02` §6).
    public var clockSkewSeconds: Int?
    /// This install's device id for the account (UUIDv7, made when the account first opens here).
    public var deviceId: EntityID?
    /// `register_device` succeeded for `deviceId`.
    public var registered: Bool
    /// False until the first full resync or pull sets `cursor` (first sign-in runs a full resync).
    public var hasCursor: Bool
    /// Finished full resyncs, the first sign-in one included.
    public var fullResyncs: Int
    /// `upgrade_required:<protocol_version>` or `account_deleted`: sync stays off for this account.
    /// A build with a newer protocol version clears `upgrade_required`.
    public var stopped: String?
    /// Page size of the running full resync, kept so a resumed run uses the same pages.
    public var snapshotLimit: Int?

    public init(
        cursor: Int64 = 0, snapshotSeq: Int64? = nil, snapshotEntity: String? = nil,
        snapshotAfterId: EntityID? = nil, hlcLast: String? = nil, lastServerTime: Date? = nil,
        clockSkewSeconds: Int? = nil, deviceId: EntityID? = nil, registered: Bool = false, hasCursor: Bool = false,
        fullResyncs: Int = 0, stopped: String? = nil, snapshotLimit: Int? = nil
    ) {
        self.id = 1
        self.cursor = cursor
        self.snapshotSeq = snapshotSeq
        self.snapshotEntity = snapshotEntity
        self.snapshotAfterId = snapshotAfterId
        self.hlcLast = hlcLast
        self.lastServerTime = lastServerTime
        self.clockSkewSeconds = clockSkewSeconds
        self.deviceId = deviceId
        self.registered = registered
        self.hasCursor = hasCursor
        self.fullResyncs = fullResyncs
        self.stopped = stopped
        self.snapshotLimit = snapshotLimit
    }
}

/// `search_text`: article and transcript plain text from downloaded assets, for local search.
/// `sync_pull` never sends `content_text` or `transcripts.text`, so this is filled on the device.
public struct SearchText: SaverRecord, PersistableRecord {
    public static let databaseTableName = "search_text"
    public var itemId: EntityID
    public var article: String?
    public var transcript: String?
    public var updatedAt: Date

    public init(itemId: EntityID, article: String? = nil, transcript: String? = nil, updatedAt: Date = .storeNow) {
        self.itemId = itemId
        self.article = article
        self.transcript = transcript
        self.updatedAt = updatedAt
    }
}
