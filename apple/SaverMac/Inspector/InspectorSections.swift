import SaverCore
import SwiftUI

/// Tags of the selected items: one chip per tag (a tag on only some items says how many), a
/// remove button per chip and a field that adds a tag to every item.
struct TagsSection: View {
    let editor: BatchEditor
    @State private var newTag = ""

    var body: some View {
        InspectorSection(String(localized: "Tags", table: "Inspector")) {
            let tags = editor.tags
            if tags.isEmpty {
                Text(String(localized: "No tags", table: "Inspector"))
                    .foregroundStyle(.tertiary)
            } else {
                FlowLayout {
                    ForEach(tags) { tag in
                        Chip(
                            name: tag.name, count: tag.onAll ? nil : tag.count, total: tag.total,
                            identifier: "inspector.tag.\(tag.id)",
                            addAll: tag.onAll ? nil : { Task { await editor.addTag(tag.name) } },
                            remove: { Task { await editor.removeTag(tag.id) } })
                    }
                }
            }
            TextField(String(localized: "Add a tag", table: "Inspector"), text: $newTag)
                .textFieldStyle(.roundedBorder)
                .onSubmit {
                    let tag = newTag
                    newTag = ""
                    Task { await editor.addTag(tag) }
                }
                .accessibilityIdentifier("inspector.tags.add")
        }
        .accessibilityIdentifier(InspectorField.tags.identifier)
    }
}

/// Collections of the selected items, with the same chips, and a menu that adds every item to
/// a collection.
struct CollectionsSection: View {
    let editor: BatchEditor

    var body: some View {
        InspectorSection(String(localized: "Collections", table: "Inspector")) {
            let collections = editor.collections
            if collections.isEmpty {
                Text(String(localized: "In no collection", table: "Inspector"))
                    .foregroundStyle(.tertiary)
            } else {
                FlowLayout {
                    ForEach(collections) { collection in
                        Chip(
                            name: collection.name, count: collection.onAll ? nil : collection.count,
                            total: collection.total, identifier: "inspector.collection.\(collection.id)",
                            addAll: collection.onAll ? nil : { Task { await editor.addCollection(collection.id) } },
                            remove: { Task { await editor.removeCollection(collection.id) } })
                    }
                }
            }
            let all = editor.allCollections
            let onAll = Set(collections.filter(\.onAll).map(\.id))
            Menu(String(localized: "Add to Collection", table: "Inspector")) {
                ForEach(all) { entry in
                    Button(entry.parentID == nil ? entry.name : "    \(entry.name)") {
                        Task { await editor.addCollection(entry.id) }
                    }
                    .disabled(onAll.contains(entry.id))
                }
            }
            .disabled(all.isEmpty)
            .fixedSize()
            .accessibilityIdentifier("inspector.collections.add")
        }
        .accessibilityIdentifier(InspectorField.collections.identifier)
    }
}

/// Favorite and Archived for every selected item. A mixed flag shows as a dash; a click turns
/// it on for all.
struct FlagsSection: View {
    let editor: BatchEditor

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            flag(
                String(localized: "Favorite", table: "Inspector"), editor.favorite, field: .favorite
            ) { value in Task { await editor.setFavorite(value) } }
            flag(
                String(localized: "Archived", table: "Inspector"), editor.archived, field: .archived
            ) { value in Task { await editor.setArchived(value) } }
        }
    }

    private func flag(
        _ title: String, _ state: BatchEditor.Flag, field: InspectorField, set: @escaping (Bool) -> Void
    ) -> some View {
        Toggle(isOn: Binding(get: { state == .on }, set: { set($0) })) {
            HStack(spacing: 4) {
                Text(title)
                if state == .mixed {
                    Text(String(localized: "(some items)", table: "Inspector"))
                        .foregroundStyle(.secondary)
                }
            }
        }
        .toggleStyle(.checkbox)
        .accessibilityIdentifier(field.identifier)
        .accessibilityValue(
            state == .mixed
                ? String(localized: "Mixed", table: "Inspector")
                : state == .on ? String(localized: "On", table: "Inspector") : String(localized: "Off", table: "Inspector"))
    }
}

/// What the last copy, drop or download did, until the user closes it (successes close after
/// a few seconds).
struct TransferNoticeView: View {
    let transfers: OriginalTransfers

    var body: some View {
        if let notice = transfers.notice {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: notice.isError ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                    .foregroundStyle(notice.isError ? Color.orange : Color.green)
                Text(notice.text)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("inspector.notice")
                Spacer(minLength: 0)
                Button {
                    transfers.clearNotice()
                } label: {
                    Image(systemName: "xmark")
                }
                .buttonStyle(.borderless)
                .help(String(localized: "Close", table: "Inspector"))
            }
            .font(.callout)
            .padding(10)
            .background(.quaternary.opacity(0.6), in: RoundedRectangle(cornerRadius: 8))
            .task(id: notice.id) {
                guard !notice.isError else { return }
                try? await Task.sleep(for: .seconds(6))
                if transfers.notice?.id == notice.id { transfers.clearNotice() }
            }
        }
    }
}

/// A titled block of the inspector.
struct InspectorSection<Content: View>: View {
    let title: String
    @ViewBuilder let content: Content

    init(_ title: String, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.caption)
                .foregroundStyle(.secondary)
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }
}

/// A tag or collection name with a remove button; with `count`, it is on only some items and
/// offers to add it to all.
struct Chip: View {
    let name: String
    let count: Int?
    let total: Int
    let identifier: String
    let addAll: (() -> Void)?
    let remove: () -> Void

    var body: some View {
        HStack(spacing: 4) {
            Text(name)
                .lineLimit(1)
                .truncationMode(.middle)
                .frame(maxWidth: 200, alignment: .leading)
            if let count {
                Text(String(localized: "\(count) of \(total)", table: "Inspector"))
                    .foregroundStyle(.secondary)
            }
            if let addAll {
                Button(action: addAll) {
                    Image(systemName: "plus.circle")
                }
                .buttonStyle(.borderless)
                .help(String(localized: "Add to every selected item", table: "Inspector"))
                .accessibilityIdentifier("\(identifier).addAll")
            }
            Button(action: remove) {
                Image(systemName: "xmark.circle.fill")
            }
            .buttonStyle(.borderless)
            .help(String(localized: "Remove", table: "Inspector"))
            .accessibilityIdentifier("\(identifier).remove")
        }
        .font(.callout)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(
            Capsule().strokeBorder(
                count == nil ? Color.accentColor.opacity(0.6) : Color.secondary.opacity(0.6),
                style: StrokeStyle(lineWidth: 1, dash: count == nil ? [] : [3])))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(identifier)
    }
}

/// Lays its views out in rows, wrapping at the proposed width.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(subviews, width: proposal.width ?? .infinity)
        let width = rows.map { $0.width }.max() ?? 0
        let height = rows.reduce(0) { $0 + $1.height } + spacing * CGFloat(max(rows.count - 1, 0))
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in arrange(subviews, width: bounds.width) {
            var x = bounds.minX
            for index in row.indices {
                let size = subviews[index].sizeThatFits(.unspecified)
                subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
                x += size.width + spacing
            }
            y += row.height + spacing
        }
    }

    private struct Row {
        var indices: [Int] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> [Row] {
        var rows: [Row] = []
        var row = Row()
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            let needed = row.indices.isEmpty ? size.width : row.width + spacing + size.width
            if needed > width, !row.indices.isEmpty {
                rows.append(row)
                row = Row()
            }
            row.width = row.indices.isEmpty ? size.width : row.width + spacing + size.width
            row.height = max(row.height, size.height)
            row.indices.append(index)
        }
        if !row.indices.isEmpty { rows.append(row) }
        return rows
    }
}
