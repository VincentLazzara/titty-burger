import Foundation
import GRDB
import SaverCore

/// The quick-capture drafts of one account (`02` drafts; drafts never sync). The `drafts` row
/// holds the note (`body`). The folder `drafts/<id>.quickcapture/` in the account directory holds
/// `draft.json` (mode, clipboard, collection, tags) and the copies of copied files and images.
/// The snip cleanup in the same `drafts/` folder does not touch these folders.
struct QuickCaptureDrafts: Sendable {
    let engine: SyncEngine

    private var store: LocalStore { engine.store }

    var directory: URL { store.directoryURL.appendingPathComponent("drafts", isDirectory: true) }

    func folder(_ id: EntityID) -> URL {
        directory.appendingPathComponent("\(id.string).quickcapture", isDirectory: true)
    }

    func fileURL(_ clip: QuickClip, of draftID: EntityID) -> URL? {
        clip.path.map { folder(draftID).appendingPathComponent($0, isDirectory: false) }
    }

    // MARK: - Draft lifecycle

    /// Persists a new draft with what the clipboard gave: the copies and `draft.json` first,
    /// then the row. CAP-02: the remembered destination is preselected; Inbox when none.
    func create(mode: QuickCaptureDraft.Mode, content: QuickClipboardContent) async throws -> QuickCaptureDraft {
        let id = EntityID()
        var draft = QuickCaptureDraft(id: id, mode: mode, clipboard: .notRead)
        draft.collectionID = try? engine.rememberedDestination()
        let folder = folder(id)
        do {
            draft = try await Task.detached(priority: .userInitiated) { [draft] in
                try Self.copy(content, into: draft, folder: folder)
            }.value
            try writeExtras(draft)
            let row = Draft(id: id, kind: .quickCapture, body: "")
            try await store.pool.write { db in try row.insert(db) }
        } catch {
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
        SaverLog.log(
            .info, .capture, "quick_capture_draft_created",
            ["draft": .string(id.string), "mode": .string(mode.rawValue), "clips": .int(draft.clips.count)])
        return draft
    }

    /// Writes the note, the clipboard choice, the collection and the tags of an open draft. A
    /// draft that is gone (saved or cancelled) stays gone.
    func update(_ draft: QuickCaptureDraft) async throws {
        try await store.pool.write { db in try write(draft, db: db) }
    }

    /// The same write, blocking: the app is quitting.
    func updateNow(_ draft: QuickCaptureDraft) throws {
        try store.pool.write { db in try write(draft, db: db) }
    }

    private func write(_ draft: QuickCaptureDraft, db: Database) throws {
        guard var row = try Draft.fetchOne(db, key: draft.id) else { return }
        try writeExtras(draft)
        guard row.body != draft.note else { return }
        row.body = draft.note
        row.updatedAt = .storeNow
        try row.update(db)
    }

    /// Cancel: the row, then the folder. Nothing was saved.
    func discard(_ draft: QuickCaptureDraft) async throws {
        _ = try await store.pool.write { db in try Draft.deleteOne(db, key: draft.id) }
        try? FileManager.default.removeItem(at: folder(draft.id))
        SaverLog.log(.info, .capture, "quick_capture_draft_discarded", ["draft": .string(draft.id.string)])
    }

    /// The unfinished drafts, oldest first. A draft whose items all exist (Save committed and
    /// the app stopped before the draft went) is removed. A clip whose copy is gone is dropped;
    /// the note stays.
    func pending() async throws -> [QuickCaptureDraft] {
        let rows = try await store.pool.read { db in
            try Draft.filter(Column("kind") == DraftKind.quickCapture.rawValue).order(Column("created_at")).fetchAll(db)
        }
        var drafts: [QuickCaptureDraft] = []
        for row in rows {
            var draft = loadDraft(row)
            let missing = draft.clips.filter { clip in
                fileURL(clip, of: draft.id).map { !FileManager.default.fileExists(atPath: $0.path) } ?? false
            }
            if !missing.isEmpty {
                SaverLog.log(.warn, .capture, "quick_capture_clip_missing", ["draft": .string(row.id.string)])
                draft.clips.removeAll { missing.contains($0) }
            }
            if try await allExist(draft.itemIDs) {
                try await discard(draft)
            } else {
                drafts.append(draft)
            }
        }
        removeOrphanFolders(keeping: Set(rows.map(\.id)))
        return drafts
    }

    // MARK: - Save

    /// Turns the draft into its items: one per clip when the clipboard is saved, else one `note`
    /// item. Each item is one `saveCapture` transaction with the note as its first revision; the
    /// collection and tags follow as separate ops, which never undo the save. An item that a
    /// previous Save committed is not made again. Returns the item ids.
    @discardableResult
    func save(_ draft: QuickCaptureDraft) async throws -> [EntityID] {
        try await update(draft)
        for id in draft.itemIDs {
            if try await engine.row(.items, id: id) != nil { continue }
            let capture = try await capture(for: id, of: draft)
            do {
                try await engine.saveCapture(capture)
            } catch {
                for asset in capture.assets { try? FileManager.default.removeItem(at: asset.file.url) }
                throw QuickCaptureSaveError(name: name(of: id, in: draft))
            }
            await organize(id, draft: draft)
        }
        do {
            try await discard(draft)
        } catch {
            // The items exist, so `pending()` removes the draft at the next launch.
            SaverLog.failure(.capture, "quick_capture_draft_remove_failed", error)
        }
        SaverLog.log(
            .info, .capture, "quick_capture_saved",
            ["draft": .string(draft.id.string), "items": .int(draft.itemIDs.count)])
        return draft.itemIDs
    }

    private func capture(for id: EntityID, of draft: QuickCaptureDraft) async throws -> Capture {
        let note = draft.hasNote ? draft.note : nil
        guard draft.savesClipboard, let clip = draft.clips.first(where: { $0.itemID == id }) else {
            let item: JSONMap = ["type": .string(ItemType.note.rawValue), "captured_by": .string(CapturedBy.mac.rawValue)]
            return Capture(itemID: id, item: item, note: note)
        }
        let input = try input(for: clip, of: draft)
        let store = store
        var capture: Capture
        do {
            // The copy keeps the original file name, so the title and type come from it.
            capture = try await Task.detached(priority: .userInitiated) { try ImportBuilder.build(input, store: store) }
                .value.capture
        } catch {
            SaverLog.log(.warn, .capture, "quick_capture_build_failed", ["reason": .string("\(error)")])
            throw QuickCaptureSaveError(name: name(of: id, in: draft))
        }
        capture.itemID = id
        if clip.kind == .text, let text = clip.text, capture.note == text {
            // A `text` item keeps its text as the note; the panel's note follows it.
            capture.note = note.map { "\(text)\n\n\($0)" } ?? text
        } else {
            capture.note = note
        }
        return capture
    }

    private func input(for clip: QuickClip, of draft: QuickCaptureDraft) throws -> ImportInput {
        switch clip.kind {
        case .file:
            guard let url = fileURL(clip, of: draft.id) else { throw QuickCaptureSaveError(name: clip.name) }
            return .file(url)
        case .image:
            guard let url = fileURL(clip, of: draft.id), let data = try? Data(contentsOf: url) else {
                throw QuickCaptureSaveError(name: nil)
            }
            return .bitmap(data)
        case .link:
            guard let raw = clip.url, let url = URL(string: raw) else { throw QuickCaptureSaveError(name: clip.url) }
            return .webLink(url, title: clip.title)
        case .text:
            return .text(clip.text ?? "")
        }
    }

    private func name(of id: EntityID, in draft: QuickCaptureDraft) -> String? {
        guard draft.savesClipboard, let clip = draft.clips.first(where: { $0.itemID == id }) else { return nil }
        return clip.name ?? clip.title ?? clip.url
    }

    private func organize(_ id: EntityID, draft: QuickCaptureDraft) async {
        if let collection = draft.collectionID {
            do {
                if try await isLiveCollection(collection) {
                    try await engine.addToCollection(itemID: id, collectionID: collection)
                }
            } catch {
                SaverLog.failure(.capture, "quick_capture_collection_failed", error)
            }
        }
        for tag in draft.tagNames {
            do {
                try await engine.addTag(itemID: id, tag: tag)
            } catch {
                SaverLog.failure(.capture, "quick_capture_tag_failed", error)
            }
        }
    }

    private func isLiveCollection(_ id: EntityID) async throws -> Bool {
        try await store.pool.read { db in try LibraryCollection.fetchOne(db, key: id)?.deletedAt == nil }
    }

    private func allExist(_ ids: [EntityID]) async throws -> Bool {
        for id in ids where try await engine.row(.items, id: id) == nil { return false }
        return true
    }

    // MARK: - Files

    /// Copies files (an APFS clone when the volume is the same) and writes image data into the
    /// draft folder. Folders are not included.
    private static func copy(
        _ content: QuickClipboardContent, into draft: QuickCaptureDraft, folder: URL
    ) throws -> QuickCaptureDraft {
        var draft = draft
        let manager = FileManager.default
        try manager.createDirectory(at: folder, withIntermediateDirectories: true)
        switch content {
        case .notRead: draft.clipboard = .notRead
        case .empty: draft.clipboard = .empty
        case .denied: draft.clipboard = .denied
        case let .inputs(inputs, skipped):
            draft.skipped = skipped
            for input in inputs {
                let itemID = draft.clips.isEmpty ? draft.id : EntityID()
                let index = draft.clips.count
                switch input {
                case let .file(url):
                    let name = url.lastPathComponent
                    let isFolder = (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
                    let path = "files/\(index)/\(name)"
                    let target = folder.appendingPathComponent(path, isDirectory: false)
                    do {
                        guard !isFolder else { throw CocoaError(.fileReadUnsupportedScheme) }
                        try manager.createDirectory(
                            at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
                        try manager.copyItem(at: url, to: target)
                    } catch {
                        draft.skipped.append(name)
                        continue
                    }
                    draft.clips.append(QuickClip(itemID: itemID, kind: .file, path: path, name: name))
                case let .bitmap(data):
                    let path = "image-\(index)"
                    try data.write(to: folder.appendingPathComponent(path, isDirectory: false), options: .atomic)
                    draft.clips.append(QuickClip(itemID: itemID, kind: .image, path: path))
                case let .webLink(url, title):
                    draft.clips.append(QuickClip(itemID: itemID, kind: .link, url: url.absoluteString, title: title))
                case let .text(text):
                    draft.clips.append(QuickClip(itemID: itemID, kind: .text, text: text))
                }
            }
            draft.clipboard = draft.clips.isEmpty && draft.skipped.isEmpty ? .empty : .read
        }
        return draft
    }

    private struct Extras: Codable {
        var mode: QuickCaptureDraft.Mode
        var clipboard: QuickCaptureDraft.Clipboard
        var clips: [QuickClip]
        var skipped: [String]
        var saveClipboard: Bool
        var collectionID: EntityID?
        var tags: String
    }

    private func extrasURL(_ id: EntityID) -> URL { folder(id).appendingPathComponent("draft.json", isDirectory: false) }

    private func writeExtras(_ draft: QuickCaptureDraft) throws {
        let extras = Extras(
            mode: draft.mode, clipboard: draft.clipboard, clips: draft.clips, skipped: draft.skipped,
            saveClipboard: draft.saveClipboard, collectionID: draft.collectionID, tags: draft.tags)
        try FileManager.default.createDirectory(at: folder(draft.id), withIntermediateDirectories: true)
        try JSONEncoder().encode(extras).write(to: extrasURL(draft.id), options: .atomic)
    }

    /// A row without `draft.json` keeps its note as a note-mode draft.
    private func loadDraft(_ row: Draft) -> QuickCaptureDraft {
        let extras = (try? Data(contentsOf: extrasURL(row.id))).flatMap { try? JSONDecoder().decode(Extras.self, from: $0) }
        return QuickCaptureDraft(
            id: row.id, mode: extras?.mode ?? .note, clipboard: extras?.clipboard ?? .notRead, clips: extras?.clips ?? [],
            skipped: extras?.skipped ?? [], saveClipboard: extras?.saveClipboard ?? false, note: row.body ?? "",
            collectionID: extras?.collectionID, tags: extras?.tags ?? "")
    }

    /// Folders left by a process that stopped between writing the folder and the row. Only
    /// folders older than an hour go, so a draft being created now keeps its folder.
    private func removeOrphanFolders(keeping ids: Set<EntityID>, now: Date = Date()) {
        let keys: [URLResourceKey] = [.contentModificationDateKey]
        let entries = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: keys)) ?? []
        for entry in entries where entry.pathExtension == "quickcapture" {
            guard let id = EntityID(entry.deletingPathExtension().lastPathComponent), !ids.contains(id) else { continue }
            let modified = (try? entry.resourceValues(forKeys: Set(keys)).contentModificationDate) ?? now
            if now.timeIntervalSince(modified) > 3600 { try? FileManager.default.removeItem(at: entry) }
        }
    }
}

/// Save could not make an item. `name` is the clipboard content that failed, if any.
struct QuickCaptureSaveError: Error, Equatable {
    let name: String?
}
