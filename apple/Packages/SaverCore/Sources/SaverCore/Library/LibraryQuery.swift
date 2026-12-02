import Foundation
import GRDB

/// A tag as one item shows it: one chip per `tag_norm`. It is a rule tag only when every live
/// row of that name on the item came from a rule.
public struct TagLabel: Hashable, Sendable {
    public var norm: String
    public var display: String
    public var addedByRule: Bool
    /// The rule of a rule tag, when the row names one.
    public var ruleID: EntityID?

    public init(norm: String, display: String, addedByRule: Bool = false, ruleID: EntityID? = nil) {
        self.norm = norm
        self.display = display
        self.addedByRule = addedByRule
        self.ruleID = ruleID
    }
}

/// A tag name of the library, with the most recent spelling and the number of live items.
public struct TagName: Hashable, Sendable {
    public var norm: String
    public var display: String
    public var count: Int
}

/// What a library view reads in one database snapshot: the items of a scope and filter, in
/// display order, with what their cards need. Item lists come from one read, so they agree.
public struct LibraryPage: Sendable {
    public var items: [Item] = []
    /// Live assets of the listed items.
    public var assets: [EntityID: [Asset]] = [:]
    /// Live collections: each top-level collection is followed by its subcollections.
    public var collections: [LibraryCollection] = []
    /// Item id to the live collections it is in (listed items only).
    public var memberships: [EntityID: Set<EntityID>] = [:]
    public var tags: [EntityID: [TagLabel]] = [:]
    public var tagNames: [TagName] = []
    public var rules: [EntityID: TagRule] = [:]
    public var devices: [EntityID: Device] = [:]
    /// Assets of the listed items whose bytes are on this device, and their files.
    public var localFiles: [EntityID: URL] = [:]
    /// Outbox, upload and download rows; read so that their changes refresh statuses.
    public var pendingWork = 0
    /// Catalog card values of the listed product and auction items (WP-3.6).
    public var listings: [EntityID: CardListing] = [:]

    public init() {}

    public func collection(_ id: EntityID) -> LibraryCollection? { collections.first { $0.id == id } }

    public func children(of id: EntityID) -> [LibraryCollection] { collections.filter { $0.parentId == id } }
}

/// The library read shared by the Mac and iPhone apps (`02`: Inbox, collections, tags, Trash).
public enum LibraryQuery {
    /// Trash keeps items this many days (P-12, `02` §9).
    public static let trashDays = 30

    /// Days left before the Trash sweep purges an item deleted at `deletedAt`, at least 0.
    public static func trashDaysLeft(deletedAt: Date, now: Date) -> Int {
        let elapsed = Int(now.timeIntervalSince(deletedAt) / 86_400)
        return max(0, trashDays - elapsed)
    }

    /// The page for `scope` and `filter`. Text uses the local FTS index; results are best match
    /// first. Trash is ordered by deletion time, other scopes by `created_at`, newest first.
    public static func fetch(
        _ db: Database, scope: LibraryScope, filter: LibraryFilter, directory: URL, now: Date = Date(),
        calendar: Calendar = .current
    ) throws -> LibraryPage {
        try page(items(db, scope: scope, filter: filter, now: now, calendar: calendar), db: db, directory: directory)
    }

    /// A page with one item, in Trash or not, for a detail view; empty when the item is purged
    /// or unknown.
    public static func fetch(_ db: Database, itemID: EntityID, directory: URL) throws -> LibraryPage {
        let items = try Item.fetchAll(db, sql: "SELECT * FROM items WHERE id = ? AND purged_at IS NULL", arguments: [itemID])
        return try page(items, db: db, directory: directory)
    }

    /// `items` with what their cards need.
    static func page(_ items: [Item], db: Database, directory: URL) throws -> LibraryPage {
        var page = LibraryPage()
        page.items = items
        let listed = Set(items.map(\.id))

        var assets: [Asset] = []
        for chunk in Array(listed).chunked(into: 5_000) {
            assets += try Asset.filter(chunk.contains(Column("item_id")) && Column("deleted_at") == nil)
                .order(Column("created_at"), Column("id")).fetchAll(db)
        }
        page.assets = Dictionary(grouping: assets, by: \.itemId)
        page.listings = CardListingRows.cards(
            items, rows: try CardListingRows.fetch(db, itemIDs: listed), assets: page.assets)  // WP-3.6
        let assetIDs = Set(assets.map(\.id))
        for entry in try LocalAssetCacheEntry.fetchAll(db) where assetIDs.contains(entry.assetId) {
            let file = directory.appendingPathComponent(entry.path)
            if FileManager.default.fileExists(atPath: file.path) { page.localFiles[entry.assetId] = file }
        }

        page.collections = try orderedCollections(db)
        let live = Set(page.collections.map(\.id))
        for membership in try CollectionMembership.filter(Column("deleted_at") == nil).fetchAll(db)
        where listed.contains(membership.itemId) && live.contains(membership.collectionId) {
            page.memberships[membership.itemId, default: []].insert(membership.collectionId)
        }

        var rows: [EntityID: [ItemTag]] = [:]
        for tag in try ItemTag.filter(Column("deleted_at") == nil).order(Column("added_at"), Column("id")).fetchAll(db)
        where listed.contains(tag.itemId) {
            rows[tag.itemId, default: []].append(tag)
        }
        page.tags = rows.mapValues(labels)
        page.tagNames = try tagNames(db)
        page.rules = Dictionary(try TagRule.fetchAll(db).map { ($0.id, $0) }) { first, _ in first }
        page.devices = Dictionary(try Device.fetchAll(db).map { ($0.id, $0) }) { first, _ in first }
        page.pendingWork =
            try Int.fetchOne(
                db,
                sql: """
                    SELECT (SELECT count(*) FROM outbox) + (SELECT count(*) FROM upload_queue)
                        + (SELECT count(*) FROM download_queue)
                    """) ?? 0
        return page
    }

    /// The items of `scope` and `filter` in display order.
    public static func items(
        _ db: Database, scope: LibraryScope, filter: LibraryFilter, now: Date = Date(), calendar: Calendar = .current
    ) throws -> [Item] {
        var conditions = ["i.purged_at IS NULL", scope == .trash ? "i.deleted_at IS NOT NULL" : "i.deleted_at IS NULL"]
        var arguments: [any DatabaseValueConvertible] = []
        switch scope {
        case .all, .trash:
            break
        case .auctions, .plan:
            // Views of tracked lots and of the priority list, not of items (WP-6.5, WP-7.3).
            conditions.append("0")
        case .inbox:
            conditions.append(
                """
                i.archived = 0 AND NOT EXISTS (SELECT 1 FROM item_collections m JOIN collections c ON c.id = m.collection_id
                    WHERE m.item_id = i.id AND m.deleted_at IS NULL AND c.deleted_at IS NULL)
                """)
        case .favorites:
            conditions.append("i.favorite = 1")
        case let .category(category):
            var condition = "i.type IN (\(placeholders(category.types.count)))"
            arguments += category.types.map(\.rawValue)
            if category.includesReadingRows {
                condition += " OR EXISTS (SELECT 1 FROM reading_content r WHERE r.id = i.id AND r.deleted_at IS NULL)"
            }
            conditions.append("(\(condition))")
        case let .collection(id):
            let subtree = try [id] + descendants(of: id, db)
            conditions.append(memberOf(subtree.count))
            arguments += subtree
        case let .tag(norm):
            conditions.append(
                "EXISTS (SELECT 1 FROM item_tags t WHERE t.item_id = i.id AND t.deleted_at IS NULL AND t.tag_norm = ?)")
            arguments.append(norm)
        }
        if !filter.types.isEmpty {
            let types = filter.types.map(\.rawValue).sorted()
            conditions.append("i.type IN (\(placeholders(types.count)))")
            arguments += types
        }
        if let collection = filter.collectionID {
            let subtree = try [collection] + descendants(of: collection, db)
            conditions.append(memberOf(subtree.count))
            arguments += subtree
        }
        if let dates = filter.dates {
            conditions.append("i.created_at >= ?")
            arguments.append(StoreDate.text(dates.start(now: now, calendar: calendar)))
        }
        var join = ""
        var order = scope == .trash ? "i.deleted_at DESC, i.id DESC" : "i.created_at DESC, i.id DESC"
        let text = filter.trimmedText
        if !text.isEmpty {
            guard let pattern = FTS5Pattern(matchingAllPrefixesIn: text) else { return [] }
            join = """
                JOIN (SELECT d.item_id AS item_id, item_search.rank AS rank FROM item_search
                      JOIN search_docs d ON d.doc = item_search.rowid WHERE item_search MATCH ?) s ON s.item_id = i.id
                """
            arguments.insert(pattern, at: 0)
            order = "s.rank, " + order
        }
        let sql = "SELECT i.* FROM items i \(join) WHERE \(conditions.joined(separator: " AND ")) ORDER BY \(order)"
        var items = try Item.fetchAll(db, sql: sql, arguments: StatementArguments(arguments))
        if !filter.colors.isEmpty {
            items = items.filter { item in ColorBucket.of(hex: item.dominantColor).map(filter.colors.contains) ?? false }
        }
        return items
    }

    /// One collection of the tree and how deep it sits (0 for a top-level collection).
    public struct TreeEntry: Sendable {
        public let collection: LibraryCollection
        public let depth: Int
    }

    /// Live collections depth first at any depth (WP-10.36, ADR-0018 §1, the web's `core/hierarchy.ts`): siblings by
    /// `sort_key` (bytewise), then id. A collection whose parent is missing or deleted, or that is on a cycle (two
    /// devices nesting each under the other offline), is a root; what hangs off a cycle keeps its parent.
    public static func collectionTree(_ db: Database) throws -> [TreeEntry] {
        let all = try LibraryCollection.fetchAll(
            db, sql: "SELECT * FROM collections WHERE deleted_at IS NULL ORDER BY sort_key, id")
        let tree = Tree(all)
        var out: [TreeEntry] = []
        var seen = Set<EntityID>()
        func visit(_ collection: LibraryCollection, _ depth: Int) {
            guard seen.insert(collection.id).inserted else { return }
            out.append(TreeEntry(collection: collection, depth: depth))
            for child in tree.children[collection.id] ?? [] { visit(child, depth + 1) }
        }
        for root in tree.roots { visit(root, 0) }
        return out
    }

    /// `collectionTree` without the depths.
    public static func orderedCollections(_ db: Database) throws -> [LibraryCollection] {
        try collectionTree(db).map(\.collection)
    }

    /// The live collections under `id` at any depth, depth first in sibling order, never `id` itself.
    public static func descendants(of id: EntityID, _ db: Database) throws -> [EntityID] {
        let tree = try collectionTree(db)
        guard let start = tree.firstIndex(where: { $0.collection.id == id }) else { return [] }
        let depth = tree[start].depth
        return tree[(start + 1)...].prefix { $0.depth > depth }.map(\.collection.id)
    }

    /// Parents and children by the read rule.
    private struct Tree {
        var roots: [LibraryCollection] = []
        var children: [EntityID: [LibraryCollection]] = [:]

        init(_ all: [LibraryCollection]) {
            let byID = Dictionary(all.map { ($0.id, $0) }) { first, _ in first }
            // On a cycle: the walk up from the collection comes back to it (a visited set, never a depth count).
            func onCycle(_ collection: LibraryCollection) -> Bool {
                var seen: Set<EntityID> = [collection.id]
                var next = collection.parentId
                while let id = next, let parent = byID[id] {
                    if id == collection.id { return true }
                    guard seen.insert(id).inserted else { return false }
                    next = parent.parentId
                }
                return false
            }
            for collection in all.sorted(by: Self.before) {
                if let parent = collection.parentId, byID[parent] != nil, !onCycle(collection) {
                    children[parent, default: []].append(collection)
                } else {
                    roots.append(collection)
                }
            }
        }

        /// `sort_key` bytewise, then id.
        static func before(_ a: LibraryCollection, _ b: LibraryCollection) -> Bool {
            if a.sortKey != b.sortKey { return Array(a.sortKey.utf8).lexicographicallyPrecedes(Array(b.sortKey.utf8)) }
            return a.id.string < b.id.string
        }
    }

    // MARK: - Internal

    /// The item is in one of `count` collections: a collection and its descendants (WP-10.36).
    static func memberOf(_ count: Int) -> String {
        """
        EXISTS (SELECT 1 FROM item_collections m JOIN collections c ON c.id = m.collection_id
                WHERE m.item_id = i.id AND m.deleted_at IS NULL AND c.deleted_at IS NULL
                AND c.id IN (\(placeholders(count))))
        """
    }

    static func placeholders(_ count: Int) -> String {
        Array(repeating: "?", count: count).joined(separator: ", ")
    }

    /// One label per name, most recent spelling, in the order the names were first added.
    static func labels(_ rows: [ItemTag]) -> [TagLabel] {
        var order: [String] = []
        var byNorm: [String: TagLabel] = [:]
        for row in rows {
            var label = byNorm[row.tagNorm] ?? TagLabel(norm: row.tagNorm, display: row.tag, addedByRule: true)
            if byNorm[row.tagNorm] == nil { order.append(row.tagNorm) }
            label.display = row.tag
            if row.source == .rule { label.ruleID = label.ruleID ?? row.ruleId } else { label.addedByRule = false }
            byNorm[row.tagNorm] = label
        }
        return order.compactMap { byNorm[$0] }
    }

    static func tagNames(_ db: Database) throws -> [TagName] {
        // SQLite returns the bare column `t.tag` from the row that has max(added_at).
        try Row.fetchAll(
            db,
            sql: """
                SELECT t.tag_norm, t.tag, max(t.added_at), count(DISTINCT t.item_id) AS n FROM item_tags t
                JOIN items i ON i.id = t.item_id
                WHERE t.deleted_at IS NULL AND i.deleted_at IS NULL AND i.purged_at IS NULL
                GROUP BY t.tag_norm ORDER BY t.tag_norm
                """
        ).map { row in TagName(norm: row[0], display: row[1], count: row[3]) }
    }
}

extension Array {
    fileprivate func chunked(into size: Int) -> [[Element]] {
        stride(from: 0, to: count, by: size).map { Array(self[$0..<Swift.min($0 + size, count)]) }
    }
}
