import GRDB
import Observation
import SaverCore
import SwiftUI

/// One tag name as the field shows it for the items it edits.
struct TagChip: Identifiable, Equatable {
    let norm: String
    let display: String
    /// Every row of this name on these items came from a rule (LIB-03: rule tags are marked).
    let addedByRule: Bool
    /// "Added by rule: …" for a rule tag.
    let badge: String?
    /// How many of the items have it.
    let count: Int

    var id: String { norm }
}

/// The tags of one or more items: chips, removal, and a field that adds tags with completion
/// from the library's tag names (nothing is proposed from item content). Every add or remove is
/// one local transaction for all the items.
@MainActor
@Observable
final class TagFieldModel {
    let engine: SyncEngine
    let itemIDs: [EntityID]
    private(set) var state = TagState()
    private(set) var loaded = false
    var draft = ""
    var message: String?
    private var task: Task<Void, Never>?

    init(engine: SyncEngine, itemIDs: [EntityID]) {
        self.engine = engine
        self.itemIDs = itemIDs
    }

    func start() {
        guard task == nil else { return }
        let ids = itemIDs
        let observation = ValueObservation.tracking { db in try TagQuery.state(db, itemIDs: ids) }
        let pool = engine.store.pool
        task = Task { [weak self] in
            do {
                for try await value in observation.values(in: pool) {
                    self?.state = value
                    self?.loaded = true
                }
            } catch {
                SaverLog.failure(.store, "tags_observation_failed", error)
            }
        }
    }

    func stop() {
        task?.cancel()
        task = nil
    }

    var chips: [TagChip] {
        var order: [String] = []
        var labels: [String: [TagLabel]] = [:]
        for id in itemIDs {
            for label in state.labels[id] ?? [] {
                if labels[label.norm] == nil { order.append(label.norm) }
                labels[label.norm, default: []].append(label)
            }
        }
        return order.map { norm in
            let list = labels[norm] ?? []
            let rule = list.allSatisfy(\.addedByRule)
            let ruleID = list.lazy.compactMap(\.ruleID).first
            return TagChip(
                norm: norm, display: state.names.first { $0.norm == norm }?.display ?? list.last?.display ?? norm,
                addedByRule: rule,
                badge: rule ? TagText.badge(ruleID.flatMap { state.rules[$0] }, state: state) : nil,
                count: list.count)
        }
    }

    /// Library tag names that start with the text after the last comma, without the names that
    /// every item already has. Names whose later words start with it follow.
    var suggestions: [TagName] {
        TagFieldModel.suggestions(for: draft, names: state.names, excluding: Set(
            chips.filter { $0.count == itemIDs.count }.map(\.norm)))
    }

    static func suggestions(for text: String, names: [TagName], excluding: Set<String> = []) -> [TagName] {
        let typed = TagNormalization.normalize(text.split(separator: ",", omittingEmptySubsequences: false).last.map(String.init) ?? "")
        guard !typed.isEmpty else { return [] }
        let matches = names.filter { !excluding.contains($0.norm) && ($0.norm.hasPrefix(typed) || $0.norm.contains(" " + typed)) }
        return Array(matches.sorted { lhs, rhs in
            let left = lhs.norm.hasPrefix(typed)
            let right = rhs.norm.hasPrefix(typed)
            if left != right { return left }
            if lhs.count != rhs.count { return lhs.count > rhs.count }
            return lhs.norm < rhs.norm
        }.prefix(8))
    }

    /// Adds every comma-separated tag of the field, or `suggestion` in place of the last one.
    func commit(suggestion: TagName? = nil) async {
        var parts = draft.split(separator: ",", omittingEmptySubsequences: false).map(String.init)
        if let suggestion {
            if parts.isEmpty { parts = [suggestion.display] } else { parts[parts.count - 1] = suggestion.display }
        }
        let tags = parts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !TagNormalization.normalize($0).isEmpty }
        guard !tags.isEmpty else { return }
        do {
            for tag in tags { try await engine.addTag(tag, to: itemIDs) }
            draft = ""
            message = nil
        } catch {
            message = TagText.error(error)
        }
    }

    func remove(_ norm: String) async {
        do {
            try await engine.removeTag(norm: norm, from: itemIDs)
            message = nil
        } catch {
            message = TagText.error(error)
        }
    }
}

/// The tag field: put it in the inspector (WP-2.2) or a sheet. Identifiers: `tags.field`,
/// `tag-chip-<norm>`, `tag-badge-<norm>`, `tag-remove-<norm>`, `tag-suggestion-<norm>`.
struct TagField: View {
    @State private var model: TagFieldModel
    @State private var highlighted: Int?

    init(engine: SyncEngine, itemIDs: [EntityID]) {
        _model = State(initialValue: TagFieldModel(engine: engine, itemIDs: itemIDs))
    }

    init(model: TagFieldModel) {
        _model = State(initialValue: model)
    }

    var body: some View {
        let chips = model.chips
        let suggestions = model.suggestions
        VStack(alignment: .leading, spacing: 8) {
            if !chips.isEmpty {
                TagFlowLayout(spacing: 6) {
                    ForEach(chips) { chip in
                        TagChipView(chip: chip, total: model.itemIDs.count) {
                            Task { await model.remove(chip.norm) }
                        }
                    }
                }
            }
            TextField(String(localized: "Add tags, separated by commas", table: "Tags"), text: $model.draft)
                .textFieldStyle(.roundedBorder)
                .onSubmit {
                    let pick = highlighted.flatMap { suggestions.indices.contains($0) ? suggestions[$0] : nil }
                    highlighted = nil
                    Task { await model.commit(suggestion: pick) }
                }
                .onKeyPress(.downArrow) { move(1, count: suggestions.count) }
                .onKeyPress(.upArrow) { move(-1, count: suggestions.count) }
                .onChange(of: model.draft) { highlighted = nil }
                .accessibilityIdentifier("tags.field")
            if !suggestions.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(suggestions.enumerated()), id: \.element.norm) { index, name in
                        Button {
                            highlighted = nil
                            Task { await model.commit(suggestion: name) }
                        } label: {
                            HStack {
                                Text(name.display)
                                Spacer()
                                Text(name.count, format: .number).foregroundStyle(.secondary)
                            }
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .contentShape(Rectangle())
                            .background(index == highlighted ? Color.accentColor.opacity(0.2) : .clear)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("tag-suggestion-\(name.norm)")
                    }
                }
                .background(.background, in: RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(.separator))
            }
            if let message = model.message {
                Text(message).font(.caption).foregroundStyle(.red)
            }
        }
        .onAppear { model.start() }
        .onDisappear { model.stop() }
    }

    private func move(_ step: Int, count: Int) -> KeyPress.Result {
        guard count > 0 else { return .ignored }
        highlighted = ((highlighted ?? (step > 0 ? -1 : count)) + step + count) % count
        return .handled
    }
}

/// A tag: its name, "n of m" when only some of the items have it, the rule badge, and remove.
struct TagChipView: View {
    let chip: TagChip
    let total: Int
    let remove: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                if chip.addedByRule {
                    Image(systemName: "gearshape").foregroundStyle(.secondary).accessibilityHidden(true)
                }
                Text(chip.display)
                if total > 1 && chip.count < total {
                    Text(String(localized: "\(chip.count) of \(total)", table: "Tags")).foregroundStyle(.secondary)
                }
                Button(action: remove) {
                    Image(systemName: "xmark").font(.caption2.weight(.bold))
                }
                .buttonStyle(.borderless)
                .help(String(localized: "Remove the tag \(chip.display)", table: "Tags"))
                .accessibilityLabel(String(localized: "Remove the tag \(chip.display)", table: "Tags"))
                .accessibilityIdentifier("tag-remove-\(chip.norm)")
            }
            if let badge = chip.badge {
                Text(badge)
                    .font(.caption2)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("tag-badge-\(chip.norm)")
            }
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(chip.addedByRule ? Color.accentColor.opacity(0.08) : Color.secondary.opacity(0.12),
                    in: RoundedRectangle(cornerRadius: 6))
        .overlay {
            if chip.addedByRule {
                RoundedRectangle(cornerRadius: 6).strokeBorder(Color.accentColor.opacity(0.5), style: StrokeStyle(lineWidth: 1, dash: [3]))
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("tag-chip-\(chip.norm)")
    }
}

/// Lays out views in rows, left to right, wrapping at the proposed width.
struct TagFlowLayout: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = rows(subviews, width: proposal.width ?? .infinity)
        let width = rows.map { $0.width }.max() ?? 0
        let height = rows.map(\.height).reduce(0, +) + spacing * CGFloat(max(0, rows.count - 1))
        return CGSize(width: proposal.width ?? width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in rows(subviews, width: bounds.width) {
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

    private func rows(_ subviews: Subviews, width: CGFloat) -> [Row] {
        var rows: [Row] = []
        var row = Row()
        for index in subviews.indices {
            let size = subviews[index].sizeThatFits(.unspecified)
            if !row.indices.isEmpty && row.width + spacing + size.width > width {
                rows.append(row)
                row = Row()
            }
            row.width += (row.indices.isEmpty ? 0 : spacing) + size.width
            row.height = max(row.height, size.height)
            row.indices.append(index)
        }
        if !row.indices.isEmpty { rows.append(row) }
        return rows
    }
}
