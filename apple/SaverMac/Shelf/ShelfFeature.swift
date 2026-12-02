import AppKit
import SaverCore
import SwiftUI

/// The shelf's place in the library window (WP-2.12): "Add to Shelf" in the grid's context menu,
/// a toolbar button that shows or hides the strip, and the strip under the grid. The shelf takes
/// no grid hooks for Paste, drop or drag out: those are the library's (WP-2.2, WP-2.8), and the
/// strip handles its own.
@MainActor
final class ShelfFeature: LibraryFeature {
    private let models = NSMapTable<LibraryModel, ShelfModel>(
        keyOptions: [.weakMemory, .objectPointerPersonality], valueOptions: .strongMemory)

    /// The shelf of the library's account, shared by every window of that account.
    func model(for library: LibraryModel) -> ShelfModel {
        if let model = models.object(forKey: library) { return model }
        let model = ShelfModel(library: library)
        models.setObject(model, forKey: library)
        Task { await model.load() }
        return model
    }

    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        let shelf = model(for: context.library)
        return [
            LibraryCommand(
                id: "shelf.add", title: String(localized: "Add to Shelf", table: "Shelf"),
                systemImage: "tray.and.arrow.down",
                isEnabled: { items in items.contains { !shelf.contains($0.id) } },
                perform: { items in shelf.add(items.map(\.id)) })
        ]
    }

    func toolbarItems(_ context: LibraryContext) -> [LibraryToolbarItem] {
        [LibraryToolbarItem(id: "shelf.toggle", content: AnyView(ShelfToolbarButton(model: model(for: context.library))))]
    }

    func accessory(_ context: LibraryContext) -> AnyView? {
        let shelf = model(for: context.library)
        return shelf.isShown ? AnyView(ShelfStripView(model: shelf, context: context)) : nil
    }
}

private struct ShelfToolbarButton: View {
    let model: ShelfModel

    var body: some View {
        Button {
            model.isShown.toggle()
        } label: {
            Label(String(localized: "Shelf", table: "Shelf"), systemImage: model.order.isEmpty ? "tray" : "tray.full")
        }
        .help(String(localized: "Show or hide the shelf", table: "Shelf"))
        .accessibilityIdentifier("toolbar.shelf")
    }
}
