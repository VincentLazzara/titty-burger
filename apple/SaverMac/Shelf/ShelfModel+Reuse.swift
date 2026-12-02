import AppKit
import Foundation
import SaverCore
import UniformTypeIdentifiers

/// One shelf entry with its original, ready to leave the shelf.
struct ShelfPrepared {
    let entry: ShelfModel.Entry
    /// The original in the blob folder; nil when the item has no file or the file could not be had.
    let file: URL?
    /// Set when the item has a file that could not be had. Nil for an item with no file.
    let skip: ShelfSkipReason?

    var snapshot: ItemSnapshot { entry.snapshot }
    var title: String { snapshot.title }
}

/// Copy all, Export to folder and Drag all (LIB-04, TEST-05). All three follow the shelf order.
extension ShelfModel {
    // MARK: - Prepare

    /// Makes every original local: downloads the ones that are on the server and not here, with
    /// progress. A file that cannot be had is reported, never replaced by another image.
    func prepare(_ entries: [Entry]) async -> [ShelfPrepared] {
        let pending = entries.filter { $0.snapshot.primary != nil && $0.snapshot.primaryFile == nil }.count
        var done = 0
        if pending > 0 { setProgress(ShelfProgress(done: 0, total: pending)) }
        var prepared: [ShelfPrepared] = []
        for entry in entries {
            guard let primary = entry.snapshot.primary else {
                prepared.append(ShelfPrepared(entry: entry, file: nil, skip: nil))
                continue
            }
            let result = await ShelfFiles.localFile(for: primary, engine: engine)
            if entry.snapshot.primaryFile == nil {
                done += 1
                setProgress(ShelfProgress(done: done, total: pending))
            }
            prepared.append(ShelfPrepared(entry: entry, file: result.url, skip: result.reason))
        }
        return prepared
    }

    // MARK: - Copy all

    /// Writes one pasteboard item per shelf item, in shelf order. An item with a file is its
    /// file (a named copy); an item without one is its link or text. A file that cannot be had
    /// is left out and named in the notice. The pasteboard is not touched when nothing can be
    /// written.
    @discardableResult
    func copyAll(to pasteboard: NSPasteboard = .general) async -> ShelfOutcome {
        await perform {
            let entries = self.entries
            guard !entries.isEmpty else { return ShelfOutcome() }
            let prepared = await prepare(entries)
            var outcome = ShelfOutcome()
            var items: [NSPasteboardItem] = []
            do {
                let batch = try ShelfFiles.newBatch(for: engine.userID)
                for item in prepared {
                    if let reason = item.skip {
                        outcome.skipped.append(ShelfSkip(id: item.entry.id, title: item.title, reason: reason))
                        continue
                    }
                    items.append(try ShelfPasteboard.item(for: item, batch: batch))
                    outcome.delivered.append(item.entry.id)
                }
            } catch {
                SaverLog.failure(.store, "shelf_copy_failed", error)
                post(String(localized: "Saver could not copy the shelf. Nothing was copied.", table: "Shelf"), warning: true)
                return ShelfOutcome()
            }
            guard !items.isEmpty else {
                post(Self.notCopied(outcome.skipped), warning: true)
                return outcome
            }
            pasteboard.clearContents()
            guard pasteboard.writeObjects(items) else {
                post(String(localized: "The pasteboard did not accept the items. Nothing was copied.", table: "Shelf"), warning: true)
                return ShelfOutcome(skipped: outcome.skipped)
            }
            post(Self.copied(outcome, of: entries.count), warning: !outcome.skipped.isEmpty)
            return outcome
        }
    }

    // MARK: - Export

    /// Copies each original into `folder` as `01 Title.ext`, `02 Title.ext`, ...: the number is
    /// the item's place on the shelf, so a skipped item leaves a gap that matches the strip. A
    /// file that exists is never overwritten.
    @discardableResult
    func export(to folder: URL) async -> ShelfOutcome {
        await perform {
            let entries = self.entries
            guard !entries.isEmpty else { return ShelfOutcome() }
            let prepared = await prepare(entries)
            var outcome = ShelfOutcome()
            var jobs: [(item: ShelfPrepared, source: URL, target: URL)] = []
            for item in prepared {
                guard let file = item.file, let primary = item.snapshot.primary else {
                    outcome.skipped.append(
                        ShelfSkip(id: item.entry.id, title: item.title, reason: item.skip ?? .noFile))
                    continue
                }
                let name = ShelfFileName.name(
                    title: item.title, mime: primary.mime, number: item.entry.position, of: entries.count)
                jobs.append((item, file, ShelfFiles.uniqueURL(name, in: folder)))
            }
            let results = await ShelfFiles.copy(jobs.map { ($0.source, $0.target) })
            for (job, result) in zip(jobs, results) {
                switch result {
                case let .success(url):
                    outcome.files.append(url)
                    outcome.delivered.append(job.item.entry.id)
                case .failure:
                    outcome.skipped.append(ShelfSkip(id: job.item.entry.id, title: job.item.title, reason: .failed))
                }
            }
            post(Self.exported(outcome, to: folder), warning: !outcome.skipped.isEmpty)
            return outcome
        }
    }

    // MARK: - Drag all

    /// The writers for one dragging session with every shelf item, in order. The drag must start
    /// at once, so an original that is not here becomes a file promise: the download runs when the
    /// other app takes the file. Keep `retained` until the session ends.
    func dragWriters() -> ShelfDrag {
        let entries = self.entries
        var drag = ShelfDrag()
        let batch = try? ShelfFiles.newBatch(for: engine.userID)
        for entry in entries {
            let snapshot = entry.snapshot
            guard let primary = snapshot.primary else {
                drag.writers.append(ShelfPasteboard.textItem(for: snapshot))
                drag.delivered.append(entry.id)
                continue
            }
            let name = ShelfFileName.name(title: snapshot.title, mime: primary.mime)
            if let file = snapshot.primaryFile, FileManager.default.fileExists(atPath: file.path), let batch,
                let copy = try? ShelfFiles.place(file, named: name, number: entry.position, in: batch)
            {
                let item = NSPasteboardItem()
                item.setString(copy.absoluteString, forType: .fileURL)
                drag.writers.append(item)
                drag.delivered.append(entry.id)
            } else if primary.state == .uploaded {
                let promise = ShelfFilePromise(asset: primary, name: name, engine: engine)
                let type = UTType(mimeType: primary.mime)?.identifier ?? UTType.data.identifier
                drag.writers.append(NSFilePromiseProvider(fileType: type, delegate: promise))
                drag.retained.append(promise)
                drag.delivered.append(entry.id)
            } else {
                let reason: ShelfSkipReason = primary.state == .pendingUpload ? .arriving : .failed
                drag.skipped.append(ShelfSkip(id: entry.id, title: snapshot.title, reason: reason))
            }
        }
        if !drag.skipped.isEmpty { post(Self.notDragged(drag.skipped, total: entries.count), warning: true) }
        return drag
    }

    // MARK: - Notices

    private static func skippedSentence(_ skipped: [ShelfSkip]) -> String {
        var parts = skipped.prefix(3).map { String(localized: "“\($0.title)” \($0.reason.text).", table: "Shelf") }
        if skipped.count > 3 {
            parts.append(String(localized: "\(skipped.count - 3) more items were left out.", table: "Shelf"))
        }
        return parts.joined(separator: " ")
    }

    static func copied(_ outcome: ShelfOutcome, of total: Int) -> String {
        if outcome.skipped.isEmpty {
            return String(localized: "Copied \(outcome.delivered.count) items in shelf order.", table: "Shelf")
        }
        return String(localized: "Copied \(outcome.delivered.count) of \(total) items.", table: "Shelf") + " "
            + skippedSentence(outcome.skipped)
    }

    static func notCopied(_ skipped: [ShelfSkip]) -> String {
        String(localized: "Nothing was copied.", table: "Shelf") + " " + skippedSentence(skipped)
    }

    static func exported(_ outcome: ShelfOutcome, to folder: URL) -> String {
        guard !outcome.files.isEmpty else {
            return String(localized: "Nothing was exported.", table: "Shelf") + " " + skippedSentence(outcome.skipped)
        }
        let done = String(
            localized: "Exported \(outcome.files.count) files to “\(folder.lastPathComponent)”.", table: "Shelf")
        return outcome.skipped.isEmpty ? done : done + " " + skippedSentence(outcome.skipped)
    }

    static func notDragged(_ skipped: [ShelfSkip], total: Int) -> String {
        String(localized: "Dragging \(total - skipped.count) of \(total) items.", table: "Shelf") + " "
            + skippedSentence(skipped)
    }
}

/// What one Drag all session carries.
struct ShelfDrag {
    var writers: [any NSPasteboardWriting] = []
    var delivered: [EntityID] = []
    var skipped: [ShelfSkip] = []
    /// File promise delegates: the provider does not keep its delegate.
    var retained: [AnyObject] = []
}

/// Pasteboard items for shelf items.
enum ShelfPasteboard {
    /// The item's file as a named copy (file URL), or its link or text when it has no file.
    static func item(for prepared: ShelfPrepared, batch: URL) throws -> NSPasteboardItem {
        guard let file = prepared.file, let primary = prepared.snapshot.primary else {
            return textItem(for: prepared.snapshot)
        }
        let name = ShelfFileName.name(title: prepared.title, mime: primary.mime)
        let copy = try ShelfFiles.place(file, named: name, number: prepared.entry.position, in: batch)
        let item = NSPasteboardItem()
        item.setString(copy.absoluteString, forType: .fileURL)
        return item
    }

    /// A link, a note or a title: what an item with no file is, so its place in the order holds.
    static func textItem(for snapshot: ItemSnapshot) -> NSPasteboardItem {
        let item = NSPasteboardItem()
        if let link = snapshot.item.sourceUrl, !link.isEmpty {
            item.setString(link, forType: .URL)
            item.setString(link, forType: .string)
        } else if let body = snapshot.item.bodyMd, !body.isEmpty {
            item.setString(body, forType: .string)
        } else {
            item.setString(snapshot.title, forType: .string)
        }
        return item
    }
}

/// A file that another app takes at a drop: the download runs then, and the app waits for it.
final class ShelfFilePromise: NSObject, NSFilePromiseProviderDelegate, @unchecked Sendable {
    private let asset: Asset
    private let name: String
    private let engine: SyncEngine
    private let queue = OperationQueue()

    init(asset: Asset, name: String, engine: SyncEngine) {
        self.asset = asset
        self.name = name
        self.engine = engine
    }

    func filePromiseProvider(_ provider: NSFilePromiseProvider, fileNameForType fileType: String) -> String { name }

    func operationQueue(for provider: NSFilePromiseProvider) -> OperationQueue { queue }

    func filePromiseProvider(
        _ provider: NSFilePromiseProvider, writePromiseTo url: URL, completionHandler: @escaping @Sendable (Error?) -> Void
    ) {
        let (asset, engine) = (asset, engine)
        Task {
            let result = await ShelfFiles.localFile(for: asset, engine: engine)
            guard let source = result.url else {
                completionHandler(CocoaError(.fileReadNoSuchFile))
                return
            }
            do {
                try FileManager.default.copyItem(at: source, to: url)
                completionHandler(nil)
            } catch {
                completionHandler(error)
            }
        }
    }
}
