import AppKit
import Foundation
import SaverCore
import UniformTypeIdentifiers

/// What a paste or a drop onto the shelf can bring in.
enum ShelfImportInput: Equatable, Sendable {
    /// A file: its bytes are kept as they are.
    case file(URL)
    /// A bitmap with no file; stored as PNG (`06`).
    case image(Data)
}

/// Paste and drop onto the shelf: each input becomes a new item in Inbox (no collection) and is
/// added to the shelf. Files keep their bytes (role `original`, acquisition `import`, `06`). The
/// shelf takes files and images only; library import of links and text is WP-2.8.
enum ShelfImporter {
    /// Whether the pasteboard holds something to import. Reads the types only, not the content.
    static func canImport(from pasteboard: NSPasteboard) -> Bool {
        pasteboard.canReadObject(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true])
            || pasteboard.canReadItem(withDataConformingToTypes: [UTType.png.identifier, UTType.tiff.identifier])
    }

    /// Files first (a copy in Finder also carries an icon image); else the bitmap.
    static func inputs(from pasteboard: NSPasteboard) -> [ShelfImportInput] {
        let urls = pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]
        let files = (urls ?? []).filter { url in
            (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) != true
        }
        if !files.isEmpty { return files.map { .file($0) } }
        if let png = pasteboard.data(forType: .png) { return [.image(png)] }
        if let tiff = pasteboard.data(forType: .tiff), let png = png(fromTIFF: tiff) { return [.image(png)] }
        return []
    }

    static func png(fromTIFF data: Data) -> Data? {
        NSBitmapImageRep(data: data)?.representation(using: .png, properties: [:])
    }

    /// Builds the capture for one input. The bytes are copied into `staging/` first; on a failure
    /// the staged files are removed.
    static func capture(for input: ShelfImportInput, store: LocalStore) throws -> Capture {
        var staged: [URL] = []
        do {
            let itemID = EntityID()
            var item: JSONMap = ["captured_by": .string(CapturedBy.mac.rawValue)]
            let source: StagedFile
            let type: UTType
            var title: String?
            switch input {
            case let .file(url):
                source = try store.stage(copying: url)
                type = UTType(filenameExtension: url.pathExtension) ?? .data
                title = url.lastPathComponent
            case let .image(data):
                source = try store.stage(data: data)
                type = .png
            }
            staged.append(source.url)
            var original = CaptureAsset(
                role: .original, acquisition: .import, mime: type.preferredMIMEType ?? "application/octet-stream",
                file: source, cover: true)
            if type.conforms(to: .image), let thumbnail = try? Thumbnailer.make(fileURL: source.url) {
                item["type"] = .string(ItemType.image.rawValue)
                if let color = thumbnail.dominantColor { item["dominant_color"] = .string(color) }
                if let name = title { item["title"] = .string((name as NSString).deletingPathExtension) }
                original.fields = [
                    "width": .number(Double(thumbnail.source.width)), "height": .number(Double(thumbnail.source.height)),
                ]
                let small = try store.stage(data: thumbnail.data)
                staged.append(small.url)
                let thumbnailAsset = CaptureAsset(
                    role: .thumbnail, acquisition: .import, mime: thumbnail.mime, file: small,
                    fields: [
                        "width": .number(Double(thumbnail.width)), "height": .number(Double(thumbnail.height)),
                    ])
                return Capture(itemID: itemID, item: item, assets: [original, thumbnailAsset])
            }
            guard case .file = input else { throw Thumbnailer.Failure.undecodable }
            // A file has no cover: the grid shows its type, not an image.
            original.cover = false
            item["type"] = .string(ItemType.file.rawValue)
            if let title { item["title"] = .string(title) }
            return Capture(itemID: itemID, item: item, assets: [original])
        } catch {
            for url in staged { try? FileManager.default.removeItem(at: url) }
            throw error
        }
    }
}

extension ShelfModel {
    /// Adds the pasteboard's files and images to the library (Inbox) and the shelf. Call it from
    /// the user's Paste or from a drop, never on its own.
    @discardableResult
    func importPasteboard(_ pasteboard: NSPasteboard, at index: Int? = nil) async -> ShelfOutcome {
        await importInputs(ShelfImporter.inputs(from: pasteboard), at: index)
    }

    @discardableResult
    func importInputs(_ inputs: [ShelfImportInput], at index: Int? = nil) async -> ShelfOutcome {
        await perform {
            guard !inputs.isEmpty else {
                post(String(localized: "The shelf takes files and images. Nothing was added.", table: "Shelf"), warning: true)
                return ShelfOutcome()
            }
            var outcome = ShelfOutcome()
            var failed = 0
            let store = engine.store
            for input in inputs {
                do {
                    let capture = try await Task.detached { try ShelfImporter.capture(for: input, store: store) }.value
                    try await engine.saveCapture(capture)
                    outcome.delivered.append(capture.itemID)
                } catch {
                    SaverLog.failure(.capture, "shelf_import_failed", error)
                    failed += 1
                }
            }
            add(outcome.delivered, at: index)
            post(Self.imported(outcome.delivered.count, failed: failed), warning: failed > 0)
            return outcome
        }
    }

    static func imported(_ count: Int, failed: Int) -> String {
        var text = count > 0 ? String(localized: "Added \(count) items to Inbox and the shelf.", table: "Shelf") : ""
        if failed > 0 {
            if !text.isEmpty { text += " " }
            text += String(localized: "\(failed) items could not be saved.", table: "Shelf")
        }
        return text
    }
}
