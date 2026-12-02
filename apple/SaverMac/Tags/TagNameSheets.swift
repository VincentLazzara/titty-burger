import AppKit
import Observation
import SaverCore
import SwiftUI

/// Rename, merge and delete of a tag name (LIB-03). Each is one batch (`SyncEngine+Tags`):
/// tombstones for the old rows and adds for the new name, in one local transaction.
@MainActor
@Observable
final class TagNameModel {
    let engine: SyncEngine
    let norm: String
    private(set) var state = TagState()
    private(set) var rules: [TagRule] = []
    var name = ""
    /// Merge: the names to merge into, filtered by `name`.
    var target: String?
    var message: String?

    init(engine: SyncEngine, norm: String) {
        self.engine = engine
        self.norm = norm
    }

    func load() async {
        do {
            state = try await engine.tagState()
            rules = try await engine.rules(adding: norm)
            if name.isEmpty { name = current?.display ?? norm }
        } catch {
            message = TagText.error(error)
        }
    }

    var current: TagName? { state.names.first { $0.norm == norm } }
    var display: String { current?.display ?? norm }
    var itemCount: Int { current?.count ?? 0 }

    /// Rename: the other tag that already has the new name, so the rename merges into it.
    var existing: TagName? {
        let typed = TagNormalization.normalize(name)
        return typed == norm ? nil : state.names.first { $0.norm == typed }
    }

    var canRename: Bool {
        let typed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return !TagNormalization.normalize(typed).isEmpty && typed != display
    }

    /// Merge: the other names, filtered by the search text in `name`.
    var mergeTargets: [TagName] {
        let others = state.names.filter { $0.norm != norm }
        let typed = TagNormalization.normalize(name)
        guard !typed.isEmpty, typed != norm else { return others }
        return others.filter { $0.norm.contains(typed) }
    }

    func rename() async -> Bool {
        do {
            try await engine.renameTag(norm, to: name)
            return true
        } catch {
            message = TagText.error(error)
            return false
        }
    }

    func merge() async -> Bool {
        guard let target, let into = state.names.first(where: { $0.norm == target }) else { return false }
        do {
            try await engine.mergeTags([norm], into: into.display)
            return true
        } catch {
            message = TagText.error(error)
            return false
        }
    }

    func delete(deletingRules: Bool) async -> Bool {
        do {
            try await engine.deleteTag(norm, deletingRules: deletingRules)
            return true
        } catch {
            message = TagText.error(error)
            return false
        }
    }
}

struct TagRenameSheet: View {
    @State var model: TagNameModel
    /// Called with the new `tag_norm` after a rename, or nil on Cancel.
    let finish: (String?) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(String(localized: "Rename the tag “\(model.display)”", table: "Tags")).font(.headline)
            TextField(String(localized: "New name", table: "Tags"), text: $model.name)
                .textFieldStyle(.roundedBorder)
                .onSubmit { Task { await rename() } }
                .accessibilityIdentifier("tags.rename.name")
            Group {
                Text(String(localized: "The new name goes on all \(model.itemCount) items with this tag.", table: "Tags"))
                if let existing = model.existing {
                    Text(String(localized: "A tag named “\(existing.display)” exists. The two tags become one.", table: "Tags"))
                        .accessibilityIdentifier("tags.rename.merges")
                }
                if !model.rules.isEmpty {
                    Text(String(localized: "Rules that add this tag add the new name from now on.", table: "Tags"))
                }
            }
            .font(.callout)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
            if let message = model.message { Text(message).font(.caption).foregroundStyle(.red) }
            HStack {
                Spacer()
                Button(String(localized: "Cancel", table: "Tags")) { finish(nil) }
                    .keyboardShortcut(.cancelAction)
                Button(String(localized: "Rename", table: "Tags")) { Task { await rename() } }
                    .disabled(!model.canRename)
                    .accessibilityIdentifier("tags.rename.confirm")
            }
        }
        .padding(20)
        .frame(width: 400)
        .task { await model.load() }
    }

    private func rename() async {
        guard model.canRename, await model.rename() else { return }
        finish(TagNormalization.normalize(model.name))
    }
}

struct TagMergeSheet: View {
    @State var model: TagNameModel
    /// Called with the target's `tag_norm` after a merge, or nil on Cancel.
    let finish: (String?) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(String(localized: "Merge “\(model.display)” into another tag", table: "Tags")).font(.headline)
            TextField(String(localized: "Find a tag", table: "Tags"), text: $model.name)
                .textFieldStyle(.roundedBorder)
                .accessibilityIdentifier("tags.merge.search")
            List(model.mergeTargets, id: \.norm, selection: $model.target) { name in
                HStack {
                    Text(name.display)
                    Spacer()
                    Text(name.count, format: .number).foregroundStyle(.secondary)
                }
                .tag(name.norm)
                .accessibilityIdentifier("tags.merge.target.\(name.norm)")
            }
            .frame(height: 180)
            Text(String(localized: "The \(model.itemCount) items with “\(model.display)” get the chosen tag instead.", table: "Tags"))
                .font(.callout)
                .foregroundStyle(.secondary)
            if let message = model.message { Text(message).font(.caption).foregroundStyle(.red) }
            HStack {
                Spacer()
                Button(String(localized: "Cancel", table: "Tags")) { finish(nil) }
                    .keyboardShortcut(.cancelAction)
                Button(String(localized: "Merge", table: "Tags")) {
                    Task {
                        let target = model.target
                        if await model.merge() { finish(target) }
                    }
                }
                .disabled(model.target == nil)
                .accessibilityIdentifier("tags.merge.confirm")
            }
        }
        .padding(20)
        .frame(width: 400)
        .task {
            await model.load()
            model.name = ""
        }
    }
}

/// Sheets on the library window. Tag commands come from context menus, which have no SwiftUI
/// presentation state, so each sheet is its own window.
@MainActor
enum TagSheets {
    /// Shows `content` as a sheet of the frontmost window; `content` gets the close action.
    static func present<Content: View>(_ content: (@escaping () -> Void) -> Content) {
        guard let parent = NSApp.keyWindow ?? NSApp.mainWindow else { return }
        let sheet = NSWindow(contentRect: .zero, styleMask: [.titled], backing: .buffered, defer: false)
        sheet.isReleasedWhenClosed = false
        let close: () -> Void = { [weak parent, weak sheet] in
            guard let sheet else { return }
            if let parent { parent.endSheet(sheet) } else { sheet.close() }
        }
        sheet.contentViewController = NSHostingController(rootView: content(close))
        parent.beginSheet(sheet)
    }

    static func editTags(_ itemIDs: [EntityID], engine: SyncEngine) {
        guard !itemIDs.isEmpty else { return }
        present { close in TagEditorSheet(engine: engine, itemIDs: itemIDs, close: close) }
    }

    static func rules(engine: SyncEngine) {
        present { close in TagRulesView(engine: engine, close: close) }
    }

    static func rename(_ norm: String, context: LibraryContext) {
        let browser = context.browser
        present { close in
            TagRenameSheet(model: TagNameModel(engine: context.engine, norm: norm)) { renamed in
                close()
                if let renamed, browser.destination == .tag(norm) { browser.destination = .tag(renamed) }
            }
        }
    }

    static func merge(_ norm: String, context: LibraryContext) {
        let browser = context.browser
        present { close in
            TagMergeSheet(model: TagNameModel(engine: context.engine, norm: norm)) { target in
                close()
                if let target, browser.destination == .tag(norm) { browser.destination = .tag(target) }
            }
        }
    }

    /// "Delete the tag?" with the item count; when rules add the tag, a second button also
    /// deletes them.
    static func delete(_ norm: String, context: LibraryContext) {
        let browser = context.browser
        let model = TagNameModel(engine: context.engine, norm: norm)
        Task { @MainActor in
            await model.load()
            guard let window = NSApp.keyWindow ?? NSApp.mainWindow else { return }
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = String(localized: "Delete the tag “\(model.display)”?", table: "Tags")
            var info = String(localized: "The tag is removed from \(model.itemCount) items. The items stay in your library.", table: "Tags")
            if !model.rules.isEmpty {
                info += " " + String(localized: "\(model.rules.count) rules add this tag to new saves.", table: "Tags")
            }
            alert.informativeText = info
            alert.addButton(withTitle: String(localized: "Delete Tag", table: "Tags"))
            if !model.rules.isEmpty {
                alert.addButton(withTitle: String(localized: "Delete Tag and Rules", table: "Tags"))
            }
            alert.addButton(withTitle: String(localized: "Cancel", table: "Tags"))
            let ruleButton = model.rules.isEmpty ? nil : NSApplication.ModalResponse.alertSecondButtonReturn
            alert.beginSheetModal(for: window) { response in
                guard response == .alertFirstButtonReturn || response == ruleButton else { return }
                Task { @MainActor in
                    if await model.delete(deletingRules: response == ruleButton), browser.destination == .tag(norm) {
                        browser.destination = .all
                    }
                }
            }
        }
    }
}

/// "Edit Tags…" for the selected items.
struct TagEditorSheet: View {
    let engine: SyncEngine
    let itemIDs: [EntityID]
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(
                itemIDs.count == 1
                    ? String(localized: "Tags", table: "Tags")
                    : String(localized: "Tags of \(itemIDs.count) items", table: "Tags")
            )
            .font(.headline)
            TagField(engine: engine, itemIDs: itemIDs)
            HStack {
                Spacer()
                Button(String(localized: "Done", table: "Tags"), action: close)
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("tags.done")
            }
        }
        .padding(20)
        .frame(width: 420)
        .accessibilityElement(children: .contain)  // its children keep their own identifiers
        .accessibilityIdentifier("tags.editor")
    }
}
