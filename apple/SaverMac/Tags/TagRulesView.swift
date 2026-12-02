import GRDB
import Observation
import SaverCore
import SwiftUI

/// The rule being written in the editor: a new rule (`id` nil) or a copy of one to change.
struct TagRuleDraft: Equatable {
    var id: EntityID?
    var kind: TagRuleMatch = .domain
    var domain = ""
    var type: ItemType = .image
    var collection: EntityID?
    var tag = ""

    init() {}

    init(_ rule: TagRule) {
        id = rule.id
        kind = rule.matchKind
        tag = rule.tag
        switch rule.matchKind {
        case .type: type = ItemType(rawValue: rule.matchValue)
        case .collection: collection = EntityID(rule.matchValue)
        default: domain = rule.matchValue
        }
    }

    var value: String {
        switch kind {
        case .type: type.rawValue
        case .collection: collection?.string ?? ""
        default: domain
        }
    }
}

/// The rule editor (LIB-03): rules by website, type or collection, each adding one tag. Rules
/// apply to items saved, or added to the collection, after the rule exists.
@MainActor
@Observable
final class TagRulesModel {
    let engine: SyncEngine
    private(set) var state = TagState()
    var draft = TagRuleDraft()
    var message: String?
    private var task: Task<Void, Never>?

    init(engine: SyncEngine) {
        self.engine = engine
    }

    var rules: [TagRule] { state.liveRules }

    func start() {
        guard task == nil else { return }
        let observation = ValueObservation.tracking { db in try TagQuery.state(db) }
        let pool = engine.store.pool
        task = Task { [weak self] in
            do {
                for try await value in observation.values(in: pool) { self?.state = value }
            } catch {
                SaverLog.failure(.store, "tag_rules_observation_failed", error)
            }
        }
    }

    func stop() {
        task?.cancel()
        task = nil
    }

    func edit(_ rule: TagRule) {
        draft = TagRuleDraft(rule)
        message = nil
    }

    func cancelEdit() {
        draft = TagRuleDraft()
        message = nil
    }

    /// Adds the draft as a new rule or saves the changed rule. False when nothing was saved.
    @discardableResult
    func save() async -> Bool {
        do {
            if let id = draft.id {
                try await engine.updateTagRule(id, kind: draft.kind, value: draft.value, tag: draft.tag)
            } else {
                try await engine.createTagRule(kind: draft.kind, value: draft.value, tag: draft.tag)
            }
            draft = TagRuleDraft()
            message = nil
            return true
        } catch {
            message = TagText.error(error)
            return false
        }
    }

    func setEnabled(_ rule: TagRule, _ enabled: Bool) async {
        do {
            try await engine.updateTagRule(rule.id, enabled: enabled)
        } catch {
            message = TagText.error(error)
        }
    }

    func delete(_ rule: TagRule) async {
        do {
            try await engine.deleteTagRule(rule.id)
            if draft.id == rule.id { draft = TagRuleDraft() }
        } catch {
            message = TagText.error(error)
        }
    }
}

struct TagRulesView: View {
    @State private var model: TagRulesModel
    let close: () -> Void

    init(engine: SyncEngine, close: @escaping () -> Void) {
        _model = State(initialValue: TagRulesModel(engine: engine))
        self.close = close
    }

    init(model: TagRulesModel, close: @escaping () -> Void) {
        _model = State(initialValue: model)
        self.close = close
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(String(localized: "Tag Rules", table: "Tags")).font(.title3.bold())
            Text(
                String(
                    localized: """
                        A rule adds a tag when you save an item from a website or of a type, or when you add an item \
                        to a collection. Rules do not change items that are already in your library. Tags from rules \
                        show “Added by rule”, and you can remove them like any tag.
                        """, table: "Tags")
            )
            .font(.callout)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            ruleList
            ruleForm
            HStack {
                Spacer()
                Button(String(localized: "Done", table: "Tags"), action: close)
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("tags.rules.done")
            }
        }
        .padding(20)
        .frame(width: 540)
        .onAppear { model.start() }
        .onDisappear { model.stop() }
        .accessibilityElement(children: .contain)  // its children keep their own identifiers
        .accessibilityIdentifier("tags.rules.editor")
    }

    @ViewBuilder private var ruleList: some View {
        if model.rules.isEmpty {
            Text(String(localized: "No rules yet.", table: "Tags"))
                .foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, minHeight: 60)
        } else {
            List(model.rules) { rule in
                HStack(spacing: 10) {
                    Toggle(
                        String(localized: "On", table: "Tags"),
                        isOn: Binding(get: { rule.enabled }, set: { value in Task { await model.setEnabled(rule, value) } })
                    )
                    .labelsHidden()
                    .accessibilityIdentifier("tags.rule.enabled.\(rule.id)")
                    VStack(alignment: .leading, spacing: 1) {
                        Text(TagText.condition(rule, state: model.state))
                        Text(String(localized: "Adds the tag “\(rule.tag)”", table: "Tags"))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .opacity(rule.enabled ? 1 : 0.5)
                    Spacer()
                    Button(String(localized: "Edit", table: "Tags")) { model.edit(rule) }
                        .accessibilityIdentifier("tags.rule.edit.\(rule.id)")
                    Button(role: .destructive) {
                        Task { await model.delete(rule) }
                    } label: {
                        Image(systemName: "trash")
                    }
                    .help(String(localized: "Delete rule", table: "Tags"))
                    .accessibilityLabel(String(localized: "Delete rule", table: "Tags"))
                    .accessibilityIdentifier("tags.rule.delete.\(rule.id)")
                }
                .accessibilityElement(children: .contain)  // its children keep their own identifiers
                .accessibilityIdentifier("tags.rule.\(rule.id)")
            }
            .frame(minHeight: 120, idealHeight: 180)
        }
    }

    private var ruleForm: some View {
        GroupBox(model.draft.id == nil ? String(localized: "New rule", table: "Tags") : String(localized: "Change rule", table: "Tags")) {
            Grid(alignment: .leading, horizontalSpacing: 10, verticalSpacing: 8) {
                GridRow {
                    Text(String(localized: "When", table: "Tags")).gridColumnAlignment(.trailing)
                    HStack {
                        Picker(String(localized: "When", table: "Tags"), selection: $model.draft.kind) {
                            Text(String(localized: "Website is", table: "Tags")).tag(TagRuleMatch.domain)
                            Text(String(localized: "Type is", table: "Tags")).tag(TagRuleMatch.type)
                            Text(String(localized: "Collection is", table: "Tags")).tag(TagRuleMatch.collection)
                        }
                        .labelsHidden()
                        .fixedSize()
                        .accessibilityIdentifier("tags.rule.kind")
                        valueControl
                    }
                }
                GridRow(alignment: .top) {
                    Text(String(localized: "Add tag", table: "Tags"))
                    VStack(alignment: .leading, spacing: 4) {
                        TextField(String(localized: "Tag name", table: "Tags"), text: $model.draft.tag)
                            .textFieldStyle(.roundedBorder)
                            .onSubmit { Task { await model.save() } }
                            .accessibilityIdentifier("tags.rule.tag")
                        let names = TagFieldModel.suggestions(for: model.draft.tag, names: model.state.names)
                            .filter { $0.norm != TagNormalization.normalize(model.draft.tag) }
                        if !names.isEmpty {
                            HStack {
                                ForEach(names.prefix(4), id: \.norm) { name in
                                    Button(name.display) { model.draft.tag = name.display }
                                        .buttonStyle(.link)
                                        .accessibilityIdentifier("tags.rule.suggestion.\(name.norm)")
                                }
                            }
                            .font(.caption)
                        }
                    }
                }
            }
            if let message = model.message {
                Text(message).font(.caption).foregroundStyle(.red).accessibilityIdentifier("tags.rule.message")
            }
            HStack {
                if model.draft.id != nil {
                    Button(String(localized: "Cancel", table: "Tags")) { model.cancelEdit() }
                }
                Spacer()
                Button(model.draft.id == nil ? String(localized: "Add Rule", table: "Tags") : String(localized: "Save Rule", table: "Tags")) {
                    Task { await model.save() }
                }
                .accessibilityIdentifier("tags.rule.save")
            }
            .padding(.top, 4)
        }
    }

    @ViewBuilder private var valueControl: some View {
        switch model.draft.kind {
        case .type:
            Picker(TagText.kind(.type), selection: $model.draft.type) {
                ForEach(TagText.types, id: \.self) { type in Text(TagText.typeName(type)).tag(type) }
            }
            .labelsHidden()
            .accessibilityIdentifier("tags.rule.type")
        case .collection:
            if model.state.liveCollections.isEmpty {
                Text(String(localized: "Create a collection first.", table: "Tags")).foregroundStyle(.secondary)
            } else {
                Picker(TagText.kind(.collection), selection: $model.draft.collection) {
                    Text(String(localized: "Choose a collection", table: "Tags")).tag(EntityID?.none)
                    ForEach(model.state.liveCollections) { collection in
                        Text(collection.parentId == nil ? collection.name : "– " + collection.name).tag(EntityID?.some(collection.id))
                    }
                }
                .labelsHidden()
                .accessibilityIdentifier("tags.rule.collection")
            }
        default:
            TextField(String(localized: "example.com", table: "Tags"), text: $model.draft.domain)
                .textFieldStyle(.roundedBorder)
                .accessibilityIdentifier("tags.rule.domain")
        }
    }
}
