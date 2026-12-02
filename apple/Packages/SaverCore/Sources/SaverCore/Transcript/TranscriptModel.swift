import Foundation
import GRDB
import Observation

/// What the transcript view shows for one video (READ-03).
public enum TranscriptLoad: Equatable, Sendable {
    /// No `transcripts` row: nobody asked for a text version.
    case none
    /// `queued` or `preparing`: the server is working on it.
    case preparing
    /// The job failed after its tries; `reason` is the server's message.
    case failed(reason: String?)
    /// The video cannot be turned into text (private, live, too long, ...); `reason` is the server's message.
    case unsupported(reason: String?)
    /// The text is ready on the server and not on this device yet (offline, or still downloading).
    case arriving
    /// The file is here and cannot be read.
    case unreadable
    case ready(TranscriptDocument)
}

extension SyncEngine {
    /// The state of the item's transcript and, when it is ready, its text. With `download`, a file
    /// that is not here is fetched now; without it, the result is `.arriving`.
    public func loadTranscript(itemID: EntityID, download: Bool) async -> TranscriptLoad {
        let row = try? await store.pool.read { db in
            try Transcript.fetchOne(db, key: itemID).flatMap { $0.deletedAt == nil ? $0 : nil }
        }
        guard let row else { return .none }
        switch row.state {
        case .queued, .preparing: return .preparing
        case .failed: return .failed(reason: row.error)
        case .unsupported: return .unsupported(reason: row.error)
        case .available: break
        default: return .preparing
        }
        guard let assetID = row.segmentsAssetId else { return .arriving }
        var file = try? localFile(assetID: assetID)
        if file == nil, download { file = try? await fetchNow(assetID: assetID) }
        guard let file else { return .arriving }
        guard let data = try? Data(contentsOf: file), let document = try? TranscriptDocument.decode(data) else {
            return .unreadable
        }
        return .ready(document)
    }
}

/// One transcript on screen: follows the store, so "Preparing" turns into the text without a refresh.
@MainActor
@Observable
public final class TranscriptModel {
    public let itemID: EntityID
    public let sourceURL: URL?
    public private(set) var load: TranscriptLoad?
    public private(set) var paragraphs: [TranscriptParagraph] = []
    public var query = ""

    private let engine: SyncEngine
    private var observation: AnyDatabaseCancellable?
    private var loading: Task<Void, Never>?

    public init(itemID: EntityID, sourceURL: URL?, engine: SyncEngine) {
        self.itemID = itemID
        self.sourceURL = sourceURL
        self.engine = engine
    }

    public var document: TranscriptDocument? {
        if case let .ready(document)? = load { document } else { nil }
    }

    /// The paragraphs that match `query`; empty while the query is empty.
    public var hits: [TranscriptSearch.Hit] { TranscriptSearch.hits(paragraphs, query: query) }

    public var isSearching: Bool { !TranscriptSearch.words(query).isEmpty }

    /// The link for a timestamp, or nil when the source site takes no time in its address.
    public func link(at seconds: Double) -> URL? {
        sourceURL.flatMap { TranscriptSourceLink.url(source: $0, seconds: seconds) }
    }

    public func start() {
        guard observation == nil else { return }
        let itemID = itemID
        observation = ValueObservation.tracking { db in
            try Row.fetchOne(
                db,
                sql: """
                    SELECT t.state, t.error, t.segments_asset_id, t.deleted_at, c.asset_id IS NOT NULL
                    FROM transcripts t LEFT JOIN local_asset_cache c ON c.asset_id = t.segments_asset_id
                    WHERE t.id = ?
                    """, arguments: [itemID]
            ).map { "\($0)" }
        }
        .start(
            in: engine.store.pool, scheduling: .mainActor, onError: { _ in },
            onChange: { [weak self] _ in self?.reload() })
    }

    public func stop() {
        observation?.cancel()
        observation = nil
        loading?.cancel()
    }

    public func reload() {
        loading?.cancel()
        loading = Task { [weak self] in
            guard let self else { return }
            let result = await engine.loadTranscript(itemID: itemID, download: true)
            guard !Task.isCancelled else { return }
            if load != result {
                load = result
                paragraphs = TranscriptParagraphs.group(document?.segments ?? [])
            }
        }
    }
}
