import SaverCore
import SwiftUI

/// WP-2.6 in the library window: "Edit Tags…" for the selection (context menu), Rename, Merge
/// and Delete on a sidebar tag, and the rule editor under the sidebar. Only `TagField` marks rule
/// tags; the inspector (WP-2.2) and the T sheet (WP-2.3) do not use it yet (open item in 21).
struct TagsFeature: LibraryFeature {
    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        let engine = context.engine
        return [
            LibraryCommand(
                id: "tags.edit", title: String(localized: "Edit Tags…", table: "Tags"), systemImage: "tag",
                perform: { items in TagSheets.editTags(items.map(\.id), engine: engine) })
        ]
    }

    func sidebarCommands(_ destination: LibraryScope, context: LibraryContext) -> [LibraryCommand] {
        guard case let .tag(norm) = destination else { return [] }
        return [
            LibraryCommand(
                id: "tags.rename", title: String(localized: "Rename Tag…", table: "Tags"), systemImage: "pencil",
                needsSelection: false, perform: { _ in TagSheets.rename(norm, context: context) }),
            LibraryCommand(
                id: "tags.merge", title: String(localized: "Merge Into…", table: "Tags"),
                systemImage: "arrow.triangle.merge", needsSelection: false,
                perform: { _ in TagSheets.merge(norm, context: context) }),
            LibraryCommand(
                id: "tags.delete", title: String(localized: "Delete Tag…", table: "Tags"), systemImage: "trash",
                destructive: true, needsSelection: false, perform: { _ in TagSheets.delete(norm, context: context) }),
            LibraryCommand(
                id: "tags.rules", title: String(localized: "Tag Rules…", table: "Tags"), systemImage: "gearshape",
                needsSelection: false, perform: { _ in TagSheets.rules(engine: context.engine) }),
        ]
    }

    func sidebarFooter(_ context: LibraryContext) -> AnyView? {
        let engine = context.engine
        return AnyView(
            Button {
                TagSheets.rules(engine: engine)
            } label: {
                Label(String(localized: "Tag Rules…", table: "Tags"), systemImage: "gearshape")
            }
            .buttonStyle(.borderless)
            .help(String(localized: "Add a tag to new saves by website, type or collection", table: "Tags"))
            .accessibilityIdentifier("tags.rules"))
    }
}
