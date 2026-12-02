import Foundation
import GRDB

/// `items`. `body_md`, `conflict` and `purged_at` are server-maintained.
public struct Item: SyncedRecord {
    public static let entity = SyncEntity.items
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var type: ItemType
    public var title: String?
    public var bodyMd: String?
    public var sourceUrl: String?
    public var sourceTitle: String?
    public var sourceDomain: String?
    public var capturedBy: CapturedBy
    public var dominantColor: String?
    public var favorite: Bool
    public var archived: Bool
    public var coverAssetId: EntityID?
    public var conflict: Bool
    public var purgedAt: Date?
    /// What the household will spend on this item (WP-7.1, SHOP-12).
    public var budget: Decimal?
    public var budgetCurrency: String?
    /// Where the item sits in the pinned strip (WP-9.1, LIB-12); nil when it is not pinned.
    /// A fractional index like `collections.sort_key`, compared bytewise, ties by id.
    public var pinKey: String?

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, type: ItemType, title: String? = nil,
        bodyMd: String? = nil, sourceUrl: String? = nil, sourceTitle: String? = nil, sourceDomain: String? = nil,
        capturedBy: CapturedBy, dominantColor: String? = nil, favorite: Bool = false, archived: Bool = false,
        coverAssetId: EntityID? = nil, conflict: Bool = false, purgedAt: Date? = nil, budget: Decimal? = nil,
        budgetCurrency: String? = nil, pinKey: String? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.type = type
        self.title = title
        self.bodyMd = bodyMd
        self.sourceUrl = sourceUrl
        self.sourceTitle = sourceTitle
        self.sourceDomain = sourceDomain
        self.capturedBy = capturedBy
        self.dominantColor = dominantColor
        self.favorite = favorite
        self.archived = archived
        self.coverAssetId = coverAssetId
        self.conflict = conflict
        self.purgedAt = purgedAt
        self.budget = budget
        self.budgetCurrency = budgetCurrency
        self.pinKey = pinKey
    }
}

/// `assets`. The bytes live at `accounts/<uid>/blobs/<sha256>` (`LocalStore.blobURL`).
public struct Asset: SyncedRecord {
    public static let entity = SyncEntity.assets
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var itemId: EntityID
    public var role: AssetRole
    public var acquisition: Acquisition
    public var sourceImageUrl: String?
    public var mime: String
    public var width: Int?
    public var height: Int?
    public var bytes: Int64
    /// Lowercase hex of the stored bytes.
    public var sha256: String
    public var bucket: StorageBucket
    /// `'{user_id}/{sha256}'`.
    public var storagePath: String
    public var state: AssetState
    public var originDeviceId: EntityID?
    public var jobId: EntityID?

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, itemId: EntityID, role: AssetRole,
        acquisition: Acquisition, sourceImageUrl: String? = nil, mime: String, width: Int? = nil,
        height: Int? = nil, bytes: Int64, sha256: String, bucket: StorageBucket, storagePath: String,
        state: AssetState, originDeviceId: EntityID? = nil, jobId: EntityID? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.itemId = itemId
        self.role = role
        self.acquisition = acquisition
        self.sourceImageUrl = sourceImageUrl
        self.mime = mime
        self.width = width
        self.height = height
        self.bytes = bytes
        self.sha256 = sha256
        self.bucket = bucket
        self.storagePath = storagePath
        self.state = state
        self.originDeviceId = originDeviceId
        self.jobId = jobId
    }
}

/// `collections`. Named so it does not shadow `Swift.Collection`.
public struct LibraryCollection: SyncedRecord {
    public static let entity = SyncEntity.collections
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var name: String
    public var parentId: EntityID?
    /// Fractional index, compared bytewise (the column uses `COLLATE BINARY`).
    public var sortKey: String

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, name: String, parentId: EntityID? = nil,
        sortKey: String
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.name = name
        self.parentId = parentId
        self.sortKey = sortKey
    }
}

/// `item_collections`: one row per add (observed-remove set); `id` is the add id.
public struct CollectionMembership: SyncedRecord {
    public static let entity = SyncEntity.itemCollections
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var itemId: EntityID
    public var collectionId: EntityID
    public var addedAt: Date

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, itemId: EntityID, collectionId: EntityID,
        addedAt: Date = .storeNow
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.itemId = itemId
        self.collectionId = collectionId
        self.addedAt = addedAt
    }
}

/// `item_tags`: observed-remove set; tags are names, not entities.
public struct ItemTag: SyncedRecord {
    public static let entity = SyncEntity.itemTags
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var itemId: EntityID
    /// Display form.
    public var tag: String
    /// NFKC, lower case, trimmed, inner spaces collapsed (`tools/fixtures/tag-norm-cases.json`).
    public var tagNorm: String
    public var source: TagSource
    public var ruleId: EntityID?
    public var addedAt: Date

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, itemId: EntityID, tag: String,
        tagNorm: String, source: TagSource = .user, ruleId: EntityID? = nil, addedAt: Date = .storeNow
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.itemId = itemId
        self.tag = tag
        self.tagNorm = tagNorm
        self.source = source
        self.ruleId = ruleId
        self.addedAt = addedAt
    }
}

/// `tag_rules`.
public struct TagRule: SyncedRecord {
    public static let entity = SyncEntity.tagRules
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var matchKind: TagRuleMatch
    /// Host, item type, or collection id.
    public var matchValue: String
    public var tag: String
    public var enabled: Bool

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, matchKind: TagRuleMatch, matchValue: String,
        tag: String, enabled: Bool = true
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.matchKind = matchKind
        self.matchValue = matchValue
        self.tag = tag
        self.enabled = enabled
    }
}

/// `note_revisions`: immutable once pushed; pulls carry leaves only.
public struct NoteRevision: SyncedRecord {
    public static let entity = SyncEntity.noteRevisions
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var itemId: EntityID
    public var parentRevId: EntityID?
    /// Leaves this revision replaces (Keep A, Keep B, Combine).
    public var resolves: [EntityID]
    public var deviceId: EntityID
    public var bodyMd: String

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, itemId: EntityID, parentRevId: EntityID? = nil,
        resolves: [EntityID] = [], deviceId: EntityID, bodyMd: String
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.itemId = itemId
        self.parentRevId = parentRevId
        self.resolves = resolves
        self.deviceId = deviceId
        self.bodyMd = bodyMd
    }
}

/// `item_links`: comparisons (DEC-08).
public struct ItemLink: SyncedRecord {
    public static let entity = SyncEntity.itemLinks
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var itemId: EntityID
    public var relatedItemId: EntityID?
    public var url: String?
    public var relation: LinkRelation
    public var note: String?

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, itemId: EntityID, relatedItemId: EntityID? = nil,
        url: String? = nil, relation: LinkRelation, note: String? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.itemId = itemId
        self.relatedItemId = relatedItemId
        self.url = url
        self.relation = relation
        self.note = note
    }
}
