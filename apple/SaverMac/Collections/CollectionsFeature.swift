import AppKit
import Observation
import SaverCore
import SwiftUI

/// Collections in the library window (LIB-02, DEC-03): the sidebar row menu of a collection
/// (rename, new subcollection, move up or down, move into another or to the top level, use for
/// new saves, merge, delete) and "New Collection" under the sidebar. Sheets and alerts open
/// through `CollectionPromptHost` (the `accessory` hook). Writes go through `SyncEngine`.
@MainActor
@Observable
final class CollectionsFeature: LibraryFeature {
    /// The open prompt of each library window, by its browser.
    private var prompts: [ObjectIdentifier: CollectionPrompt] = [:]
    /// The last write a command started. Tests await it.
    @ObservationIgnored private(set) var running: Task<Void, Never>?

    func sidebarCommands(_ destination: LibraryScope, context: LibraryContext) -> [LibraryCommand] {
        guard case let .collection(id) = destination,
            let entry = context.library.contents.collections.first(where: { $0.id == id })
        else { return [] }
        let browser = context.browser
        let actions = CollectionActions(engine: context.engine, browser: browser)
        let siblings = context.library.contents.collections.filter { $0.parentID == entry.parentID }
        let index = siblings.firstIndex(of: entry) ?? 0
        let hasChildren = context.library.contents.collections.contains { $0.parentID == id }
        let remembered = (try? context.engine.rememberedDestination()) == id
        var commands = [
            command("collections.new", "New Collection…", "folder.badge.plus") { [weak self] in
                self?.present(.create(parent: nil), for: browser)
            }
        ]
        if entry.parentID == nil {
            commands.append(
                command("collections.newSubcollection", "New Subcollection…", "folder.badge.plus") { [weak self] in
                    self?.present(.create(parent: id), for: browser)
                })
        }
        commands += [
            command("collections.rename", "Rename…", "pencil") { [weak self] in
                self?.present(.rename(id), for: browser)
            },
            command("collections.moveUp", "Move Up", "arrow.up", enabled: index > 0) { [weak self] in
                self?.run(browser) { try await actions.move(id, toIndex: index - 1) }
            },
            command("collections.moveDown", "Move Down", "arrow.down", enabled: index < siblings.count - 1) {
                [weak self] in
                self?.run(browser) { try await actions.move(id, toIndex: index + 1) }
            },
        ]
        if entry.parentID == nil {
            let targets = context.library.contents.collections.contains { $0.parentID == nil && $0.id != id }
            commands.append(
                command("collections.nest", "Move Into…", "folder", enabled: !hasChildren && targets) { [weak self] in
                    self?.present(.nest(id), for: browser)
                })
        } else {
            commands.append(
                command("collections.unnest", "Move to Top Level", "arrow.up.to.line") { [weak self] in
                    self?.run(browser) { try await actions.setParent(id, parentID: nil) }
                })
        }
        commands += [
            remembered
                ? command("collections.forget", "Stop Using for New Saves", "tray") { [weak self] in
                    self?.run(browser) { try await actions.remember(nil) }
                }
                : command("collections.remember", "Use for New Saves", "tray.and.arrow.down") { [weak self] in
                    self?.run(browser) { try await actions.remember(id) }
                },
            command(
                "collections.merge", "Merge Into…", "arrow.triangle.merge",
                enabled: context.library.contents.collections.count > 1
            ) { [weak self] in
                self?.present(.merge(id), for: browser)
            },
            command("collections.delete", "Delete…", "trash", destructive: true) { [weak self] in
                self?.present(.delete(id), for: browser)
            },
        ]
        return commands
    }

    func sidebarFooter(_ context: LibraryContext) -> AnyView? {
        let browser = context.browser
        return AnyView(
            Button {
                self.present(.create(parent: nil), for: browser)
            } label: {
                Label(String(localized: "New Collection", table: "Collections"), systemImage: "plus")
            }
            .buttonStyle(.borderless)
            .help(String(localized: "Create a collection", table: "Collections"))
            .accessibilityIdentifier("collections.new"))
    }

    func accessory(_ context: LibraryContext) -> AnyView? {
        AnyView(CollectionPromptHost(feature: self, context: context))
    }

    // MARK: - Prompts

    func prompt(for browser: LibraryBrowser) -> CollectionPrompt? {
        prompts[ObjectIdentifier(browser)]
    }

    func present(_ prompt: CollectionPrompt?, for browser: LibraryBrowser) {
        prompts[ObjectIdentifier(browser)] = prompt
    }

    /// Runs a write after the previous one. A failure shows an alert in that window.
    func run(_ browser: LibraryBrowser, _ write: @escaping @MainActor () async throws -> Void) {
        let previous = running
        running = Task { [weak self] in
            await previous?.value
            do {
                try await write()
            } catch {
                SaverLog.failure(.store, "collections_failed", error)
                self?.present(.failure(CollectionActions.message(for: error)), for: browser)
            }
        }
    }

    private func command(
        _ id: String, _ title: String.LocalizationValue, _ symbol: String, enabled: Bool = true,
        destructive: Bool = false, perform: @escaping () -> Void
    ) -> LibraryCommand {
        LibraryCommand(
            id: id, title: String(localized: title, table: "Collections"), systemImage: symbol,
            destructive: destructive, needsSelection: false, isEnabled: { _ in enabled }, perform: { _ in perform() })
    }
}

/// A sheet or alert of the collections feature.
enum CollectionPrompt: Identifiable, Equatable {
    case create(parent: EntityID?)
    case rename(EntityID)
    case nest(EntityID)
    case merge(EntityID)
    case delete(EntityID)
    case failure(String)

    var id: String {
        switch self {
        case let .create(parent): "create-\(parent?.string ?? "")"
        case let .rename(id): "rename-\(id)"
        case let .nest(id): "nest-\(id)"
        case let .merge(id): "merge-\(id)"
        case let .delete(id): "delete-\(id)"
        case let .failure(message): "failure-\(message)"
        }
    }

    /// Shown as a sheet; delete and failure are alerts.
    var isSheet: Bool {
        switch self {
        case .create, .rename, .nest, .merge: true
        case .delete, .failure: false
        }
    }
}

/// The collection writes behind the commands. After a merge or delete, a window that shows the
/// removed collection shows the target, or Inbox.
@MainActor
struct CollectionActions {
    let engine: SyncEngine
    let browser: LibraryBrowser?

    /// Creates the collection and shows it.
    @discardableResult
    func create(name: String, parentID: EntityID?) async throws -> EntityID {
        let id = try await engine.createCollection(name: name, parentID: parentID)
        await show(id)
        return id
    }

    func rename(_ id: EntityID, name: String) async throws {
        try await engine.renameCollection(id, name: name)
    }

    /// Moves the collection to `index` of its siblings without it (fractional `sort_key`).
    func move(_ id: EntityID, toIndex index: Int) async throws {
        try await engine.moveCollection(id, toIndex: index)
    }

    func setParent(_ id: EntityID, parentID: EntityID?) async throws {
        try await engine.setCollectionParent(id, parentID: parentID)
    }

    func merge(_ source: EntityID, into target: EntityID) async throws {
        try await engine.mergeCollection(source, into: target)
        if browser?.destination == .collection(source) { browser?.destination = .collection(target) }
    }

    func delete(_ id: EntityID) async throws {
        try await engine.deleteCollection(id)
        if browser?.destination == .collection(id) { browser?.destination = .inbox }
    }

    func remember(_ id: EntityID?) async throws {
        try await engine.rememberDestination(id)
    }

    /// Shows the collection once the window's library lists it: the browser leaves a collection
    /// that its library does not list. The store observer reloads the library within moments.
    private func show(_ id: EntityID) async {
        guard let browser else { return }
        for _ in 0..<100 {
            if browser.library.contents.collections.contains(where: { $0.id == id }) {
                browser.destination = .collection(id)
                return
            }
            await browser.library.reload()
            try? await Task.sleep(for: .milliseconds(20))
        }
    }

    /// What the failure alert says.
    static func message(for error: Error) -> String {
        switch error {
        case LibraryError.nestingTooDeep:
            String(
                localized:
                    "Collections nest one level: a subcollection can't hold collections, and a collection with subcollections can't go into another.",
                table: "Collections")
        case LibraryError.noSuchCollection:
            String(localized: "The collection was deleted, maybe on another device.", table: "Collections")
        case LibraryError.emptyName:
            String(localized: "Enter a name.", table: "Collections")
        case CollectionError.sameCollection:
            String(localized: "Choose another collection.", table: "Collections")
        default:
            String(localized: "Nothing changed. Try again.", table: "Collections")
        }
    }
}
