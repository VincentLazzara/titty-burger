import Foundation
import GRDB
import Observation

/// Price information and comparisons of one product or auction item (WP-3.7), for the Mac and the
/// iPhone detail.
public struct ObservationsPage: Equatable, Sendable {
    public var history: PriceHistory
    /// Keepa's chart image for the item's ASIN and store; nil when there is none.
    public var keepaChart: URL?
    public var similar: SimilarSearch?
    public var comparisons: [Comparison]

    public init(
        history: PriceHistory = PriceHistory(), keepaChart: URL? = nil, similar: SimilarSearch? = nil,
        comparisons: [Comparison] = []
    ) {
        self.history = history
        self.keepaChart = keepaChart
        self.similar = similar
        self.comparisons = comparisons
    }

    public func external(online: Bool) -> ExternalHistory { ExternalHistory(chart: keepaChart, online: online) }

    public func comparisons(_ relation: LinkRelation) -> [Comparison] {
        comparisons.filter { $0.relation == relation }
    }
}

extension SyncEngine {
    /// Nil when the item is purged, unknown, or not a product or auction item.
    public func observationsPage(itemID: EntityID) throws -> ObservationsPage? {
        try dbRead { db in
            guard let item = try Item.fetchOne(db, sql: "SELECT * FROM items WHERE id = ? AND purged_at IS NULL", arguments: [itemID])
            else { return nil }
            let product = try ProductDetails.filter(Column("deleted_at") == nil).filter(key: itemID).fetchOne(db)
            let auction = try AuctionDetails.filter(Column("deleted_at") == nil).filter(key: itemID).fetchOne(db)
            guard let card = CardListing(item: item, product: product, auction: auction, assets: []) else { return nil }
            let observations = try PriceObservation.fetchAll(
                db, sql: "SELECT * FROM price_observations WHERE item_id = ? AND deleted_at IS NULL ORDER BY observed_at, id",
                arguments: [itemID])
            let site = product?.site
            return ObservationsPage(
                history: PriceHistory(observations: observations, auction: card.auction),
                keepaChart: site == .amazon ? KeepaChart.url(asin: product?.listingId, sourceURL: item.sourceUrl) : nil,
                similar: SimilarSearch.make(site: site, sourceURL: item.sourceUrl, title: item.title ?? item.sourceTitle),
                comparisons: try Comparison.read(db, itemID: itemID))
        }
    }
}

/// The page, read again after each change of its rows, and the comparison edits.
@MainActor
@Observable
public final class ObservationsModel {
    public let itemID: EntityID
    public let engine: SyncEngine
    public private(set) var page: ObservationsPage?
    public private(set) var loaded = false
    /// The last edit that failed; the view shows it until the next edit.
    public private(set) var writeError: ComparisonError?
    public private(set) var writeFailed = false
    @ObservationIgnored private var cancellable: AnyDatabaseCancellable?

    public init(itemID: EntityID, engine: SyncEngine) {
        self.itemID = itemID
        self.engine = engine
    }

    public func start() {
        guard cancellable == nil else { return }
        let tables = ["items", "product_details", "auction_details", "price_observations", "item_links"]
        cancellable = DatabaseRegionObservation(tracking: tables.map { Table($0) }).start(
            in: engine.store.pool, onError: { error in SaverLog.failure(.store, "observations_observation_failed", error) },
            onChange: { [weak self] _ in Task { @MainActor in await self?.reload() } })
        Task { await reload() }
    }

    public func stop() {
        cancellable?.cancel()
        cancellable = nil
    }

    public func reload() async {
        do {
            page = try await engine.observationsPage(itemID: itemID)
        } catch {
            SaverLog.failure(.store, "observations_read_failed", error)
        }
        loaded = true
    }

    public func candidates(matching query: String) async -> [ComparisonCandidate] {
        (try? await engine.comparisonCandidates(itemID: itemID, query: query)) ?? []
    }

    /// True when the link was saved.
    @discardableResult
    public func compare(with relatedID: EntityID, relation: LinkRelation, note: String?) async -> Bool {
        await perform { [itemID] engine in
            try await engine.addComparison(itemID: itemID, relatedItemID: relatedID, relation: relation, note: note)
        }
    }

    /// True when the link was saved; false (with `writeError` `.invalidURL`) for text that is not a
    /// web address.
    @discardableResult
    public func compare(withAddress text: String, relation: LinkRelation, note: String?) async -> Bool {
        guard let url = ComparisonURL.parse(text) else {
            writeError = .invalidURL
            return false
        }
        return await perform { [itemID] engine in
            try await engine.addComparison(itemID: itemID, url: url, relation: relation, note: note)
        }
    }

    public func setRelation(_ relation: LinkRelation, of linkID: EntityID) async {
        await perform { engine in try await engine.setComparisonRelation(relation, linkID: linkID) }
    }

    public func remove(_ linkID: EntityID) async {
        await perform { engine in try await engine.removeComparison(linkID: linkID) }
    }

    @discardableResult
    private func perform(_ body: @escaping @Sendable (SyncEngine) async throws -> Void) async -> Bool {
        writeError = nil
        writeFailed = false
        var saved = true
        do {
            try await body(engine)
        } catch let error as ComparisonError {
            writeError = error
            saved = false
        } catch {
            SaverLog.failure(.store, "comparison_write_failed", error)
            writeFailed = true
            saved = false
        }
        await reload()
        return saved
    }
}
