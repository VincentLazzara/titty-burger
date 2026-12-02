import Foundation
import GRDB
import Observation
import SaverCore

/// The Storage screen's data: bytes in the blob cache by what holds them and by collection, the
/// pins of this Mac, and "Clear cache". Reloads when the cache, the pins or the collections change.
@MainActor
@Observable
final class StorageModel {
    static let tables = [
        "local_asset_cache", "offline_pins", "assets", "collections", "item_collections", "items", "outbox",
        "download_queue",
    ]

    struct CollectionRow: Identifiable, Equatable {
        let id: EntityID
        let name: String
        let isChild: Bool
        let bytes: Int64
        let pinnedBytes: Int64
        let kept: Bool
    }

    let engine: SyncEngine
    private(set) var breakdown = CacheBreakdown.empty
    private(set) var pins = OfflinePins()
    private(set) var collections: [CollectionRow] = []
    private(set) var downloads: DownloadProgress?
    /// Bytes that the last "Clear cache" removed.
    private(set) var cleared: Int64?
    private(set) var loaded = false
    private(set) var failureMessage: String?

    private let observer = StoreRegionObserver(tables: StorageModel.tables)
    private var progressTask: Task<Void, Never>?
    private var reloading = false
    private var reloadAgain = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    private var stopped = false

    init(engine: SyncEngine) {
        self.engine = engine
    }

    func start() async {
        observer.start(in: engine.store.pool) { [weak self] in Task { await self?.reload() } }
        let feed = engine.downloadProgress
        progressTask = Task { [weak self] in
            for await progress in feed.updates() {
                guard let self else { return }
                self.downloads = progress.assetID == nil ? nil : progress
            }
        }
        await reload()
    }

    /// Stops observing. Call before the engine's store closes.
    func stop() {
        stopped = true
        observer.stop()
        progressTask?.cancel()
        progressTask = nil
    }

    func reload() async {
        guard !stopped else { return }
        guard !reloading else {
            reloadAgain = true
            await withCheckedContinuation { waiters.append($0) }
            return
        }
        reloading = true
        defer {
            reloading = false
            let finished = waiters
            waiters = []
            for waiter in finished { waiter.resume() }
        }
        repeat {
            reloadAgain = false
            do {
                let breakdown = try await engine.cacheBreakdown()
                let pins = try await engine.pins()
                let entries = try await engine.store.pool.read { db in
                    try Row.fetchAll(
                        db, sql: "SELECT id, name, parent_id, sort_key FROM collections WHERE deleted_at IS NULL"
                    ).map { CollectionEntry(id: $0["id"], name: $0["name"], parentID: $0["parent_id"], sortKey: $0["sort_key"]) }
                }
                self.breakdown = breakdown
                self.pins = pins
                collections = Self.rows(entries, breakdown: breakdown, pins: pins)
                loaded = true
            } catch {
                SaverLog.failure(.store, "storage_reload_failed", error)
            }
        } while reloadAgain && !stopped
    }

    static func rows(_ entries: [CollectionEntry], breakdown: CacheBreakdown, pins: OfflinePins) -> [CollectionRow] {
        let bytes = Dictionary(uniqueKeysWithValues: breakdown.collections.map { ($0.id, $0) })
        let parents = Set(entries.map(\.id))
        return LibraryReader.ordered(entries).map { entry in
            CollectionRow(
                id: entry.id, name: entry.name, isChild: entry.parentID.map(parents.contains) ?? false,
                bytes: bytes[entry.id]?.bytes ?? 0, pinnedBytes: bytes[entry.id]?.pinnedBytes ?? 0,
                kept: pins.collections.contains(entry.id))
        }
    }

    // MARK: - Actions

    /// "Keep entire library offline" (Mac): every live item's files download and stay.
    func setLibraryKept(_ on: Bool) async {
        await act { on ? try await self.engine.pin(.library) : try await self.engine.unpin(.library) }
    }

    func setCollectionKept(_ id: EntityID, _ on: Bool) async {
        await act { on ? try await self.engine.pin(.collection, id: id) : try await self.engine.unpin(.collection, id: id) }
    }

    func setItemsKept(_ ids: [EntityID], _ on: Bool) async {
        await act {
            for id in ids { on ? try await self.engine.pin(.item, id: id) : try await self.engine.unpin(.item, id: id) }
        }
    }

    /// "Clear cache": removes uploaded files that no pin keeps (`SyncEngine.clearCache`).
    func clearCache() async {
        await act { self.cleared = try await self.engine.clearCache() }
    }

    private func act(_ work: () async throws -> Void) async {
        failureMessage = nil
        do {
            try await work()
        } catch {
            SaverLog.failure(.blobs, "storage_action_failed", error)
            failureMessage = String(localized: .storage("Saver could not do this. Try again."))
        }
        await reload()
    }
}
