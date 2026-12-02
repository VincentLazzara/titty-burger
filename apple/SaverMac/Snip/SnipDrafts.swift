import CryptoKit
import Foundation
import GRDB
import SaverCore

/// A snip waiting for Save or Cancel.
struct SnipDraft: Equatable, Sendable, Identifiable {
    /// Also the id of the item that Save creates, so a Save that committed is never made twice.
    var id: EntityID
    var caption = ""
    var collectionID: EntityID?
    /// As typed: names separated by commas.
    var tags = ""
    var source: SnipSource
    var sha256: String
    var width: Int
    var height: Int
}

/// A collection the preview offers.
struct SnipCollectionChoice: Identifiable, Hashable, Sendable {
    let id: EntityID
    let name: String
    let isSubcollection: Bool
}

/// The snip drafts of one account (`02` drafts; drafts never sync). The `drafts` row holds the
/// caption (`body`), the source (`context.title`) and the image hash (`asset_refs`). The image is
/// `drafts/<sha256>` and the collection, tags and size are `drafts/<id>.snip.json`, both in the
/// account directory: not `staging/` (copies before a commit, swept when stale) and not `blobs/`
/// (bytes of synced assets).
struct SnipDrafts: Sendable {
    let engine: SyncEngine

    private var store: LocalStore { engine.store }

    var directory: URL { Self.directory(of: store) }

    static func directory(of store: LocalStore) -> URL {
        store.directoryURL.appendingPathComponent("drafts", isDirectory: true)
    }

    func imageURL(_ draft: SnipDraft) -> URL { directory.appendingPathComponent(draft.sha256, isDirectory: false) }

    private func extrasURL(_ id: EntityID) -> URL {
        directory.appendingPathComponent("\(id.string).snip.json", isDirectory: false)
    }

    // MARK: - Draft lifecycle

    /// Persists a captured image as a new draft: the files first, then the row.
    func create(_ image: SnipImage, source: SnipSource) async throws -> SnipDraft {
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let sha = SHA256.hash(data: image.png).map { String(format: "%02x", $0) }.joined()
        var draft = SnipDraft(id: EntityID(), source: source, sha256: sha, width: image.width, height: image.height)
        // CAP-02: the remembered destination (`default_collection_id`) is preselected; Inbox when none.
        draft.collectionID = try? engine.rememberedDestination()
        let image = image.png
        try image.write(to: imageURL(draft), options: .atomic)
        do {
            try writeExtras(draft)
            let row = Draft(
                id: draft.id, kind: .snip, context: DraftContext(title: source.title), body: "", assetRefs: [sha])
            try await store.pool.write { db in try row.insert(db) }
        } catch {
            await removeFiles(of: draft)
            throw error
        }
        SaverLog.log(.info, .capture, "snip_draft_created", ["draft": .string(draft.id.string)])
        return draft
    }

    /// Writes the caption, collection and tags of an open draft.
    func update(_ draft: SnipDraft) async throws {
        try writeExtras(draft)
        try await store.pool.write { db in
            guard var row = try Draft.fetchOne(db, key: draft.id) else { return }
            row.body = draft.caption
            row.updatedAt = .storeNow
            try row.update(db)
        }
    }

    /// Cancel: the draft and its files go. Nothing was saved.
    func discard(_ draft: SnipDraft) async throws {
        try await store.pool.write { db in _ = try Draft.deleteOne(db, key: draft.id) }
        await removeFiles(of: draft)
        SaverLog.log(.info, .capture, "snip_draft_discarded", ["draft": .string(draft.id.string)])
    }

    /// The unfinished snip drafts, oldest first. A draft whose item exists (Save committed and the
    /// app stopped before the draft was removed) or whose image is gone is removed.
    func pending() async throws -> [SnipDraft] {
        let rows = try await store.pool.read { db in
            try Draft.filter(Column("kind") == DraftKind.snip.rawValue).order(Column("created_at")).fetchAll(db)
        }
        var drafts: [SnipDraft] = []
        for row in rows {
            let draft = loadDraft(row)
            if try await engine.row(.items, id: row.id) != nil {
                try await discard(draft)
            } else if draft.sha256.isEmpty || !FileManager.default.fileExists(atPath: imageURL(draft).path) {
                SaverLog.log(.warn, .capture, "snip_draft_image_missing", ["draft": .string(row.id.string)])
                try await discard(draft)
            } else {
                drafts.append(draft)
            }
        }
        await removeOrphanFiles()
        return drafts
    }

    // MARK: - Save

    /// Turns the draft into a `snip` item: the screenshot (cover) and its thumbnail in one
    /// transaction (`saveCapture`), the caption as the first note revision; then the collection
    /// and tags as follow-up ops, which never undo the save. Returns the item id.
    @discardableResult
    func save(_ draft: SnipDraft) async throws -> EntityID {
        try await update(draft)
        let image = try store.stage(copying: imageURL(draft))
        var staged = [image.url]
        do {
            let thumbnail = try Thumbnailer.make(fileURL: image.url)
            let small = try store.stage(data: thumbnail.data)
            staged.append(small.url)
            try await engine.saveCapture(Self.capture(draft, image: image, thumbnail: thumbnail, thumbnailFile: small))
        } catch {
            for url in staged { try? FileManager.default.removeItem(at: url) }
            throw error
        }
        await organize(draft)
        do {
            try await discard(draft)
        } catch {
            // The item exists, so `pending()` removes the draft at the next launch.
            SaverLog.failure(.capture, "snip_draft_remove_failed", error)
        }
        return draft.id
    }

    static func capture(
        _ draft: SnipDraft, image: StagedFile, thumbnail: Thumbnailer.Thumbnail, thumbnailFile: StagedFile
    ) -> Capture {
        var item: JSONMap = [
            "type": .string(ItemType.snip.rawValue), "captured_by": .string(CapturedBy.mac.rawValue),
        ]
        if let title = draft.source.title { item["source_title"] = .string(title) }
        if let color = thumbnail.dominantColor { item["dominant_color"] = .string(color) }
        let screenshot = CaptureAsset(
            role: .screenshot, acquisition: .screenshot, mime: "image/png", file: image,
            fields: ["width": .number(Double(draft.width)), "height": .number(Double(draft.height))], cover: true)
        let small = CaptureAsset(
            role: .thumbnail, acquisition: .screenshot, mime: thumbnail.mime, file: thumbnailFile,
            fields: ["width": .number(Double(thumbnail.width)), "height": .number(Double(thumbnail.height))])
        let caption = draft.caption.trimmingCharacters(in: .whitespacesAndNewlines)
        return Capture(itemID: draft.id, item: item, assets: [screenshot, small], note: caption.isEmpty ? nil : caption)
    }

    /// The tags typed in the preview, once each by normalized name, in typed order.
    static func tags(in text: String) -> [String] {
        var seen = Set<String>()
        var tags: [String] = []
        for part in text.split(separator: ",") {
            let tag = part.trimmingCharacters(in: .whitespacesAndNewlines)
            let norm = TagNormalization.normalize(tag)
            guard !norm.isEmpty, seen.insert(norm).inserted else { continue }
            tags.append(tag)
        }
        return tags
    }

    private func organize(_ draft: SnipDraft) async {
        if let collection = draft.collectionID {
            do {
                if try await liveCollectionIDs().contains(collection) {
                    try await engine.addToCollection(itemID: draft.id, collectionID: collection)
                }
            } catch {
                SaverLog.failure(.capture, "snip_collection_failed", error)
            }
        }
        for tag in Self.tags(in: draft.tags) {
            do {
                try await engine.addTag(itemID: draft.id, tag: tag)
            } catch {
                SaverLog.failure(.capture, "snip_tag_failed", error)
            }
        }
    }

    // MARK: - Collections

    /// Live collections: each parent, then its subcollections, in `sort_key` order.
    func collections() async throws -> [SnipCollectionChoice] {
        let rows = try await store.pool.read { db in
            try LibraryCollection.filter(Column("deleted_at") == nil).order(Column("sort_key")).fetchAll(db)
        }
        let live = Set(rows.map(\.id))
        var choices: [SnipCollectionChoice] = []
        for parent in rows where parent.parentId == nil || !live.contains(parent.parentId!) {
            choices.append(SnipCollectionChoice(id: parent.id, name: parent.name, isSubcollection: false))
            for child in rows where child.parentId == parent.id {
                choices.append(SnipCollectionChoice(id: child.id, name: child.name, isSubcollection: true))
            }
        }
        return choices
    }

    private func liveCollectionIDs() async throws -> Set<EntityID> {
        try await Set(collections().map(\.id))
    }

    // MARK: - Files

    private struct Extras: Codable {
        var collectionID: EntityID?
        var tags: String
        var source: SnipSource
        var width: Int
        var height: Int
    }

    private func writeExtras(_ draft: SnipDraft) throws {
        let extras = Extras(
            collectionID: draft.collectionID, tags: draft.tags, source: draft.source, width: draft.width,
            height: draft.height)
        try JSONEncoder().encode(extras).write(to: extrasURL(draft.id), options: .atomic)
    }

    private func loadDraft(_ row: Draft) -> SnipDraft {
        let extras = (try? Data(contentsOf: extrasURL(row.id))).flatMap { try? JSONDecoder().decode(Extras.self, from: $0) }
        return SnipDraft(
            id: row.id, caption: row.body ?? "", collectionID: extras?.collectionID, tags: extras?.tags ?? "",
            source: extras?.source ?? SnipSource(appName: nil, windowTitle: row.context?.title),
            sha256: row.assetRefs.first ?? "", width: extras?.width ?? 0, height: extras?.height ?? 0)
    }

    /// Removes the extras file, and the image unless another draft refers to it.
    private func removeFiles(of draft: SnipDraft) async {
        try? FileManager.default.removeItem(at: extrasURL(draft.id))
        guard !draft.sha256.isEmpty else { return }
        let shared = (try? await store.pool.read { db in
            try Draft.fetchAll(db).contains { $0.assetRefs.contains(draft.sha256) }
        }) ?? true
        if !shared { try? FileManager.default.removeItem(at: imageURL(draft)) }
    }

    /// Files left by a process that stopped between writing a draft's files and its row. Only
    /// files older than an hour go, so a draft being created now keeps its files.
    private func removeOrphanFiles(now: Date = Date()) async {
        guard let rows = try? await store.pool.read({ db in try Draft.fetchAll(db) }) else { return }
        let referenced = Set(rows.flatMap(\.assetRefs)).union(rows.map { "\($0.id.string).snip.json" })
        let keys: [URLResourceKey] = [.contentModificationDateKey]
        let files = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: keys)) ?? []
        for file in files where !referenced.contains(file.lastPathComponent) {
            let name = file.lastPathComponent
            let ours = name.hasSuffix(".snip.json") || (name.count == 64 && name.allSatisfy(\.isHexDigit))
            let modified = (try? file.resourceValues(forKeys: Set(keys)).contentModificationDate) ?? now
            if ours, now.timeIntervalSince(modified) > 3600 { try? FileManager.default.removeItem(at: file) }
        }
    }
}
