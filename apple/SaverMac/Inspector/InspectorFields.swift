import Foundation
import SaverCore
import UniformTypeIdentifiers

/// What the inspector shows for one item (LIB-08): content, source, note, tags, collections,
/// dimensions and type, dates, sync and content state, acquisition label. The rows depend on
/// the type; `InspectorFlowTests` checks them per type.
enum InspectorField: String, CaseIterable, Sendable {
    /// The original image, its screenshot or the cover (the thumbnail while it downloads).
    case image
    /// Quick Look of an imported file or PDF.
    case filePreview
    /// The text of a quick note or an idea.
    case text
    /// The saved link of a bookmark, link, article or video.
    case link
    case title, kind, acquisition, dimensions, format, size
    case sync, content
    case source, imageSource
    case note
    case tags, collections, favorite, archived
    case saved, modified, trashed, capturedBy

    /// The accessibility identifier of the row. The title keeps the detail view's identifier,
    /// which the M1 UI tests read.
    var identifier: String { self == .title ? "detail.title" : "inspector.\(rawValue)" }

    /// The rows for `snapshot`, in display order.
    static func fields(for snapshot: ItemSnapshot) -> [InspectorField] {
        let item = snapshot.item
        let original = snapshot.primary
        var fields: [InspectorField] = []
        switch item.type {
        case .image, .snip, .product, .auction:
            if original != nil || snapshot.thumbnail != nil { fields.append(.image) }
        case .file:
            fields.append(.filePreview)
        case .note, .text:
            fields.append(.text)
        case .bookmark, .link, .article, .video:
            if item.sourceUrl != nil { fields.append(.link) }
        default:
            break
        }
        fields += [.title, .kind]
        if let original {
            if [.image, .snip].contains(item.type) || OriginalFile.contentType(mime: original.mime).conforms(to: .image) {
                fields.append(.acquisition)
            }
            if original.width != nil, original.height != nil { fields.append(.dimensions) }
            fields += [.format, .size]
        }
        fields += [.sync, .content]
        if item.sourceUrl != nil, !fields.contains(.link) { fields.append(.source) }
        if original?.sourceImageUrl != nil { fields.append(.imageSource) }
        if ![.note, .text].contains(item.type) { fields.append(.note) }
        fields += [.tags, .collections, .favorite, .archived, .saved, .modified]
        if item.deletedAt != nil { fields.append(.trashed) }
        fields.append(.capturedBy)
        return fields
    }
}

/// Text of the inspector's rows.
enum InspectorText {
    /// "Screenshot" for a snip or a screenshot fallback, else "Saved image" (06: a screenshot is
    /// always labeled).
    static func acquisition(_ asset: Asset) -> String {
        asset.role == .screenshot || asset.acquisition == .screenshot
            ? String(localized: "Screenshot", table: "Inspector")
            : String(localized: "Saved image", table: "Inspector")
    }

    /// How the bytes were acquired, for the line under the label.
    static func provenance(_ asset: Asset) -> String? {
        switch asset.acquisition {
        case .pageLocal, .pageLocalReencoded: String(localized: "From the page in Firefox", table: "Inspector")
        case .backgroundFetch: String(localized: "Downloaded by Firefox", table: "Inspector")
        case .serverFetch: String(localized: "Downloaded by the server", table: "Inspector")
        case .screenshot: String(localized: "Screenshot of the page or screen", table: "Inspector")
        case .share: String(localized: "From the share sheet", table: "Inspector")
        case .import: String(localized: "Imported", table: "Inspector")
        case .worker: String(localized: "Made by the server", table: "Inspector")
        default: nil
        }
    }

    static func dimensions(_ asset: Asset) -> String? {
        guard let width = asset.width, let height = asset.height else { return nil }
        return String(localized: "\(width) × \(height) pixels", table: "Inspector")
    }

    /// The file type's name, for example "PNG image" or "PDF document".
    static func format(_ asset: Asset) -> String {
        let type = OriginalFile.contentType(mime: asset.mime)
        return type.localizedDescription ?? (asset.mime.isEmpty ? type.identifier : asset.mime)
    }

    static func size(_ asset: Asset) -> String {
        ByteCountFormatter.string(fromByteCount: asset.bytes, countStyle: .file)
    }

    static func capturedBy(_ value: CapturedBy) -> String {
        switch value {
        case .extension: String(localized: "Firefox", table: "Inspector")
        case .mac: String(localized: "Mac", table: "Inspector")
        case .ios: String(localized: "iPhone", table: "Inspector")
        case .share: String(localized: "iPhone share sheet", table: "Inspector")
        case .import: String(localized: "Import", table: "Inspector")
        case .web: String(localized: "Web library", table: "Inspector")
        default: value.rawValue
        }
    }

    static func date(_ date: Date) -> String {
        date.formatted(date: .abbreviated, time: .shortened)
    }
}
