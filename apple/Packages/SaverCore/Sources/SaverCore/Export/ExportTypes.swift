import Foundation

/// What an export takes out of the library (SYS-05, WP-2.10).
public enum ExportTarget: Sendable, Equatable {
    /// These items in this order. Items in Trash are exported when selected; purged items are not.
    case items([EntityID])
    /// The live items of the collection and of its subcollections.
    case collection(EntityID)
    /// Every live item, archived items included, Trash left out.
    case library
}

public struct ExportOptions: Sendable, Equatable {
    /// Adds the polished card images in a `polished/` folder of each item. Thumbnails are never exported.
    public var includePolished: Bool

    public init(includePolished: Bool = false) {
        self.includePolished = includePolished
    }
}

/// Where a running export is. The UI shows `fractionCompleted` and the current download.
public struct ExportProgress: Sendable, Equatable {
    public var itemsTotal: Int
    public var itemsDone: Int
    public var currentItem: EntityID?
    /// A missing file downloading now, before it is written to the export.
    public var downloadingAsset: EntityID?
    public var bytesReceived: Int64
    public var bytesExpected: Int64

    public init(
        itemsTotal: Int, itemsDone: Int, currentItem: EntityID? = nil, downloadingAsset: EntityID? = nil,
        bytesReceived: Int64 = 0, bytesExpected: Int64 = -1
    ) {
        self.itemsTotal = itemsTotal
        self.itemsDone = itemsDone
        self.currentItem = currentItem
        self.downloadingAsset = downloadingAsset
        self.bytesReceived = bytesReceived
        self.bytesExpected = bytesExpected
    }

    public var fractionCompleted: Double {
        guard itemsTotal > 0 else { return 1 }
        var part = 0.0
        if downloadingAsset != nil, bytesExpected > 0 {
            part = min(1, Double(bytesReceived) / Double(bytesExpected))
        }
        return min(1, (Double(itemsDone) + part) / Double(itemsTotal))
    }
}

/// Why a file of an item is not in the export. Upload reasons name the device in `deviceName`.
public enum ExportUnavailableReason: String, Sendable, Codable, Equatable {
    case notUploadedYet = "not_uploaded_yet"
    case uploadFailed = "upload_failed"
    case notOnServer = "not_on_server"
    case offline
    case signedOut = "signed_out"
    case syncStopped = "sync_stopped"
    /// A network error, a missing object or bytes that do not match their sha256.
    case downloadFailed = "download_failed"
    /// The file is here but its content cannot be read (a transcript that is not valid JSON).
    case unreadable
}

/// The result of a finished export: what each item folder holds and what is missing.
public struct ExportReport: Sendable, Equatable {
    public struct ItemEntry: Sendable, Equatable {
        public var itemID: EntityID
        public var folder: String
        /// Paths relative to the item folder, `item.json` and `note.md` included.
        public var files: [String]
    }

    public struct Unavailable: Sendable, Equatable {
        public var itemID: EntityID
        public var folder: String
        public var assetID: EntityID
        public var role: AssetRole
        public var reason: ExportUnavailableReason
        /// The device that holds the bytes, when the reason is about an upload.
        public var deviceName: String?
    }

    public var folder: URL
    public var exportedAt: Date
    public var items: [ItemEntry]
    public var unavailable: [Unavailable]

    public var isComplete: Bool { unavailable.isEmpty }
}

public enum ExportError: Error, Equatable, Sendable {
    /// The target has no item to export (an empty selection or collection, or only purged items).
    case nothingToExport
    case unknownCollection
}
