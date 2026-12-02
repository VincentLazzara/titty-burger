import Foundation
import GRDB

/// Moves rows between the wire form (`JSONMap`, snake_case keys) and the typed tables of
/// WP-0.8a, through each table's `SyncedRecord` model, so the UI reads what sync wrote.
///
/// Some rows are partial: a purged item is only `{id, seq, deleted_at, purged_at}`, and a local
/// write can name a row this device never held. A `NOT NULL` column that such a row lacks gets
/// its SQL default, else a placeholder (`""`, `0`, the nil UUID, now). Readers skip purged items.
enum RowCodec {
    static let nilID = "00000000-0000-0000-0000-000000000000"

    static func load(_ entity: SyncEntity, id: EntityID, in db: Database) throws -> JSONMap? {
        guard let type = SyncedTables.type(for: entity) else { return nil }
        return try fetch(type, id: id, db: db)
    }

    static func loadAll(_ entity: SyncEntity, in db: Database) throws -> [JSONMap] {
        guard let type = SyncedTables.type(for: entity) else { return [] }
        return try fetchAll(type, db: db)
    }

    static func ids(_ entity: SyncEntity, in db: Database) throws -> [EntityID] {
        try EntityID.fetchAll(db, sql: "SELECT id FROM \(entity.rawValue) ORDER BY id")
    }

    static func save(_ entity: SyncEntity, row: JSONMap, in db: Database, now: Date) throws {
        guard let type = SyncedTables.type(for: entity) else { return }
        let complete = try completed(row, table: entity.rawValue, db: db, now: now)
        try save(type, row: complete, db: db)
    }

    static func delete(_ entity: SyncEntity, id: EntityID, in db: Database) throws {
        try db.execute(sql: "DELETE FROM \(entity.rawValue) WHERE id = ?", arguments: [id])
    }

    // MARK: - Typed records

    private static func save<T: SyncedRecord>(_ type: T.Type, row: JSONMap, db: Database) throws {
        let keyed = Dictionary(uniqueKeysWithValues: row.map { (camelCase($0.key), $0.value) })
        var record = try WireDate.decoder().decode(T.self, from: JSONEncoder().encode(keyed))
        // Not `upsert`: its ON CONFLICT clause overrides the `INSERT OR IGNORE` of the FTS triggers.
        try record.save(db)
    }

    private static func fetch<T: SyncedRecord>(_ type: T.Type, id: EntityID, db: Database) throws -> JSONMap? {
        try T.fetchOne(db, key: id).map(json)
    }

    private static func fetchAll<T: SyncedRecord>(_ type: T.Type, db: Database) throws -> [JSONMap] {
        try T.order(Column("id")).fetchAll(db).map(json)
    }

    private static func json<T: SyncedRecord>(_ record: T) throws -> JSONMap {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(WireDate.string(date))
        }
        let map = try JSONDecoder().decode(JSONMap.self, from: encoder.encode(record))
        return Dictionary(uniqueKeysWithValues: map.map { (snakeCase($0.key), $0.value) })
    }

    // MARK: - Missing columns

    private static func completed(_ row: JSONMap, table: String, db: Database, now: Date) throws -> JSONMap {
        var row = row
        for column in try db.columns(in: table) where column.isNotNull && (row[column.name] ?? .null) == .null {
            row[column.name] = placeholder(column, now: now)
        }
        return row
    }

    private static func placeholder(_ column: ColumnInfo, now: Date) -> JSONValue {
        let type = column.type.uppercased()
        if column.name == "field_versions" { return .object([:]) }
        if let sql = column.defaultValueSQL {
            // Every NOT NULL INTEGER column with a default in the synced tables is a boolean.
            if type == "INTEGER" { return .bool(sql != "0") }
            let text = sql.trimmingCharacters(in: CharacterSet(charactersIn: "'"))
            if let json = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)), json.isContainer {
                return json
            }
            return .string(text)
        }
        switch type {
        case "INTEGER", "REAL": return .number(0)
        default:
            if column.name == "id" || column.name.hasSuffix("_id") { return .string(nilID) }
            if column.name.hasSuffix("_at") { return .string(WireDate.string(now)) }
            return .string("")
        }
    }

    // MARK: - Keys

    static func camelCase(_ key: String) -> String {
        let parts = key.split(separator: "_", omittingEmptySubsequences: false)
        guard parts.count > 1 else { return key }
        return String(parts[0]) + parts.dropFirst().map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined()
    }

    static func snakeCase(_ key: String) -> String {
        var result = ""
        for character in key {
            if character.isUppercase {
                result += "_" + character.lowercased()
            } else {
                result.append(character)
            }
        }
        return result
    }
}

extension JSONValue {
    var isContainer: Bool {
        switch self {
        case .array, .object: true
        default: false
        }
    }
}
