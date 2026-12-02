import AppKit
import SaverCore
import SwiftUI

/// The Trash sidebar entry (SYS-05, DEC-02): deleted items with the days left, Restore, and
/// "Delete now" after a confirmation. Shown in place of the grid.
@MainActor
final class TrashFeature: LibraryFeature {
    func destinationView(_ destination: LibraryScope, context: LibraryContext) -> AnyView? {
        guard destination == .trash else { return nil }
        return AnyView(TrashView(context: context).id(ObjectIdentifier(context.library)))
    }
}

/// The items in Trash, most recently deleted first, as a table: name, type, deletion date and
/// days left. The selection is the window's selection, so the inspector shows the item.
/// Delete asks to delete the selected items now; Return or a double-click opens one.
struct TrashView: View {
    let context: LibraryContext
    @State private var model: TrashModel
    /// The items that wait for the "Delete now" confirmation.
    @State private var confirming: [ItemSnapshot] = []

    init(context: LibraryContext) {
        self.context = context
        _model = State(initialValue: TrashModel(library: context.library))
    }

    private var browser: LibraryBrowser { context.browser }
    private var items: [ItemSnapshot] { browser.visibleItems }

    var body: some View {
        VStack(spacing: 0) {
            if !model.notices.isEmpty {
                PurgedNotices(notices: model.notices) { Task { await model.dismissNotices() } }
                Divider()
            }
            header
            Divider()
            if items.isEmpty {
                ContentUnavailableView {
                    Label(String(localized: "Trash is empty", table: "Trash"), systemImage: "trash")
                } description: {
                    Text(browser.narrowing == nil ? emptyText : String(localized: "No matches", table: "Trash"))
                }
                .accessibilityIdentifier("trash.empty")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                table
            }
        }
        // A container element: on macOS 27 an identifier on a plain stack replaces its children's.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("trash.view")
        .task(id: NoticeTrigger(attention: context.library.attentionCount, items: context.library.contents.items.count))
        {
            await model.reloadNotices()
        }
        .confirmationDialog(
            confirmTitle, isPresented: confirmationShown, titleVisibility: .visible
        ) {
            Button(String(localized: "Delete Now", table: "Trash"), role: .destructive) {
                let doomed = confirming
                Task { await perform { try await model.deleteNow(doomed) } }
            }
            .accessibilityIdentifier("trash.confirmDelete")
            Button(String(localized: "Cancel", table: "Trash"), role: .cancel) {}
        } message: {
            Text(String(localized: "You can't undo this. The items are deleted on all your devices.", table: "Trash"))
        }
    }

    private var emptyText: String {
        String(localized: "Deleted items stay here for \(TrashModel.days) days.", table: "Trash")
    }

    // MARK: - Header

    private var header: some View {
        let selected = browser.selectedItems
        return HStack(spacing: 10) {
            Text(String(localized: "Items stay in Trash for \(TrashModel.days) days. Then they are deleted permanently.", table: "Trash"))
                .font(.callout)
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("trash.explanation")
            Spacer()
            Button(String(localized: "Restore", table: "Trash")) {
                Task { await perform { try await model.restore(selected) } }
            }
            .disabled(selected.isEmpty)
            .accessibilityIdentifier("trash.restore")
            Button(String(localized: "Delete Now…", table: "Trash"), role: .destructive) {
                confirming = selected
            }
            .disabled(selected.isEmpty)
            .accessibilityIdentifier("trash.deleteNow")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 8)
    }

    // MARK: - Table

    private var table: some View {
        Table(items, selection: selection) {
            TableColumn(String(localized: "Name", table: "Trash")) { snapshot in
                HStack(spacing: 8) {
                    TrashThumbnail(snapshot: snapshot)
                        .frame(width: 28, height: 28)
                    Text(snapshot.title)
                        .lineLimit(1)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("trash-row-\(snapshot.id)")
            }
            .width(min: 180, ideal: 320)
            TableColumn(String(localized: "Type", table: "Trash")) { snapshot in
                Text(CardText.type(snapshot.item.type))
                    .foregroundStyle(.secondary)
            }
            .width(min: 60, ideal: 90)
            TableColumn(String(localized: "Deleted", table: "Trash")) { snapshot in
                Text(snapshot.item.deletedAt?.formatted(date: .abbreviated, time: .shortened) ?? "")
                    .foregroundStyle(.secondary)
            }
            .width(min: 90, ideal: 150)
            TableColumn(String(localized: "Days left", table: "Trash")) { snapshot in
                Text(TrashView.daysText(TrashModel.daysLeft(snapshot.item)))
                    .accessibilityIdentifier("trash-days-\(snapshot.id)")
            }
            .width(min: 90, ideal: 120)
        }
        .contextMenu(forSelectionType: EntityID.self) { ids in
            let chosen = items.filter { ids.contains($0.id) }
            Button(String(localized: "Restore", table: "Trash")) {
                Task { await perform { try await model.restore(chosen) } }
            }
            Button(String(localized: "Delete Now…", table: "Trash"), role: .destructive) {
                confirming = chosen
            }
        } primaryAction: { ids in
            if let id = items.first(where: { ids.contains($0.id) })?.id { browser.open(id) }
        }
        .onDeleteCommand {
            let selected = browser.selectedItems
            if !selected.isEmpty { confirming = selected }
        }
        .accessibilityIdentifier("trash.table")
    }

    /// "30 days left", "1 day left"; on the last day, "Less than a day left".
    static func daysText(_ days: Int) -> String {
        days > 0
            ? String(localized: "\(days) days left", table: "Trash")
            : String(localized: "Less than a day left", table: "Trash")
    }

    private var selection: Binding<Set<EntityID>> {
        Binding(
            get: { browser.selection.ids },
            set: { ids in
                let focus = browser.selection.focus.flatMap { ids.contains($0) ? $0 : nil }
                browser.selection = GridSelection(ids: ids, focus: focus ?? browser.visibleIDs.first(where: ids.contains))
            })
    }

    private var confirmTitle: String {
        confirming.count == 1
            ? String(localized: "Delete “\(confirming[0].title)” now?", table: "Trash")
            : String(localized: "Delete \(confirming.count) items now?", table: "Trash")
    }

    private var confirmationShown: Binding<Bool> {
        Binding(get: { !confirming.isEmpty }, set: { if !$0 { confirming = [] } })
    }

    private func perform(_ action: () async throws -> Void) async {
        do {
            try await action()
        } catch {
            SaverLog.failure(.store, "trash_action_failed", error)
            NSSound.beep()
        }
    }
}

/// What makes the notices reload: a Needs attention change, or an item that came or went.
private struct NoticeTrigger: Equatable {
    let attention: Int
    let items: Int
}

/// "Permanently deleted on <date>; it can't be restored." for each restore that came too late.
struct PurgedNotices: View {
    let notices: [PurgedNotice]
    let dismiss: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .foregroundStyle(.orange)
            VStack(alignment: .leading, spacing: 6) {
                ForEach(notices) { notice in
                    VStack(alignment: .leading, spacing: 1) {
                        if let title = notice.title {
                            Text(title).font(.callout.weight(.semibold))
                        }
                        Text(notice.message)
                            .font(.callout)
                            .accessibilityIdentifier("trash.purged-\(notice.id)")
                    }
                }
            }
            Spacer()
            Button(String(localized: "Dismiss", table: "Trash"), action: dismiss)
                .accessibilityIdentifier("trash.dismissNotices")
        }
        .padding(12)
        .background(.orange.opacity(0.12))
        .accessibilityElement(children: .contain)  // its children keep their own identifiers
        .accessibilityIdentifier("trash.purgedNotices")
    }
}

/// The item's thumbnail when it is on this Mac, else the symbol of its type.
private struct TrashThumbnail: View {
    let snapshot: ItemSnapshot

    var body: some View {
        if let file = snapshot.thumbnailFile {
            FileImage(url: file)
                .clipShape(RoundedRectangle(cornerRadius: 4))
        } else {
            Image(systemName: LibraryScope.symbol(for: snapshot.item.type))
                .foregroundStyle(.secondary)
        }
    }
}
