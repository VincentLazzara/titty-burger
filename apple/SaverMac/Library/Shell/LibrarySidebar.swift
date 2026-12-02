import SaverCore
import SwiftUI

/// The compact sidebar (LIB-01, LIB-05, DEC-03): Inbox, All, Favorites; the type views; the
/// shopping views (auction tracker, WP-6.5); the saved searches of this Mac (WP-9.3); collections
/// (one level of nesting); tags; Trash. Each row shows its item count.
struct LibrarySidebar: View {
    let context: LibraryContext
    @State private var renaming: SavedSearch?
    @State private var newName = ""
    private var browser: LibraryBrowser { context.browser }
    private var contents: LibraryContents { context.library.contents }

    var body: some View {
        List(selection: selection) {
            Section {
                ForEach(LibraryScope.library, id: \.self) { row($0) }
            }
            let saved = SavedSearches.shared(for: context)
            if !saved.searches.isEmpty {
                Section(SearchStrings.savedSearches) {
                    ForEach(saved.searches) { search in
                        savedRow(search, in: saved)
                    }
                }
            }
            Section(String(localized: "Types", table: "Library")) {
                ForEach(LibraryScope.types, id: \.self) { row($0) }
            }
            Section(String(localized: "Shopping", table: "Library")) {
                ForEach(LibraryScope.shopping, id: \.self) { row($0) }
            }
            Section(String(localized: "Collections", table: "Library")) {
                ForEach(contents.collections) { collection in
                    row(.collection(collection.id), title: collection.name)
                        .padding(.leading, collection.parentID == nil ? 0 : 14)
                }
            }
            Section(String(localized: "Tags", table: "Library")) {
                ForEach(contents.tags) { tag in
                    row(.tag(tag.norm), title: tag.display)
                }
            }
            Section {
                row(.trash)
            }
        }
        .listStyle(.sidebar)
        .accessibilityIdentifier("library.sidebar")
        .alert(
            SearchStrings.renameTitle,
            isPresented: Binding(get: { renaming != nil }, set: { if !$0 { renaming = nil } })
        ) {
            TextField(SearchStrings.searchName, text: $newName)
            Button(SearchStrings.save) {
                if let renaming { SavedSearches.shared(for: context).rename(renaming.id, to: newName) }
                renaming = nil
            }
            Button(SearchStrings.cancel, role: .cancel) { renaming = nil }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            let footers = LibraryFeatures.all.compactMap { $0.sidebarFooter(context) }
            if !footers.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(footers.enumerated()), id: \.offset) { $0.element }
                }
                .padding(8)
            }
        }
    }

    private var selection: Binding<LibraryScope?> {
        Binding(get: { browser.destination }, set: { if let value = $0 { browser.destination = value } })
    }

    private func row(_ scope: LibraryScope, title: String? = nil) -> some View {
        let count = browser.counts[scope] ?? 0
        return Label(title ?? scope.title, systemImage: scope.systemImage)
            .badge(count)
            .tag(scope)
            .accessibilityIdentifier(scope.identifier)
            .contextMenu {
                ForEach(LibraryFeatures.all.flatMap { $0.sidebarCommands(scope, context: context) }) { command in
                    Button(role: command.destructive ? .destructive : nil) {
                        command.perform(browser.selectedItems)
                    } label: {
                        if let image = command.systemImage {
                            Label(command.title, systemImage: image)
                        } else {
                            Text(command.title)
                        }
                    }
                    .disabled(!command.isEnabled(browser.selectedItems))
                }
            }
    }

    /// A saved search: a click shows All narrowed by its chips.
    private func savedRow(_ search: SavedSearch, in saved: SavedSearches) -> some View {
        Button {
            let model = LibrarySearchModels.model(for: context)
            browser.destination = .all
            model.apply(saved.chips(of: search))
        } label: {
            Label(search.name, systemImage: "bookmark")
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(search.chips.joined(separator: " "))
        .accessibilityIdentifier("sidebar.savedSearch.\(search.id.uuidString)")
        .contextMenu {
            Button(SearchStrings.rename) {
                newName = search.name
                renaming = search
            }
            Button(SearchStrings.delete, role: .destructive) { saved.delete(search.id) }
        }
    }
}
