import Foundation
import GRDB

public enum LibraryError: Error, Equatable, Sendable {
    /// Collections nest one level (`02`): the parent is itself a subcollection.
    case nestingTooDeep
    case noSuchCollection
    case emptyName
}

/// One note version that a conflict keeps: a leaf of the note revision graph (`02`).
public struct NoteVersion: Equatable, Sendable, Identifiable {
    public var id: EntityID
    public var body: String
    public var deviceID: EntityID?
    public var deviceName: String?
    /// The version that `items.body_md` shows.
    public var isHead: Bool
}

/// Organization actions of the library (LIB-02, LIB-06). Each call is one local transaction, so
/// its outbox ops are pushed together, in order.
extension SyncEngine {
    // MARK: - Items

    public func setFavorite(_ favorite: Bool, itemIDs: [EntityID]) throws {
        try writeItems(itemIDs, fields: ["favorite": .bool(favorite)])
    }

    public func setArchived(_ archived: Bool, itemIDs: [EntityID]) throws {
        try writeItems(itemIDs, fields: ["archived": .bool(archived)])
    }

    /// The `delete` op: the items go to Trash on every device.
    public func moveToTrash(itemIDs: [EntityID]) throws {
        try dbWrite { db in for id in itemIDs { try record(.items, id: id, op: .delete, db: db) } }
        trigger(.localChange)
    }

    public func restoreFromTrash(itemIDs: [EntityID]) throws {
        try dbWrite { db in for id in itemIDs { try record(.items, id: id, op: .restore, db: db) } }
        trigger(.localChange)
    }

    /// Adds the item to `add` and removes it from `remove`. A remove tombstones every live add of
    /// the pair this device holds (observed-remove set).
    public func updateCollections(itemID: EntityID, add: [EntityID], remove: [EntityID]) throws {
        try dbWrite { db in
            for collection in add where try !isMember(itemID, of: collection, db: db) {
                try write(
                    .itemCollections, id: EntityID(),
                    fields: ["item_id": .string(itemID.string), "collection_id": .string(collection.string)], db: db)
            }
            for collection in remove {
                for id in try liveAdds(itemID: itemID, collectionID: collection, db: db) {
                    try record(.itemCollections, id: id, op: .delete, db: db)
                }
            }
        }
        trigger(.localChange)
    }

    // MARK: - Collections

    /// A new collection after its last sibling. `parentID` must be a top-level collection.
    @discardableResult
    public func createCollection(name: String, parentID: EntityID? = nil, id: EntityID = EntityID()) throws
        -> EntityID
    {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw LibraryError.emptyName }
        try dbWrite { db in
            if let parentID {
                guard let parent = try LibraryCollection.fetchOne(db, key: parentID), parent.deletedAt == nil else {
                    throw LibraryError.noSuchCollection
                }
                guard parent.parentId == nil else { throw LibraryError.nestingTooDeep }
            }
            let last = try siblings(of: parentID, db: db).last?.sortKey
            try write(
                .collections, id: id,
                fields: [
                    "name": .string(name), "parent_id": parentID.map { .string($0.string) } ?? .null,
                    "sort_key": .string(SortKey.between(last, nil)),
                ], db: db)
        }
        trigger(.localChange)
        return id
    }

    public func renameCollection(_ id: EntityID, name: String) throws {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw LibraryError.emptyName }
        try dbWrite { db in try write(.collections, id: id, fields: ["name": .string(name)], db: db) }
        trigger(.localChange)
    }

    /// Moves the collection among its siblings so that it sits at `index` of the sibling list
    /// without it (a `List.onMove` destination).
    public func moveCollection(_ id: EntityID, toIndex index: Int) throws {
        try dbWrite { db in
            guard let collection = try LibraryCollection.fetchOne(db, key: id) else {
                throw LibraryError.noSuchCollection
            }
            let others = try siblings(of: collection.parentId, db: db).filter { $0.id != id }
            let position = min(max(index, 0), others.count)
            let lower = position > 0 ? others[position - 1].sortKey : nil
            let upper = position < others.count ? others[position].sortKey : nil
            try write(.collections, id: id, fields: ["sort_key": .string(SortKey.between(lower, upper))], db: db)
        }
        trigger(.localChange)
    }

    /// Tombstones the collection's membership rows, moves its subcollections to the top level,
    /// then tombstones the collection. Items in no other collection return to Inbox.
    public func deleteCollection(_ id: EntityID) throws {
        try dbWrite { db in
            let adds = try EntityID.fetchAll(
                db, sql: "SELECT id FROM item_collections WHERE collection_id = ? AND deleted_at IS NULL",
                arguments: [id])
            for add in adds { try record(.itemCollections, id: add, op: .delete, db: db) }
            let children = try siblings(of: id, db: db)
            let keys = SortKey.sequence(after: try siblings(of: nil, db: db).last?.sortKey, count: children.count)
            for (child, key) in zip(children, keys) {
                try write(.collections, id: child.id, fields: ["parent_id": .null, "sort_key": .string(key)], db: db)
            }
            try record(.collections, id: id, op: .delete, db: db)
        }
        trigger(.localChange)
    }

    // MARK: - Notes

    /// Every leaf of the item's note: one when there is no conflict. The head comes first.
    public func noteVersions(itemID: EntityID) throws -> [NoteVersion] {
        try dbRead { db in
            let leaves = RowMerge.leaves(try revisions(of: itemID.string, db: db))
            let head = RowMerge.head(leaves)?["id"]?.stringValue
            let devices = Dictionary(try Device.fetchAll(db).map { ($0.id, $0.name) }) { first, _ in first }
            return leaves.compactMap { leaf -> NoteVersion? in
                guard let id = leaf["id"]?.stringValue.flatMap(EntityID.init) else { return nil }
                let device = leaf["device_id"]?.stringValue.flatMap(EntityID.init)
                return NoteVersion(
                    id: id, body: leaf["body_md"]?.stringValue ?? "", deviceID: device,
                    deviceName: device.flatMap { devices[$0] ?? nil }, isHead: id.string == head)
            }
            .sorted { $0.isHead && !$1.isHead }
        }
    }

    // MARK: - Internal

    private func writeItems(_ itemIDs: [EntityID], fields: JSONMap) throws {
        try dbWrite { db in for id in itemIDs { try write(.items, id: id, fields: fields, db: db) } }
        trigger(.localChange)
    }

    private func siblings(of parentID: EntityID?, db: Database) throws -> [LibraryCollection] {
        try LibraryQuery.orderedCollections(db).filter { $0.parentId == parentID }
    }

    private func liveAdds(itemID: EntityID, collectionID: EntityID, db: Database) throws -> [EntityID] {
        try EntityID.fetchAll(
            db,
            sql: "SELECT id FROM item_collections WHERE item_id = ? AND collection_id = ? AND deleted_at IS NULL",
            arguments: [itemID, collectionID])
    }

    private func isMember(_ itemID: EntityID, of collectionID: EntityID, db: Database) throws -> Bool {
        try !liveAdds(itemID: itemID, collectionID: collectionID, db: db).isEmpty
    }
}
