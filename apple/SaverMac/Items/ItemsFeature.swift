import SaverCore
import SwiftUI

/// WP-3.6 in the library window: Return and double-click open the full record of a product or
/// auction item; Space on one selected catalog card shows its details (the keyboard path of the
/// hover reveal). Quick Look stays in the context menu and on Space for other items.
struct ItemsFeature: LibraryFeature {
    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        [
            LibraryCommand(
                id: "items.details", title: ItemsText.showDetails, systemImage: "info.circle",
                shortcut: LibraryShortcut(" "),
                isEnabled: { items in items.count == 1 && items[0].catalog != nil },
                perform: { items in
                    guard let id = items.first?.id else { return }
                    ItemCardReveal.shared.toggle(id)
                })
        ]
    }

    /// `ItemRecordView` ends with `NoteSection`.
    var openedViewEditsNote: Bool { true }

    func openedView(_ item: ItemSnapshot, context: LibraryContext) -> AnyView? {
        guard item.catalog != nil else { return nil }
        let browser = context.browser
        return AnyView(
            ItemRecordView(
                itemID: item.id, engine: context.engine, close: { browser.closeOpened() }, open: { browser.open($0) }
            )
            .id(item.id))
    }
}
