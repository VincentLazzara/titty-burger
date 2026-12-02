import AppKit
import SaverCore
import SwiftUI

/// Opens what a comparison points to: a saved item in the library window, a web address and
/// "Search <site> for similar" in the default browser.
@MainActor
struct ComparisonOpener {
    var openItem: (EntityID) -> Void
    var openURL: (URL) -> Void = { NSWorkspace.shared.open($0) }

    /// False when there is nothing to open (the related item is gone).
    @discardableResult
    func open(_ comparison: Comparison) -> Bool {
        if let id = comparison.openableItem {
            openItem(id)
            return true
        }
        if let url = comparison.url {
            openURL(url)
            return true
        }
        return false
    }
}

/// Price history and comparisons of a product or auction item in the record (WP-3.7).
struct ObservationsSection: View {
    @Environment(AppModel.self) private var app
    @State private var model: ObservationsModel
    let opener: ComparisonOpener

    init(itemID: EntityID, engine: SyncEngine, opener: ComparisonOpener) {
        _model = State(initialValue: ObservationsModel(itemID: itemID, engine: engine))
        self.opener = opener
    }

    var body: some View {
        Group {
            if let page = model.page {
                VStack(alignment: .leading, spacing: 16) {
                    PriceHistoryView(page: page, online: app.online)
                    ComparablesView(page: page, model: model, opener: opener)
                }
            }
        }
        .onAppear { model.start() }
        .onDisappear { model.stop() }
        .keepaHistory(itemID: model.itemID, engine: model.engine)
    }
}

/// `item_links` (DEC-08): links grouped by relation, each opened with a click; "Compare with…" a
/// saved item or a web address; "Search <site> for similar".
struct ComparablesView: View {
    let page: ObservationsPage
    let model: ObservationsModel
    let opener: ComparisonOpener
    @State private var adding = false

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(ObservationsText.comparisons).font(.caption).foregroundStyle(.secondary)
            if page.comparisons.isEmpty {
                Text(ObservationsText.noComparisons)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("comparisons.empty")
            }
            ForEach(Comparison.relations, id: \.self) { relation in
                let links = page.comparisons(relation)
                if !links.isEmpty {
                    Text(ObservationsText.relationName(relation)).font(.callout.weight(.semibold))
                    ForEach(links) { link in ComparisonRow(comparison: link, model: model, opener: opener) }
                }
            }
            HStack(spacing: 12) {
                Button(ObservationsText.compareWith) { adding = true }
                    .accessibilityIdentifier("comparisons.add")
                if let similar = page.similar {
                    Button(ObservationsText.searchSimilar(similar.siteName)) { opener.openURL(similar.url) }
                        .accessibilityIdentifier("comparisons.searchSimilar")
                }
            }
            if let error = model.writeError {
                Text(ObservationsText.error(error)).font(.caption).foregroundStyle(.orange)
            } else if model.writeFailed {
                Text(ObservationsText.notSaved).font(.caption).foregroundStyle(.orange)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("comparisons")
        .sheet(isPresented: $adding) { CompareSheet(model: model) }
    }
}

private struct ComparisonRow: View {
    let comparison: Comparison
    let model: ObservationsModel
    let opener: ComparisonOpener

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: comparison.url == nil ? "square.on.square" : "link").foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 2) {
                Button(title) { opener.open(comparison) }
                    .buttonStyle(.link)
                    .disabled(comparison.openableItem == nil && comparison.url == nil)
                    .accessibilityIdentifier("comparison.\(comparison.id)")
                if let detail {
                    Text(detail).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
                if let note = comparison.note {
                    Text(note).font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer(minLength: 8)
            Menu {
                Picker(
                    ObservationsText.relation,
                    selection: Binding(
                        get: { comparison.relation },
                        set: { relation in Task { await model.setRelation(relation, of: comparison.id) } })
                ) {
                    ForEach(Comparison.relations, id: \.self) { Text(ObservationsText.relationName($0)).tag($0) }
                }
                Divider()
                Button(ObservationsText.remove, role: .destructive) { Task { await model.remove(comparison.id) } }
            } label: {
                Image(systemName: "ellipsis.circle")
            }
            .menuStyle(.borderlessButton)
            .fixedSize()
            .accessibilityIdentifier("comparison.menu.\(comparison.id)")
        }
        .font(.callout)
    }

    private var title: String {
        switch comparison.target {
        case let .item(_, title, _, state): state == .gone ? ObservationsText.gone : title ?? ObservationsText.untitled
        case let .url(url): url.host() ?? url.absoluteString
        }
    }

    private var detail: String? {
        switch comparison.target {
        case let .item(_, _, _, state): state == .inTrash ? ObservationsText.inTrash : nil
        case let .url(url): url.absoluteString
        }
    }
}

/// "Compare with…": a saved item (searched by title or site) or a web address, typed same variant,
/// alternative or comparable, with an optional note.
private struct CompareSheet: View {
    enum Mode: Hashable {
        case item, address
    }

    let model: ObservationsModel
    @Environment(\.dismiss) private var dismiss
    @State private var mode = Mode.item
    @State private var query = ""
    @State private var candidates: [ComparisonCandidate] = []
    @State private var picked: EntityID?
    @State private var address = ""
    @State private var relation = LinkRelation.comparable
    @State private var note = ""
    @State private var addressError = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(ObservationsText.compareWith).font(.headline)
            Picker("", selection: $mode) {
                Text(ObservationsText.savedItem).tag(Mode.item)
                Text(ObservationsText.webAddress).tag(Mode.address)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .accessibilityIdentifier("compare.mode")
            switch mode {
            case .item:
                TextField(ObservationsText.searchLibrary, text: $query)
                    .textFieldStyle(.roundedBorder)
                    .accessibilityIdentifier("compare.search")
                List(candidates, selection: $picked) { candidate in
                    VStack(alignment: .leading) {
                        Text(candidate.title ?? ObservationsText.untitled)
                        if let domain = candidate.sourceDomain {
                            Text(domain).font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .tag(candidate.id)
                }
                .frame(minHeight: 180)
                .overlay {
                    if candidates.isEmpty { Text(ObservationsText.noMatches).foregroundStyle(.secondary) }
                }
                .accessibilityIdentifier("compare.candidates")
            case .address:
                TextField(ObservationsText.addressPlaceholder, text: $address)
                    .textFieldStyle(.roundedBorder)
                    .accessibilityIdentifier("compare.address")
                if addressError {
                    Text(ObservationsText.error(.invalidURL)).font(.caption).foregroundStyle(.orange)
                }
            }
            Picker(ObservationsText.relation, selection: $relation) {
                ForEach(Comparison.relations, id: \.self) { Text(ObservationsText.relationName($0)).tag($0) }
            }
            .accessibilityIdentifier("compare.relation")
            TextField(ObservationsText.note, text: $note)
                .textFieldStyle(.roundedBorder)
            HStack {
                Spacer()
                Button(ObservationsText.cancel, role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(ObservationsText.add) { Task { await add() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(mode == .item ? picked == nil : address.trimmingCharacters(in: .whitespaces).isEmpty)
                    .accessibilityIdentifier("compare.confirm")
            }
        }
        .padding(20)
        .frame(width: 440)
        .task(id: query) { candidates = await model.candidates(matching: query) }
    }

    private func add() async {
        let saved: Bool
        switch mode {
        case .item:
            guard let picked else { return }
            saved = await model.compare(with: picked, relation: relation, note: note)
        case .address:
            saved = await model.compare(withAddress: address, relation: relation, note: note)
            addressError = model.writeError == .invalidURL
        }
        if saved { dismiss() }
    }
}
