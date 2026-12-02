import Foundation
import GRDB

/// When this device last read Keepa for an item. Local only: another device with its own key keeps
/// its own times.
public protocol KeepaFetchLog: Sendable {
    func lastFetch(itemID: EntityID) -> Date?
    func recordFetch(itemID: EntityID, at date: Date)
}

/// `UserDefaults`, one dictionary per account.
public struct DefaultsKeepaFetchLog: KeepaFetchLog, @unchecked Sendable {
    let defaults: UserDefaults
    let key: String

    public init(userID: EntityID, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        self.key = "keepa.fetched.\(userID.string)"
    }

    public func lastFetch(itemID: EntityID) -> Date? {
        (defaults.dictionary(forKey: key)?[itemID.string] as? Double).map(Date.init(timeIntervalSince1970:))
    }

    public func recordFetch(itemID: EntityID, at date: Date) {
        var map = defaults.dictionary(forKey: key) ?? [:]
        map[itemID.string] = date.timeIntervalSince1970
        defaults.set(map, forKey: key)
    }
}

public final class InMemoryKeepaFetchLog: KeepaFetchLog, @unchecked Sendable {
    private let lock = NSLock()
    private var times: [EntityID: Date] = [:]

    public init() {}

    public func lastFetch(itemID: EntityID) -> Date? { lock.withLock { times[itemID] } }

    public func recordFetch(itemID: EntityID, at date: Date) { lock.withLock { times[itemID] = date } }
}

/// Keepa price history of saved Amazon items, sent as `external` reports (`05` "Amazon and Keepa",
/// SHOP-06). Without a key nothing is requested. An item is read at most once a day per device.
public struct KeepaHistoryUpdater: Sendable {
    public static let interval: TimeInterval = 24 * 3600

    public enum Outcome: Equatable, Sendable {
        case noKey
        /// Not an Amazon product with an ASIN in a store Keepa tracks.
        case notTracked
        /// Read less than `interval` ago.
        case notDue
        /// Reports queued (0 when Keepa had no new prices).
        case reported(Int)
    }

    public let engine: SyncEngine
    public let client: KeepaClient
    public let log: any KeepaFetchLog
    let now: @Sendable () -> Date

    public init(engine: SyncEngine, client: KeepaClient, log: any KeepaFetchLog, now: @escaping @Sendable () -> Date = Date.init) {
        self.engine = engine
        self.client = client
        self.log = log
        self.now = now
    }

    public func updateIfDue(itemID: EntityID) async throws -> Outcome {
        guard client.keys.hasKey else { return .noKey }
        guard let target = try await engine.keepaTarget(itemID: itemID) else { return .notTracked }
        let date = now()
        if let last = log.lastFetch(itemID: itemID), date.timeIntervalSince(last) < Self.interval { return .notDue }
        let history: KeepaHistory
        do {
            history = try await client.history(asin: target.asin, store: target.store)
        } catch {
            SaverLog.failure(.sync, "keepa_failed", error, ["item": .string(itemID.string)])
            throw error
        }
        log.recordFetch(itemID: itemID, at: date)
        let queued = try await engine.reportExternal(itemID: itemID, history: history)
        SaverLog.log(
            .info, .sync, "keepa_fetched",
            [
                "item": .string(itemID.string), "points": .int(history.points.count), "reported": .int(queued),
                "tokens_left": history.tokensLeft.map { .int($0) } ?? .null,
            ])
        return .reported(queued)
    }
}

extension SyncEngine {
    /// UUIDv5 namespace of Keepa observation ids.
    static let keepaNamespace = UUID(uuidString: "adf3a33c-9572-40b2-8280-d49e1a587dbb")!

    /// The observation id of one Keepa price of one item: the same price read twice gives the same
    /// id, so the server stores it once (`apply_report` appends a row only for a new id). Ids are
    /// global, so the item id keeps another user's item with the same ASIN apart.
    public static func keepaObservationID(itemID: EntityID, asin: String, store: KeepaStore, minute: Int) -> EntityID {
        EntityID(
            TagRules.uuidV5(namespace: keepaNamespace, name: "keepa:\(itemID.string):\(asin):\(store.id):\(minute)"))
    }

    /// The ASIN and Keepa store of a live Amazon product item.
    public func keepaTarget(itemID: EntityID) throws -> (asin: String, store: KeepaStore)? {
        try dbRead { db in
            guard let item = try Item.fetchOne(db, key: itemID), item.deletedAt == nil, item.purgedAt == nil,
                let product = try ProductDetails.fetchOne(db, key: itemID), product.deletedAt == nil,
                product.site == .amazon, let asin = product.listingId?.trimmingCharacters(in: .whitespaces).uppercased(),
                KeepaChart.isASIN(asin), let store = KeepaStore.of(sourceURL: item.sourceUrl)
            else { return nil }
            return (asin, store)
        }
    }

    /// Queues one `report` op per Keepa price this device has not reported yet (`02`: kind
    /// `external`, source `keepa`, the product_details row). The server keeps them as `external`
    /// price observations and sets `seen_price` from the newest; they are not shown as this app's own.
    public func reportExternal(itemID: EntityID, history: KeepaHistory) throws -> Int {
        let queued = try dbWrite { db -> Int in
            var known = Set(
                try String.fetchAll(db, sql: "SELECT id FROM price_observations WHERE item_id = ?", arguments: [itemID]))
            for op in try SyncDatabase.ops(db) where op.op == .report && op.entityId == itemID {
                if case let .object(observation)? = op.fields["observation"], let id = observation["id"]?.stringValue {
                    known.insert(id)
                }
            }
            var count = 0
            for point in history.points {
                let id = Self.keepaObservationID(
                    itemID: itemID, asin: history.asin, store: history.store, minute: point.minute)
                guard !known.contains(id.string) else { continue }
                let observation: JSONMap = [
                    "id": .string(id.string), "observed_at": .string(WireDate.string(point.date)),
                    "kind": .string("external"), "status": .string("ok"), "source": .string("keepa"),
                    "fields": .object([
                        "price": .number(NSDecimalNumber(decimal: point.amount).doubleValue),
                        "currency": .string(history.store.currency),
                    ]),
                ]
                var entry = OutboxEntry(
                    entity: .productDetails, entityId: itemID, op: .report, fields: ["observation": .object(observation)],
                    createdAt: clock())
                try entry.insert(db)
                known.insert(id.string)
                count += 1
            }
            return count
        }
        if queued > 0 { trigger(.localChange) }
        return queued
    }
}
