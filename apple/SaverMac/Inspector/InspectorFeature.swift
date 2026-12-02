import AppKit
import SaverCore
import SwiftUI

/// WP-2.2 in the library window (LIB-08, LIB-09): the inspector for one or many items, drag-out
/// of originals as file promises, Edit > Copy and "Copy Original" for originals, and Quick Look
/// of originals that downloads first when they are not on this Mac.
@MainActor
struct InspectorFeature: LibraryFeature {
    func inspector(_ context: LibraryContext) -> AnyView? {
        let items = context.selectedItems
        switch items.count {
        case 0: return nil
        case 1: return AnyView(ItemInspectorView(snapshot: items[0], context: context).id(items[0].id))
        default: return AnyView(BatchInspectorView(items: items, context: context))
        }
    }

    func dragWriter(_ item: ItemSnapshot, context: LibraryContext) -> (any NSPasteboardWriting)? {
        guard let original = OriginalFile(item), original.isAvailable else { return nil }
        return OriginalPromise(original: original, transfers: .shared(for: context.library))
    }

    func previewURL(_ item: ItemSnapshot, context: LibraryContext) -> URL? {
        OriginalTransfers.shared(for: context.library).previewURL(item)
    }

    func canCopy(_ items: [ItemSnapshot], context: LibraryContext) -> Bool {
        items.contains { OriginalFile($0)?.isAvailable == true }
    }

    func copy(_ items: [ItemSnapshot], to pasteboard: NSPasteboard, context: LibraryContext) -> Bool {
        let transfers = OriginalTransfers.shared(for: context.library)
        Task { await transfers.copy(items, to: pasteboard) }
        return true
    }

    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        let transfers = OriginalTransfers.shared(for: context.library)
        let many = context.selectedItems.compactMap(OriginalFile.init).count > 1
        return [
            LibraryCommand(
                id: "inspector.copyOriginal",
                title: many
                    ? String(localized: "Copy Originals", table: "Inspector")
                    : String(localized: "Copy Original", table: "Inspector"),
                systemImage: "doc.on.doc",
                isEnabled: { items in items.contains { OriginalFile($0)?.isAvailable == true } },
                perform: { items in Task { await transfers.copy(items) } })
        ]
    }
}
