import SaverCore
import SwiftUI

/// Shows the sheet that C or T asked for in this window, and the alert after a failed write.
/// Has no size: it only anchors the presentations.
struct OrganizePromptHost: View {
    let feature: OrganizeFeature
    let context: LibraryContext

    var body: some View {
        Color.clear
            .frame(width: 0, height: 0)
            .sheet(item: sheet) { prompt in
                switch prompt {
                case let .collection(ids): CollectionChooser(context: context, feature: feature, itemIDs: ids)
                case let .tag(ids): TagPrompt(context: context, feature: feature, itemIDs: ids)
                case .failure: EmptyView()
                }
            }
            .alert(String(localized: "Couldn't change the items", table: "Organize"), isPresented: failed) {
                Button(String(localized: "OK", table: "Organize")) {}
            } message: {
                Text(String(localized: "Nothing changed. Try again.", table: "Organize"))
            }
    }

    private var sheet: Binding<OrganizePrompt?> {
        Binding(
            get: { feature.prompt(for: context.browser).flatMap { $0 == .failure ? nil : $0 } },
            set: { feature.present($0, for: context.browser) })
    }

    private var failed: Binding<Bool> {
        Binding(
            get: { feature.prompt(for: context.browser) == .failure },
            set: { if !$0 { feature.present(nil, for: context.browser) } })
    }
}

/// C: the collections with a mark for the items in each (all, some, none). A click adds every
/// item, or removes every item when all are in it already. Return in the search field adds the
/// items to the first match and closes. Creating, renaming and merging collections are WP-2.4.
struct CollectionChooser: View {
    let context: LibraryContext
    let feature: OrganizeFeature
    let itemIDs: [EntityID]
    @State private var query = ""
    @Environment(\.dismiss) private var dismiss

    private var contents: LibraryContents { context.library.contents }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(String(localized: "Add \(itemIDs.count) items to a collection", table: "Organize"))
                .font(.headline)
            TextField(String(localized: "Find a collection", table: "Organize"), text: $query)
                .textFieldStyle(.roundedBorder)
                .onSubmit(addToFirstMatch)
                .accessibilityIdentifier("organize.collectionSearch")
            if contents.collections.isEmpty {
                Text(String(localized: "No collections yet.", table: "Organize"))
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List(matches) { match in
                    Button {
                        toggle(match.entry)
                    } label: {
                        HStack {
                            Image(systemName: symbol(OrganizeMembership.state(of: match.entry.id, itemIDs, contents)))
                                .frame(width: 16)
                            Text(match.path)
                            Spacer()
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("organize.collection.\(match.entry.id)")
                }
                .listStyle(.bordered)
            }
            HStack {
                Spacer()
                Button(String(localized: "Done", table: "Organize")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("organize.done")
            }
        }
        .padding(16)
        .frame(width: 380, height: 400)
    }

    private var matches: [CollectionMatch] { CollectionMatch.matches(query, in: contents.collections) }

    private func symbol(_ state: OrganizeMembership) -> String {
        switch state {
        case .all: "checkmark.square.fill"
        case .some: "minus.square.fill"
        case .none: "square"
        }
    }

    private func toggle(_ entry: CollectionEntry) {
        let member = OrganizeMembership.state(of: entry.id, itemIDs, contents) != .all
        let ids = itemIDs
        feature.run(context.browser) {
            try await OrganizeActions(engine: context.engine).setMembership(ids, collection: entry.id, member: member)
        }
    }

    private func addToFirstMatch() {
        guard let first = matches.first?.entry else { return }
        let ids = itemIDs
        feature.run(context.browser) {
            try await OrganizeActions(engine: context.engine).setMembership(ids, collection: first.id, member: true)
        }
        dismiss()
    }
}

/// How many of the items are in a collection (or have a tag).
enum OrganizeMembership: Equatable {
    case all, some, none

    static func state(of collection: EntityID, _ itemIDs: [EntityID], _ contents: LibraryContents) -> Self {
        count(itemIDs) { contents.collectionsByItem[$0]?.contains(collection) ?? false }
    }

    static func state(ofTag norm: String, _ itemIDs: [EntityID], _ contents: LibraryContents) -> Self {
        count(itemIDs) { contents.tagsByItem[$0]?.contains(norm) ?? false }
    }

    private static func count(_ itemIDs: [EntityID], _ member: (EntityID) -> Bool) -> Self {
        let members = itemIDs.filter(member).count
        return members == 0 ? .none : members == itemIDs.count ? .all : .some
    }
}

/// A collection in the chooser, shown with its parent ("Apartment › Kitchen").
struct CollectionMatch: Identifiable, Equatable {
    let entry: CollectionEntry
    let path: String
    var id: EntityID { entry.id }

    /// The collections whose name or path contains every word of `query` (case and diacritics
    /// ignored), in sidebar order.
    static func matches(_ query: String, in collections: [CollectionEntry]) -> [CollectionMatch] {
        let names = Dictionary(collections.map { ($0.id, $0.name) }) { first, _ in first }
        let words = query.split(whereSeparator: \.isWhitespace).map(String.init)
        return collections.compactMap { entry in
            let path = entry.parentID.flatMap { names[$0] }.map { "\($0) › \(entry.name)" } ?? entry.name
            guard words.allSatisfy({ path.localizedStandardContains($0) }) else { return nil }
            return CollectionMatch(entry: entry, path: path)
        }
    }
}

/// T: the tags of the selected items, each removable, and a field that adds a tag to every item.
/// Suggestions are the library's tags that match the typed text. Rules are WP-2.6.
struct TagPrompt: View {
    let context: LibraryContext
    let feature: OrganizeFeature
    let itemIDs: [EntityID]
    @State private var name = ""
    @Environment(\.dismiss) private var dismiss

    private var contents: LibraryContents { context.library.contents }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(String(localized: "Tags of \(itemIDs.count) items", table: "Organize"))
                .font(.headline)
            HStack {
                TextField(String(localized: "Tag name", table: "Organize"), text: $name)
                    .textFieldStyle(.roundedBorder)
                    .onSubmit { add(name) }
                    .accessibilityIdentifier("organize.tagName")
                Button(String(localized: "Add", table: "Organize")) { add(name) }
                    .disabled(TagNormalization.normalize(name).isEmpty)
                    .accessibilityIdentifier("organize.addTag")
            }
            let onAll = current.filter { OrganizeMembership.state(ofTag: $0.norm, itemIDs, contents) == .all }
            let suggestions = TagPrompt.suggestions(name, tags: contents.tags, excluding: onAll.map(\.norm))
            if !suggestions.isEmpty {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(suggestions) { tag in
                            Button(tag.display) { add(tag.display) }
                                .accessibilityIdentifier("organize.suggestion.\(tag.norm)")
                        }
                    }
                }
            }
            Divider()
            if current.isEmpty {
                Text(String(localized: "No tags yet.", table: "Organize"))
                    .foregroundStyle(.secondary)
            }
            List(current) { tag in
                HStack {
                    Text(tag.display)
                    if OrganizeMembership.state(ofTag: tag.norm, itemIDs, contents) == .some {
                        Text(String(localized: "Some items", table: "Organize"))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button {
                        remove(tag.norm)
                    } label: {
                        Label(String(localized: "Remove", table: "Organize"), systemImage: "xmark.circle.fill")
                            .labelStyle(.iconOnly)
                    }
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier("organize.removeTag.\(tag.norm)")
                }
            }
            .listStyle(.bordered)
            HStack {
                Spacer()
                Button(String(localized: "Done", table: "Organize")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("organize.done")
            }
        }
        .padding(16)
        .frame(width: 380, height: 400)
    }

    /// The tags on at least one of the items, in sidebar order.
    private var current: [TagEntry] {
        let norms = Set(itemIDs.flatMap { contents.tagsByItem[$0] ?? [] })
        return contents.tags.filter { norms.contains($0.norm) }
    }

    /// Up to eight library tags that contain the typed text, without `excluding` (the tags on
    /// every item already).
    static func suggestions(_ text: String, tags: [TagEntry], excluding: [String]) -> [TagEntry] {
        let typed = TagNormalization.normalize(text)
        let skip = Set(excluding)
        return Array(
            tags.filter { !skip.contains($0.norm) && (typed.isEmpty || $0.norm.contains(typed)) }.prefix(8))
    }

    private func add(_ text: String) {
        guard !TagNormalization.normalize(text).isEmpty else { return }
        let ids = itemIDs
        let existing = contents.tagsByItem
        feature.run(context.browser) {
            try await OrganizeActions(engine: context.engine).addTag(text, to: ids, existing: existing)
        }
        name = ""
    }

    private func remove(_ norm: String) {
        let ids = itemIDs
        feature.run(context.browser) {
            try await OrganizeActions(engine: context.engine).removeTag(norm, from: ids)
        }
    }
}
