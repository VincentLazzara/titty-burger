import Foundation
import GRDB

/// `reading_content`: `id = item_id`. The server-only `content_text` is not pulled; the local
/// article text for search lives in `search_text`.
public struct ReadingContent: SyncedRecord {
    public static let entity = SyncEntity.readingContent
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var state: ReadingState
    public var extractedBy: ExtractedBy?
    public var htmlAssetId: EntityID?
    public var wordCount: Int?
    public var byline: String?
    public var error: String?

    public init(
        id: EntityID, createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, state: ReadingState = .linkSaved,
        extractedBy: ExtractedBy? = nil, htmlAssetId: EntityID? = nil, wordCount: Int? = nil,
        byline: String? = nil, error: String? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.state = state
        self.extractedBy = extractedBy
        self.htmlAssetId = htmlAssetId
        self.wordCount = wordCount
        self.byline = byline
        self.error = error
    }
}

/// `transcripts`: `id = item_id`. The server-only `text` is not pulled; the local transcript
/// text for search lives in `search_text`.
public struct Transcript: SyncedRecord {
    public static let entity = SyncEntity.transcripts
    public var id: EntityID
    public var createdAt: Date
    public var updatedAt: Date
    public var deletedAt: Date?
    public var fieldVersions: [String: String]
    public var seq: Int64?
    public var state: TranscriptState
    public var source: TranscriptSource?
    public var language: String?
    public var segmentsAssetId: EntityID?
    public var error: String?

    public init(
        id: EntityID, createdAt: Date = .storeNow, updatedAt: Date = .storeNow, deletedAt: Date? = nil,
        fieldVersions: [String: String] = [:], seq: Int64? = nil, state: TranscriptState = .queued,
        source: TranscriptSource? = nil, language: String? = nil, segmentsAssetId: EntityID? = nil,
        error: String? = nil
    ) {
        self.id = id
        self.createdAt = createdAt
        self.updatedAt = updatedAt
        self.deletedAt = deletedAt
        self.fieldVersions = fieldVersions
        self.seq = seq
        self.state = state
        self.source = source
        self.language = language
        self.segmentsAssetId = segmentsAssetId
        self.error = error
    }
}
