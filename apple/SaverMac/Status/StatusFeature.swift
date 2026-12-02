import SwiftUI

/// WP-2.9: the Needs attention button in the toolbar. Banners are `StatusBanners`, which the
/// window shows above the grid.
@MainActor
struct StatusFeature: LibraryFeature {
    func toolbarItems(_ context: LibraryContext) -> [LibraryToolbarItem] {
        [LibraryToolbarItem(id: "status.attention", content: AnyView(AttentionToolbarButton(context: context)))]
    }
}
