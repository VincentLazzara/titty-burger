import Foundation
import SaverCore
import UniformTypeIdentifiers

/// Why an item's file did not leave the shelf.
enum ShelfSkipReason: Equatable, Sendable {
    /// Another device has not uploaded the file yet.
    case arriving
    /// The file is on the server and this Mac cannot reach it.
    case needsConnection
    /// The download failed or the file is gone.
    case failed
    /// The item has no file (a note or a link).
    case noFile

    var text: String {
        switch self {
        case .arriving: String(localized: "is still arriving from another device", table: "Shelf")
        case .needsConnection: String(localized: "needs a connection to download", table: "Shelf")
        case .failed: String(localized: "could not be downloaded", table: "Shelf")
        case .noFile: String(localized: "has no file", table: "Shelf")
        }
    }
}

/// File names for what leaves the shelf: the item's title, a number when the order matters, and
/// the extension of the file's type. Blobs have no extension, so every copy gets a name.
enum ShelfFileName {
    static let maxStemLength = 100

    /// `01 Title.png` when `number` is set, else `Title.png`. The number is padded to the digits
    /// of `total`, with at least two digits, so names sort in shelf order.
    static func name(title: String, mime: String, number: Int? = nil, of total: Int = 0) -> String {
        let (stem, ext) = parts(title: title, mime: mime)
        var name = stem
        if let number {
            let width = max(2, String(max(total, number)).count)
            name = String(format: "%0\(width)d", number) + " " + stem
        }
        return ext.map { "\(name).\($0)" } ?? name
    }

    /// The title without an extension that repeats the file's type, and the extension to use.
    static func parts(title: String, mime: String) -> (stem: String, ext: String?) {
        var stem = sanitized(title)
        let own = (stem as NSString).pathExtension.lowercased()
        let type = UTType(mimeType: mime)
        let known = Set((type?.tags[.filenameExtension] ?? []).map { $0.lowercased() })
        var ext: String?
        if !own.isEmpty, known.contains(own) {
            ext = own
            stem = (stem as NSString).deletingPathExtension
        } else if let preferred = type?.preferredFilenameExtension {
            ext = preferred
        } else if !own.isEmpty, own.count <= 8 {
            // A type we do not know keeps the extension the title has.
            ext = own
            stem = (stem as NSString).deletingPathExtension
        }
        stem = sanitized(stem)
        if stem.isEmpty { stem = String(localized: "Untitled", table: "Shelf") }
        return (String(stem.prefix(maxStemLength)), ext)
    }

    /// Removes what a file name cannot hold: `/` and `:` (Finder shows `:` as `/`), control
    /// characters, a leading dot and surrounding space.
    static func sanitized(_ text: String) -> String {
        let cleaned = text.unicodeScalars.map { scalar -> Character in
            scalar == "/" || scalar == ":" || CharacterSet.controlCharacters.contains(scalar) ? "-" : Character(scalar)
        }
        var result = String(cleaned).trimmingCharacters(in: .whitespacesAndNewlines)
        while result.hasPrefix(".") { result.removeFirst() }
        return result.trimmingCharacters(in: .whitespaces)
    }
}

/// Copies of originals under their own names, in the temporary folder: what Copy all and Drag
/// all put on the pasteboard. The copy is a clone on APFS, so it costs no space and an app that
/// edits it never changes the library's blob.
enum ShelfFiles {
    static let keepFor: TimeInterval = 24 * 60 * 60

    static func root(for user: EntityID) -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("SaverShelf", isDirectory: true)
            .appendingPathComponent(user.string, isDirectory: true)
    }

    /// A new folder for one Copy all or drag. Folders older than `keepFor` are removed first.
    static func newBatch(for user: EntityID, now: Date = Date()) throws -> URL {
        let root = root(for: user)
        sweep(root, olderThan: keepFor, now: now)
        let batch = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: batch, withIntermediateDirectories: true)
        return batch
    }

    static func sweep(_ root: URL, olderThan age: TimeInterval, now: Date = Date()) {
        let keys: [URLResourceKey] = [.contentModificationDateKey]
        let folders = (try? FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: keys)) ?? []
        for folder in folders {
            let modified = (try? folder.resourceValues(forKeys: Set(keys)).contentModificationDate) ?? .distantPast
            if now.timeIntervalSince(modified) > age { try? FileManager.default.removeItem(at: folder) }
        }
    }

    /// Copies `source` to `<batch>/<NN>/<name>`: one folder per item, so equal names never collide.
    static func place(_ source: URL, named name: String, number: Int, in batch: URL) throws -> URL {
        let folder = batch.appendingPathComponent(String(format: "%03d", number), isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let target = folder.appendingPathComponent(name, isDirectory: false)
        try FileManager.default.copyItem(at: source, to: target)
        return target
    }

    /// `name` in `folder`, or `name 2`, `name 3`, ... when a file of that name exists. Nothing is
    /// ever overwritten.
    static func uniqueURL(_ name: String, in folder: URL) -> URL {
        let candidate = folder.appendingPathComponent(name, isDirectory: false)
        guard FileManager.default.fileExists(atPath: candidate.path) else { return candidate }
        let stem = (name as NSString).deletingPathExtension
        let ext = (name as NSString).pathExtension
        for index in 2... {
            let next = ext.isEmpty ? "\(stem) \(index)" : "\(stem) \(index).\(ext)"
            let url = folder.appendingPathComponent(next, isDirectory: false)
            if !FileManager.default.fileExists(atPath: url.path) { return url }
        }
        return candidate
    }

    /// Copies each source to its target off the main thread. A clone on APFS, a copy elsewhere.
    static func copy(_ jobs: [(source: URL, target: URL)]) async -> [Result<URL, Error>] {
        await Task.detached(priority: .userInitiated) {
            jobs.map { job in
                Result {
                    try FileManager.default.copyItem(at: job.source, to: job.target)
                    return job.target
                }
            }
        }.value
    }

    /// The local file of the asset. Downloads it when it is on the server and not here. Nil with
    /// the reason when it cannot be had.
    static func localFile(for asset: Asset, engine: SyncEngine) async -> (url: URL?, reason: ShelfSkipReason?) {
        if let url = try? await engine.localFile(assetID: asset.id) { return (url, nil) }
        guard asset.state == .uploaded else {
            let arriving = asset.state == .pendingUpload && asset.originDeviceId != engine.deviceID
            return (nil, arriving ? .arriving : .failed)
        }
        let outcome = try? await engine.download(assetID: asset.id)
        if let url = try? await engine.localFile(assetID: asset.id) { return (url, nil) }
        switch outcome {
        case .offline?, .networkError?, .sessionUnavailable?: return (nil, .needsConnection)
        default: return (nil, .failed)
        }
    }
}
