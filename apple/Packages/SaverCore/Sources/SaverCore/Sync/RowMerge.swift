import Foundation

/// The server's merge rules (`02` §7) applied on the client, so a row merged here equals the row
/// `apply_change` would store. Rows are `JSONMap`s with the wire's snake_case keys.
public enum RowMerge {
    /// Fields merged per key, with versions in `field_versions["<field>.<key>"]`.
    public static let mapFields: Set<String> = [
        "user_overrides", "polish_params", "hover_save_sites", "attributes", "user_flags",
    ]
    /// Rows whose id is their item's id.
    public static let detailEntities: Set<SyncEntity> = [
        .productDetails, .auctionDetails, .readingContent, .transcripts, .itemAttributes,
    ]
    /// Rows that go with their item when it is purged.
    public static let childEntities: [SyncEntity] = [
        .assets, .itemCollections, .itemTags, .noteRevisions, .itemLinks, .reminders, .priceObservations,
        .researchReports, .planEntries, .productDetails, .auctionDetails, .readingContent, .transcripts,
        .itemAttributes,
    ]
    /// Item columns that a purge clears; the tombstone keeps only id, seq, deleted_at and purged_at.
    static let tombstoneKeys: Set<String> = ["id", "seq", "deleted_at", "purged_at"]

    /// Applies one change to `row` by last-writer-wins per field and per map key; `deleted_at`
    /// is last-writer-wins between delete and restore. `now` is the local time a delete writes.
    public static func overlay(
        _ row: JSONMap, op: OutboxOp, fields: JSONMap, versions: [String: String], now: String
    ) -> JSONMap {
        var row = row
        var stored = fieldVersions(of: row)
        switch op {
        case .upsert:
            for (field, value) in fields {
                if mapFields.contains(field) {
                    guard case let .object(changes) = value else { continue }
                    var current: JSONMap = if case let .object(map)? = row[field] { map } else { [:] }
                    for (key, keyValue) in changes {
                        let version = versions["\(field).\(key)"] ?? versions[field]
                        guard HybridLogicalClock.newer(version, than: stored["\(field).\(key)"]) else { continue }
                        if keyValue == .null { current.removeValue(forKey: key) } else { current[key] = keyValue }
                        stored["\(field).\(key)"] = version
                    }
                    row[field] = current.isEmpty ? .null : .object(current)
                } else if HybridLogicalClock.newer(versions[field], than: stored[field]) {
                    row[field] = value
                    stored[field] = versions[field]
                }
            }
        case .delete, .restore:
            let version = versions["deleted_at"]
            if HybridLogicalClock.newer(version, than: stored["deleted_at"]) {
                if op == .delete {
                    if row["deleted_at"] ?? .null == .null { row["deleted_at"] = .string(now) }
                } else {
                    row["deleted_at"] = .null
                }
                stored["deleted_at"] = version
            }
        default:
            break
        }
        row["field_versions"] = .object(stored.mapValues { .string($0) })
        return row
    }

    public static func fieldVersions(of row: JSONMap) -> [String: String] {
        guard case let .object(map)? = row["field_versions"] else { return [:] }
        return map.compactMapValues { if case let .string(text) = $0 { text } else { nil } }
    }

    /// Revisions that are nobody's parent and in nobody's `resolves` (`02` note_revisions).
    public static func leaves(_ revisions: [JSONMap]) -> [JSONMap] {
        var replaced = Set<String>()
        for revision in revisions {
            if let parent = revision["parent_rev_id"]?.stringValue { replaced.insert(parent) }
            if case let .array(ids)? = revision["resolves"] {
                replaced.formUnion(ids.compactMap(\.stringValue))
            }
        }
        return revisions.filter { !replaced.contains($0["id"]?.stringValue ?? "") }
    }

    /// The displayed leaf: the highest `field_versions.body_md`, then the higher id.
    public static func head(_ leaves: [JSONMap]) -> JSONMap? {
        leaves.max { a, b in
            let keyA = (fieldVersions(of: a)["body_md"] ?? "", a["id"]?.stringValue ?? "")
            let keyB = (fieldVersions(of: b)["body_md"] ?? "", b["id"]?.stringValue ?? "")
            return keyA.0 != keyB.0 ? keyA.0.utf8.lexicographicallyPrecedes(keyB.0.utf8) : keyA.1 < keyB.1
        }
    }

    /// A purged item as pulls deliver it: `{id, seq, deleted_at, purged_at}`.
    public static func tombstone(_ row: JSONMap, now: String) -> JSONMap {
        var tombstone = row.filter { tombstoneKeys.contains($0.key) }
        if tombstone["deleted_at"] ?? .null == .null { tombstone["deleted_at"] = .string(now) }
        if tombstone["purged_at"] ?? .null == .null { tombstone["purged_at"] = .string(now) }
        return tombstone
    }

    /// The item a row belongs to.
    public static func itemID(of entity: SyncEntity, row: JSONMap) -> String? {
        if entity == .items || detailEntities.contains(entity) { return row["id"]?.stringValue }
        return row["item_id"]?.stringValue
    }
}

extension JSONValue {
    public var stringValue: String? {
        if case let .string(text) = self { return text }
        return nil
    }

    var isNull: Bool { self == .null }
}
