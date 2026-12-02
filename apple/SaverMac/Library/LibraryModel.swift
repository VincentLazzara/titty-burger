import Foundation
import GRDB
import Observation
import SaverCore

/// The open account's library: everything the window shows (`LibraryContents`), the Needs
/// attention count and download progress. Reloads when the store changes (sync, downloads,
/// local edits). Per-window state (sidebar choice, selection, layout) is in `LibraryBrowser`.
@MainActor
@Observable
final class LibraryModel {
    let engine: SyncEngine
    let remote: RemoteAccount
    private(set) var contents = LibraryContents.empty
    /// Live items (not in Trash), newest first.
    private(set) var items: [ItemSnapshot] = []
    private(set) var attentionCount = 0
    private(set) var downloads: DownloadProgress?
    private(set) var loaded = false

    private let changes = StoreChanges()
    private var progressTask: Task<Void, Never>?
    private var reloading = false
    private var reloadAgain = false
    private var stopped = false

    init(engine: SyncEngine, remote: RemoteAccount) {
        self.engine = engine
        self.remote = remote
    }

    func start() async {
        changes.start(in: engine.store.pool) { [weak self] in self?.scheduleReload() }
        let feed = engine.downloadProgress
        progressTask = Task { [weak self] in
            for await progress in feed.updates() {
                guard let self else { return }
                self.downloads = progress.assetID == nil ? nil : progress
            }
        }
        await engine.start()
        await reload()
    }

    /// Stops observing. Call before the engine's store closes.
    func stop() async {
        stopped = true
        changes.stop()
        progressTask?.cancel()
        progressTask = nil
    }

    func scheduleReload() {
        Task { await reload() }
    }

    /// One reload at a time; a call during a reload makes it run once more.
    func reload() async {
        guard !stopped else { return }
        guard !reloading else {
            reloadAgain = true
            return
        }
        reloading = true
        defer { reloading = false }
        repeat {
            reloadAgain = false
            do {
                let contents = try await LibraryReader.contents(engine: engine)
                self.contents = contents
                items = contents.items.filter { !$0.inTrash }
                attentionCount = try await engine.attention().count
                loaded = true
            } catch {
                SaverLog.failure(.store, "library_reload_failed", error)
            }
        } while reloadAgain && !stopped
    }
}

/// Calls `onChange` on the main actor after each commit that touches what the library shows.
final class StoreChanges: @unchecked Sendable {
    static let tables = [
        "items", "assets", "devices", "local_asset_cache", "outbox", "note_revisions", "collections",
        "item_collections", "item_tags", "reading_content", "transcripts", "product_details", "auction_details",
    ]
    private let lock = NSLock()
    private var cancellable: AnyDatabaseCancellable?

    func start(in pool: DatabasePool, onChange: @escaping @MainActor @Sendable () -> Void) {
        let observation = DatabaseRegionObservation(tracking: Self.tables.map { Table($0) })
        let cancellable = observation.start(
            in: pool, onError: { error in SaverLog.failure(.store, "observation_failed", error) },
            onChange: { _ in Task { @MainActor in onChange() } })
        lock.withLock { self.cancellable = cancellable }
    }

    func stop() {
        let cancellable = lock.withLock {
            defer { self.cancellable = nil }
            return self.cancellable
        }
        cancellable?.cancel()
    }
}
