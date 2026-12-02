import Foundation
import GRDB

public enum TagError: Error, Equatable, Sendable {
    /// The tag is empty after normalization; the server would answer `invalid`.
    case emptyTag
    /// A domain rule without a host, a type rule without a type, or a collection rule whose
    /// collection is not a live collection.
    case invalidMatch
    case noSuchRule
}

/// What a tag field and the rule editor show, from one read.
public struct TagState: Equatable, Sendable {
    /// One label per tag name of each item, in the order the names were first added.
    public var labels: [EntityID: [TagLabel]] = [:]
    /// The tag names of live items, by `tag_norm`.
    public var names: [TagName] = []
    /// Every rule row, removed ones included, so a rule tag can still name its rule.
    public var rules: [EntityID: TagRule] = [:]
    /// Collection names, removed ones included, for collection rules.
    public var collections: [EntityID: String] = [:]
    /// Live collections in sidebar order, for the rule editor.
    public var liveCollections: [LibraryCollection] = []

    public init() {}

    /// Rules that are not removed, oldest first.
    public var liveRules: [TagRule] {
        rules.values.filter { $0.deletedAt == nil }.sorted { ($0.createdAt, $0.id) < ($1.createdAt, $1.id) }
    }
}

public enum TagQuery {
    public static func state(_ db: Database, itemIDs: [EntityID] = []) throws -> TagState {
        var state = TagState()
        var rows: [ItemTag] = []
        for start in stride(from: 0, to: itemIDs.count, by: 5_000) {
            let chunk = itemIDs[start..<min(start + 5_000, itemIDs.count)]
            rows += try ItemTag.filter(chunk.contains(Column("item_id")) && Column("deleted_at") == nil).fetchAll(db)
        }
        rows.sort { ($0.addedAt, $0.id) < ($1.addedAt, $1.id) }
        state.labels = Dictionary(grouping: rows, by: \.itemId).mapValues(LibraryQuery.labels)
        state.names = try LibraryQuery.tagNames(db)
        state.rules = Dictionary(try TagRule.fetchAll(db).map { ($0.id, $0) }) { first, _ in first }
        state.collections = Dictionary(
            try Row.fetchAll(db, sql: "SELECT id, name FROM collections").map { ($0["id"] as EntityID, $0["name"] as String) }
        ) { first, _ in first }
        state.liveCollections = try LibraryQuery.orderedCollections(db)
        return state
    }
}

/// Tags and tag rules (LIB-03, `02` item_tags and tag_rules). Each call is one local transaction,
/// so its outbox ops are pushed in order, together when they fit in one push.
extension SyncEngine {
    // MARK: - Rule application

    /// The capturing client's part of rule application: called by `write` for every new row.
    func applyTagRules(created entity: SyncEntity, id: EntityID, fields: JSONMap, db: Database) throws {
        if entity == .items {
            try applyTagRules(itemID: id, event: .itemCreated, db: db)
        } else if entity == .itemCollections, let item = fields["item_id"]?.stringValue.flatMap(EntityID.init),
            let collection = fields["collection_id"]?.stringValue.flatMap(EntityID.init)
        {
            try applyTagRules(itemID: item, event: .addedToCollection(collection), db: db)
        }
    }

    /// Adds the rule rows that `event` gives the item; returns their ids. `write` already does
    /// this for new items and memberships.
    @discardableResult
    public func applyTagRules(itemID: EntityID, event: TagRuleEvent) throws -> [EntityID] {
        let ids = try dbWrite { db in try applyTagRules(itemID: itemID, event: event, db: db) }
        if !ids.isEmpty { trigger(.localChange) }
        return ids
    }

    @discardableResult
    func applyTagRules(itemID: EntityID, event: TagRuleEvent, db: Database) throws -> [EntityID] {
        let rules = try TagRule.fetchAll(db)
        guard rules.contains(where: { $0.enabled && $0.deletedAt == nil }),
            let item = try Row.fetchOne(
                db, sql: "SELECT type, source_domain FROM items WHERE id = ? AND purged_at IS NULL", arguments: [itemID]),
            let type = (item["type"] as String?).map(ItemType.init(rawValue:))
        else { return [] }
        let existing = Set(try EntityID.fetchAll(db, sql: "SELECT id FROM item_tags WHERE item_id = ?", arguments: [itemID]))
        let rows = TagRules.rows(
            for: event, itemID: itemID, type: type, sourceDomain: item["source_domain"], rules: rules, existing: existing)
        for row in rows {
            try write(
                .itemTags, id: row.id,
                fields: [
                    "item_id": .string(itemID.string), "tag": .string(row.tag),
                    "source": .string(TagSource.rule.rawValue), "rule_id": .string(row.ruleID.string),
                ], db: db)
        }
        return rows.map(\.id)
    }

    // MARK: - Tags on items

    /// Adds `tag` to every item that does not have a live row of that name yet. Returns the
    /// number of items that got it.
    @discardableResult
    public func addTag(_ tag: String, to itemIDs: [EntityID]) throws -> Int {
        let tag = tag.trimmingCharacters(in: .whitespacesAndNewlines)
        let norm = TagNormalization.normalize(tag)
        guard !norm.isEmpty else { throw TagError.emptyTag }
        let added = try dbWrite { db -> Int in
            let tagged = try itemsTagged([norm], db: db)
            var added = 0
            for itemID in itemIDs where !tagged.keys.contains(itemID) {
                try write(
                    .itemTags, id: EntityID(),
                    fields: [
                        "item_id": .string(itemID.string), "tag": .string(tag),
                        "source": .string(TagSource.user.rawValue),
                    ], db: db)
                added += 1
            }
            return added
        }
        trigger(.localChange)
        return added
    }

    /// Tombstones every live row of the name on the items, rule rows included. A removed rule
    /// row keeps its id, so the rule never adds it again.
    public func removeTag(norm: String, from itemIDs: [EntityID]) throws {
        try dbWrite { db in
            let rows = try itemsTagged([norm], db: db)
            for itemID in itemIDs {
                for row in rows[itemID] ?? [] { try record(.itemTags, id: row.id, op: .delete, db: db) }
            }
        }
        trigger(.localChange)
    }

    // MARK: - Tag names

    /// Rename (`02`): for each item, a row with the new name, then tombstones for the old rows.
    /// Items that already have the new name keep their row. Rules that add the old name add the
    /// new one from now on. A rule tag becomes a user tag, because a rule row's tag cannot change.
    public func renameTag(_ norm: String, to name: String) throws {
        try retag([norm], to: name)
    }

    /// Merge: every item with one of `norms` gets `name` instead.
    public func mergeTags(_ norms: [String], into name: String) throws {
        try retag(norms, to: name)
    }

    /// Tombstones every live row of the name. With `deletingRules`, the rules that add it go too;
    /// otherwise they keep adding it to new saves.
    public func deleteTag(_ norm: String, deletingRules: Bool = false) throws {
        try dbWrite { db in
            for row in try itemsTagged([norm], db: db).values.joined() {
                try record(.itemTags, id: row.id, op: .delete, db: db)
            }
            if deletingRules {
                for rule in try liveRules(db) where TagNormalization.normalize(rule.tag) == norm {
                    try record(.tagRules, id: rule.id, op: .delete, db: db)
                }
            }
        }
        trigger(.localChange)
    }

    /// The live rules that add the tag.
    public func rules(adding norm: String) throws -> [TagRule] {
        try dbRead { db in try liveRules(db).filter { TagNormalization.normalize($0.tag) == norm } }
    }

    // MARK: - Rules

    /// A new rule. Domain values are saved as normalized ASCII hosts; type values are item types;
    /// collection values are ids of live collections.
    @discardableResult
    public func createTagRule(
        kind: TagRuleMatch, value: String, tag: String, enabled: Bool = true, id: EntityID = EntityID()
    ) throws -> EntityID {
        let tag = try ruleTag(tag)
        try dbWrite { db in
            let value = try matchValue(kind: kind, value: value, db: db)
            try write(
                .tagRules, id: id,
                fields: [
                    "match_kind": .string(kind.rawValue), "match_value": .string(value), "tag": .string(tag),
                    "enabled": .bool(enabled),
                ], db: db)
        }
        trigger(.localChange)
        return id
    }

    /// Changes the given fields of a rule (last-writer-wins per field). The rule applies to
    /// items created or added to a collection after the change.
    public func updateTagRule(
        _ id: EntityID, kind: TagRuleMatch? = nil, value: String? = nil, tag: String? = nil, enabled: Bool? = nil
    ) throws {
        let tag = try tag.map(ruleTag)
        try dbWrite { db in
            guard let rule = try TagRule.fetchOne(db, key: id), rule.deletedAt == nil else { throw TagError.noSuchRule }
            var fields: JSONMap = [:]
            if kind != nil || value != nil {
                let kind = kind ?? rule.matchKind
                let value = try matchValue(kind: kind, value: value ?? rule.matchValue, db: db)
                if kind != rule.matchKind { fields["match_kind"] = .string(kind.rawValue) }
                if value != rule.matchValue { fields["match_value"] = .string(value) }
            }
            if let tag, tag != rule.tag { fields["tag"] = .string(tag) }
            if let enabled, enabled != rule.enabled { fields["enabled"] = .bool(enabled) }
            guard !fields.isEmpty else { return }
            try write(.tagRules, id: id, fields: fields, db: db)
        }
        trigger(.localChange)
    }

    /// Removes the rule. Tags it added stay on their items.
    public func deleteTagRule(_ id: EntityID) throws {
        try dbWrite { db in
            guard try TagRule.fetchOne(db, key: id)?.deletedAt == nil else { throw TagError.noSuchRule }
            try record(.tagRules, id: id, op: .delete, db: db)
        }
        trigger(.localChange)
    }

    public func tagState(itemIDs: [EntityID] = []) throws -> TagState {
        try dbRead { db in try TagQuery.state(db, itemIDs: itemIDs) }
    }

    // MARK: - Internal

    private func retag(_ norms: [String], to name: String) throws {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let target = TagNormalization.normalize(name)
        guard !target.isEmpty else { throw TagError.emptyTag }
        let sources = Set(norms.filter { !$0.isEmpty })
        try dbWrite { db in
            let old = try itemsTagged(sources, db: db)
            let keeps = try itemsTagged(sources.contains(target) ? [] : [target], db: db)
            for itemID in old.keys.sorted() {
                // The add comes first, so a push that splits the batch never leaves the item untagged.
                if keeps[itemID] == nil {
                    try write(
                        .itemTags, id: EntityID(),
                        fields: [
                            "item_id": .string(itemID.string), "tag": .string(name),
                            "source": .string(TagSource.user.rawValue),
                        ], db: db)
                }
                for row in old[itemID] ?? [] { try record(.itemTags, id: row.id, op: .delete, db: db) }
            }
            for rule in try liveRules(db) where rule.tag != name && sources.contains(TagNormalization.normalize(rule.tag)) {
                try write(.tagRules, id: rule.id, fields: ["tag": .string(name)], db: db)
            }
        }
        trigger(.localChange)
    }

    /// Live rows with one of `norms`, by item, oldest first.
    private func itemsTagged(_ norms: Set<String>, db: Database) throws -> [EntityID: [ItemTag]] {
        guard !norms.isEmpty else { return [:] }
        let rows = try ItemTag.filter(norms.contains(Column("tag_norm")) && Column("deleted_at") == nil)
            .order(Column("added_at"), Column("id")).fetchAll(db)
        return Dictionary(grouping: rows, by: \.itemId)
    }

    private func liveRules(_ db: Database) throws -> [TagRule] {
        try TagRule.filter(Column("deleted_at") == nil).order(Column("created_at"), Column("id")).fetchAll(db)
    }

    private func ruleTag(_ tag: String) throws -> String {
        let tag = tag.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !TagNormalization.normalize(tag).isEmpty else { throw TagError.emptyTag }
        return tag
    }

    private func matchValue(kind: TagRuleMatch, value: String, db: Database) throws -> String {
        switch kind {
        case .domain:
            guard let host = TagRules.domainMatchValue(value) else { throw TagError.invalidMatch }
            return host
        case .type:
            let type = value.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !type.isEmpty else { throw TagError.invalidMatch }
            return type
        case .collection:
            guard let id = EntityID(value), let collection = try LibraryCollection.fetchOne(db, key: id),
                collection.deletedAt == nil
            else { throw TagError.invalidMatch }
            return id.string
        default:
            throw TagError.invalidMatch
        }
    }
}
