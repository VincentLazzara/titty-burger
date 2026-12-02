import Foundation
import GRDB

/// One comparison of an item (`item_links`, DEC-08): a link the user made with "Compare with…" to a
/// saved item or a web address, typed same variant, alternative or comparable. There is no
/// automated matching. A link shows on both items, because the three relations go both ways.
public struct Comparison: Identifiable, Equatable, Sendable {
    public enum Target: Equatable, Sendable {
        case item(EntityID, title: String?, type: ItemType?, state: ItemState)
        case url(URL)
    }

    public enum ItemState: Equatable, Sendable {
        case live
        case inTrash
        /// Purged, or not on this device yet.
        case gone
    }

    /// The `item_links` row.
    public var id: EntityID
    public var relation: LinkRelation
    public var note: String?
    public var target: Target
    public var createdAt: Date

    public init(id: EntityID, relation: LinkRelation, note: String? = nil, target: Target, createdAt: Date = Date()) {
        self.id = id
        self.relation = relation
        self.note = note
        self.target = target
        self.createdAt = createdAt
    }

    /// The saved item to open; nil for a web address or an item that is gone.
    public var openableItem: EntityID? {
        if case let .item(id, _, _, state) = target, state != .gone { return id }
        return nil
    }

    public var url: URL? {
        if case let .url(url) = target { return url }
        return nil
    }

    /// Relations in the order the sections show them.
    public static let relations: [LinkRelation] = [.sameVariant, .alternative, .comparable]
}

/// A saved item offered by "Compare with…".
public struct ComparisonCandidate: Identifiable, Equatable, Sendable {
    public var id: EntityID
    public var title: String?
    public var type: ItemType
    public var sourceDomain: String?
}

public enum ComparisonError: Error, Equatable {
    /// An item cannot be compared with itself.
    case sameItem
    /// The text is not a web address (`http` or `https` with a host).
    case invalidURL
    /// The item is not in the library (purged or unknown).
    case noItem
}

/// Web addresses typed in "Compare with…".
public enum ComparisonURL {
    /// `https://example.com/x`, or `example.com/x` read as `https://`. Nil for other schemes and text
    /// without a host.
    public static func parse(_ text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.contains(where: \.isWhitespace) else { return nil }
        let lower = trimmed.lowercased()
        let full = lower.hasPrefix("http://") || lower.hasPrefix("https://") || lower.contains("://")
            ? trimmed : "https://\(trimmed)"
        guard let url = URL(string: full), let scheme = url.scheme?.lowercased(), ["http", "https"].contains(scheme),
            let host = url.host(), host.contains(".") || host == "localhost"
        else { return nil }
        return url
    }
}

extension SyncEngine {
    /// The live links of the item in either direction, by relation, then oldest first.
    public func comparisons(itemID: EntityID) throws -> [Comparison] {
        try dbRead { db in try Comparison.read(db, itemID: itemID) }
    }

    /// Links the item to a saved item. A live link between the two (made from either) changes its
    /// relation and note instead of adding a second one. Returns the link id.
    @discardableResult
    public func addComparison(
        itemID: EntityID, relatedItemID: EntityID, relation: LinkRelation, note: String? = nil, linkID: EntityID = EntityID()
    ) throws -> EntityID {
        guard itemID != relatedItemID else { throw ComparisonError.sameItem }
        let id = try dbWrite { db -> EntityID in
            for id in [itemID, relatedItemID] {
                let exists = try Bool.fetchOne(
                    db, sql: "SELECT 1 FROM items WHERE id = ? AND purged_at IS NULL", arguments: [id]) ?? false
                guard exists else { throw ComparisonError.noItem }
            }
            let existing = try EntityID.fetchOne(
                db,
                sql: """
                    SELECT id FROM item_links WHERE deleted_at IS NULL
                    AND ((item_id = ?1 AND related_item_id = ?2) OR (item_id = ?2 AND related_item_id = ?1))
                    ORDER BY created_at, id LIMIT 1
                    """, arguments: [itemID, relatedItemID])
            if let existing {
                try write(.itemLinks, id: existing, fields: Self.linkFields(relation: relation, note: note), db: db)
                return existing
            }
            var fields = Self.linkFields(relation: relation, note: note)
            fields["item_id"] = .string(itemID.string)
            fields["related_item_id"] = .string(relatedItemID.string)
            try write(.itemLinks, id: linkID, fields: fields, db: db)
            return linkID
        }
        trigger(.localChange)
        return id
    }

    /// Links the item to a web address that is not a saved item. A live link of the item to the same
    /// address changes instead. Returns the link id.
    @discardableResult
    public func addComparison(
        itemID: EntityID, url: URL, relation: LinkRelation, note: String? = nil, linkID: EntityID = EntityID()
    ) throws -> EntityID {
        guard let url = ComparisonURL.parse(url.absoluteString) else { throw ComparisonError.invalidURL }
        let id = try dbWrite { db -> EntityID in
            let exists = try Bool.fetchOne(
                db, sql: "SELECT 1 FROM items WHERE id = ? AND purged_at IS NULL", arguments: [itemID]) ?? false
            guard exists else { throw ComparisonError.noItem }
            let existing = try EntityID.fetchOne(
                db,
                sql: "SELECT id FROM item_links WHERE deleted_at IS NULL AND item_id = ? AND url = ? ORDER BY created_at, id LIMIT 1",
                arguments: [itemID, url.absoluteString])
            if let existing {
                try write(.itemLinks, id: existing, fields: Self.linkFields(relation: relation, note: note), db: db)
                return existing
            }
            var fields = Self.linkFields(relation: relation, note: note)
            fields["item_id"] = .string(itemID.string)
            fields["url"] = .string(url.absoluteString)
            try write(.itemLinks, id: linkID, fields: fields, db: db)
            return linkID
        }
        trigger(.localChange)
        return id
    }

    public func setComparisonRelation(_ relation: LinkRelation, linkID: EntityID) throws {
        try write(.itemLinks, id: linkID, fields: ["relation": .string(relation.rawValue)])
    }

    /// Removes the link (a `delete` op); the related item stays in the library.
    public func removeComparison(linkID: EntityID) throws {
        try delete(.itemLinks, id: linkID)
    }

    /// Saved items for "Compare with…": live items other than this one and the ones it is already
    /// linked to, matching `query` in the title, source title or domain. Products and auctions first.
    public func comparisonCandidates(itemID: EntityID, query: String = "", limit: Int = 50) throws -> [ComparisonCandidate] {
        let pattern = "%" + query.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "%", with: "\\%")
            .replacingOccurrences(of: "_", with: "\\_") + "%"
        return try dbRead { db in
            let rows = try Row.fetchAll(
                db,
                sql: """
                    SELECT id, title, source_title, type, source_domain FROM items
                    WHERE deleted_at IS NULL AND purged_at IS NULL AND id <> ?1
                    AND id NOT IN (
                        SELECT related_item_id FROM item_links
                        WHERE deleted_at IS NULL AND item_id = ?1 AND related_item_id IS NOT NULL
                        UNION SELECT item_id FROM item_links WHERE deleted_at IS NULL AND related_item_id = ?1)
                    AND (COALESCE(title, '') LIKE ?2 ESCAPE '\\' OR COALESCE(source_title, '') LIKE ?2 ESCAPE '\\'
                        OR COALESCE(source_domain, '') LIKE ?2 ESCAPE '\\')
                    ORDER BY type IN ('product', 'auction') DESC, created_at DESC, id
                    LIMIT ?3
                    """, arguments: [itemID, pattern, limit])
            return rows.map { row in
                let title: String? = row["title"] ?? row["source_title"]
                return ComparisonCandidate(
                    id: row["id"], title: title, type: row["type"], sourceDomain: row["source_domain"])
            }
        }
    }

    static func linkFields(relation: LinkRelation, note: String?) -> JSONMap {
        let note = note?.trimmingCharacters(in: .whitespacesAndNewlines)
        return [
            "relation": .string(relation.rawValue),
            "note": note.flatMap { $0.isEmpty ? nil : JSONValue.string($0) } ?? .null,
        ]
    }
}

extension Comparison {
    static func read(_ db: Database, itemID: EntityID) throws -> [Comparison] {
        let links = try ItemLink.fetchAll(
            db,
            sql: "SELECT * FROM item_links WHERE deleted_at IS NULL AND (item_id = ?1 OR related_item_id = ?1)",
            arguments: [itemID])
        let otherIDs = links.compactMap { link in link.itemId == itemID ? link.relatedItemId : link.itemId }
        var items: [EntityID: Item] = [:]
        if !otherIDs.isEmpty {
            for item in try Item.filter(otherIDs.contains(Column("id"))).fetchAll(db) { items[item.id] = item }
        }
        var result: [Comparison] = []
        for link in links {
            let target: Target
            if let other = link.itemId == itemID ? link.relatedItemId : link.itemId {
                guard other != itemID else { continue }
                if let item = items[other], item.purgedAt == nil {
                    target = .item(
                        other, title: item.title ?? item.sourceTitle ?? item.sourceDomain, type: item.type,
                        state: item.deletedAt == nil ? .live : .inTrash)
                } else {
                    target = .item(other, title: nil, type: nil, state: .gone)
                }
            } else if let url = link.url.flatMap(URL.init(string:)) {
                target = .url(url)
            } else {
                continue
            }
            result.append(Comparison(id: link.id, relation: link.relation, note: link.note, target: target, createdAt: link.createdAt))
        }
        let order = Dictionary(uniqueKeysWithValues: relations.enumerated().map { ($1, $0) })
        return result.sorted {
            (order[$0.relation] ?? 9, $0.createdAt, $0.id.string) < (order[$1.relation] ?? 9, $1.createdAt, $1.id.string)
        }
    }
}
