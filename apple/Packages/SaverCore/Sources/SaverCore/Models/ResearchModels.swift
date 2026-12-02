import Foundation
import GRDB

/// `research_reports` (WP-7.1, SHOP-11): an on-demand second opinion on one item or lot. The device
/// that asks writes it while it streams; the newest report of a target is the one shown.
public struct ResearchReport: SyncedRecord {
    public static let entity = SyncEntity.researchReports
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var targetKind: String
    public var itemId: EntityID?
    public var lotId: EntityID?
    /// `used`, `new` or `essential`.
    public var kind: String
    /// `quick` or `deep`.
    public var effort: String
    /// `running`, `done` or `failed`.
    public var status: String
    public var error: String?
    public var label: String?
    /// `[{key, score 1-5, reason}]`.
    public var scores: JSONValue?
    public var summary: String?
    public var bodyMd: String?
    public var estValueLow: Decimal?
    public var estValueHigh: Decimal?
    public var suggestedMaxBid: Decimal?
    public var currency: String?
    /// `[{title, url}]`.
    public var sources: JSONValue?
    public var model: String?
    public var inputTokens: Int?
    public var outputTokens: Int?
    public var costUsd: Decimal?

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, targetKind: String, itemId: EntityID? = nil,
        lotId: EntityID? = nil, kind: String, effort: String, status: String = "running", error: String? = nil,
        label: String? = nil, scores: JSONValue? = nil, summary: String? = nil, bodyMd: String? = nil,
        estValueLow: Decimal? = nil, estValueHigh: Decimal? = nil, suggestedMaxBid: Decimal? = nil,
        currency: String? = nil, sources: JSONValue? = nil, model: String? = nil, inputTokens: Int? = nil,
        outputTokens: Int? = nil, costUsd: Decimal? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.targetKind = targetKind
        self.itemId = itemId
        self.lotId = lotId
        self.kind = kind
        self.effort = effort
        self.status = status
        self.error = error
        self.label = label
        self.scores = scores
        self.summary = summary
        self.bodyMd = bodyMd
        self.estValueLow = estValueLow
        self.estValueHigh = estValueHigh
        self.suggestedMaxBid = suggestedMaxBid
        self.currency = currency
        self.sources = sources
        self.model = model
        self.inputTokens = inputTokens
        self.outputTokens = outputTokens
        self.costUsd = costUsd
    }
}

/// `plan_entries` (WP-7.1, SHOP-12): one item or lot in the tier list.
/// `id = uuid_v5(NS_PLAN_ENTRY, "<item|lot>:<target id>")`; tier nil means "not on the list".
public struct PlanEntry: SyncedRecord {
    public static let entity = SyncEntity.planEntries
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var targetKind: String
    public var itemId: EntityID?
    public var lotId: EntityID?
    /// `S`, `A`, `B` or `C`.
    public var tier: String?
    public var sortKey: String?
    public var minBid: Decimal?
    public var maxBid: Decimal?
    public var currency: String?
    public var note: String?
    /// `user` or `assistant`.
    public var setBy: String

    public init(
        id: EntityID, createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, targetKind: String, itemId: EntityID? = nil,
        lotId: EntityID? = nil, tier: String? = nil, sortKey: String? = nil, minBid: Decimal? = nil,
        maxBid: Decimal? = nil, currency: String? = nil, note: String? = nil, setBy: String = "user"
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.targetKind = targetKind
        self.itemId = itemId
        self.lotId = lotId
        self.tier = tier
        self.sortKey = sortKey
        self.minBid = minBid
        self.maxBid = maxBid
        self.currency = currency
        self.note = note
        self.setBy = setBy
    }
}

/// `assistant_profile` (WP-7.1): `id = user_id`. What the household told the assistant, what it
/// remembers, and the monthly cap.
public struct AssistantProfile: SyncedRecord {
    public static let entity = SyncEntity.assistantProfile
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var profileMd: String?
    public var memoryMd: String?
    public var monthlyBudgetUsd: Decimal

    public init(
        id: EntityID, createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, profileMd: String? = nil, memoryMd: String? = nil,
        monthlyBudgetUsd: Decimal = 20
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.profileMd = profileMd
        self.memoryMd = memoryMd
        self.monthlyBudgetUsd = monthlyBudgetUsd
    }
}

/// `past_purchases` (WP-7.1, SHOP-14): what the household bought and whether they were glad.
public struct PastPurchase: SyncedRecord {
    public static let entity = SyncEntity.pastPurchases
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var title: String
    public var category: String?
    public var house: String?
    public var pricePaid: Decimal?
    public var currency: String?
    /// `yyyy-MM-dd`.
    public var boughtAt: String?
    /// `glad`, `regret` or `neutral`.
    public var verdict: String
    public var note: String?
    public var itemId: EntityID?

    public init(
        id: EntityID = EntityID(), createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, title: String, category: String? = nil,
        house: String? = nil, pricePaid: Decimal? = nil, currency: String? = nil, boughtAt: String? = nil,
        verdict: String = "neutral", note: String? = nil, itemId: EntityID? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.title = title
        self.category = category
        self.house = house
        self.pricePaid = pricePaid
        self.currency = currency
        self.boughtAt = boughtAt
        self.verdict = verdict
        self.note = note
        self.itemId = itemId
    }
}
