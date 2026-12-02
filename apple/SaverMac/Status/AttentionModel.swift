import Foundation
import Observation
import SaverCore

/// The Needs attention list of the open account: sync problems from `SyncEngine.attention()` and
/// failed jobs. Reloads when the store changes. Every action goes through the engine; the list
/// never edits rows itself.
@MainActor
@Observable
final class AttentionModel {
    static let tables = [
        "outbox", "sync_notices", "assets", "items", "reading_content", "transcripts", "product_details",
    ]

    let engine: SyncEngine
    private(set) var rows: [AttentionRow] = []
    private(set) var loaded = false
    /// What the last action could not do, in words for the user.
    private(set) var failureMessage: String?

    private let observer = StoreRegionObserver(tables: AttentionModel.tables)
    private var reloading = false
    private var reloadAgain = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    private var stopped = false

    init(engine: SyncEngine) {
        self.engine = engine
    }

    var count: Int { rows.count }

    func start() async {
        observer.start(in: engine.store.pool) { [weak self] in Task { await self?.reload() } }
        await reload()
    }

    /// Stops observing. Call before the engine's store closes.
    func stop() {
        stopped = true
        observer.stop()
    }

    /// One reload at a time. A call during a reload waits for a further pass, so the rows that it
    /// returns include every write that finished before the call.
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
                rows = try await Self.read(engine)
                loaded = true
            } catch {
                SaverLog.failure(.store, "attention_reload_failed", error)
            }
        } while reloadAgain && !stopped
    }

    static func read(_ engine: SyncEngine) async throws -> [AttentionRow] {
        let entries = try await engine.attention()
        var resolved: [ResolvedAttention] = []
        for entry in entries {
            let item = try await engine.itemID(of: entry)
            // A file that failed for an item in Trash is not a problem until the item comes back.
            if entry.kind == "asset_failed", let item, try await engine.isRemoved(item) { continue }
            resolved.append(ResolvedAttention(entry: entry, itemID: item))
        }
        let failures = try await engine.processingFailures()
        let items = Set(resolved.compactMap(\.itemID) + failures.map(\.itemID))
        let titles = try await engine.itemTitles(items)
        return AttentionRows.build(resolved, failures: failures, titles: titles)
    }

    // MARK: - Actions

    func retry(_ row: AttentionRow) async {
        await act {
            if case let .processing(kind, _) = row.kind, let item = row.itemID {
                try await self.engine.retryProcessing(itemID: item, kind: kind)
            } else {
                try await self.engine.retry(clientChangeIDs: row.changeIDs)
            }
        }
    }

    func discard(_ row: AttentionRow) async {
        await act { try await self.engine.discard(clientChangeIDs: row.changeIDs) }
    }

    /// Copies the item, its note and its files into a new item, then drops the paused ops.
    /// Returns the new item.
    @discardableResult
    func keepAsNewItem(_ row: AttentionRow) async -> EntityID? {
        guard let item = row.itemID else { return nil }
        var created: EntityID?
        await act { created = try await self.engine.keepAsNewItem(item) }
        return created
    }

    func dismiss(_ row: AttentionRow) async {
        let kind: String
        switch row.kind {
        case .restoreDropped: kind = "purged"
        case let .notice(name): kind = name
        default: return
        }
        await act { try await self.engine.dismissNotice(kind: kind, entityID: row.itemID) }
    }

    func moveToTrash(_ row: AttentionRow) async {
        guard let item = row.itemID else { return }
        await act { try await self.engine.delete(.items, id: item) }
    }

    /// The diagnostics file for the account (`SyncEngine.exportDiagnostics`).
    func diagnostics() async throws -> Data {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        return try await engine.exportDiagnostics(appVersion: version)
    }

    func reportExportFailure() {
        failureMessage = String(localized: .status("Saver could not save the diagnostics file."))
    }

    private func act(_ work: () async throws -> Void) async {
        failureMessage = nil
        do {
            try await work()
        } catch {
            SaverLog.failure(.sync, "attention_action_failed", error)
            failureMessage = String(localized: .status("Saver could not do this. Try again."))
        }
        await reload()
    }
}

extension SyncEngine {
    /// The item is in Trash or purged.
    func isRemoved(_ itemID: EntityID) async throws -> Bool {
        guard let row = try await row(.items, id: itemID) else { return true }
        return row["deleted_at"]?.stringValue != nil
    }
}
