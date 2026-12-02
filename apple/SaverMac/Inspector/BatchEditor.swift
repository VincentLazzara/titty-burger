import Foundation
import SaverCore

/// The edits of the inspector, for one item or many (LIB-08: "edit common fields across a
/// selected group"): tags and collections added and removed, favorite, archive. Each edit is
/// one local transaction over every item, so it syncs as one batch.
@MainActor
struct BatchEditor {
    /// A tag or collection and how many of the items have it.
    struct Membership<ID: Hashable>: Identifiable, Equatable {
        let id: ID
        let name: String
        let count: Int
        let total: Int

        var onAll: Bool { count == total }
    }

    /// A flag over the items: on for all, off for all, or mixed.
    enum Flag: Equatable {
        case on, off, mixed
    }

    let library: LibraryModel
    let items: [ItemSnapshot]
    /// Called with the error when a write fails.
    var onError: (any Error) -> Void = { _ in }

    var ids: [EntityID] { items.map(\.id) }
    private var engine: SyncEngine { library.engine }
    private var contents: LibraryContents { library.contents }

    // MARK: - Reads

    /// Every tag of the items, with the library's spelling, sorted by name.
    var tags: [Membership<String>] {
        var counts: [String: Int] = [:]
        for item in items {
            for norm in contents.tagsByItem[item.id] ?? [] { counts[norm, default: 0] += 1 }
        }
        let names = Dictionary(contents.tags.map { ($0.norm, $0.display) }) { first, _ in first }
        return counts.map { Membership(id: $0.key, name: names[$0.key] ?? $0.key, count: $0.value, total: items.count) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    /// Every live collection of the items, in sidebar order. A membership in a deleted
    /// collection is not shown.
    var collections: [Membership<EntityID>] {
        var counts: [EntityID: Int] = [:]
        for item in items {
            for id in contents.collectionsByItem[item.id] ?? [] { counts[id, default: 0] += 1 }
        }
        return contents.collections.compactMap { entry in
            counts[entry.id].map { Membership(id: entry.id, name: entry.name, count: $0, total: items.count) }
        }
    }

    /// Live collections, each parent followed by its subcollections, for the Add menu.
    var allCollections: [CollectionEntry] { contents.collections }

    var favorite: Flag { flag(\.favorite) }
    var archived: Flag { flag(\.archived) }

    private func flag(_ key: KeyPath<Item, Bool>) -> Flag {
        let on = items.filter { $0.item[keyPath: key] }.count
        return on == 0 ? .off : on == items.count ? .on : .mixed
    }

    // MARK: - Writes

    func addTag(_ text: String) async {
        let tag = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !TagNormalization.normalize(tag).isEmpty else { return }
        await run { [ids] engine in try await engine.updateTags(itemIDs: ids, add: [tag], remove: []) }
    }

    func removeTag(_ norm: String) async {
        await run { [ids] engine in try await engine.updateTags(itemIDs: ids, add: [], remove: [norm]) }
    }

    func addCollection(_ id: EntityID) async {
        await run { [ids] engine in try await engine.setMembership(true, itemIDs: ids, collectionID: id) }
    }

    func removeCollection(_ id: EntityID) async {
        await run { [ids] engine in try await engine.setMembership(false, itemIDs: ids, collectionID: id) }
    }

    func setFavorite(_ value: Bool) async {
        await run { [ids] engine in try await engine.setFavorite(value, itemIDs: ids) }
    }

    func setArchived(_ value: Bool) async {
        await run { [ids] engine in try await engine.setArchived(value, itemIDs: ids) }
    }

    private func run(_ write: @Sendable (SyncEngine) async throws -> Void) async {
        do {
            try await write(engine)
        } catch {
            SaverLog.failure(.store, "inspector_edit_failed", error)
            onError(error)
        }
    }
}
