import Foundation
import SaverCore

/// One thing from the clipboard. Files and images are copies in the draft's folder.
struct QuickClip: Codable, Equatable, Sendable, Identifiable {
    enum Kind: String, Codable, Sendable { case file, image, link, text }

    /// The item that Save creates for this clip. The first clip uses the draft id.
    var itemID: EntityID
    var kind: Kind
    /// File or image: the copy, relative to the draft folder.
    var path: String?
    /// File: the original name.
    var name: String?
    var url: String?
    var title: String?
    var text: String?

    var id: EntityID { itemID }
}

/// A quick capture waiting for Save or Cancel (`02` drafts, kind `quick_capture`).
struct QuickCaptureDraft: Equatable, Sendable, Identifiable {
    /// Quick capture reads the clipboard once, when the panel opens; Quick note does not.
    enum Mode: String, Codable, Sendable { case capture, note }

    enum Clipboard: String, Codable, Sendable {
        case read, empty, denied
        /// Note mode.
        case notRead
    }

    var id: EntityID
    var mode: Mode
    var clipboard: Clipboard
    var clips: [QuickClip] = []
    /// Names on the clipboard that are not included: folders, and files Saver could not read.
    var skipped: [String] = []
    var saveClipboard = true
    var note = ""
    var collectionID: EntityID?
    /// As typed: names separated by commas.
    var tags = ""

    var savesClipboard: Bool { saveClipboard && !clips.isEmpty }

    var hasNote: Bool { !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    var canSave: Bool { savesClipboard || hasNote }

    /// The items Save creates: one per clip, or one note.
    var itemIDs: [EntityID] { savesClipboard ? clips.map(\.itemID) : [id] }

    /// The tags typed in the panel, once each by normalized name, in typed order.
    var tagNames: [String] {
        var seen = Set<String>()
        var names: [String] = []
        for part in tags.split(separator: ",") {
            let tag = part.trimmingCharacters(in: .whitespacesAndNewlines)
            let norm = TagNormalization.normalize(tag)
            guard !norm.isEmpty, seen.insert(norm).inserted else { continue }
            names.append(tag)
        }
        return names
    }
}

/// What the clipboard gave when the panel opened.
enum QuickClipboardContent: Equatable {
    case inputs([ImportInput], skipped: [String])
    case empty
    case denied
    /// Note mode.
    case notRead
}
