import Foundation
import GRDB

/// Export to a folder (SYS-05, LIB-08, WP-2.10): one folder per item (`<yyyy-MM-dd>-<slug>/`)
/// with its source files, `item.json` and `note.md`, and one `index.md` with the export report.
///
/// Source files are originals and screenshots, the archived article (HTML and its images) and
/// the transcript (text and WebVTT); polished images only when chosen, in `polished/`; never a
/// thumbnail or a snapshot (`02` assets). A file that is not on this device downloads first
/// (`SyncEngine.fetchNow`); a file that cannot be had is listed in the report and the export goes on.
///
/// Run it in a task: cancelling the task stops the export and removes what it wrote. Files are
/// written to a hidden folder that gets the export's name only when everything is written.
public struct LibraryExporter: Sendable {
    public let engine: SyncEngine
    let calendar: Calendar
    let now: @Sendable () -> Date

    public init(engine: SyncEngine, calendar: Calendar = .current, now: @escaping @Sendable () -> Date = { Date() }) {
        self.engine = engine
        self.calendar = calendar
        self.now = now
    }

    /// The default name of the export folder: `Saver Export <yyyy-MM-dd>`.
    public static func defaultFolderName(exportedAt: Date, calendar: Calendar = .current) -> String {
        let day = calendar.dateComponents([.year, .month, .day], from: exportedAt)
        return String(format: "Saver Export %04d-%02d-%02d", day.year ?? 0, day.month ?? 0, day.day ?? 0)
    }

    /// Writes the export into a new folder in `parent` (`name`, or the default name; ` 2`, ` 3`
    /// ... when it exists) and returns what it holds. Throws `CancellationError` when cancelled.
    public func export(
        _ target: ExportTarget, into parent: URL, name: String? = nil, options: ExportOptions = ExportOptions(),
        progress: @escaping @Sendable (ExportProgress) -> Void = { _ in }
    ) async throws -> ExportReport {
        let exportedAt = now()
        let plan = try readPlan(target)
        let fileManager = FileManager.default
        let work = parent.appendingPathComponent(".saver-export-\(UUID().uuidString)", isDirectory: true)
        try fileManager.createDirectory(at: work, withIntermediateDirectories: true)
        do {
            var run = Run(plan: plan, options: options, root: work, progress: progress)
            for (index, item) in plan.items.enumerated() {
                try Task.checkCancellation()
                progress(ExportProgress(itemsTotal: plan.items.count, itemsDone: index, currentItem: item.id))
                try await write(item, run: &run)
            }
            let index = ExportFormats.index(
                target: plan.label, exportedAt: Self.timestamp(exportedAt, calendar: calendar),
                polished: options.includePolished, items: run.index, missing: run.report.unavailable)
            try Data(index.utf8).write(to: work.appendingPathComponent("index.md"))
            try Task.checkCancellation()
            let chosen = ExportNames.sanitized(name ?? "")
            let folder = Self.freeURL(
                in: parent, name: chosen.isEmpty ? Self.defaultFolderName(exportedAt: exportedAt, calendar: calendar) : chosen)
            try fileManager.moveItem(at: work, to: folder)
            progress(ExportProgress(itemsTotal: plan.items.count, itemsDone: plan.items.count))
            SaverLog.log(
                .info, .blobs, "export_finished",
                ["items": .int(plan.items.count), "unavailable": .int(run.report.unavailable.count)])
            return ExportReport(folder: folder, exportedAt: exportedAt, items: run.report.items, unavailable: run.report.unavailable)
        } catch {
            try? fileManager.removeItem(at: work)
            if error is CancellationError {
                SaverLog.log(.info, .blobs, "export_cancelled")
            } else {
                SaverLog.failure(.blobs, "export_failed", error)
            }
            throw error
        }
    }

    // MARK: - Plan

    struct Plan {
        var label: String
        var items: [Item]
        var page: LibraryPage
        var reading: [EntityID: ReadingContent]
        var transcripts: [EntityID: Transcript]
        var details: [EntityID: JSONMap]
    }

    /// One read of everything the item folders need except the note versions.
    func readPlan(_ target: ExportTarget) throws -> Plan {
        let store = engine.store
        return try store.pool.read { db in
            let items: [Item]
            let label: String
            switch target {
            case let .items(ids):
                var seen = Set<EntityID>()
                items = try ids.filter { seen.insert($0).inserted }.compactMap { id in
                    try Item.fetchOne(db, sql: "SELECT * FROM items WHERE id = ? AND purged_at IS NULL", arguments: [id])
                }
                label = "Selected items"
            case let .collection(id):
                guard
                    let collection = try LibraryCollection.fetchOne(
                        db, sql: "SELECT * FROM collections WHERE id = ? AND deleted_at IS NULL", arguments: [id])
                else { throw ExportError.unknownCollection }
                items = try LibraryQuery.items(db, scope: .collection(id), filter: LibraryFilter())
                let hasChildren = try LibraryQuery.orderedCollections(db).contains { $0.parentId == id }
                label = "Collection \"\(collection.name)\"\(hasChildren ? " and its subcollections" : "")"
            case .library:
                items = try LibraryQuery.items(db, scope: .all, filter: LibraryFilter())
                label = "Whole library (archived items included, Trash left out)"
            }
            guard !items.isEmpty else { throw ExportError.nothingToExport }
            let ids = Set(items.map(\.id))
            let page = try LibraryQuery.page(items, db: db, directory: store.directoryURL)
            let reading = try ReadingContent.filter(Column("deleted_at") == nil).fetchAll(db).filter { ids.contains($0.id) }
            let transcripts = try Transcript.filter(Column("deleted_at") == nil).fetchAll(db).filter { ids.contains($0.id) }
            var details: [EntityID: JSONMap] = [:]
            for item in items {
                let entity: SyncEntity? =
                    switch item.type {
                    case .product: .productDetails
                    case .auction: .auctionDetails
                    default: nil
                    }
                if let entity, let row = try RowCodec.load(entity, id: item.id, in: db) {
                    details[item.id] = Self.detailFields(row)
                }
            }
            return Plan(
                label: label, items: items, page: page,
                reading: Dictionary(reading.map { ($0.id, $0) }) { first, _ in first },
                transcripts: Dictionary(transcripts.map { ($0.id, $0) }) { first, _ in first }, details: details)
        }
    }

    static func detailFields(_ row: JSONMap) -> JSONMap {
        let skipped: Set<String> = ["id", "field_versions", "seq", "deleted_at", "raw_snapshot", "polish_params"]
        return row.filter { !skipped.contains($0.key) && $0.value != .null }
    }

    // MARK: - Items

    /// What the export has written so far.
    struct Run {
        let plan: Plan
        let options: ExportOptions
        let root: URL
        let progress: @Sendable (ExportProgress) -> Void
        var folders = Set<String>()
        var index: [ExportFormats.IndexEntry] = []
        var report = (items: [ExportReport.ItemEntry](), unavailable: [ExportReport.Unavailable]())
        var done = 0

        init(plan: Plan, options: ExportOptions, root: URL, progress: @escaping @Sendable (ExportProgress) -> Void) {
            self.plan = plan
            self.options = options
            self.root = root
            self.progress = progress
            // `index.md` sits next to the item folders.
            folders.insert(ExportNames.key("index.md"))
        }
    }

    /// The files of one item folder while it is written.
    struct Folder {
        let url: URL
        let name: String
        var used: Set<String>
        var files: [String] = []

        init(url: URL, name: String) {
            self.url = url
            self.name = name
            used = Set(
                ["item.json", "note.md", "article.html", "images", "transcript.txt", "transcript.vtt", "polished"]
                    .map(ExportNames.key))
        }
    }

    func write(_ item: Item, run: inout Run) async throws {
        let plan = run.plan
        let title = Self.title(of: item)
        let folderName = ExportNames.unique(
            ExportNames.itemFolder(
                createdAt: item.createdAt, title: title ?? "", fallback: item.type.rawValue, calendar: calendar),
            in: &run.folders)
        var folder = Folder(url: run.root.appendingPathComponent(folderName, isDirectory: true), name: folderName)
        try FileManager.default.createDirectory(at: folder.url, withIntermediateDirectories: true)
        let assets = plan.page.assets[item.id] ?? []
        var entries: [ItemManifest.AssetEntry] = []
        let context = Context(item: item, folder: folderName, itemIndex: run.done, devices: plan.page.devices)

        // Originals and screenshots. An imported file keeps its name.
        for asset in assets where asset.role == .original || asset.role == .screenshot {
            let screenshot = asset.role == .screenshot || asset.acquisition == .screenshot
            let keep = !screenshot && (item.type == .file || item.capturedBy == .import)
            let name = ExportNames.unique(
                ExportNames.sourceFile(
                    role: screenshot ? "screenshot" : "original", title: item.title, mime: asset.mime, keepTitle: keep),
                in: &folder.used)
            entries.append(try await exportFile(asset, as: name, context: context, folder: &folder, run: &run))
        }

        // Polished card images, labeled by their folder and their name.
        if run.options.includePolished {
            var used = Set<String>()
            for asset in assets where asset.role == .polished {
                let name = "polished/" + ExportNames.unique(
                    ExportNames.sourceFile(role: "polished", title: nil, mime: asset.mime, keepTitle: false), in: &used)
                entries.append(try await exportFile(asset, as: name, context: context, folder: &folder, run: &run))
            }
        }

        var reading: ItemManifest.Reading?
        if let content = plan.reading[item.id] {
            reading = ItemManifest.Reading(
                state: content.state.rawValue, extractedBy: content.extractedBy?.rawValue, byline: content.byline,
                wordCount: content.wordCount)
            if let id = content.htmlAssetId, let html = assets.first(where: { $0.id == id }) {
                let (written, more) = try await writeArticle(
                    html, assets: assets, title: title ?? "", context: context, folder: &folder, run: &run)
                reading?.file = written
                entries += more
            }
        }

        var transcript: ItemManifest.TranscriptInfo?
        if let info = plan.transcripts[item.id] {
            transcript = ItemManifest.TranscriptInfo(
                state: info.state.rawValue, source: info.source?.rawValue, language: info.language)
            if let id = info.segmentsAssetId, let asset = assets.first(where: { $0.id == id }) {
                var entry = manifestEntry(asset, devices: plan.page.devices)
                var outcome = try await obtain(asset, context: context, run: run)
                if case let .file(url) = outcome {
                    if let file = ExportFormats.transcript(try Data(contentsOf: url)) {
                        try write(ExportFormats.transcriptText(file), to: "transcript.txt", in: &folder)
                        try write(ExportFormats.transcriptVTT(file), to: "transcript.vtt", in: &folder)
                        entry.files = ["transcript.txt", "transcript.vtt"]
                        transcript?.files = entry.files
                    } else {
                        outcome = .missing(.unreadable, device: nil)
                    }
                }
                if case let .missing(reason, device) = outcome {
                    entry.unavailable = reason.rawValue
                    note(missing: asset, reason: reason, device: device, context: context, run: &run)
                }
                entries.append(entry)
            }
        }

        var noteInfo: ItemManifest.Note?
        let versions = try await noteVersions(of: item)
        if !versions.isEmpty {
            try write(ExportFormats.note(versions), to: "note.md", in: &folder)
            noteInfo = ItemManifest.Note(
                file: "note.md", bodyMd: (versions.first(where: \.isHead) ?? versions[0]).body,
                conflict: versions.count > 1,
                versions: versions.map {
                    ItemManifest.NoteVersionEntry(id: $0.id.string, device: $0.deviceName, head: $0.isHead, bodyMd: $0.body)
                })
        }

        let manifest = ItemManifest(
            id: item.id.string, type: item.type.rawValue, title: item.title, createdAt: WireDate.string(item.createdAt),
            updatedAt: WireDate.string(item.updatedAt), deletedAt: item.deletedAt.map(WireDate.string),
            capturedBy: item.capturedBy.rawValue, favorite: item.favorite, archived: item.archived,
            dominantColor: item.dominantColor,
            source: ItemManifest.Source(url: item.sourceUrl, title: item.sourceTitle, domain: item.sourceDomain),
            tags: (plan.page.tags[item.id] ?? []).map(\.display),
            collections: collections(of: item.id, page: plan.page), note: noteInfo, assets: entries, reading: reading,
            transcript: transcript, details: plan.details[item.id])
        try ItemManifest.encoded(manifest).write(to: folder.url.appendingPathComponent("item.json"))
        folder.files.insert("item.json", at: 0)

        run.index.append(
            ExportFormats.IndexEntry(
                folder: folderName, type: item.type.rawValue, title: title ?? "",
                source: item.sourceDomain ?? item.sourceUrl))
        run.report.items.append(ExportReport.ItemEntry(itemID: item.id, folder: folderName, files: folder.files))
        run.done += 1
    }

    /// The article page with the images its HTML names. Returns the page's path (nil when the
    /// HTML is not here) and the manifest entries of the HTML and its images.
    private func writeArticle(
        _ html: Asset, assets: [Asset], title: String, context: Context, folder: inout Folder, run: inout Run
    ) async throws -> (String?, [ItemManifest.AssetEntry]) {
        let devices = run.plan.page.devices
        var htmlEntry = manifestEntry(html, devices: devices)
        let fragment: String
        switch try await obtain(html, context: context, run: run) {
        case let .missing(reason, device):
            htmlEntry.unavailable = reason.rawValue
            note(missing: html, reason: reason, device: device, context: context, run: &run)
            return (nil, [htmlEntry])
        case let .file(url):
            guard let text = String(data: try Data(contentsOf: url), encoding: .utf8) else {
                htmlEntry.unavailable = ExportUnavailableReason.unreadable.rawValue
                note(missing: html, reason: .unreadable, device: nil, context: context, run: &run)
                return (nil, [htmlEntry])
            }
            // `03`: clients sanitize again before they render; a browser renders the exported page.
            fragment = ArticleSanitizer.sanitize(text)
        }
        var entries: [ItemManifest.AssetEntry] = []
        var paths: [EntityID: String] = [:]
        let images = ExportFormats.referencedImages(in: fragment).compactMap { id in
            assets.first { $0.id == id && $0.role == .articleImage }
        }
        for (number, image) in images.enumerated() {
            let ext = ExportNames.fileExtension(mime: image.mime).map { ".\($0)" } ?? ""
            let name = String(format: "images/%03d", number + 1) + ext
            let entry = try await exportFile(image, as: name, context: context, folder: &folder, run: &run)
            if entry.file != nil { paths[image.id] = name }
            entries.append(entry)
        }
        try write(ExportFormats.articlePage(fragment: fragment, title: title, images: paths), to: "article.html", in: &folder)
        htmlEntry.file = "article.html"
        return ("article.html", [htmlEntry] + entries)
    }

    // MARK: - Files

    struct Context {
        let item: Item
        let folder: String
        let itemIndex: Int
        let devices: [EntityID: Device]
    }

    enum Obtained {
        case file(URL)
        case missing(ExportUnavailableReason, device: String?)
    }

    /// The asset's file on this device, downloaded first when the server has it.
    func obtain(_ asset: Asset, context: Context, run: Run) async throws -> Obtained {
        try Task.checkCancellation()
        if let file = try await engine.localFile(assetID: asset.id), FileManager.default.fileExists(atPath: file.path) {
            return .file(file)
        }
        let device = asset.originDeviceId.flatMap { context.devices[$0]?.name }
        switch asset.state {
        case .failed: return .missing(.uploadFailed, device: device)
        case .pendingUpload: return .missing(.notUploadedYet, device: device)
        default: break
        }
        let (report, total, done, itemID) = (run.progress, run.plan.items.count, context.itemIndex, context.item.id)
        let step = { @Sendable (received: Int64, expected: Int64) in
            report(
                ExportProgress(
                    itemsTotal: total, itemsDone: done, currentItem: itemID, downloadingAsset: asset.id,
                    bytesReceived: received, bytesExpected: expected))
        }
        // Subscribed before the download starts; the gate drops updates that arrive after it ends.
        let updates = engine.downloadProgress.updates()
        let gate = ProgressGate()
        let watcher = Task {
            for await update in updates where update.assetID == asset.id {
                gate.pass { step(update.bytesReceived, update.bytesExpected) }
            }
        }
        defer { watcher.cancel() }
        let outcome: Obtained
        do {
            outcome = .file(try await engine.fetchNow(assetID: asset.id))
            gate.close()
            step(asset.bytes, asset.bytes)
        } catch let error as FetchNowError {
            switch error {
            case .notOnServer: outcome = .missing(.notOnServer, device: device)
            case .interrupted(.offline): outcome = .missing(.offline, device: nil)
            case .interrupted(.sessionUnavailable): outcome = .missing(.signedOut, device: nil)
            case .interrupted(.stopped): outcome = .missing(.syncStopped, device: nil)
            case .interrupted: outcome = .missing(.downloadFailed, device: nil)
            }
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            SaverLog.failure(.blobs, "export_download_failed", error, ["asset": .string(asset.id.string)])
            outcome = .missing(.downloadFailed, device: nil)
        }
        gate.close()
        try Task.checkCancellation()
        return outcome
    }

    /// Copies the asset's file to `name`, or records why it is missing.
    private func exportFile(
        _ asset: Asset, as name: String, context: Context, folder: inout Folder, run: inout Run
    ) async throws -> ItemManifest.AssetEntry {
        var entry = manifestEntry(asset, devices: context.devices)
        switch try await obtain(asset, context: context, run: run) {
        case let .file(url):
            try copy(url, to: name, in: &folder)
            entry.file = name
        case let .missing(reason, device):
            entry.unavailable = reason.rawValue
            note(missing: asset, reason: reason, device: device, context: context, run: &run)
        }
        return entry
    }

    private func copy(_ source: URL, to path: String, in folder: inout Folder) throws {
        let target = folder.url.appendingPathComponent(path)
        try FileManager.default.createDirectory(
            at: target.deletingLastPathComponent(), withIntermediateDirectories: true)
        try FileManager.default.copyItem(at: source, to: target)
        folder.files.append(path)
    }

    private func write(_ text: String, to path: String, in folder: inout Folder) throws {
        try Data(text.utf8).write(to: folder.url.appendingPathComponent(path))
        folder.files.append(path)
    }

    private func note(
        missing asset: Asset, reason: ExportUnavailableReason, device: String?, context: Context, run: inout Run
    ) {
        run.report.unavailable.append(
            ExportReport.Unavailable(
                itemID: context.item.id, folder: context.folder, assetID: asset.id, role: asset.role, reason: reason,
                deviceName: device))
    }

    // MARK: - Fields

    private func manifestEntry(_ asset: Asset, devices: [EntityID: Device]) -> ItemManifest.AssetEntry {
        ItemManifest.AssetEntry(
            id: asset.id.string, role: asset.role.rawValue, acquisition: asset.acquisition.rawValue, mime: asset.mime,
            width: asset.width, height: asset.height, bytes: asset.bytes, sha256: asset.sha256,
            sourceImageUrl: asset.sourceImageUrl, originDevice: asset.originDeviceId.flatMap { devices[$0]?.name },
            createdAt: WireDate.string(asset.createdAt))
    }

    private func collections(of itemID: EntityID, page: LibraryPage) -> [ItemManifest.CollectionRef] {
        let member = page.memberships[itemID] ?? []
        return page.collections.filter { member.contains($0.id) }.map { collection in
            ItemManifest.CollectionRef(
                id: collection.id.string, name: collection.name, parentId: collection.parentId?.string,
                parentName: collection.parentId.flatMap { page.collection($0)?.name })
        }
    }

    /// Every leaf of the note, head first; the stored body when no revision is here. In a conflict
    /// an empty leaf (a note cleared on one device) is a version too and stays.
    private func noteVersions(of item: Item) async throws -> [NoteVersion] {
        guard item.bodyMd != nil || item.conflict else { return [] }
        let versions = try await engine.noteVersions(itemID: item.id)
        if versions.count > 1 { return versions }
        if let only = versions.first, !only.body.isEmpty { return [only] }
        guard let body = item.bodyMd, !body.isEmpty else { return [] }
        return [NoteVersion(id: item.id, body: body, deviceID: nil, deviceName: nil, isHead: true)]
    }

    static func title(of item: Item) -> String? {
        for text in [item.title, item.sourceTitle, item.sourceDomain] {
            if let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return text }
        }
        return nil
    }

    static func timestamp(_ date: Date, calendar: Calendar) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.timeZone = calendar.timeZone
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.string(from: date)
    }

    /// `name` in `parent`, or `name 2`, `name 3` ... when it exists.
    static func freeURL(in parent: URL, name: String) -> URL {
        var candidate = parent.appendingPathComponent(name, isDirectory: true)
        var number = 2
        while FileManager.default.fileExists(atPath: candidate.path) {
            candidate = parent.appendingPathComponent("\(name) \(number)", isDirectory: true)
            number += 1
        }
        return candidate
    }
}

/// Lets download updates through until the download ends, so none arrives after it.
private final class ProgressGate: @unchecked Sendable {
    private let lock = NSLock()
    private var open = true

    func pass(_ body: () -> Void) {
        lock.withLock { if open { body() } }
    }

    func close() {
        lock.withLock { open = false }
    }
}
