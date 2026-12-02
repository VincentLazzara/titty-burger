import Foundation
import GRDB
import Observation

/// One article on screen (Mac and iPhone). Follows the store, so "Preparing offline copy" turns
/// into the article without a refresh. When the server has files this device does not, it
/// downloads them once per `reload(download:)`; the page is replaced when the HTML changes or
/// when that download ends, not for each image.
@MainActor
@Observable
public final class ReaderModel {
    public let itemID: EntityID
    public private(set) var state: ReaderState?
    public private(set) var downloading = false

    @ObservationIgnored private let engine: SyncEngine
    @ObservationIgnored private var observation: AnyDatabaseCancellable?
    @ObservationIgnored private var loading: Task<Void, Never>?
    @ObservationIgnored private var download: Task<Void, Never>?
    /// A download ran since the last explicit reload; observation does not start another.
    @ObservationIgnored private var downloadTried = false

    public init(itemID: EntityID, engine: SyncEngine) {
        self.itemID = itemID
        self.engine = engine
    }

    public var label: ReaderLabel? { state?.label }
    public var article: ReaderArticle? { state?.article }

    public func start() {
        guard observation == nil else { return }
        let itemID = itemID
        observation = ValueObservation.tracking { db in
            let row = try Row.fetchOne(
                db, sql: "SELECT state, error, html_asset_id, deleted_at FROM reading_content WHERE id = ?",
                arguments: [itemID])
            let assets = try Row.fetchAll(
                db,
                sql: """
                    SELECT a.id, a.state, c.asset_id IS NOT NULL AS here FROM assets a
                    LEFT JOIN local_asset_cache c ON c.asset_id = a.id WHERE a.item_id = ? ORDER BY a.id
                    """, arguments: [itemID])
            let reruns = try Int.fetchOne(
                db, sql: "SELECT count(*) FROM outbox WHERE op = 'rerun' AND entity_id = ?", arguments: [itemID])
            return "\(row.map { "\($0)" } ?? "")|\(assets.map { "\($0)" })|\(reruns ?? 0)"
        }
        .start(
            in: engine.store.pool, scheduling: .mainActor, onError: { _ in },
            onChange: { [weak self] _ in self?.reload() })
    }

    public func stop() {
        observation?.cancel()
        observation = nil
        loading?.cancel()
        download?.cancel()
        download = nil
        downloading = false
    }

    /// Reads the state again. With `download`, missing files download again even after an earlier
    /// try (the network came back, or the user opened the article again).
    public func reload(download allowDownload: Bool = false) {
        if allowDownload { downloadTried = false }
        loading?.cancel()
        loading = Task { [weak self, engine, itemID] in
            guard let next = try? await engine.readerState(itemID: itemID), !Task.isCancelled, let self else { return }
            apply(next)
        }
    }

    /// Retry for "Could not archive": a `rerun` op starts the archive job again (`03`).
    public func retry() async {
        _ = try? await engine.retryProcessing(itemID: itemID, kind: .reading)
    }

    private func apply(_ next: ReaderState) {
        var shown = next
        // While images download, keep the page that is shown; one reload follows the download.
        if downloading, let current = state?.article, current.htmlAssetID == next.article?.htmlAssetID {
            shown.article = current
        }
        if shown != state { state = shown }
        if next.canDownload, download == nil, !downloadTried { startDownload() }
    }

    private func startDownload() {
        downloadTried = true
        downloading = true
        download = Task { [weak self, engine, itemID] in
            try? await engine.downloadArticle(itemID: itemID)
            guard let self, !Task.isCancelled else { return }
            download = nil
            downloading = false
            reload()
        }
    }
}
