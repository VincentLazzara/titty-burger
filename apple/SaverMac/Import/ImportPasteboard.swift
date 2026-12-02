import AppKit
import Foundation
import UniformTypeIdentifiers

/// A file that another app promised and writes after the drop (Photos, a web page image).
@MainActor
final class PromisedFile {
    private var result: Result<URL, Error>?
    private var waiter: CheckedContinuation<Result<URL, Error>, Never>?

    init(_ receiver: NSFilePromiseReceiver, into directory: URL) {
        receiver.receivePromisedFiles(atDestination: directory, options: [:], operationQueue: .main) {
            [weak self] url, error in
            Task { @MainActor in self?.finish(error.map { .failure($0) } ?? .success(url)) }
        }
    }

    private func finish(_ value: Result<URL, Error>) {
        guard result == nil else { return }
        result = value
        waiter?.resume(returning: value)
        waiter = nil
    }

    func file() async -> Result<URL, Error> {
        if let result { return result }
        return await withCheckedContinuation { waiter = $0 }
    }
}

/// What one pasteboard gave: the inputs that were there at once, and the files still to come.
@MainActor
struct ImportRead {
    var inputs: [ImportInput] = []
    var promised: [PromisedFile] = []
    /// Where the promised files go. The caller removes it after the import.
    var promiseDirectory: URL?

    var isEmpty: Bool { inputs.isEmpty && promised.isEmpty }
}

/// Reads the pasteboard for Import, only when the user pastes or drops (CAP-11). Nothing here
/// watches the clipboard.
///
/// Order, the first kind that is present wins (`06`: originals keep their bytes):
/// 1. file URLs, 2. promised files (a drop only), 3. bitmap data, 4. web URLs, 5. text.
///
/// AppKit allows `receivePromisedFiles` only while a drop runs (`performDragOperation:`); outside
/// it raises an exception that nothing can catch. So a Paste never reads promises, and the SwiftUI
/// drop target, which AppKit does not guarantee to run inside the drop, does not either.
@MainActor
enum ImportPasteboard {
    private static let filenames = NSPasteboard.PasteboardType("NSFilenamesPboardType")
    private static let urlName = NSPasteboard.PasteboardType("public.url-name")
    private static let imageTypes: [NSPasteboard.PasteboardType] = [
        .png, .tiff, .init("public.jpeg"), .init("public.heic"), .init("com.compuserve.gif"),
    ]
    private static let promiseTypes = NSFilePromiseReceiver.readableDraggedTypes.map { NSPasteboard.PasteboardType($0) }

    /// The types that Paste reads.
    static let pasteableTypes: [NSPasteboard.PasteboardType] = [.fileURL, filenames, .URL, .string] + imageTypes
    /// The types a grid registers for drops: Paste's types and promised files.
    static let droppableTypes: [NSPasteboard.PasteboardType] = pasteableTypes + promiseTypes

    /// True when the pasteboard lists a type that Import reads. It looks at type names only and
    /// never at the content, so menu validation does not read what the user copied.
    static func canImport(_ pasteboard: NSPasteboard, drop: Bool = false) -> Bool {
        let types = Set(pasteboard.types ?? [])
        return !types.isDisjoint(with: drop ? droppableTypes : pasteableTypes)
    }

    /// `drop` is true only inside the grid's drop handler (see above).
    static func read(_ pasteboard: NSPasteboard, drop: Bool = false) -> ImportRead {
        var read = ImportRead()
        let types = Set(pasteboard.types ?? [])

        let files = (pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
        if !files.isEmpty {
            read.inputs = files.map { .file(($0 as NSURL).filePathURL ?? $0) }
            return read
        }

        let receivers =
            drop ? (pasteboard.readObjects(forClasses: [NSFilePromiseReceiver.self]) as? [NSFilePromiseReceiver]) ?? [] : []
        let wanted = receivers.filter { !$0.fileTypes.contains { isShortcut($0) } }
        if !wanted.isEmpty {
            let directory = FileManager.default.temporaryDirectory
                .appendingPathComponent("SaverImport-\(UUID().uuidString)", isDirectory: true)
            if (try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)) != nil {
                read.promiseDirectory = directory
                read.promised = wanted.map { PromisedFile($0, into: directory) }
                return read
            }
        }

        if let type = imageTypes.first(where: types.contains), let data = pasteboard.data(forType: type), !data.isEmpty {
            read.inputs = [.bitmap(data)]
            return read
        }

        let links = webLinks(pasteboard)
        if !links.isEmpty {
            read.inputs = links.map { .webLink($0.url, title: $0.title) }
            return read
        }

        if let text = pasteboard.string(forType: .string), !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            read.inputs = [link(in: text).map { .webLink($0, title: nil) } ?? .text(text)]
        }
        return read
    }

    /// The address of a text that holds nothing else, so a pasted address becomes a link.
    static func link(in text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.rangeOfCharacter(from: .whitespacesAndNewlines) == nil,
            let url = URL(string: trimmed), isWeb(url)
        else { return nil }
        return url
    }

    private static func webLinks(_ pasteboard: NSPasteboard) -> [(url: URL, title: String?)] {
        var links: [(url: URL, title: String?)] = []
        var seen = Set<URL>()
        for item in pasteboard.pasteboardItems ?? [] {
            guard let text = item.string(forType: .URL), let url = URL(string: text), isWeb(url), seen.insert(url).inserted
            else { continue }
            let title = item.string(forType: urlName)?.trimmingCharacters(in: .whitespacesAndNewlines)
            links.append((url, title?.isEmpty == false ? title : nil))
        }
        return links
    }

    private static func isWeb(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
        return url.host() != nil
    }

    private static func isShortcut(_ identifier: String) -> Bool {
        guard let type = UTType(identifier) else { return false }
        return type.conforms(to: .internetLocation) || type.conforms(to: .url)
    }
}
