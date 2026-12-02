import Foundation
import GRDB
import Observation

/// Attribute keys of `auction_lots.attributes`, `item_attributes.attributes` and their
/// `user_overrides` (`02` "Tracker tables", LIB-10).
public enum AttributeKey {
    public static let category = "category"
    public static let room = "room"
    public static let style = "style"
    public static let finish = "finish"
    public static let color = "color"
    public static let visualWeight = "visual_weight"
    public static let rug = "rug"
    public static let junk = "junk"
    public static let wishSuggested = "wish_suggested"
    public static let confidence = "confidence"
    public static let model = "model"
    public static let taggedAt = "tagged_at"
    /// The keys a person can change; the others describe the suggestion.
    public static let editable = [category, room, style, finish, color, visualWeight, rug, junk]
}

/// Suggested values with the user's values on top (LIB-10): the effective value of a key is the
/// override, else the suggestion. `isOverride` tells the view to show "Edited by you".
public struct EffectiveAttributes: Equatable, Sendable {
    public var suggested: JSONMap
    public var overrides: JSONMap

    public init(suggested: JSONMap?, overrides: JSONMap?) {
        self.suggested = suggested ?? [:]
        self.overrides = overrides ?? [:]
    }

    public func value(_ key: String) -> JSONValue? {
        if let value = overrides[key], value != .null { return value }
        if let value = suggested[key], value != .null { return value }
        return nil
    }

    public func text(_ key: String) -> String? { value(key)?.stringValue.flatMap { $0.isEmpty ? nil : $0 } }

    public func list(_ key: String) -> [String] {
        switch value(key) {
        case let .array(values)?: values.compactMap(\.stringValue)
        case let .string(text)?: [text]
        default: []
        }
    }

    public func isOverride(_ key: String) -> Bool { overrides[key] != nil && overrides[key] != .null }
    public var isSuggested: Bool { !suggested.isEmpty }
}

/// One lot as the tracker shows it.
public struct LotRow: Identifiable, Equatable, Sendable {
    public var lot: AuctionLot
    public var attributes: EffectiveAttributes
    public var id: EntityID { lot.id }

    public var seen: Bool { lot.userFlags?["seen_at"].map { $0 != .null } ?? false }
    public var starred: Bool { lot.userFlags?["starred"] == .bool(true) }
    public var hidden: Bool { lot.userFlags?["hidden"] == .bool(true) }
    /// The user's junk flag wins over the suggestion.
    public var junk: Bool {
        if let flag = lot.userFlags?["junk"], case let .bool(value) = flag { return value }
        return attributes.value(AttributeKey.junk) == .bool(true)
    }
    public var category: String? { attributes.text(AttributeKey.category) }
    public var room: String? { attributes.text(AttributeKey.room) }
    public var wishSuggested: Bool { attributes.value(AttributeKey.wishSuggested) == .bool(true) }
    public var saved: Bool { lot.itemId != nil }
    /// Hidden from the default view: hidden by the user, or junk.
    public var tucked: Bool { hidden || junk }
}

/// One tracked auction with the lots that pass the filters.
public struct AuctionGroup: Identifiable, Equatable, Sendable {
    public var auction: Auction
    public var lots: [LotRow]
    /// Lots that the filters keep but junk or hidden tucks away.
    public var tuckedCount: Int
    public var id: EntityID { auction.id }
}

/// The auctions of one house.
public struct HouseGroup: Identifiable, Equatable, Sendable {
    public var house: String?
    public var auctions: [AuctionGroup]
    public var id: String { house ?? "" }
}

/// What the tracker shows (WP-6.5).
public struct AuctionsFilter: Equatable, Sendable {
    public var category: String?
    public var room: String?
    /// Show lots that junk or hidden tuck away.
    public var showTucked = false
    /// Show archived auctions instead of open ones.
    public var archive = false
    public var starredOnly = false
    public var unseenOnly = false
    public var text = ""

    public init() {}
}

/// The auction tracker of one account (WP-6.5): tracked auctions grouped by house, their lots,
/// filters, the hidden count, seen marks and the library items of a category. Lots of auctions
/// that are hidden or deleted are not shown. Read again when tracker rows change.
@MainActor
@Observable
public final class AuctionsModel {
    public let engine: SyncEngine
    public var filter = AuctionsFilter() { didSet { if filter != oldValue { regroup() } } }
    public private(set) var houses: [HouseGroup] = []
    /// Every category and room among the visible auctions' lots, for the filter menus.
    public private(set) var categories: [String] = []
    public private(set) var rooms: [String] = []
    /// Lots that junk or hidden tucks away in the current filter ("Show hidden (n)").
    public private(set) var tuckedCount = 0
    public private(set) var archivedCount = 0
    @ObservationIgnored private var auctions: [Auction] = []
    @ObservationIgnored private var lots: [EntityID: [AuctionLot]] = [:]
    @ObservationIgnored private var cancellable: AnyDatabaseCancellable?

    public init(engine: SyncEngine) {
        self.engine = engine
    }

    public func start() {
        guard cancellable == nil else { return }
        cancellable = DatabaseRegionObservation(tracking: [Table("auctions"), Table("auction_lots")]).start(
            in: engine.store.pool, onError: { error in SaverLog.failure(.store, "auctions_observation_failed", error) },
            onChange: { [weak self] _ in Task { @MainActor in await self?.reload() } })
        Task { await reload() }
    }

    public func stop() {
        cancellable?.cancel()
        cancellable = nil
    }

    public func reload() async {
        let read: ([Auction], [AuctionLot])? = try? await engine.store.pool.read { db in
            let auctions = try Auction.filter(Column("deleted_at") == nil && Column("hidden") == false).fetchAll(db)
            let lots = try AuctionLot.filter(Column("deleted_at") == nil).fetchAll(db)
            return (auctions, lots)
        }
        let (auctions, lots) = read ?? ([], [])
        self.auctions = auctions
        self.lots = Dictionary(grouping: lots, by: \.auctionId)
        regroup()
    }

    /// Groups and filters in memory, so a filter change needs no read.
    func regroup() {
        let archive = filter.archive
        archivedCount = auctions.filter { $0.state == .archived }.count
        let shown = auctions.filter { ($0.state == .archived) == archive }
        var allCategories = Set<String>()
        var allRooms = Set<String>()
        var tucked = 0
        var groups: [AuctionGroup] = []
        let words = filter.text.lowercased().split(whereSeparator: \.isWhitespace).map(String.init)
        for auction in shown {
            let rows = (lots[auction.id] ?? []).map {
                LotRow(lot: $0, attributes: EffectiveAttributes(suggested: $0.attributes, overrides: $0.userOverrides))
            }
            .filter { $0.lot.observedStatus != .removed }
            .sorted { Self.lotOrder($0.lot, $1.lot) }
            for row in rows {
                if let category = row.category { allCategories.insert(category) }
                if let room = row.room { allRooms.insert(room) }
            }
            let kept = rows.filter { row in
                (filter.category == nil || row.category == filter.category)
                    && (filter.room == nil || row.room == filter.room)
                    && (!filter.starredOnly || row.starred) && (!filter.unseenOnly || !row.seen)
                    && (words.isEmpty || words.allSatisfy { word in
                        [row.lot.title, row.lot.description, row.category, row.lot.lotNumber].contains {
                            $0?.lowercased().contains(word) ?? false
                        }
                    })
            }
            let visible = filter.showTucked ? kept : kept.filter { !$0.tucked }
            let tuckedHere = kept.count - kept.filter { !$0.tucked }.count
            tucked += tuckedHere
            groups.append(AuctionGroup(auction: auction, lots: visible, tuckedCount: tuckedHere))
        }
        tuckedCount = tucked
        categories = allCategories.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
        rooms = allRooms.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
        let byHouse = Dictionary(grouping: groups, by: { $0.auction.house })
        houses = byHouse.map { house, auctions in
            HouseGroup(house: house, auctions: auctions.sorted { Self.auctionOrder($0.auction, $1.auction) })
        }
        .sorted { lhs, rhs in
            let left = lhs.auctions.first.map(\.auction).flatMap(\.observedEndsAt) ?? .distantFuture
            let right = rhs.auctions.first.map(\.auction).flatMap(\.observedEndsAt) ?? .distantFuture
            return left != right ? left < right : (lhs.house ?? "") < (rhs.house ?? "")
        }
    }

    /// Opening a lot marks it seen (one write for many lots).
    public func markSeen(_ lotIDs: [EntityID]) async {
        try? await engine.markLotsSeen(lotIDs)
    }

    /// Library items whose effective category is `category` (LIB-10 cross-view), newest first.
    public func libraryItems(category: String) async -> [Item] {
        (try? await engine.store.pool.read { db in
            let rows = try ItemAttributes.filter(Column("deleted_at") == nil).fetchAll(db)
            let ids = rows.filter {
                EffectiveAttributes(suggested: $0.attributes, overrides: $0.userOverrides).text(AttributeKey.category)
                    == category
            }.map(\.id)
            return try Item.filter(keys: ids).filter(Column("deleted_at") == nil && Column("purged_at") == nil)
                .order(Column("created_at").desc).fetchAll(db)
        }) ?? []
    }

    /// Ending soonest first; auctions without an end last.
    static func auctionOrder(_ lhs: Auction, _ rhs: Auction) -> Bool {
        let left = lhs.observedEndsAt ?? .distantFuture
        let right = rhs.observedEndsAt ?? .distantFuture
        return left != right ? left < right : lhs.id < rhs.id
    }

    /// Lot numbers in natural order ("2" before "10", "12A" after "12").
    static func lotOrder(_ lhs: AuctionLot, _ rhs: AuctionLot) -> Bool {
        let order = lhs.lotNumber.localizedStandardCompare(rhs.lotNumber)
        return order != .orderedSame ? order == .orderedAscending : lhs.id < rhs.id
    }
}

/// How fresh the tracker's values are (brief rule: never show stale values as fresh).
public enum AuctionFreshness: Equatable, Sendable {
    case neverRead
    /// The last read time and whether a later read failed.
    case read(Date, failed: String?)
    case failed(String)

    public init(_ auction: Auction) {
        switch (auction.lastPulledAt, auction.lastPullError) {
        case let (date?, error): self = .read(date, failed: error)
        case let (nil, error?): self = .failed(error)
        case (nil, nil): self = .neverRead
        }
    }

    /// Older than two of its read intervals (or a day for an ended auction): show as stale.
    public func isStale(_ auction: Auction, now: Date) -> Bool {
        guard case let .read(date, _) = self else { return true }
        let interval = CatalogCadence.interval(now: now, endsAt: auction.observedEndsAt) ?? 86_400
        return now.timeIntervalSince(date) > 2 * interval
    }
}

extension JSONValue {
    /// The map of an object value, else nil.
    public var objectValue: JSONMap? {
        if case let .object(map) = self { return map }
        return nil
    }
}
