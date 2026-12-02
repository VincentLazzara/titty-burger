import AppKit
import Observation
import SaverCore

/// The catalog reader of the open account on this Mac (WP-6.3): it reads tracked auctions on their
/// cadence (`CatalogCadence`) every minute while the app runs, and when the app becomes active.
/// One `CatalogPuller` per account, on the account's web data store.
@MainActor
@Observable
final class CatalogRefreshService {
    static let shared = CatalogRefreshService()
    static let period: TimeInterval = 60

    private(set) var puller: CatalogPuller?
    /// Set when the adapter bundle is not in the app (a build without `make ext-adapters`).
    private(set) var unavailable = false
    /// Called after each page of lots is written (WP-6.4 suggests their attributes).
    @ObservationIgnored var onLotsCommitted: (@MainActor (SyncEngine, EntityID, [EntityID]) async -> Void)?
    @ObservationIgnored private var engine: () -> SyncEngine? = { nil }
    @ObservationIgnored private var timer: Timer?

    static func install(model: AppModel) {
        let service = shared
        service.engine = { [weak model] in model?.library?.engine }
        service.watch(model)
        service.timer = Timer.scheduledTimer(withTimeInterval: period, repeats: true) { _ in
            MainActor.assumeIsolated { _ = Task { await shared.puller?.runDue() } }
        }
        NotificationCenter.default.addObserver(
            forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { _ = Task { await shared.puller?.runDue() } }
        }
    }

    private func watch(_ model: AppModel) {
        withObservationTracking {
            _ = model.library
        } onChange: { [weak self, weak model] in
            Task { @MainActor in
                guard let self, let model else { return }
                self.accountChanged()
                self.watch(model)
            }
        }
        accountChanged()
    }

    private func accountChanged() {
        let engine = engine()
        guard engine?.userID != puller?.engine.userID else { return }
        puller = engine.flatMap(makePuller)
        if let puller { Task { await puller.runDue() } }
        // WP-7.3: research labels for every card of the account.
        if let engine { _ = ResearchService.shared.badges(for: engine) }
    }

    /// The puller of `engine`, made when needed.
    func puller(for engine: SyncEngine) -> CatalogPuller? {
        if let puller, puller.engine.userID == engine.userID { return puller }
        puller = makePuller(engine)
        return puller
    }

    private func makePuller(_ engine: SyncEngine) -> CatalogPuller? {
        do {
            let puller = CatalogPuller(engine: engine, bridge: try AdapterBridge(bundle: .main))
            puller.onLotsCommitted = { [weak self] auctionID, lots in
                await self?.onLotsCommitted?(engine, auctionID, lots)
            }
            unavailable = false
            return puller
        } catch {
            SaverLog.failure(.capture, "adapter_bundle_missing", error)
            unavailable = true
            return nil
        }
    }

    /// Track Auction: save now, then read. False when the URL is not a catalog Saver reads.
    @discardableResult
    func track(_ url: URL, engine: SyncEngine) async -> Bool {
        guard let puller = puller(for: engine) else { return false }
        do {
            try await puller.track(url)
            return true
        } catch {
            SaverLog.failure(.capture, "auction_track_failed", error)
            return false
        }
    }

    /// Paste and drop routing: true when `url` is a catalog of a site with a catalog reader.
    func isCatalog(_ url: URL, engine: SyncEngine) async -> Bool {
        guard TrackerIDs.catalogAuctionID(url) != nil, let puller = puller(for: engine) else { return false }
        return await puller.matchCatalog(url) != nil
    }
}
