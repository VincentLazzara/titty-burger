import AppKit
import Foundation
import UniformTypeIdentifiers

/// Listing URLs from the URL field, a paste or a drop (WP-3.10). Each one keeps the Import input
/// it would otherwise be, so a URL that is not a listing goes to Import unchanged.
@MainActor
enum TrackListingInput {
    struct Candidate: Equatable {
        let url: URL
        let fallback: ImportInput
    }

    /// Every http or https address in `text`, in order, once each. Other words are ignored.
    nonisolated static func urls(in text: String) -> [URL] {
        var seen = Set<String>()
        return text.components(separatedBy: CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: ",;")))
            .compactMap { word -> URL? in
                let trimmed = word.trimmingCharacters(in: CharacterSet(charactersIn: "<>\"'()[]"))
                guard let url = URL(string: trimmed), isWeb(url), seen.insert(url.absoluteString).inserted else {
                    return nil
                }
                return url
            }
    }

    /// The address in a `.webloc` (or `.inetloc`) file: a property list with a `URL` key.
    nonisolated static func webloc(_ file: URL) -> URL? {
        guard ["webloc", "inetloc"].contains(file.pathExtension.lowercased()),
            let data = try? Data(contentsOf: file),
            let plist = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
            let text = plist["URL"] as? String, let url = URL(string: text), isWeb(url)
        else { return nil }
        return url
    }

    /// The web addresses of a paste or a drop, when they are what Import would read first: a
    /// pasteboard with other files, image data or promised files is left to Import.
    static func read(_ pasteboard: NSPasteboard) -> [Candidate] {
        let types = Set(pasteboard.types ?? [])
        let files =
            (pasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL]) ?? []
        if !files.isEmpty {
            let links = files.map { file in webloc(file).map { Candidate(url: $0, fallback: .file(file)) } }
            return links.contains(nil) ? [] : links.compactMap { $0 }
        }
        if !types.isDisjoint(with: imageTypes) || hasPromisedFiles(pasteboard) { return [] }
        var links: [Candidate] = []
        for item in pasteboard.pasteboardItems ?? [] {
            guard let text = item.string(forType: .URL), let url = URL(string: text), isWeb(url),
                !links.contains(where: { $0.url == url })
            else { continue }
            let title = item.string(forType: urlName)?.trimmingCharacters(in: .whitespacesAndNewlines)
            links.append(Candidate(url: url, fallback: .webLink(url, title: title?.isEmpty == false ? title : nil)))
        }
        if !links.isEmpty { return links }
        guard let text = pasteboard.string(forType: .string) else { return [] }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        // Only a text that is one address, as Import reads it; other text stays text.
        guard trimmed.rangeOfCharacter(from: .whitespacesAndNewlines) == nil, let url = urls(in: trimmed).first else {
            return []
        }
        return [Candidate(url: url, fallback: .webLink(url, title: nil))]
    }

    /// Type names only, so menu validation does not read what the user copied.
    static func mayHoldLinks(_ pasteboard: NSPasteboard) -> Bool {
        !Set(pasteboard.types ?? []).isDisjoint(with: [.URL, .string, .fileURL])
    }

    private static let urlName = NSPasteboard.PasteboardType("public.url-name")
    private static let imageTypes: Set<NSPasteboard.PasteboardType> = [
        .png, .tiff, .init("public.jpeg"), .init("public.heic"), .init("com.compuserve.gif"),
    ]

    /// Promised files other than internet locations (Safari's address bar promises a `.webloc`).
    private static func hasPromisedFiles(_ pasteboard: NSPasteboard) -> Bool {
        let promised = NSFilePromiseReceiver.readableDraggedTypes.map { NSPasteboard.PasteboardType($0) }
        guard !Set(pasteboard.types ?? []).isDisjoint(with: promised) else { return false }
        let receivers = (pasteboard.readObjects(forClasses: [NSFilePromiseReceiver.self]) as? [NSFilePromiseReceiver]) ?? []
        return receivers.contains { receiver in
            !receiver.fileTypes.contains { UTType($0)?.conforms(to: .internetLocation) == true || UTType($0)?.conforms(to: .url) == true }
        }
    }

    nonisolated private static func isWeb(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
        return url.host() != nil
    }
}
