import SaverCore
import SwiftUI

/// WP-2.9: "Keep offline" for items (context menu) and collections (sidebar menu). The Storage
/// screen has "Keep entire library offline".
@MainActor
struct OfflineFeature: LibraryFeature {
    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        let selected = context.selectedItems.map(\.id)
        let pins = (try? OfflinePins.read(in: context.engine.store)) ?? OfflinePins()
        let allKept = !selected.isEmpty && selected.allSatisfy { pins.items.contains($0) }
        let engine = context.engine
        return [
            LibraryCommand(
                id: allKept ? "offline.remove" : "offline.keep",
                title: allKept
                    ? String(localized: .storage("Don't Keep Offline")) : String(localized: .storage("Keep Offline")),
                systemImage: allKept ? "icloud.slash" : "arrow.down.circle"
            ) { items in
                Task { await Self.setItems(items.map(\.id), kept: !allKept, engine: engine) }
            }
        ]
    }

    func sidebarCommands(_ destination: LibraryScope, context: LibraryContext) -> [LibraryCommand] {
        guard case let .collection(id) = destination else { return [] }
        let kept = ((try? OfflinePins.read(in: context.engine.store)) ?? OfflinePins()).collections.contains(id)
        let engine = context.engine
        return [
            LibraryCommand(
                id: kept ? "offline.collection.remove" : "offline.collection.keep",
                title: kept
                    ? String(localized: .storage("Don't Keep Collection Offline"))
                    : String(localized: .storage("Keep Collection Offline")),
                systemImage: kept ? "icloud.slash" : "arrow.down.circle", needsSelection: false
            ) { _ in
                Task { await Self.setCollection(id, kept: !kept, engine: engine) }
            }
        ]
    }

    private static func setItems(_ ids: [EntityID], kept: Bool, engine: SyncEngine) async {
        do {
            for id in ids { kept ? try await engine.pin(.item, id: id) : try await engine.unpin(.item, id: id) }
        } catch {
            SaverLog.failure(.blobs, "pin_failed", error)
        }
    }

    private static func setCollection(_ id: EntityID, kept: Bool, engine: SyncEngine) async {
        do {
            if kept { try await engine.pin(.collection, id: id) } else { try await engine.unpin(.collection, id: id) }
        } catch {
            SaverLog.failure(.blobs, "pin_failed", error)
        }
    }
}
