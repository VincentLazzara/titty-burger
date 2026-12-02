import Foundation
import GRDB
import Observation

/// The listing summary of one item, read again when its listing rows or its fill change. For the
/// detail views of the Mac and the iPhone app.
@MainActor
@Observable
public final class ListingSummaryModel {
    public let itemID: EntityID
    public let engine: SyncEngine
    public private(set) var summary: ListingSummary?
    @ObservationIgnored private var cancellable: AnyDatabaseCancellable?

    public init(itemID: EntityID, engine: SyncEngine) {
        self.itemID = itemID
        self.engine = engine
    }

    public func start() {
        guard cancellable == nil else { return }
        let tables = ["product_details", "auction_details", "listing_fills"].map { Table($0) }
        cancellable = DatabaseRegionObservation(tracking: tables).start(
            in: engine.store.pool, onError: { error in SaverLog.failure(.store, "listing_observation_failed", error) },
            onChange: { [weak self] _ in Task { @MainActor in await self?.reload() } })
        Task { await reload() }
    }

    public func stop() {
        cancellable?.cancel()
        cancellable = nil
    }

    public func reload() async {
        summary = try? await engine.listingSummary(itemID: itemID)
    }
}
