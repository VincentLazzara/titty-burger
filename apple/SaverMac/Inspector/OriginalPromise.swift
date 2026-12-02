import AppKit
import SaverCore

/// Drag-out of one item's original as a file promise (LIB-08). The file is written only when
/// the user drops it, so an original that is not on this Mac downloads then, with progress in
/// the toolbar and the inspector.
final class OriginalPromise: NSFilePromiseProvider, NSFilePromiseProviderDelegate, @unchecked Sendable {
    let original: OriginalFile
    private let transfers: OriginalTransfers
    private let queue: OperationQueue = {
        let queue = OperationQueue()
        queue.qualityOfService = .userInitiated
        return queue
    }()

    init(original: OriginalFile, transfers: OriginalTransfers) {
        self.original = original
        self.transfers = transfers
        super.init()
        fileType = original.contentType.identifier
        delegate = self
    }

    // The item id too, for drops within Saver (WP-9.6, `ItemDrag`).
    override func writableTypes(for pasteboard: NSPasteboard) -> [NSPasteboard.PasteboardType] {
        super.writableTypes(for: pasteboard) + [ItemDrag.pasteboardType]
    }

    override func pasteboardPropertyList(forType type: NSPasteboard.PasteboardType) -> Any? {
        type == ItemDrag.pasteboardType ? ItemDrag.data(original.itemID) : super.pasteboardPropertyList(forType: type)
    }

    func filePromiseProvider(_ filePromiseProvider: NSFilePromiseProvider, fileNameForType fileType: String) -> String {
        original.name
    }

    func operationQueue(for filePromiseProvider: NSFilePromiseProvider) -> OperationQueue {
        queue
    }

    /// Downloads the original if needed, then copies it to `url`. Calls `completionHandler`
    /// when the file is complete, or with the error (the drop then fails).
    func filePromiseProvider(
        _ filePromiseProvider: NSFilePromiseProvider, writePromiseTo url: URL,
        completionHandler: @escaping (Error?) -> Void
    ) {
        nonisolated(unsafe) let completion = completionHandler
        let original = original
        let transfers = transfers
        Task { @MainActor in
            do {
                try await transfers.write(original, to: url)
                completion(nil)
            } catch {
                completion(error)
            }
        }
    }
}
