import AppKit
import SaverCore
import UniformTypeIdentifiers

/// A library item dragged within Saver (WP-9.6): its id as UTF-8 under `com.saver.library-item`
/// (declared in `project.yml`). The grid's cards and the pinned strip's tiles carry it; the strip
/// pins or moves what it receives, and the import targets refuse it, so a card dropped back on
/// the window is never imported again.
enum ItemDrag {
    static let type = UTType(exportedAs: "com.saver.library-item")
    static let pasteboardType = NSPasteboard.PasteboardType(type.identifier)

    static func data(_ id: EntityID) -> Data { Data(id.string.utf8) }

    static func id(_ data: Data?) -> EntityID? {
        data.flatMap { String(data: $0, encoding: .utf8) }.flatMap(EntityID.init)
    }

    /// The writer of an item that has no other one, such as a bookmark or a note.
    static func pasteboardItem(_ id: EntityID) -> NSPasteboardItem {
        let item = NSPasteboardItem()
        item.setData(data(id), forType: pasteboardType)
        return item
    }

    static func provider(_ id: EntityID) -> NSItemProvider {
        let provider = NSItemProvider()
        let data = data(id)
        provider.registerDataRepresentation(forTypeIdentifier: type.identifier, visibility: .ownProcess) { done in
            done(data, nil)
            return nil
        }
        return provider
    }

    /// The ids the providers of a drop carry, in their order.
    @MainActor static func ids(_ providers: [NSItemProvider]) async -> [EntityID] {
        var ids: [EntityID] = []
        for provider in providers where provider.hasItemConformingToTypeIdentifier(type.identifier) {
            let data: Data? = await withCheckedContinuation { continuation in
                _ = provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, _ in
                    continuation.resume(returning: data)
                }
            }
            if let id = id(data), !ids.contains(id) { ids.append(id) }
        }
        return ids
    }
}
