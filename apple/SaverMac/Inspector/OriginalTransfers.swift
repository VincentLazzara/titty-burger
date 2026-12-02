import AppKit
import Observation
@preconcurrency import QuickLookUI
import SaverCore

/// Gets originals out of the library (LIB-08): the file for a drop, the clipboard and Quick
/// Look. An original that is not on this Mac downloads first, ahead of the download queue,
/// with progress (`SyncEngine.fetchNow`). One per open library.
@MainActor
@Observable
final class OriginalTransfers {
    /// Something the user should read after a transfer: what was copied, or what failed.
    struct Notice: Equatable, Identifiable {
        let id = UUID()
        let text: String
        let isError: Bool
    }

    let engine: SyncEngine
    /// Named copies of originals for the clipboard and Quick Look.
    let folder: URL
    /// Originals downloading for a drop, a copy or a preview, by asset id: 0...1, or -1 while
    /// the size is not known.
    private(set) var downloading: [EntityID: Double] = [:]
    private(set) var notice: Notice?

    private var fetches: [EntityID: Task<URL, any Error>] = [:]
    private var progressTask: Task<Void, Never>?

    init(engine: SyncEngine, folder: URL? = nil) {
        self.engine = engine
        self.folder =
            folder
            ?? FileManager.default.temporaryDirectory
            .appendingPathComponent("Saver-Originals", isDirectory: true)
            .appendingPathComponent(engine.userID.string, isDirectory: true)
        Self.removeStaleCopies(in: self.folder)
        let feed = engine.downloadProgress
        progressTask = Task { [weak self] in
            for await update in feed.updates() {
                guard let self else { return }
                guard let id = update.assetID, self.downloading[id] != nil else { continue }
                self.downloading[id] =
                    update.bytesExpected > 0
                    ? min(1, Double(update.bytesReceived) / Double(update.bytesExpected)) : -1
            }
        }
    }

    // MARK: - Registry

    private struct Entry {
        weak var library: LibraryModel?
        let transfers: OriginalTransfers
    }

    private static var registry: [ObjectIdentifier: Entry] = [:]

    /// The transfers of `library`'s account. They end with the library.
    static func shared(for library: LibraryModel) -> OriginalTransfers {
        registry = registry.filter { $0.value.library != nil }
        if let entry = registry[ObjectIdentifier(library)] { return entry.transfers }
        let transfers = OriginalTransfers(engine: library.engine)
        registry[ObjectIdentifier(library)] = Entry(library: library, transfers: transfers)
        return transfers
    }

    // MARK: - Files

    /// The original's blob on this Mac, downloaded first when it is not here.
    func blob(for original: OriginalFile) async throws -> URL {
        let id = original.asset.id
        if let task = fetches[id] { return try await task.value }
        let engine = engine
        let task = Task { try await engine.fetchNow(assetID: id) }
        fetches[id] = task
        if original.localFile == nil { downloading[id] = -1 }
        defer {
            fetches[id] = nil
            downloading[id] = nil
        }
        return try await task.value
    }

    /// Writes the original to `destination` (a file promise's URL), downloading it first.
    func write(_ original: OriginalFile, to destination: URL) async throws {
        do {
            let blob = try await blob(for: original)
            do {
                try FileManager.default.copyItem(at: blob, to: destination)
            } catch {
                // A partial copy goes; a file that was there before is not ours to remove.
                if (error as? CocoaError)?.code != .fileWriteFileExists {
                    try? FileManager.default.removeItem(at: destination)
                }
                throw error
            }
        } catch {
            report(error, name: original.name)
            throw error
        }
    }

    /// A copy of the original under its file name, in `folder` (the clipboard and Quick Look
    /// need a name with an extension; blobs are named by hash). On APFS the copy is a clone.
    func namedCopy(of original: OriginalFile) async throws -> URL {
        let blob = try await blob(for: original)
        return try Self.namedCopy(blob: blob, name: original.name, assetID: original.asset.id, in: folder)
    }

    nonisolated static func namedPath(name: String, assetID: EntityID, in folder: URL) -> URL {
        folder.appendingPathComponent(assetID.string, isDirectory: true).appendingPathComponent(name)
    }

    nonisolated static func namedCopy(blob: URL, name: String, assetID: EntityID, in folder: URL) throws -> URL {
        let manager = FileManager.default
        let target = namedPath(name: name, assetID: assetID, in: folder)
        let size = { (url: URL) in (try? manager.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value }
        if manager.fileExists(atPath: target.path), size(target) == size(blob) { return target }
        let directory = target.deletingLastPathComponent()
        // A renamed item leaves its earlier name behind.
        try? manager.removeItem(at: directory)
        try manager.createDirectory(at: directory, withIntermediateDirectories: true)
        try manager.copyItem(at: blob, to: target)
        return target
    }

    /// Named copies older than a day: a clipboard that still names them is out of date.
    nonisolated static func removeStaleCopies(in folder: URL) {
        let manager = FileManager.default
        let limit = Date().addingTimeInterval(-86_400)
        let entries =
            (try? manager.contentsOfDirectory(
                at: folder, includingPropertiesForKeys: [.contentModificationDateKey])) ?? []
        for entry in entries {
            let modified = (try? entry.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate
            if (modified ?? .distantPast) < limit { try? manager.removeItem(at: entry) }
        }
    }

    // MARK: - Clipboard

    /// Puts the originals of `snapshots` on `pasteboard`, in order, one pasteboard item per
    /// file (a file URL, plus the bytes for images). Originals that are not here download
    /// first. Returns how many were copied; the notice says what was not.
    @discardableResult
    func copy(_ snapshots: [ItemSnapshot], to pasteboard: NSPasteboard = .general) async -> Int {
        let originals = snapshots.compactMap(OriginalFile.init)
        let unavailable = originals.filter { !$0.isAvailable }.count
        guard originals.contains(where: \.isAvailable) else {
            notice = Notice(text: String(localized: "There is no original file to copy.", table: "Inspector"), isError: true)
            return 0
        }
        let start = pasteboard.changeCount
        var files: [(OriginalFile, URL)] = []
        var failures: [any Error] = []
        for original in originals where original.isAvailable {
            do {
                files.append((original, try await namedCopy(of: original)))
            } catch {
                failures.append(error)
            }
        }
        guard pasteboard.changeCount == start else {
            notice = Notice(
                text: String(localized: "Something else was copied, so the originals were not copied.", table: "Inspector"),
                isError: true)
            return 0
        }
        if !files.isEmpty {
            pasteboard.clearContents()
            pasteboard.writeObjects(files.map { Self.pasteboardItem($0.0, file: $0.1) })
        }
        notice = Self.copyNotice(copied: files.count, failed: failures, unavailable: unavailable)
        return files.count
    }

    nonisolated static func pasteboardItem(_ original: OriginalFile, file: URL) -> NSPasteboardItem {
        let item = NSPasteboardItem()
        item.setString(file.absoluteString, forType: .fileURL)
        if original.contentType.conforms(to: .image), let data = try? Data(contentsOf: file) {
            item.setData(data, forType: NSPasteboard.PasteboardType(original.contentType.identifier))
        }
        return item
    }

    static func copyNotice(copied: Int, failed: [any Error], unavailable: Int) -> Notice {
        let missed = failed.count + unavailable
        guard missed > 0 else {
            return Notice(text: String(localized: "Copied \(copied) originals.", table: "Inspector"), isError: false)
        }
        let reason = failed.first.map(reason) ?? String(localized: "Some originals are still arriving.", table: "Inspector")
        let total = copied + missed
        let result =
            copied == 0
            ? String(localized: "No originals were copied.", table: "Inspector")
            : String(localized: "Copied \(copied) of \(total) originals.", table: "Inspector")
        return Notice(text: result + " " + reason, isError: true)
    }

    // MARK: - Quick Look

    /// The named copy that Quick Look shows. When the original is not here, it downloads now
    /// and the open panel reloads when the file is ready (download-then-preview).
    func previewURL(_ snapshot: ItemSnapshot) -> URL? {
        guard let original = OriginalFile(snapshot), original.isAvailable else { return nil }
        if let blob = original.localFile,
            let url = try? Self.namedCopy(blob: blob, name: original.name, assetID: original.asset.id, in: folder)
        {
            return url
        }
        Task {
            do {
                _ = try await namedCopy(of: original)
                Self.reloadQuickLook()
            } catch {
                report(error, name: original.name)
            }
        }
        return Self.namedPath(name: original.name, assetID: original.asset.id, in: folder)
    }

    static func reloadQuickLook() {
        guard QLPreviewPanel.sharedPreviewPanelExists(), let panel = QLPreviewPanel.shared(), panel.isVisible else {
            return
        }
        panel.reloadData()
    }

    // MARK: - Notice

    func clearNotice() {
        notice = nil
    }

    private func report(_ error: any Error, name: String) {
        SaverLog.failure(.blobs, "original_transfer_failed", error)
        notice = Notice(
            text: String(localized: "Could not get “\(name)”.", table: "Inspector") + " " + Self.reason(error),
            isError: true)
    }

    /// What the user can do about a failed download.
    nonisolated static func reason(_ error: any Error) -> String {
        switch error as? FetchNowError {
        case .notOnServer?:
            String(localized: "The original is not on the server yet.", table: "Inspector")
        case .interrupted(.offline)?:
            String(localized: "Connect to the internet and try again.", table: "Inspector")
        case .interrupted(.sessionUnavailable)?:
            String(localized: "Sign in again and try again.", table: "Inspector")
        default:
            String(localized: "Try again later.", table: "Inspector")
        }
    }
}
