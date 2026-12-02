import Foundation
import GRDB
import Observation

/// The item detail of a product or auction item, for the Mac and the iPhone app: the record, read
/// again after each change of its rows, and the corrections the user makes. Opening the detail
/// asks for the gallery originals (`03`: originals on demand).
@MainActor
@Observable
public final class ListingRecordModel {
    public let itemID: EntityID
    public let engine: SyncEngine
    public private(set) var record: ListingRecord?
    public private(set) var loaded = false
    /// The last write that failed; the view shows it until the next write.
    public private(set) var writeError: String?
    @ObservationIgnored private var cancellable: AnyDatabaseCancellable?
    @ObservationIgnored private var requested: Set<EntityID> = []

    public init(itemID: EntityID, engine: SyncEngine) {
        self.itemID = itemID
        self.engine = engine
    }

    public func start() {
        guard cancellable == nil else { return }
        let tables = [
            "items", "product_details", "auction_details", "assets", "local_asset_cache", "listing_fills", "outbox",
        ]
        cancellable = DatabaseRegionObservation(tracking: tables.map { Table($0) }).start(
            in: engine.store.pool, onError: { error in SaverLog.failure(.store, "record_observation_failed", error) },
            onChange: { [weak self] _ in Task { @MainActor in await self?.reload() } })
        Task { await reload() }
    }

    public func stop() {
        cancellable?.cancel()
        cancellable = nil
    }

    public func reload() async {
        do {
            record = try await engine.listingRecord(itemID: itemID)
        } catch {
            SaverLog.failure(.store, "record_read_failed", error)
        }
        loaded = true
        await requestOriginals()
    }

    // MARK: - Corrections

    public func set(_ value: ListingField.Value?, for key: ListingField.Key) async {
        await perform { [itemID] engine in try await engine.setListingValue(value, for: key, itemID: itemID) }
    }

    public func useSiteValue(_ key: ListingField.Key) async {
        await perform { [itemID] engine in try await engine.useSiteValue(key, itemID: itemID) }
    }

    public func setUseOriginal(_ on: Bool) async {
        await perform { [itemID] engine in try await engine.setUseOriginal(on, itemID: itemID) }
    }

    public func setPolish(paddingPct: Double? = nil, shadow: String? = nil) async {
        await perform { [itemID] engine in
            try await engine.setPolishParams(itemID: itemID, paddingPct: paddingPct, shadow: shadow)
        }
    }

    public func rerunPolish() async {
        await perform { [itemID] engine in try await engine.rerunPolish(itemID: itemID) }
    }

    private func perform(_ body: @escaping @Sendable (SyncEngine) async throws -> Void) async {
        writeError = nil
        do {
            try await body(engine)
        } catch {
            SaverLog.failure(.store, "record_write_failed", error)
            writeError = String(describing: error)
        }
        await reload()
    }

    /// Queues each gallery original that is on the server and not here, once per detail.
    private func requestOriginals() async {
        guard let record else { return }
        for asset in record.originals
        where asset.state == .uploaded && record.files[asset.id] == nil && requested.insert(asset.id).inserted {
            try? await engine.requestDownload(assetID: asset.id)
        }
    }
}
