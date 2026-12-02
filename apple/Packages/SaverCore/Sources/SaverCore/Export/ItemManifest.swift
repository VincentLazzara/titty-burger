import Foundation

/// `item.json` of an exported item, format version 1 (`schema_version`). Keys are snake_case.
/// Absent values are left out. `file` paths are relative to the item folder.
struct ItemManifest: Encodable {
    struct Source: Encodable {
        var url: String?
        var title: String?
        var domain: String?
    }

    struct CollectionRef: Encodable {
        var id: String
        var name: String
        var parentId: String?
        var parentName: String?
    }

    struct NoteVersionEntry: Encodable {
        var id: String
        var device: String?
        var head: Bool
        var bodyMd: String
    }

    struct Note: Encodable {
        var file: String
        var bodyMd: String
        /// More than one version exists; every version is in `versions` and in `note.md`.
        var conflict: Bool
        var versions: [NoteVersionEntry]
    }

    struct AssetEntry: Encodable {
        var id: String
        var role: String
        var acquisition: String
        var mime: String
        var width: Int?
        var height: Int?
        var bytes: Int64
        var sha256: String
        var sourceImageUrl: String?
        var originDevice: String?
        var createdAt: String
        /// Where the bytes are in the export; absent when they are not (see `unavailable`).
        var file: String?
        /// Files made from the asset, for a transcript (text and WebVTT).
        var files: [String]?
        var unavailable: String?
    }

    struct Reading: Encodable {
        var state: String
        var extractedBy: String?
        var byline: String?
        var wordCount: Int?
        var file: String?
    }

    struct TranscriptInfo: Encodable {
        var state: String
        var source: String?
        var language: String?
        var files: [String]?
    }

    var schemaVersion = 1
    var id: String
    var type: String
    var title: String?
    var createdAt: String
    var updatedAt: String
    /// Set when a selected item was in Trash.
    var deletedAt: String?
    var capturedBy: String
    var favorite: Bool
    var archived: Bool
    var dominantColor: String?
    var source: Source
    var tags: [String]
    var collections: [CollectionRef]
    var note: Note?
    var assets: [AssetEntry]
    var reading: Reading?
    var transcript: TranscriptInfo?
    /// `product_details` or `auction_details` columns (sync bookkeeping and raw snapshots left out).
    var details: JSONMap?

    static func encoded(_ manifest: ItemManifest) throws -> Data {
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return try encoder.encode(manifest)
    }
}
