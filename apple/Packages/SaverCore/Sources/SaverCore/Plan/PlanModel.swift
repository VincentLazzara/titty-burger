import Foundation
import GRDB
import Observation

/// Ids of tier-list entries (`tools/fixtures/uuid-namespaces.json`, NS_PLAN_ENTRY): one entry per
/// item or lot on every device.
public enum PlanIDs {
    public static let namespace = UUID(uuidString: "c3a1f2e4-5b6d-4e7f-9a0b-1c2d3e4f5a6b")!
    public static let tiers = ["S", "A", "B", "C"]

    public static func entryID(_ target: ResearchRunner.Target) -> EntityID {
        switch target {
        case let .item(id): EntityID(TagRules.uuidV5(namespace: namespace, name: "item:\(id.string)"))
        case let .lot(id): EntityID(TagRules.uuidV5(namespace: namespace, name: "lot:\(id.string)"))
        }
    }
}

/// One entry as the tier list shows it.
public struct PlanRow: Identifiable, Equatable, Sendable {
    public var entry: PlanEntry
    public var title: String
    public var auction: Auction?
    public var lot: AuctionLot?
    public var id: EntityID { entry.id }
    public var setByAssistant: Bool { entry.setBy == "assistant" }
}

extension SyncEngine {
    /// Puts an item or lot in `tier` at `index` of that tier (nil `tier` takes it off the list).
    /// `order` is the tier's current entry ids in display order, without the moved entry.
    public func setPlanTier(_ target: ResearchRunner.Target, tier: String?, index: Int, order: [EntityID]) throws {
        let id = PlanIDs.entryID(target)
        try dbWrite { db in
            var fields: JSONMap = ["set_by": .string("user")]
            if try PlanEntry.fetchOne(db, key: id) == nil {
                switch target {
                case let .item(item):
                    fields["target_kind"] = .string("item")
                    fields["item_id"] = .string(item.string)
                case let .lot(lot):
                    fields["target_kind"] = .string("lot")
                    fields["lot_id"] = .string(lot.string)
                }
            }
            if let tier {
                let entries = try PlanEntry.filter(keys: order).fetchAll(db)
                var byID: [EntityID: String] = [:]
                for entry in entries { if let key = entry.sortKey { byID[entry.id] = key } }
                let sorted: [String] = order.filter { $0 != id }.compactMap { byID[$0] }
                let at = max(0, min(index, sorted.count))
                let lower: String? = at > 0 ? sorted[at - 1] : nil
                let upper: String? = at < sorted.count ? sorted[at] : nil
                fields["tier"] = .string(tier)
                fields["sort_key"] = .string(SortKey.between(lower, upper))
            } else {
                fields["tier"] = .null
            }
            try write(.planEntries, id: id, fields: fields, db: db)
        }
        trigger(.localChange)
    }

    /// Min and max bid, currency and note of an entry; nil clears a value.
    public func setPlanBids(_ target: ResearchRunner.Target, min: Decimal?, max: Decimal?, currency: String?, note: String?)
        throws
    {
        let number = { (value: Decimal?) -> JSONValue in
            value.map { .number(NSDecimalNumber(decimal: $0).doubleValue) } ?? .null
        }
        try write(
            .planEntries, id: PlanIDs.entryID(target),
            fields: [
                "min_bid": number(min), "max_bid": number(max), "currency": currency.map(JSONValue.string) ?? .null,
                "note": note.map(JSONValue.string) ?? .null, "set_by": .string("user"),
            ])
    }

    /// An item's budget (SHOP-12); nil clears it.
    public func setBudget(itemID: EntityID, amount: Decimal?, currency: String?) throws {
        try write(
            .items, id: itemID,
            fields: [
                "budget": amount.map { .number(NSDecimalNumber(decimal: $0).doubleValue) } ?? .null,
                "budget_currency": currency.map(JSONValue.string) ?? .null,
            ])
    }
}

/// The tier list (WP-7.3, SHOP-12): S, A, B and C in their order, with each lot's auction. Entries
/// of archived or hidden auctions and of items in Trash leave the list.
@MainActor
@Observable
public final class PlanModel {
    public let engine: SyncEngine
    public private(set) var tiers: [String: [PlanRow]] = [:]
    @ObservationIgnored private var cancellable: AnyDatabaseCancellable?

    public init(engine: SyncEngine) {
        self.engine = engine
    }

    public func start() {
        guard cancellable == nil else { return }
        cancellable = DatabaseRegionObservation(
            tracking: [Table("plan_entries"), Table("auctions"), Table("auction_lots"), Table("items")]
        ).start(
            in: engine.store.pool, onError: { error in SaverLog.failure(.store, "plan_observation_failed", error) },
            onChange: { [weak self] _ in Task { @MainActor in await self?.reload() } })
        Task { await reload() }
    }

    public func stop() {
        cancellable?.cancel()
        cancellable = nil
    }

    public func reload() async {
        let rows: [PlanRow] = (try? await engine.store.pool.read { db in
            let entries = try PlanEntry.filter(Column("deleted_at") == nil && Column("tier") != nil).fetchAll(db)
            let lots = try AuctionLot.filter(keys: entries.compactMap(\.lotId)).fetchAll(db)
            let lotsByID = Dictionary(uniqueKeysWithValues: lots.map { ($0.id, $0) })
            let auctions = try Auction.filter(keys: Set(lots.map(\.auctionId))).fetchAll(db)
            let auctionsByID = Dictionary(uniqueKeysWithValues: auctions.map { ($0.id, $0) })
            let items = try Item.filter(keys: entries.compactMap(\.itemId)).fetchAll(db)
            let itemsByID = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
            return entries.compactMap { entry -> PlanRow? in
                if let lotID = entry.lotId {
                    guard let lot = lotsByID[lotID], let auction = auctionsByID[lot.auctionId],
                        auction.state != .archived, !auction.hidden, auction.deletedAt == nil
                    else { return nil }
                    return PlanRow(entry: entry, title: lot.title ?? lot.lotNumber, auction: auction, lot: lot)
                }
                guard let itemID = entry.itemId, let item = itemsByID[itemID], item.deletedAt == nil,
                    item.purgedAt == nil
                else { return nil }
                return PlanRow(entry: entry, title: item.title ?? item.sourceDomain ?? "", auction: nil, lot: nil)
            }
        }) ?? []
        var tiers: [String: [PlanRow]] = [:]
        for tier in PlanIDs.tiers {
            tiers[tier] = rows.filter { $0.entry.tier == tier }.sorted {
                ($0.entry.sortKey ?? "", $0.id.string) < ($1.entry.sortKey ?? "", $1.id.string)
            }
        }
        self.tiers = tiers
    }

    public func move(_ target: ResearchRunner.Target, to tier: String?, index: Int) async {
        let order = tier.map { (tiers[$0] ?? []).map(\.id) } ?? []
        try? await engine.setPlanTier(target, tier: tier, index: index, order: order)
        await reload()
    }
}
