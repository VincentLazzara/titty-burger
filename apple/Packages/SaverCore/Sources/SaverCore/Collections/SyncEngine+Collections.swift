import Foundation
import GRDB

public enum CollectionError: Error, Equatable, Sendable {
    /// A collection cannot merge into itself or be its own parent.
    case sameCollection
}

/// A live collection as a picker shows it.
public struct PickerCollection: Identifiable, Hashable, Sendable {
    public var id: EntityID
    public var name: String
    public var parentID: EntityID?
    /// The parent's name, for a subcollection.
    public var parentName: String?

    public init(id: EntityID, name: String, parentID: EntityID? = nil, parentName: String? = nil) {
        self.id = id
        self.name = name
        self.parentID = parentID
        self.parentName = parentName
    }
}

/// What a destination picker offers, from one read (LIB-02, CAP-02).
public struct CollectionDestinations: Equatable, Sendable {
    /// Live collections: each top-level collection, then its subcollections.
    public var collections: [PickerCollection] = []
    /// `user_settings.default_collection_id` when that collection is live.
    public var remembered: EntityID?
    /// Collections that most recently got an item on any device, newest first.
    public var recent: [EntityID] = []

    public init(collections: [PickerCollection] = [], remembered: EntityID? = nil, recent: [EntityID] = []) {
        self.collections = collections
        self.remembered = remembered
        self.recent = recent
    }
}

/// Collection management (WP-2.4, DEC-03): nesting, merge, batch membership and the picker's
/// destinations. Create, rename, reorder and delete are in `SyncEngine+Library` (WP-2.24).
/// Each call is one local transaction, so its outbox ops push together, in order.
extension SyncEngine {
    /// Gives the collection a parent (nil: top level), after the parent's last subcollection.
    /// Mirrors the server rule: the parent is top level, and a collection with live
    /// subcollections cannot get a parent.
    public func setCollectionParent(_ id: EntityID, parentID: EntityID?) throws {
        try dbWrite { db in
            let collection = try liveCollection(id, db: db)
            guard collection.parentId != parentID else { return }
            if let parentID {
                guard parentID != id else { throw CollectionError.sameCollection }
                let parent = try liveCollection(parentID, db: db)
                guard parent.parentId == nil, try children(of: id, db: db).isEmpty else {
                    throw LibraryError.nestingTooDeep
                }
            }
            let last = try children(of: parentID, db: db).last?.sortKey
            try write(
                .collections, id: id,
                fields: [
                    "parent_id": parentID.map { .string($0.string) } ?? .null,
                    "sort_key": .string(SortKey.between(last, nil)),
                ], db: db)
        }
        trigger(.localChange)
    }

    /// Merges `sourceID` into `targetID` in one batch: each item of the source gets a membership
    /// in the target unless it has one, the source's memberships are tombstoned, then the source.
    /// Subcollections of the source move under the target when it is top level, else to the top
    /// level. Merging a collection into its own subcollection puts that subcollection in the
    /// source's place first. The remembered destination and collection tag rules that name the
    /// source move to the target.
    public func mergeCollection(_ sourceID: EntityID, into targetID: EntityID) throws {
        guard sourceID != targetID else { throw CollectionError.sameCollection }
        try dbWrite { db in
            let source = try liveCollection(sourceID, db: db)
            let target = try liveCollection(targetID, db: db)
            var targetIsTopLevel = target.parentId == nil
            if target.parentId == sourceID {
                try write(
                    .collections, id: targetID, fields: ["parent_id": .null, "sort_key": .string(source.sortKey)], db: db)
                targetIsTopLevel = true
            }

            let members = Set(try memberItems(of: targetID, db: db))
            var added = Set<EntityID>()
            for add in try liveAdds(of: sourceID, db: db) {
                if !members.contains(add.itemId) && added.insert(add.itemId).inserted {
                    try write(
                        .itemCollections, id: EntityID(),
                        fields: ["item_id": .string(add.itemId.string), "collection_id": .string(targetID.string)],
                        db: db)
                }
                try record(.itemCollections, id: add.id, op: .delete, db: db)
            }

            let moving = try children(of: sourceID, db: db).filter { $0.id != targetID }
            let newParent = targetIsTopLevel ? targetID : nil
            let keys = SortKey.sequence(after: try children(of: newParent, db: db).last?.sortKey, count: moving.count)
            for (child, key) in zip(moving, keys) {
                try write(
                    .collections, id: child.id,
                    fields: ["parent_id": newParent.map { .string($0.string) } ?? .null, "sort_key": .string(key)],
                    db: db)
            }

            let rules = try EntityID.fetchAll(
                db,
                sql: """
                    SELECT id FROM tag_rules
                    WHERE match_kind = 'collection' AND match_value = ? AND deleted_at IS NULL
                    """, arguments: [sourceID.string])
            for rule in rules {
                try write(.tagRules, id: rule, fields: ["match_value": .string(targetID.string)], db: db)
            }
            if try Self.rememberedID(db, userID: userID) == sourceID {
                try write(.userSettings, id: userID, fields: ["default_collection_id": .string(targetID.string)], db: db)
            }
            try record(.collections, id: sourceID, op: .delete, db: db)
        }
        trigger(.localChange)
    }

    /// Adds every item to the collection (items that are members keep their one membership), or
    /// removes every live membership of the items in it. One batch.
    public func setMembership(_ member: Bool, itemIDs: [EntityID], collectionID: EntityID) throws {
        try dbWrite { db in
            let current = Set(try memberItems(of: collectionID, db: db))
            if member {
                _ = try liveCollection(collectionID, db: db)
                for item in Set(itemIDs).subtracting(current).sorted(by: { $0.string < $1.string }) {
                    try write(
                        .itemCollections, id: EntityID(),
                        fields: ["item_id": .string(item.string), "collection_id": .string(collectionID.string)],
                        db: db)
                }
            } else {
                let items = Set(itemIDs)
                for add in try liveAdds(of: collectionID, db: db) where items.contains(add.itemId) {
                    try record(.itemCollections, id: add.id, op: .delete, db: db)
                }
            }
        }
        trigger(.localChange)
    }

    /// The picker's collections, remembered destination and up to `recentLimit` recent ones.
    /// Recent comes from `item_collections.added_at` (removed memberships count too), so every
    /// device of the account sees the same list and nothing extra is stored.
    public func collectionDestinations(recentLimit: Int = 5) throws -> CollectionDestinations {
        try dbRead { db in
            let ordered = try LibraryQuery.orderedCollections(db)
            let names = Dictionary(ordered.map { ($0.id, $0.name) }) { first, _ in first }
            let choices = ordered.map { collection in
                let parent = collection.parentId.flatMap { names[$0] == nil ? nil : $0 }
                return PickerCollection(
                    id: collection.id, name: collection.name, parentID: parent, parentName: parent.flatMap { names[$0] })
            }
            let live = Set(names.keys)
            let recent = try EntityID.fetchAll(
                db,
                sql: """
                    SELECT m.collection_id FROM item_collections m
                    JOIN collections c ON c.id = m.collection_id AND c.deleted_at IS NULL
                    GROUP BY m.collection_id ORDER BY max(m.added_at) DESC, m.collection_id LIMIT ?
                    """, arguments: [recentLimit])
            let remembered = try Self.rememberedID(db, userID: userID).flatMap { live.contains($0) ? $0 : nil }
            return CollectionDestinations(collections: choices, remembered: remembered, recent: recent)
        }
    }

    /// Sets the collection that new saves go to (`user_settings.default_collection_id`, CAP-02);
    /// nil means Inbox.
    public func rememberDestination(_ collectionID: EntityID?) throws {
        try dbWrite { db in
            guard try Self.rememberedID(db, userID: userID) != collectionID else { return }
            try write(
                .userSettings, id: userID,
                fields: ["default_collection_id": collectionID.map { .string($0.string) } ?? .null], db: db)
        }
        trigger(.localChange)
    }

    /// The remembered destination when it is live; a synchronous read for menus.
    public nonisolated func rememberedDestination() throws -> EntityID? {
        try store.pool.read { db in
            guard let id = try Self.rememberedID(db, userID: userID) else { return nil }
            let live = try Bool.fetchOne(
                db, sql: "SELECT 1 FROM collections WHERE id = ? AND deleted_at IS NULL", arguments: [id])
            return live == true ? id : nil
        }
    }

    /// The live collections each item is in (live memberships only).
    public func memberships(itemIDs: [EntityID]) throws -> [EntityID: Set<EntityID>] {
        try dbRead { db in
            var result: [EntityID: Set<EntityID>] = [:]
            let wanted = Set(itemIDs)
            let rows = try Row.fetchCursor(
                db,
                sql: """
                    SELECT m.item_id, m.collection_id FROM item_collections m
                    JOIN collections c ON c.id = m.collection_id AND c.deleted_at IS NULL
                    WHERE m.deleted_at IS NULL
                    """)
            while let row = try rows.next() {
                let item: EntityID = row["item_id"]
                if wanted.contains(item) { result[item, default: []].insert(row["collection_id"]) }
            }
            return result
        }
    }

    // MARK: - Internal

    private func liveCollection(_ id: EntityID, db: Database) throws -> LibraryCollection {
        guard let collection = try LibraryCollection.fetchOne(db, key: id), collection.deletedAt == nil else {
            throw LibraryError.noSuchCollection
        }
        return collection
    }

    /// Live subcollections of `parentID` (nil: top-level collections) in `sort_key` order.
    private func children(of parentID: EntityID?, db: Database) throws -> [LibraryCollection] {
        try LibraryQuery.orderedCollections(db).filter { $0.parentId == parentID }
    }

    private func liveAdds(of collectionID: EntityID, db: Database) throws -> [CollectionMembership] {
        try CollectionMembership.filter(Column("collection_id") == collectionID && Column("deleted_at") == nil)
            .order(Column("added_at"), Column("id")).fetchAll(db)
    }

    private func memberItems(of collectionID: EntityID, db: Database) throws -> [EntityID] {
        try EntityID.fetchAll(
            db, sql: "SELECT DISTINCT item_id FROM item_collections WHERE collection_id = ? AND deleted_at IS NULL",
            arguments: [collectionID])
    }

    private static func rememberedID(_ db: Database, userID: EntityID) throws -> EntityID? {
        try String.fetchOne(
            db, sql: "SELECT default_collection_id FROM user_settings WHERE id = ? AND deleted_at IS NULL",
            arguments: [userID]
        ).flatMap(EntityID.init)
    }
}

/// The rows a destination picker shows (WP-2.4). Without a query: the remembered destination,
/// then recent ones, then every collection in sidebar order. With a query: the collections whose
/// name or parent name contains it, names that start with it first.
public struct CollectionPickerSections: Equatable, Sendable {
    public var remembered: PickerCollection?
    public var recent: [PickerCollection] = []
    /// Every collection (no query) or the matches (query).
    public var collections: [PickerCollection] = []
    /// The trimmed query names no collection exactly (case and width ignored), so the picker can
    /// offer to create it.
    public var canCreate = false

    public init(
        _ destinations: CollectionDestinations, query: String, excluding: Set<EntityID> = [],
        topLevelOnly: Bool = false
    ) {
        let shown = destinations.collections.filter {
            !excluding.contains($0.id) && (!topLevelOnly || $0.parentID == nil)
        }
        let byID = Dictionary(shown.map { ($0.id, $0) }) { first, _ in first }
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else {
            remembered = destinations.remembered.flatMap { byID[$0] }
            recent = destinations.recent.filter { $0 != destinations.remembered }.compactMap { byID[$0] }
            collections = shown
            return
        }
        let matches = shown.filter {
            $0.name.localizedStandardContains(text) || ($0.parentName?.localizedStandardContains(text) ?? false)
        }
        func starts(_ choice: PickerCollection) -> Bool {
            choice.name.range(of: text, options: [.anchored, .caseInsensitive, .diacriticInsensitive, .widthInsensitive])
                != nil
        }
        collections = matches.filter(starts) + matches.filter { !starts($0) }
        canCreate = !destinations.collections.contains {
            $0.name.compare(text, options: [.caseInsensitive, .widthInsensitive]) == .orderedSame
        }
    }
}
