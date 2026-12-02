import Foundation
import SaverCore

/// The Mac sidebar uses SaverCore's `LibraryScope`, the list the iPhone app uses too (LIB-01,
/// DEC-03). These predicates match `LibraryQuery.items` (`MacLibraryFlowTests` compares them);
/// they run in memory so a sidebar change needs no read.
extension LibraryScope {
    /// The fixed entries, in sidebar order: library, then types.
    static let library: [LibraryScope] = [.inbox, .all, .favorites]
    static let types: [LibraryScope] = LibraryCategory.allCases.map { .category($0) }
    /// Views of things to buy that are not library items (WP-6.5 onward).
    static let shopping: [LibraryScope] = [.auctions, .plan]

    /// Whether `snapshot` belongs here. Every scope except Trash shows live items only.
    func contains(_ snapshot: ItemSnapshot, in contents: LibraryContents) -> Bool {
        if case .trash = self { return snapshot.inTrash }
        guard !snapshot.inTrash, self != .auctions, self != .plan else { return false }
        let item = snapshot.item
        switch self {
        case .inbox:
            return !item.archived && (contents.collectionsByItem[item.id]?.isEmpty ?? true)
        case .all, .trash:
            return true
        case .auctions, .plan:
            return false
        case .favorites:
            return item.favorite
        case let .category(category):
            return category.types.contains(item.type)
                || (category.includesReadingRows && contents.readable.contains(item.id))
        case let .collection(id):
            guard let memberships = contents.collectionsByItem[item.id] else { return false }
            return !memberships.isDisjoint(with: contents.collectionFamily(id))
        case let .tag(norm):
            return contents.tagsByItem[item.id]?.contains(norm) ?? false
        }
    }

    /// The items shown here: newest first, or for Trash the most recently deleted first.
    func filter(_ contents: LibraryContents) -> [ItemSnapshot] {
        if case let .collection(id) = self {
            let family = contents.collectionFamily(id)
            return contents.items.filter { snapshot in
                !snapshot.inTrash && !(contents.collectionsByItem[snapshot.id]?.isDisjoint(with: family) ?? true)
            }
        }
        if case .all = self { return contents.items.filter { !$0.inTrash } }
        let items = contents.items.filter { contains($0, in: contents) }
        guard case .trash = self else { return items }
        return items.sorted { lhs, rhs in
            let left = lhs.item.deletedAt ?? .distantPast
            let right = rhs.item.deletedAt ?? .distantPast
            return left != right ? left > right : lhs.id.string > rhs.id.string
        }
    }

    /// Item counts for every sidebar entry, from one pass over the items.
    static func counts(_ contents: LibraryContents) -> [LibraryScope: Int] {
        let parents = Dictionary(uniqueKeysWithValues: contents.collections.map { ($0.id, $0.parentID) })
        var category: [ItemType: LibraryCategory] = [:]
        for kind in LibraryCategory.allCases {
            for type in kind.types { category[type] = kind }
        }
        var all = 0
        var inbox = 0
        var favorites = 0
        var trash = 0
        var byCategory: [LibraryCategory: Int] = [:]
        var byCollection: [EntityID: Int] = [:]
        var byTag: [String: Int] = [:]
        for snapshot in contents.items {
            let item = snapshot.item
            if item.deletedAt != nil {
                trash += 1
                continue
            }
            all += 1
            if item.favorite { favorites += 1 }
            let memberships = contents.collectionsByItem[item.id]
            if !item.archived && (memberships?.isEmpty ?? true) { inbox += 1 }
            let kind = category[item.type]
            if let kind { byCategory[kind, default: 0] += 1 }
            if kind != .reading && contents.readable.contains(item.id) { byCategory[.reading, default: 0] += 1 }
            if let memberships {
                var collections = Set<EntityID>()
                for id in memberships where parents.keys.contains(id) {
                    collections.insert(id)
                    if let parent = parents[id] ?? nil, parents.keys.contains(parent) { collections.insert(parent) }
                }
                for id in collections { byCollection[id, default: 0] += 1 }
            }
            for tag in contents.tagsByItem[item.id] ?? [] { byTag[tag, default: 0] += 1 }
        }
        var counts: [LibraryScope: Int] = [.all: all, .inbox: inbox, .favorites: favorites, .trash: trash]
        for (kind, count) in byCategory { counts[.category(kind)] = count }
        for (id, count) in byCollection { counts[.collection(id)] = count }
        for (tag, count) in byTag { counts[.tag(tag)] = count }
        return counts
    }

    /// The title of a fixed entry; collections and tags show their names.
    var title: String {
        switch self {
        case .inbox: String(localized: "Inbox", table: "Library")
        case .all: String(localized: "All", table: "Library")
        case .favorites: String(localized: "Favorites", table: "Library")
        case .trash: String(localized: "Trash", table: "Library")
        case .auctions: String(localized: "Auctions", table: "Library")
        case .plan: String(localized: "Priority List", table: "Library")
        case .collection: String(localized: "Collection", table: "Library")
        case .tag: String(localized: "Tag", table: "Library")
        case let .category(category):
            switch category {
            case .quickNotes: String(localized: "Quick notes", table: "Library")
            case .bookmarks: String(localized: "Bookmarks", table: "Library")
            case .links: String(localized: "Links", table: "Library")
            case .images: String(localized: "Images", table: "Library")
            case .ideas: String(localized: "Ideas", table: "Library")
            case .items: String(localized: "Items", table: "Library")
            case .reading: String(localized: "Reading", table: "Library")
            case .files: String(localized: "Files", table: "Library")
            }
        }
    }

    var systemImage: String {
        switch self {
        case .inbox: "tray"
        case .all: "square.grid.2x2"
        case .favorites: "star"
        case .trash: "trash"
        case .auctions: "hammer"
        case .plan: "list.number"
        case .collection: "folder"
        case .tag: "number"
        case let .category(category):
            switch category {
            case .quickNotes: "note.text"
            case .bookmarks: "bookmark"
            case .links: "link"
            case .images: "photo"
            case .ideas: "lightbulb"
            case .items: "cart"
            case .reading: "book"
            case .files: "doc"
            }
        }
    }

    /// The accessibility identifier: `sidebar.inbox`, `sidebar.images`, `sidebar.collection.<id>`.
    var identifier: String {
        switch self {
        case .inbox: "sidebar.inbox"
        case .all: "sidebar.all"
        case .favorites: "sidebar.favorites"
        case .trash: "sidebar.trash"
        case .auctions: "sidebar.auctions"
        case .plan: "sidebar.plan"
        case let .category(category): "sidebar.\(category.rawValue)"
        case let .collection(id): "sidebar.collection.\(id)"
        case let .tag(norm): "sidebar.tag.\(norm)"
        }
    }

    /// The symbol of the type entry that holds `type`.
    static func symbol(for type: ItemType) -> String {
        types.first { scope in
            if case let .category(category) = scope { return category.types.contains(type) }
            return false
        }?.systemImage ?? "square"
    }
}

extension LibraryContents {
    /// The collection and its live subcollections.
    func collectionFamily(_ id: EntityID) -> Set<EntityID> {
        guard collections.contains(where: { $0.id == id }) else { return [] }
        return Set([id] + collections.filter { $0.parentID == id }.map(\.id))
    }
}
