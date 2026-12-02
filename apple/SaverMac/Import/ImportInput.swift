import Foundation
import SaverCore

/// One thing the user put into the library with Paste, a drag or the open panel.
enum ImportInput: Equatable, Sendable {
    /// A file on disk. Its bytes are the original.
    case file(URL)
    /// A web address, with the page title when the source app gave one.
    case webLink(URL, title: String?)
    case text(String)
    /// Bitmap data that has no file behind it, for example a copied image.
    case bitmap(Data)

    /// What a person calls it in a message.
    var name: String {
        switch self {
        case let .file(url): url.lastPathComponent
        case let .webLink(url, _): url.absoluteString
        case .text: String(localized: "Pasted text", table: "Import")
        case .bitmap: String(localized: "Pasted image", table: "Import")
        }
    }
}

/// An item that Import saved.
struct ImportedItem: Equatable, Sendable {
    let id: EntityID
    let type: ItemType
    let name: String
}

/// Why one input did not become an item. Nothing of it is saved.
struct ImportFailure: Equatable, Sendable {
    enum Reason: Equatable, Sendable {
        /// A folder or a package. Import takes files.
        case folder
        /// The file cannot be read, or it is gone.
        case unreadable
        /// The bytes are not an image that Saver can decode.
        case notAnImage
        /// The save itself failed. The input can be tried again.
        case notSaved
    }

    let name: String
    let reason: Reason
}

/// The result of one import run.
struct ImportOutcome: Equatable, Sendable {
    var saved: [ImportedItem] = []
    var failed: [ImportFailure] = []
    /// Items that are saved but are not in the collection that was meant.
    var notPlaced = 0
}
