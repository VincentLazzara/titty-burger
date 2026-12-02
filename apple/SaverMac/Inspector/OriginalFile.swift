import Foundation
import SaverCore
import UniformTypeIdentifiers

/// The reusable file of an item (LIB-08): the original image or its screenshot, a snip, an
/// imported file, or the cover of a product or auction. Drag-out, Copy and Quick Look hand out
/// this file and never a thumbnail.
struct OriginalFile: Equatable, Sendable {
    let itemID: EntityID
    let asset: Asset
    /// The blob on this Mac when the library last read it.
    let localFile: URL?
    /// The file name a drop or a copy gets: the item's title with the type's extension.
    let name: String

    /// Nil when the item has no such file, or when its upload failed for good.
    init?(_ snapshot: ItemSnapshot) {
        guard let asset = snapshot.primary, asset.state != .failed else { return nil }
        itemID = snapshot.id
        self.asset = asset
        localFile = snapshot.primaryFile
        name = Self.fileName(title: snapshot.title, itemType: snapshot.item.type, asset: asset)
    }

    /// The bytes are here or on the server, so a drop or a copy can get them. False while
    /// another device has not uploaded them yet.
    var isAvailable: Bool { localFile != nil || asset.state == .uploaded }

    var contentType: UTType { Self.contentType(mime: asset.mime) }

    /// A screenshot is always labeled as one (06: never a silent substitute).
    var isScreenshot: Bool { asset.role == .screenshot || asset.acquisition == .screenshot }

    static func contentType(mime: String) -> UTType {
        UTType(mimeType: mime) ?? .data
    }

    /// `title` made safe for a file name, with the extension of the asset's type unless the
    /// title already ends with one that fits. A screenshot of an image item says so in the name.
    static func fileName(title: String, itemType: ItemType, asset: Asset) -> String {
        let type = contentType(mime: asset.mime)
        var base = sanitized(title)
        if base.isEmpty { base = String(localized: "Untitled", table: "Inspector") }
        let existing = (base as NSString).pathExtension
        if !existing.isEmpty, let named = UTType(filenameExtension: existing), named.conforms(to: type) {
            return base
        }
        if itemType == .image, asset.role == .screenshot || asset.acquisition == .screenshot {
            base = String(localized: "\(base) (Screenshot)", table: "Inspector")
        }
        guard let ext = type.preferredFilenameExtension else { return base }
        return "\(base).\(ext)"
    }

    /// No path separators, colons or control characters; no leading dot; at most 120 characters.
    static func sanitized(_ title: String) -> String {
        var text = String(
            title.unicodeScalars.map { scalar -> Character in
                if scalar == "/" || scalar == ":" { return "-" }
                if CharacterSet.controlCharacters.contains(scalar) || CharacterSet.newlines.contains(scalar) {
                    return " "
                }
                return Character(scalar)
            })
        text = text.trimmingCharacters(in: .whitespaces)
        while text.hasPrefix(".") { text.removeFirst() }
        if text.count > 120 { text = String(text.prefix(120)).trimmingCharacters(in: .whitespaces) }
        return text
    }
}
