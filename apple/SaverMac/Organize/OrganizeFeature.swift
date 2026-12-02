import AppKit
import Observation
import SaverCore
import SwiftUI

/// Quick organization (LIB-06): single keys while the grid has focus, and the same entries in the
/// grid's context menu. Each acts on the selected items that the grid shows, so a batch
/// selection changes every item. C files them in a collection, F and E switch favorite and
/// archived, T adds or removes tags, Delete moves them to Trash.
///
/// Writes go through `SyncEngine`: membership rows (`item_collections`, `item_tags`), the
/// last-writer-wins fields `favorite` and `archived`, and the `delete` op. C and T open a sheet
/// first (`OrganizePromptHost`, shown through the `accessory` hook).
@MainActor
@Observable
final class OrganizeFeature: LibraryFeature {
    /// The open prompt of each library window, by its browser.
    private var prompts: [ObjectIdentifier: OrganizePrompt] = [:]
    /// The last write a command started. Tests await it.
    @ObservationIgnored private(set) var running: Task<Void, Never>?

    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        guard context.browser.destination != .trash else { return [] }
        let selected = context.selectedItems
        let browser = context.browser
        let actions = OrganizeActions(engine: context.engine)
        let favorites = !selected.isEmpty && selected.allSatisfy(\.item.favorite)
        let archived = !selected.isEmpty && selected.allSatisfy(\.item.archived)
        return [
            LibraryCommand(
                id: "organize.collection", title: String(localized: "Add to Collection…", table: "Organize"),
                systemImage: "folder.badge.plus", shortcut: LibraryShortcut("c")
            ) { [weak self] items in
                self?.present(.collection(items.map(\.id)), for: browser)
            },
            LibraryCommand(
                id: "organize.favorite",
                title: favorites
                    ? String(localized: "Remove from Favorites", table: "Organize")
                    : String(localized: "Add to Favorites", table: "Organize"),
                systemImage: favorites ? "star.slash" : "star", shortcut: LibraryShortcut("f")
            ) { [weak self] items in
                self?.run(browser) { try await actions.toggleFavorite(items) }
            },
            LibraryCommand(
                id: "organize.tag", title: String(localized: "Tags…", table: "Organize"), systemImage: "number",
                shortcut: LibraryShortcut("t")
            ) { [weak self] items in
                self?.present(.tag(items.map(\.id)), for: browser)
            },
            LibraryCommand(
                id: "organize.archive",
                title: archived
                    ? String(localized: "Unarchive", table: "Organize")
                    : String(localized: "Archive", table: "Organize"),
                systemImage: archived ? "tray.and.arrow.up" : "archivebox", shortcut: LibraryShortcut("e")
            ) { [weak self] items in
                self?.run(browser) { try await actions.toggleArchived(items) }
            },
            LibraryCommand(
                id: "organize.trash", title: String(localized: "Move to Trash", table: "Organize"),
                systemImage: "trash", shortcut: LibraryShortcut(.delete), destructive: true
            ) { [weak self] items in
                self?.run(browser) { try await actions.moveToTrash(items) }
            },
        ]
    }

    func accessory(_ context: LibraryContext) -> AnyView? {
        AnyView(OrganizePromptHost(feature: self, context: context))
    }

    // MARK: - Prompts

    func prompt(for browser: LibraryBrowser) -> OrganizePrompt? {
        prompts[ObjectIdentifier(browser)]
    }

    func present(_ prompt: OrganizePrompt?, for browser: LibraryBrowser) {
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
                SaverLog.failure(.store, "organize_failed", error)
                self?.present(.failure, for: browser)
            }
        }
    }
}

/// What C and T ask before they change the items, or the alert after a failed write.
enum OrganizePrompt: Identifiable, Equatable {
    case collection([EntityID])
    case tag([EntityID])
    case failure

    var id: String {
        switch self {
        case let .collection(ids): "collection-" + ids.map(\.string).joined(separator: ",")
        case let .tag(ids): "tag-" + ids.map(\.string).joined(separator: ",")
        case .failure: "failure"
        }
    }
}

/// The organization writes behind the commands, on the account's engine.
struct OrganizeActions {
    let engine: SyncEngine

    /// F: every item becomes a favorite, or, when every item already is one, none is.
    func toggleFavorite(_ items: [ItemSnapshot]) async throws {
        guard !items.isEmpty else { return }
        try await engine.setFavorite(!items.allSatisfy(\.item.favorite), itemIDs: items.map(\.id))
    }

    /// E: every item is archived, or, when every item already is, none is. Archived items leave
    /// Inbox; unarchived items in no collection return to it.
    func toggleArchived(_ items: [ItemSnapshot]) async throws {
        guard !items.isEmpty else { return }
        try await engine.setArchived(!items.allSatisfy(\.item.archived), itemIDs: items.map(\.id))
    }

    /// Delete: the `delete` op, in one transaction. Items stay in Trash 30 days.
    func moveToTrash(_ items: [ItemSnapshot]) async throws {
        guard !items.isEmpty else { return }
        try await engine.moveToTrash(itemIDs: items.map(\.id))
    }

    /// Adds every item to the collection, or removes every item from it, in one batch. A remove
    /// tombstones the adds this Mac holds, so an add made on another device at the same time stays.
    func setMembership(_ itemIDs: [EntityID], collection: EntityID, member: Bool) async throws {
        guard !itemIDs.isEmpty else { return }
        try await engine.setMembership(member, itemIDs: itemIDs, collectionID: collection)
    }

    /// Adds a user tag to the items that do not have it yet. False when the name is empty after
    /// normalization (`02`: such a tag is invalid).
    @discardableResult
    func addTag(_ name: String, to itemIDs: [EntityID], existing: [EntityID: Set<String>]) async throws -> Bool {
        let display = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let norm = TagNormalization.normalize(display)
        guard !norm.isEmpty else { return false }
        for id in itemIDs where !(existing[id]?.contains(norm) ?? false) {
            try await engine.addTag(itemID: id, tag: display)
        }
        return true
    }

    /// Tombstones every live row of the tag on the items, rule rows included.
    func removeTag(_ norm: String, from itemIDs: [EntityID]) async throws {
        for id in itemIDs { try await engine.removeTag(itemID: id, tag: norm) }
    }
}
