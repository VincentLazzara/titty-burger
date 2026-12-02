import Observation
import SaverCore
import SwiftUI

/// The reusable collection picker (WP-2.4): a search field, then the default for new saves, the
/// recent collections and every collection (or the matches of the search), and "Create" for a
/// name that does not exist. Up and Down move the highlight; Return picks it; Escape closes.
/// It reads and writes through the engine only, so any window or panel can show it.
///
/// - `membership`: marks show how many of the items are in each collection; a pick adds every
///   item, or removes every item when all are in it. The picker stays open.
/// - `destination`: one collection (or Inbox when `allowsInbox`) for `onPick`; then it closes
///   unless `closesOnPick` is false.
struct CollectionPicker: View {
    @State private var model: CollectionPickerModel
    let title: String
    var closesOnPick = true
    let onPick: (EntityID?) -> Void
    let onClose: () -> Void

    init(
        engine: SyncEngine, mode: CollectionPickerModel.Mode, title: String, excluding: Set<EntityID> = [],
        topLevelOnly: Bool = false, allowsCreate: Bool = true, closesOnPick: Bool = true,
        onPick: @escaping (EntityID?) -> Void = { _ in }, onClose: @escaping () -> Void
    ) {
        _model = State(
            initialValue: CollectionPickerModel(
                engine: engine, mode: mode, excluding: excluding, topLevelOnly: topLevelOnly,
                allowsCreate: allowsCreate))
        self.title = title
        self.closesOnPick = closesOnPick
        self.onPick = onPick
        self.onClose = onClose
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.headline)
            TextField(
                model.allowsCreate
                    ? String(localized: "Find or create a collection", table: "Collections")
                    : String(localized: "Find a collection", table: "Collections"),
                text: $model.query
            )
            .textFieldStyle(.roundedBorder)
            .onSubmit { if let row = model.highlightedRow { activate(row) } }
            .onKeyPress(.downArrow) {
                model.moveHighlight(1)
                return .handled
            }
            .onKeyPress(.upArrow) {
                model.moveHighlight(-1)
                return .handled
            }
            .accessibilityIdentifier("collections.picker.search")
            ScrollViewReader { proxy in
                List {
                    ForEach(model.groups, id: \.title) { group in
                        Section(group.title) {
                            ForEach(group.rows) { row in rowView(row) }
                        }
                    }
                }
                .listStyle(.bordered)
                .onChange(of: model.highlighted) { _, id in if let id { proxy.scrollTo(id) } }
            }
            HStack {
                if let failure = model.failure {
                    Text(failure).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                } else if model.groups.isEmpty {
                    Text(String(localized: "No collections yet.", table: "Collections")).foregroundStyle(.secondary)
                }
                Spacer()
                Button(String(localized: "Done", table: "Collections")) { onClose() }
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("collections.picker.done")
            }
        }
        .padding(16)
        .frame(width: 380, height: 420)
        .task { await model.load() }
    }

    private func rowView(_ row: CollectionPickerModel.Row) -> some View {
        Button {
            activate(row)
        } label: {
            HStack {
                Image(systemName: symbol(row)).frame(width: 16)
                Text(model.label(row))
                Spacer()
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowBackground(row.id == model.highlighted ? Color.accentColor.opacity(0.2) : Color.clear)
        .id(row.id)
        .accessibilityIdentifier("collections.picker.\(row.id)")
    }

    private func symbol(_ row: CollectionPickerModel.Row) -> String {
        switch row.kind {
        case .inbox: "tray"
        case .create: "plus.circle"
        case let .collection(choice):
            switch model.mark(choice.id) {
            case .all: "checkmark.square.fill"
            case .partial: "minus.square.fill"
            case .empty: "square"
            case nil: "folder"
            }
        }
    }

    private func activate(_ row: CollectionPickerModel.Row) {
        Task {
            guard case let .picked(id) = await model.activate(row) else { return }
            onPick(id)
            if closesOnPick { onClose() }
        }
    }
}

/// The picker's state and writes, apart from the view so tests can drive it.
@MainActor
@Observable
final class CollectionPickerModel {
    enum Mode: Equatable {
        case membership([EntityID])
        case destination(allowsInbox: Bool)
    }

    enum Section: String {
        case remembered, recent, all, matches
    }

    struct Row: Identifiable, Hashable {
        enum Kind: Hashable {
            case inbox
            case collection(PickerCollection)
            case create(String)
        }

        let kind: Kind
        let section: Section?

        /// Unique in the list: a collection can show in several sections.
        var id: String {
            switch kind {
            case .inbox: "inbox"
            case let .create(name): "create.\(name)"
            case let .collection(choice): "\(section?.rawValue ?? "").\(choice.id)"
            }
        }
    }

    struct Group {
        let title: String
        let rows: [Row]
    }

    enum Outcome: Equatable {
        /// Membership changed, or nothing happened; the picker stays.
        case stayed
        case picked(EntityID?)
    }

    /// How many of the items are in a collection.
    enum Mark: Equatable {
        case all, partial, empty
    }

    let engine: SyncEngine
    let mode: Mode
    let excluding: Set<EntityID>
    let topLevelOnly: Bool
    let allowsCreate: Bool
    var query = "" {
        didSet { highlighted = rows.first?.id }
    }
    var highlighted: String?
    private(set) var destinations = CollectionDestinations()
    private(set) var memberships: [EntityID: Set<EntityID>] = [:]
    /// The last write that failed; the view keeps showing the previous state.
    private(set) var failure: String?

    init(engine: SyncEngine, mode: Mode, excluding: Set<EntityID> = [], topLevelOnly: Bool = false, allowsCreate: Bool = true) {
        self.engine = engine
        self.mode = mode
        self.excluding = excluding
        self.topLevelOnly = topLevelOnly
        self.allowsCreate = allowsCreate
    }

    func load() async {
        do {
            destinations = try await engine.collectionDestinations()
            if case let .membership(items) = mode { memberships = try await engine.memberships(itemIDs: items) }
            if highlighted == nil || !rows.contains(where: { $0.id == highlighted }) { highlighted = rows.first?.id }
        } catch {
            SaverLog.failure(.store, "collection_picker_load_failed", error)
        }
    }

    var sections: CollectionPickerSections {
        CollectionPickerSections(destinations, query: query, excluding: excluding, topLevelOnly: topLevelOnly)
    }

    /// The rows in display order, grouped under their headings.
    var groups: [Group] {
        let sections = sections
        var groups: [Group] = []
        if case .destination(allowsInbox: true) = mode, query.trimmingCharacters(in: .whitespaces).isEmpty {
            groups.append(Group(title: String(localized: "No collection", table: "Collections"), rows: [Row(kind: .inbox, section: nil)]))
        }
        func add(_ title: String, _ choices: [PickerCollection], _ section: Section) {
            guard !choices.isEmpty else { return }
            groups.append(Group(title: title, rows: choices.map { Row(kind: .collection($0), section: section) }))
        }
        if query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            add(String(localized: "Default for new saves", table: "Collections"), sections.remembered.map { [$0] } ?? [], .remembered)
            add(String(localized: "Recent", table: "Collections"), sections.recent, .recent)
            add(String(localized: "All collections", table: "Collections"), sections.collections, .all)
        } else {
            add(String(localized: "Matches", table: "Collections"), sections.collections, .matches)
            if allowsCreate && sections.canCreate {
                let name = query.trimmingCharacters(in: .whitespacesAndNewlines)
                groups.append(Group(title: String(localized: "New", table: "Collections"), rows: [Row(kind: .create(name), section: nil)]))
            }
        }
        return groups
    }

    var rows: [Row] { groups.flatMap(\.rows) }

    var highlightedRow: Row? { rows.first { $0.id == highlighted } ?? rows.first }

    func moveHighlight(_ delta: Int) {
        let rows = rows
        guard !rows.isEmpty else { return }
        let index = rows.firstIndex { $0.id == highlighted } ?? (delta > 0 ? -1 : rows.count)
        highlighted = rows[min(max(index + delta, 0), rows.count - 1)].id
    }

    /// "Home › Kitchen" for a subcollection.
    func label(_ row: Row) -> String {
        switch row.kind {
        case .inbox: String(localized: "Inbox", table: "Collections")
        case let .create(name): String(localized: "Create “\(name)”", table: "Collections")
        case let .collection(choice): choice.parentName.map { "\($0) › \(choice.name)" } ?? choice.name
        }
    }

    /// Nil in destination mode.
    func mark(_ collection: EntityID) -> Mark? {
        guard case let .membership(items) = mode else { return nil }
        let members = items.filter { memberships[$0]?.contains(collection) ?? false }.count
        return members == 0 ? Mark.empty : members == items.count ? Mark.all : Mark.partial
    }

    func activate(_ row: Row) async -> Outcome {
        failure = nil
        do {
            switch row.kind {
            case .inbox:
                return .picked(nil)
            case let .create(name):
                let id = try await engine.createCollection(name: name)
                query = ""
                return try await choose(id)
            case let .collection(choice):
                return try await choose(choice.id)
            }
        } catch {
            SaverLog.failure(.store, "collection_picker_failed", error)
            failure = CollectionActions.message(for: error)
            return .stayed
        }
    }

    private func choose(_ id: EntityID) async throws -> Outcome {
        guard case let .membership(items) = mode else { return .picked(id) }
        try await engine.setMembership(mark(id) != .all, itemIDs: items, collectionID: id)
        await load()
        return .stayed
    }
}
