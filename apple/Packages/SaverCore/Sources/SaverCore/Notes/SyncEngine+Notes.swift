import Foundation
import GRDB

/// Note writes for the editors (`02` note_revisions, drafts): autosave that does not push at once,
/// resolutions that name only the leaves the user saw, and Save of a note draft.
extension SyncEngine {
    /// An autosave of the note editor. It writes locally and does not start a push: the editor
    /// pushes at most every 30 s and when it closes (`02` coalescing).
    ///
    /// This device's newest revision op of the item changes in place while it has no push attempt
    /// and its revision is `displayed`. Otherwise a new revision starts whose parent is
    /// `displayed`, the leaf the editor shows (the head when `displayed` is unknown here). With
    /// `displayed` nil the editor showed an empty note, so the new revision has no parent.
    /// A pulled sibling therefore never becomes the parent of text that was typed over another
    /// leaf or over nothing. Returns the revision written.
    @discardableResult
    public func saveNoteText(
        itemID: EntityID, body: String, displayed: EntityID?, newRevisionID: EntityID = EntityID()
    ) throws -> EntityID {
        try dbWrite { db -> EntityID in
            let newest = try SyncDatabase.ops(db, paused: false).last {
                $0.entity == .noteRevisions && $0.fields["item_id"]?.stringValue == itemID.string
                    && $0.fields["device_id"]?.stringValue == deviceID.string
            }
            if var entry = newest, entry.attempts == 0, !inFlight.contains(entry.clientChangeId),
                displayed == nil || displayed == entry.entityId
            {
                entry.fields["body_md"] = .string(body)
                try entry.update(db)
                if var row = try RowCodec.load(.noteRevisions, id: entry.entityId, in: db) {
                    row["body_md"] = .string(body)
                    try RowCodec.save(.noteRevisions, row: row, in: db, now: clock())
                }
                try refreshNote(itemID.string, db: db)
                return entry.entityId
            }
            var parent: JSONMap?
            if let displayed {
                let revisions = try revisions(of: itemID.string, db: db)
                parent =
                    revisions.first { $0["id"]?.stringValue == displayed.string }
                    ?? RowMerge.head(RowMerge.leaves(revisions))
            }
            try write(
                .noteRevisions, id: newRevisionID,
                fields: [
                    "item_id": .string(itemID.string), "parent_rev_id": parent?["id"] ?? .null, "resolves": .array([]),
                    "device_id": .string(deviceID.string), "body_md": .string(body),
                ], db: db)
            return newRevisionID
        }
    }

    /// Starts a push soon: the editor's 30 s timer, or the editor closed.
    public nonisolated func pushNoteEdits() {
        Task { await self.trigger(.localChange) }
    }

    /// Keep A: one revision with the body of `keep`, parent `keep`, and `resolves` = the other
    /// leaves in `shown`. A leaf the user did not see stays a leaf, so it is never dropped.
    @discardableResult
    public func resolveNote(
        itemID: EntityID, keep: EntityID, shown: [EntityID], newRevisionID: EntityID = EntityID()
    ) throws -> EntityID {
        guard shown.contains(keep) else { throw SyncEngineError.noSuchLeaf }
        try dbWrite { db in
            let revisions = try revisions(of: itemID.string, db: db)
            guard let kept = revisions.first(where: { $0["id"]?.stringValue == keep.string }),
                let body = kept["body_md"]?.stringValue
            else { throw SyncEngineError.noSuchLeaf }
            let others = Set(shown).subtracting([keep]).map(\.string).sorted()
            try writeResolution(itemID, parent: keep.string, resolves: others, body: body, newRevisionID, db: db)
        }
        trigger(.localChange)
        return newRevisionID
    }

    /// Combine: one revision with the text the user wrote, whose `resolves` lists every leaf in
    /// `shown`; its parent is the newest of them. The text is never merged here.
    @discardableResult
    public func resolveNote(
        itemID: EntityID, combined body: String, shown: [EntityID], newRevisionID: EntityID = EntityID()
    ) throws -> EntityID {
        try dbWrite { db in
            let wanted = Set(shown.map(\.string))
            let rows = try revisions(of: itemID.string, db: db).filter { wanted.contains($0["id"]?.stringValue ?? "") }
            guard rows.count == wanted.count, let parent = RowMerge.head(rows)?["id"]?.stringValue else {
                throw SyncEngineError.noSuchLeaf
            }
            try writeResolution(itemID, parent: parent, resolves: wanted.sorted(), body: body, newRevisionID, db: db)
        }
        trigger(.localChange)
        return newRevisionID
    }

    /// Save of a note draft: the `note` item with the draft's id, its first revision and the
    /// default collection (`user_settings.default_collection_id`, when it is live), in the one
    /// transaction that also deletes the draft. Nothing else is filled in: no title is made up.
    /// A Save that runs again for the same id finds the item and writes only a changed body, so it
    /// never makes a second item. Returns true when the item was created.
    @discardableResult
    public func saveNoteDraft(_ draftID: EntityID, body: String, itemFields: JSONMap = [:]) throws -> Bool {
        let created = try dbWrite { db -> Bool in
            // Another process (the iPhone share extension) may write this database with this device id.
            if let stored = try String.fetchOne(db, sql: "SELECT hlc_last FROM sync_state WHERE id = 1") {
                hlc.receive(version: stored)
            }
            if try RowCodec.load(.items, id: draftID, in: db) != nil {
                let head = RowMerge.head(RowMerge.leaves(try revisions(of: draftID.string, db: db)))
                if head?["body_md"]?.stringValue != body {
                    try write(
                        .noteRevisions, id: EntityID(),
                        fields: [
                            "item_id": .string(draftID.string), "parent_rev_id": head?["id"] ?? .null,
                            "resolves": .array([]), "device_id": .string(deviceID.string), "body_md": .string(body),
                        ], db: db)
                }
                _ = try Draft.deleteOne(db, key: draftID)
                return false
            }
            var item = itemFields
            item["type"] = .string(ItemType.note.rawValue)
            try write(.items, id: draftID, fields: item, db: db)
            try write(
                .noteRevisions, id: EntityID(),
                fields: [
                    "item_id": .string(draftID.string), "parent_rev_id": .null, "resolves": .array([]),
                    "device_id": .string(deviceID.string), "body_md": .string(body),
                ], db: db)
            if let collection = try String.fetchOne(
                db,
                sql: """
                    SELECT c.id FROM user_settings s JOIN collections c ON c.id = s.default_collection_id
                    WHERE c.deleted_at IS NULL
                    """), let collectionID = EntityID(collection)
            {
                try write(
                    .itemCollections, id: EntityID(),
                    fields: ["item_id": .string(draftID.string), "collection_id": .string(collectionID.string)], db: db)
            }
            _ = try Draft.deleteOne(db, key: draftID)
            return true
        }
        trigger(.localChange)
        SaverLog.log(.info, .capture, "note_draft_saved", ["item": .string(draftID.string), "created": .bool(created)])
        return created
    }

    private func writeResolution(
        _ itemID: EntityID, parent: String, resolves: [String], body: String, _ id: EntityID, db: Database
    ) throws {
        try write(
            .noteRevisions, id: id,
            fields: [
                "item_id": .string(itemID.string), "parent_rev_id": .string(parent),
                "resolves": .array(resolves.map(JSONValue.string)), "device_id": .string(deviceID.string),
                "body_md": .string(body),
            ], db: db)
    }
}
