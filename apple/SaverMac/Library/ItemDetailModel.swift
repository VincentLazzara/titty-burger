import Foundation
import Observation
import SaverCore

/// One item in the detail view. The original downloads when the item is opened (`03`:
/// originals on demand), with progress. The note is edited in `NoteSection`.
@MainActor
@Observable
final class ItemDetailModel {
    let itemID: EntityID
    let engine: SyncEngine
    private(set) var snapshot: ItemSnapshot?
    private(set) var loaded = false
    /// 0...1 while the original downloads.
    private(set) var progress: Double?

    private let changes = StoreChanges()
    private var progressTask: Task<Void, Never>?
    private var requested: Set<EntityID> = []
    private var markedUsed: Set<EntityID> = []
    private var reloading = false
    private var reloadAgain = false
    private var stopped = false

    init(itemID: EntityID, engine: SyncEngine) {
        self.itemID = itemID
        self.engine = engine
    }

    func start() async {
        changes.start(in: engine.store.pool) { [weak self] in Task { await self?.reload() } }
        let feed = engine.downloadProgress
        progressTask = Task { [weak self] in
            for await update in feed.updates() {
                guard let self else { return }
                self.apply(update)
            }
        }
        await reload()
    }

    func stop() {
        stopped = true
        changes.stop()
        progressTask?.cancel()
    }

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
                snapshot = try await LibraryReader.snapshots(engine: engine, itemID: itemID).first
                loaded = true
                try await fetchPrimaryIfNeeded()
            } catch {
                SaverLog.failure(.store, "detail_reload_failed", error)
            }
        } while reloadAgain && !stopped
    }

    /// Asks for the original once it is on the server and not here; marks it used once it is.
    private func fetchPrimaryIfNeeded() async throws {
        guard let snapshot, let primary = snapshot.primary else { return }
        if snapshot.primaryFile != nil {
            progress = nil
            if markedUsed.insert(primary.id).inserted { _ = try await engine.localFile(assetID: primary.id) }
        } else if primary.state == .uploaded, snapshot.status.online, requested.insert(primary.id).inserted {
            try await engine.requestDownload(assetID: primary.id)
        }
    }

    private func apply(_ update: DownloadProgress) {
        guard let primary = snapshot?.primary, snapshot?.primaryFile == nil else { return }
        if update.assetID == primary.id {
            let total = update.bytesExpected > 0 ? update.bytesExpected : primary.bytes
            progress = total > 0 ? min(1, Double(update.bytesReceived) / Double(total)) : nil
        } else if update.assetID == nil, update.failed > 0 {
            // The run ended without the file: ask again on the next change.
            requested.remove(primary.id)
            progress = nil
        }
    }
}
