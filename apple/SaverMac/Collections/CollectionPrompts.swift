import SaverCore
import SwiftUI

/// Shows the sheet or alert that a collections command asked for in this window. Has no size: it
/// only anchors the presentations.
struct CollectionPromptHost: View {
    let feature: CollectionsFeature
    let context: LibraryContext

    var body: some View {
        Color.clear
            .frame(width: 0, height: 0)
            .sheet(item: sheet) { prompt in
                CollectionSheet(prompt: prompt, feature: feature, context: context)
            }
            .alert(alertTitle, isPresented: alertShown, presenting: alert) { prompt in
                if case let .delete(id) = prompt {
                    Button(String(localized: "Delete", table: "Collections"), role: .destructive) {
                        let actions = CollectionActions(engine: context.engine, browser: context.browser)
                        feature.run(context.browser) { try await actions.delete(id) }
                    }
                    Button(String(localized: "Cancel", table: "Collections"), role: .cancel) {}
                } else {
                    Button(String(localized: "OK", table: "Collections")) {}
                }
            } message: { prompt in
                Text(message(prompt))
            }
    }

    private var current: CollectionPrompt? { feature.prompt(for: context.browser) }

    private var sheet: Binding<CollectionPrompt?> {
        Binding(
            get: { current.flatMap { $0.isSheet ? $0 : nil } },
            set: { feature.present($0, for: context.browser) })
    }

    private var alert: CollectionPrompt? { current.flatMap { $0.isSheet ? nil : $0 } }

    private var alertShown: Binding<Bool> {
        Binding(
            get: { alert != nil },
            set: { if !$0, alert != nil { feature.present(nil, for: context.browser) } })
    }

    private var alertTitle: String {
        guard case let .delete(id) = alert else {
            return String(localized: "Couldn't change the collection", table: "Collections")
        }
        return String(localized: "Delete “\(name(id))”?", table: "Collections")
    }

    private func message(_ prompt: CollectionPrompt) -> String {
        switch prompt {
        case let .delete(id):
            let base = String(
                localized: "Its items stay in your library. Items that are in no other collection go back to Inbox.",
                table: "Collections")
            guard context.library.contents.collections.contains(where: { $0.parentID == id }) else { return base }
            return base + " " + String(localized: "Its subcollections move to the top level.", table: "Collections")
        case let .failure(message):
            return message
        default:
            return ""
        }
    }

    private func name(_ id: EntityID) -> String {
        context.library.contents.collections.first { $0.id == id }?.name ?? ""
    }
}

/// The sheet of one prompt: a name field for create and rename, the picker for move into and
/// merge (then a confirmation for merge).
private struct CollectionSheet: View {
    let prompt: CollectionPrompt
    let feature: CollectionsFeature
    let context: LibraryContext
    @Environment(\.dismiss) private var dismiss

    private var actions: CollectionActions { CollectionActions(engine: context.engine, browser: context.browser) }
    private var collections: [CollectionEntry] { context.library.contents.collections }

    var body: some View {
        switch prompt {
        case let .create(parent):
            CollectionNameSheet(
                title: parent == nil
                    ? String(localized: "New Collection", table: "Collections")
                    : String(localized: "New Subcollection in “\(name(parent))”", table: "Collections"),
                actionTitle: String(localized: "Create", table: "Collections"), initial: ""
            ) { name in
                feature.run(context.browser) { try await actions.create(name: name, parentID: parent) }
            }
        case let .rename(id):
            CollectionNameSheet(
                title: String(localized: "Rename Collection", table: "Collections"),
                actionTitle: String(localized: "Rename", table: "Collections"), initial: name(id)
            ) { name in
                feature.run(context.browser) { try await actions.rename(id, name: name) }
            }
        case let .nest(id):
            CollectionPicker(
                engine: context.engine, mode: .destination(allowsInbox: false),
                title: String(localized: "Move “\(name(id))” into", table: "Collections"), excluding: [id],
                topLevelOnly: true, allowsCreate: false,
                onPick: { parent in
                    guard let parent else { return }
                    feature.run(context.browser) { try await actions.setParent(id, parentID: parent) }
                }, onClose: { dismiss() })
        case let .merge(id):
            MergeSheet(source: id, sourceName: name(id), feature: feature, context: context)
        case .delete, .failure:
            EmptyView()
        }
    }

    private func name(_ id: EntityID?) -> String {
        collections.first { $0.id == id }?.name ?? ""
    }
}

/// A name for a new or renamed collection. Return saves; Escape cancels.
struct CollectionNameSheet: View {
    let title: String
    let actionTitle: String
    let onSave: (String) -> Void
    @State private var name: String
    @Environment(\.dismiss) private var dismiss

    init(title: String, actionTitle: String, initial: String, onSave: @escaping (String) -> Void) {
        self.title = title
        self.actionTitle = actionTitle
        self.onSave = onSave
        _name = State(initialValue: initial)
    }

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(title).font(.headline)
            TextField(String(localized: "Name", table: "Collections"), text: $name)
                .textFieldStyle(.roundedBorder)
                .onSubmit(save)
                .accessibilityIdentifier("collections.name")
            HStack {
                Spacer()
                Button(String(localized: "Cancel", table: "Collections")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(actionTitle, action: save)
                    .keyboardShortcut(.defaultAction)
                    .disabled(trimmed.isEmpty)
                    .accessibilityIdentifier("collections.save")
            }
        }
        .padding(16)
        .frame(width: 340)
    }

    private func save() {
        guard !trimmed.isEmpty else { return }
        onSave(trimmed)
        dismiss()
    }
}

/// Merge: pick the target, then confirm. Duplicates become one collection (DEC-03).
private struct MergeSheet: View {
    let source: EntityID
    let sourceName: String
    let feature: CollectionsFeature
    let context: LibraryContext
    @State private var target: CollectionEntry?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        if let target {
            VStack(alignment: .leading, spacing: 12) {
                Text(String(localized: "Merge “\(sourceName)” into “\(target.name)”?", table: "Collections"))
                    .font(.headline)
                Text(
                    String(
                        localized:
                            "Its items move to “\(target.name)”, and “\(sourceName)” is deleted. An item that is in both shows once.",
                        table: "Collections")
                )
                .fixedSize(horizontal: false, vertical: true)
                HStack {
                    Spacer()
                    Button(String(localized: "Cancel", table: "Collections")) { dismiss() }
                        .keyboardShortcut(.cancelAction)
                    Button(String(localized: "Merge", table: "Collections")) {
                        let actions = CollectionActions(engine: context.engine, browser: context.browser)
                        let source = source
                        let target = target.id
                        feature.run(context.browser) { try await actions.merge(source, into: target) }
                        dismiss()
                    }
                    .keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("collections.confirmMerge")
                }
            }
            .padding(16)
            .frame(width: 380)
        } else {
            CollectionPicker(
                engine: context.engine, mode: .destination(allowsInbox: false),
                title: String(localized: "Merge “\(sourceName)” into", table: "Collections"), excluding: [source],
                allowsCreate: false, closesOnPick: false,
                onPick: { id in target = context.library.contents.collections.first { $0.id == id } },
                onClose: { dismiss() })
        }
    }
}
