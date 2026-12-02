import Foundation
import ImageIO
import SaverCore
import UniformTypeIdentifiers

extension ImportFailure.Reason: Error {}

/// Turns one input into a `Capture` (`02` item types, `06` Mac import). Every item has
/// `captured_by = import`; every asset has `acquisition = import`.
///
/// | Input | Item | Assets |
/// | --- | --- | --- |
/// | image file that ImageIO decodes | `image`, title = file name, `dominant_color` | `original` (the file's bytes, cover) and `thumbnail` |
/// | other file | `file`, title = file name | `original` |
/// | web address | `link`, `source_url`, `source_domain`, `source_title` | none |
/// | text | `text`; the text is the first note revision | none |
/// | bitmap data with no file | `image` | `original` (PNG) and `thumbnail` |
///
/// The work is blocking file and image work. Call it off the main actor.
enum ImportBuilder {
    /// A note revision is one op in a push, and a push body is at most 1 MB (`02`). Longer text
    /// is saved as a text file, so one save never blocks the outbox.
    static let maxTextBytes = 400_000

    struct Built {
        let capture: Capture
        let item: ImportedItem
    }

    static func build(_ input: ImportInput, store: LocalStore) throws -> Built {
        switch input {
        case let .file(url): try file(url, store: store)
        case let .webLink(url, title): link(url, title: title)
        case let .text(value): try pastedText(value, store: store)
        case let .bitmap(data): try bitmap(data, store: store)
        }
    }

    // MARK: - Files

    private static func file(_ url: URL, store: LocalStore) throws -> Built {
        let values = try? url.resourceValues(forKeys: [.isDirectoryKey, .contentTypeKey])
        if values?.isDirectory == true { throw ImportFailure.Reason.folder }
        let name = url.lastPathComponent
        let staged: StagedFile
        do {
            staged = try store.stage(copying: url)
        } catch {
            throw ImportFailure.Reason.unreadable
        }
        let type = values?.contentType ?? UTType(filenameExtension: url.pathExtension)
        let mime = type?.preferredMIMEType ?? "application/octet-stream"
        var staging = [staged.url]
        do {
            if let type, type.conforms(to: .image), let thumbnail = try? Thumbnailer.make(fileURL: staged.url) {
                let small = try store.stage(data: thumbnail.data)
                staging.append(small.url)
                return image(staged, mime: mime, thumbnail: thumbnail, small: small, title: name)
            }
            return plainFile(staged, mime: mime, title: name)
        } catch {
            for file in staging { try? FileManager.default.removeItem(at: file) }
            throw error
        }
    }

    private static func image(
        _ staged: StagedFile, mime: String, thumbnail: Thumbnailer.Thumbnail, small: StagedFile, title: String?
    ) -> Built {
        let id = EntityID()
        var item: JSONMap = ["type": .string(ItemType.image.rawValue), "captured_by": .string(CapturedBy.import.rawValue)]
        if let title { item["title"] = .string(title) }
        if let color = thumbnail.dominantColor { item["dominant_color"] = .string(color) }
        let original = CaptureAsset(
            role: .original, acquisition: .import, mime: mime, file: staged,
            fields: [
                "width": .number(Double(thumbnail.source.width)), "height": .number(Double(thumbnail.source.height)),
            ], cover: true)
        let preview = CaptureAsset(
            role: .thumbnail, acquisition: .import, mime: thumbnail.mime, file: small,
            fields: ["width": .number(Double(thumbnail.width)), "height": .number(Double(thumbnail.height))])
        return Built(
            capture: Capture(itemID: id, item: item, assets: [original, preview]),
            item: ImportedItem(id: id, type: .image, name: title ?? String(localized: "Pasted image", table: "Import")))
    }

    /// A file has no cover: the grid shows its type, not an image.
    private static func plainFile(_ staged: StagedFile, mime: String, title: String) -> Built {
        let id = EntityID()
        let item: JSONMap = [
            "type": .string(ItemType.file.rawValue), "captured_by": .string(CapturedBy.import.rawValue),
            "title": .string(title),
        ]
        let original = CaptureAsset(role: .original, acquisition: .import, mime: mime, file: staged)
        return Built(
            capture: Capture(itemID: id, item: item, assets: [original]),
            item: ImportedItem(id: id, type: .file, name: title))
    }

    // MARK: - Links and text

    private static func link(_ url: URL, title: String?) -> Built {
        let id = EntityID()
        var item: JSONMap = [
            "type": .string(ItemType.link.rawValue), "captured_by": .string(CapturedBy.import.rawValue),
            "source_url": .string(url.absoluteString),
        ]
        if let domain = ImportSourceDomain.of(url) { item["source_domain"] = .string(domain) }
        if let title { item["source_title"] = .string(title) }
        return Built(
            capture: Capture(itemID: id, item: item),
            item: ImportedItem(id: id, type: .link, name: title ?? url.absoluteString))
    }

    private static func pastedText(_ text: String, store: LocalStore) throws -> Built {
        if text.utf8.count > maxTextBytes {
            let name = String(localized: "Pasted text", table: "Import") + ".txt"
            let staged = try store.stage(data: Data(text.utf8))
            return plainFile(staged, mime: "text/plain", title: name)
        }
        let id = EntityID()
        let item: JSONMap = [
            "type": .string(ItemType.text.rawValue), "captured_by": .string(CapturedBy.import.rawValue),
        ]
        return Built(
            capture: Capture(itemID: id, item: item, note: text),
            item: ImportedItem(id: id, type: .text, name: String(localized: "Pasted text", table: "Import")))
    }

    // MARK: - Bitmap data

    private static let pngSignature = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

    /// Bitmap data with no file is stored as PNG (`06`). PNG data is kept as it is.
    private static func bitmap(_ data: Data, store: LocalStore) throws -> Built {
        let png = data.starts(with: pngSignature) ? data : try pngData(from: data)
        let staged = try store.stage(data: png)
        do {
            let thumbnail = try Thumbnailer.make(fileURL: staged.url)
            let small = try store.stage(data: thumbnail.data)
            return image(staged, mime: "image/png", thumbnail: thumbnail, small: small, title: nil)
        } catch {
            try? FileManager.default.removeItem(at: staged.url)
            throw ImportFailure.Reason.notAnImage
        }
    }

    private static func pngData(from data: Data) throws -> Data {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(source) > 0 else {
            throw ImportFailure.Reason.notAnImage
        }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil) else {
            throw ImportFailure.Reason.notAnImage
        }
        CGImageDestinationAddImageFromSource(destination, source, 0, nil)
        guard CGImageDestinationFinalize(destination) else { throw ImportFailure.Reason.notAnImage }
        return output as Data
    }
}
