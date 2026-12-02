import Foundation
import GRDB

/// What the reader says about a saved article (READ-02, TEST-10, TEST-21). The four states of
/// the spec, plus the two of `02` §12 for an archive that exists on the server but not here.
public enum ReaderLabel: Equatable, Sendable {
    /// `link_saved`: no offline copy was started.
    case linkSaved
    /// `preparing`: the server is making the offline copy.
    case preparing
    /// Every file is on this device (`StatusDerivation` `available_offline`).
    case availableOffline
    /// `failed` (Retry, unless a retry already waits), `unsupported` (no Retry), or a required file
    /// that failed on the server (Retry archives again).
    case couldNotArchive(reason: String?, canRetry: Bool, retrying: Bool)
    /// Ready on the server, not all here, and this device is offline.
    case needsConnection
    /// Ready on the server, not all here; the files are downloading or still arriving.
    case downloading

    /// Only this label says the article is ready to read offline.
    public var isReady: Bool { self == .availableOffline }
}

/// An archived article on this device: the sanitized fragment and the local files of its images.
public struct ReaderArticle: Equatable, Sendable {
    public var htmlAssetID: EntityID
    /// The stored fragment after `ArticleSanitizer`.
    public var fragment: String
    /// The `article_image` files the fragment names that are here, by asset id.
    public var images: [EntityID: ReaderImage]
    /// Images the fragment names that are not here (yet).
    public var missingImages: Set<EntityID>
    public var byline: String?
    public var wordCount: Int?
}

public struct ReaderImage: Equatable, Sendable {
    public var file: URL
    public var mime: String

    public init(file: URL, mime: String) {
        self.file = file
        self.mime = mime
    }
}

/// The reader's view of one item. `label` is nil when the item has no reading copy (a bookmark
/// that was not made available for reading).
public struct ReaderState: Equatable, Sendable {
    public var label: ReaderLabel?
    /// Set when the article's HTML is here, also while images are still missing.
    public var article: ReaderArticle?
    /// Files the server has and this device does not: downloading them helps.
    public var canDownload: Bool

    public static let none = ReaderState(label: nil, article: nil, canDownload: false)
}

extension SyncEngine {
    /// Image types a reader serves (ADR-0007: raster only, so SVG never reaches a reader).
    public static let readerImageTypes: Set<String> = ["image/jpeg", "image/png", "image/gif", "image/webp", "image/avif"]

    /// The reader state of an item from this device's store, without network. Marks the files it
    /// returns as used, for eviction.
    public func readerState(itemID: EntityID) throws -> ReaderState {
        let read = try dbWrite { db -> (ReaderState, ReadingContent?, URL?, [Asset]) in
            guard let item = try Item.fetchOne(db, key: itemID), item.purgedAt == nil else { return (.none, nil, nil, []) }
            let row = try ReadingContent.fetchOne(db, key: itemID).flatMap { $0.deletedAt == nil ? $0 : nil }
            guard row != nil || item.type == .article else { return (.none, nil, nil, []) }
            let status = StatusDerivation.derive(try statusInput(of: itemID, db: db))
            let retrying = try Self.pendingReruns(db).contains("\(itemID.string):archive")
            let label = Self.readerLabel(row, status: status, online: online, retrying: retrying)
            let canDownload = row?.state == .available && status.content == .notDownloaded
            guard row?.state == .available, let htmlID = row?.htmlAssetId, let html = try localFile(htmlID, db: db) else {
                return (ReaderState(label: label, article: nil, canDownload: canDownload), row, nil, [])
            }
            let images = try Asset.filter(Column("item_id") == itemID && Column("role") == AssetRole.articleImage)
                .fetchAll(db)
            return (ReaderState(label: label, article: nil, canDownload: canDownload), row, html, images)
        }
        var state = read.0
        let (row, htmlFile, images) = (read.1, read.2, read.3)
        guard let row, let htmlFile, let htmlID = row.htmlAssetId,
            let data = try? Data(contentsOf: htmlFile, options: .mappedIfSafe)
        else { return state }
        let fragment = ArticleSanitizer.sanitize(String(decoding: data, as: UTF8.self))
        var local: [EntityID: ReaderImage] = [:]
        var missing = Set<EntityID>()
        let named = Self.referencedImages(in: fragment)
        try dbWrite { db in
            for id in named {
                if let asset = images.first(where: { $0.id == id }), Self.readerImageTypes.contains(asset.mime.lowercased()),
                    let file = try localFile(id, db: db)
                {
                    local[id] = ReaderImage(file: file, mime: asset.mime.lowercased())
                } else {
                    missing.insert(id)
                }
            }
        }
        state.article = ReaderArticle(
            htmlAssetID: htmlID, fragment: fragment, images: local, missingImages: missing, byline: row.byline,
            wordCount: row.wordCount)
        return state
    }

    /// Downloads the archived article's files that are not here: the HTML first, then every
    /// `article_image` of the item (all count for "Available offline", `02` §12). A file the server
    /// does not have is skipped; no network stops the run and throws.
    public func downloadArticle(itemID: EntityID) async throws {
        let ids = try dbRead { db -> [EntityID] in
            guard let row = try ReadingContent.fetchOne(db, key: itemID), row.state == .available else { return [] }
            let images = try EntityID.fetchAll(
                db,
                sql: """
                    SELECT id FROM assets WHERE item_id = ? AND role = 'article_image' AND state = 'uploaded'
                    ORDER BY id
                    """, arguments: [itemID])
            return (row.htmlAssetId.map { [$0] } ?? []) + images
        }
        for id in ids where try !hasLocalBytes(assetID: id) {
            do {
                _ = try await fetchNow(assetID: id)
            } catch FetchNowError.notOnServer {
                continue
            } catch let error as SyncTransferError {
                SaverLog.failure(.blobs, "reader_download_failed", error, ["asset": .string(id.string)])
            }
        }
    }

    /// The label for a `reading_content` row (nil: an article whose row has not arrived yet).
    static func readerLabel(
        _ row: ReadingContent?, status: StatusDerivation.Output, online: Bool, retrying: Bool
    ) -> ReaderLabel {
        switch row?.state {
        case .linkSaved?, nil: return .linkSaved
        case .preparing?: return .preparing
        case .failed?: return .couldNotArchive(reason: row?.error, canRetry: true, retrying: retrying)
        case .unsupported?: return .couldNotArchive(reason: row?.error, canRetry: false, retrying: false)
        case .available?:
            if status.availableOffline { return .availableOffline }
            if status.content == .missing { return .couldNotArchive(reason: nil, canRetry: true, retrying: retrying) }
            return online ? .downloading : .needsConnection
        default: return .preparing
        }
    }

    /// The local file of an asset inside a write, marked used; nil when its bytes are not here.
    private func localFile(_ assetID: EntityID, db: Database) throws -> URL? {
        guard try hasBytes(assetID, db: db), let entry = try SyncDatabase.cacheEntry(db, assetID: assetID) else {
            return nil
        }
        try db.execute(
            sql: "UPDATE local_asset_cache SET last_used_at = ? WHERE asset_id = ?",
            arguments: [StoreDate.text(clock()), assetID])
        return store.directoryURL.appendingPathComponent(entry.path)
    }

    /// The `saver-asset` ids of a sanitized fragment, in document order, each once.
    static func referencedImages(in fragment: String) -> [EntityID] {
        var seen = Set<EntityID>()
        var result: [EntityID] = []
        var rest = fragment[...]
        let marker = "src=\"\(ArticleSanitizer.assetScheme)://"
        while let range = rest.range(of: marker) {
            let start = range.upperBound
            let end = rest.index(start, offsetBy: 36, limitedBy: rest.endIndex) ?? rest.endIndex
            if let id = EntityID(String(rest[start..<end])), seen.insert(id).inserted { result.append(id) }
            rest = rest[end...]
        }
        return result
    }
}
