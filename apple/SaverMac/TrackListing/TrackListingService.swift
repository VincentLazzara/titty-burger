import AppKit
import Observation
import SaverCore

/// The listing reader of the open account on this Mac (WP-3.10). It reads pending listings when
/// an account opens and when the app becomes active, and it keeps one `ListingFiller` per account.
@MainActor
@Observable
final class TrackListingService {
    static let shared = TrackListingService()

    private(set) var filler: ListingFiller?
    /// Set when the adapter bundle is not in the app (a build without `make ext-adapters`).
    private(set) var unavailable = false
    @ObservationIgnored private var engine: () -> SyncEngine? = { nil }

    /// Watches the account of `model` and the app's activation.
    static func install(model: AppModel) {
        let service = shared
        service.engine = { [weak model] in model?.library?.engine }
        service.watch(model)
        NotificationCenter.default.addObserver(
            forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { _ = Task { await shared.filler?.runDue() } }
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
        guard engine?.userID != filler?.engine.userID else { return }
        filler = engine.flatMap(makeFiller)
        if let filler { Task { await filler.runDue() } }
    }

    /// For tests and the Track Listing window: the filler of `engine`, made when needed.
    func filler(for engine: SyncEngine) -> ListingFiller? {
        if let filler, filler.engine.userID == engine.userID { return filler }
        filler = makeFiller(engine)
        return filler
    }

    private func makeFiller(_ engine: SyncEngine) -> ListingFiller? {
        do {
            let filler = ListingFiller(engine: engine, bridge: try AdapterBridge(bundle: .main))
            unavailable = false
            return filler
        } catch {
            SaverLog.failure(.capture, "adapter_bundle_missing", error)
            unavailable = true
            return nil
        }
    }

    /// Track Listing: save each URL now, then read it.
    @discardableResult
    func track(_ urls: [URL], engine: SyncEngine) async -> Bool {
        guard let filler = filler(for: engine), !urls.isEmpty else { return false }
        do {
            try await filler.track(urls)
            return true
        } catch {
            SaverLog.failure(.capture, "listing_track_failed", error)
            return false
        }
    }

    /// Paste and drop: auction catalogs go to the tracker (WP-6.3); URLs that the registry matches
    /// are tracked; the others go to Import as they would without this feature.
    func route(_ candidates: [TrackListingInput.Candidate], context: LibraryContext) async {
        guard let filler = filler(for: context.engine) else {
            ImportFeature.run(ImportRead(inputs: candidates.map(\.fallback)), context: context)
            return
        }
        // WP-6.3: catalog addresses go to the auction tracker first.
        var rest: [TrackListingInput.Candidate] = []
        for candidate in candidates {
            if await CatalogRefreshService.shared.isCatalog(candidate.url, engine: context.engine) {
                await CatalogRefreshService.shared.track(candidate.url, engine: context.engine)
            } else {
                rest.append(candidate)
            }
        }
        let split = await Self.partition(rest) { (try? await filler.match($0)) != nil }
        if !split.listings.isEmpty { await track(split.listings, engine: context.engine) }
        if !split.others.isEmpty { ImportFeature.run(ImportRead(inputs: split.others), context: context) }
    }

    /// Listing URLs to track and the Import inputs of the rest, in order.
    static func partition(
        _ candidates: [TrackListingInput.Candidate], isListing: (URL) async -> Bool
    ) async -> (listings: [URL], others: [ImportInput]) {
        var listings: [URL] = []
        var others: [ImportInput] = []
        for candidate in candidates {
            if await isListing(candidate.url) { listings.append(candidate.url) } else { others.append(candidate.fallback) }
        }
        return (listings, others)
    }
}
