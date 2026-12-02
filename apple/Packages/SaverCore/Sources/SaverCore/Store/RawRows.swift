import Foundation
import GRDB
import SQLite3

/// Columns read straight from the SQLite statement, for reads of every item in the library (the
/// Mac grid, batched statuses). GRDB's generic row decoding allocates per column and costs most of
/// the grid's 10,000-item budget in unoptimized builds (WP-2.1).
public struct RawRow {
    let statement: SQLiteStatement

    /// Runs `sql` and calls `body` for each row. The row is valid only inside `body`.
    public static func forEach(
        _ db: Database, _ sql: String, arguments: StatementArguments = [], _ body: (RawRow) throws -> Void
    ) throws {
        let statement = try db.makeStatement(sql: sql)
        try statement.setArguments(arguments)
        let raw = statement.sqliteStatement
        defer { sqlite3_reset(raw) }
        while true {
            let code = sqlite3_step(raw)
            if code == SQLITE_DONE { return }
            guard code == SQLITE_ROW else {
                throw DatabaseError(resultCode: ResultCode(rawValue: code), message: db.lastErrorMessage, sql: sql)
            }
            try body(RawRow(statement: raw))
        }
    }

    public func isNull(_ index: Int32) -> Bool {
        sqlite3_column_type(statement, index) == SQLITE_NULL
    }

    public func string(_ index: Int32) -> String? {
        sqlite3_column_text(statement, index).map { String(cString: $0) }
    }

    public func int(_ index: Int32) -> Int? {
        isNull(index) ? nil : Int(sqlite3_column_int64(statement, index))
    }

    public func int64(_ index: Int32) -> Int64? {
        isNull(index) ? nil : sqlite3_column_int64(statement, index)
    }

    public func bool(_ index: Int32) -> Bool {
        sqlite3_column_int64(statement, index) != 0
    }

    /// An id column, parsed from the column bytes.
    public func id(_ index: Int32) -> EntityID? {
        guard let text = sqlite3_column_text(statement, index) else { return nil }
        var bytes: uuid_t = (0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
        let parsed = text.withMemoryRebound(to: CChar.self, capacity: 37) { uuid_parse($0, &bytes) }
        return parsed == 0 ? EntityID(UUID(uuid: bytes)) : nil
    }

    public func value<Value: OpenEnum>(_ index: Int32, as type: Value.Type = Value.self) -> Value? {
        string(index).map(Value.init(rawValue:))
    }

    /// A `StoreDate` column (`yyyy-MM-dd HH:mm:ss.SSS` UTC), parsed from the column bytes; other
    /// forms go through `StoreDate.date`.
    public func date(_ index: Int32) -> Date? {
        guard let text = sqlite3_column_text(statement, index) else { return nil }
        guard sqlite3_column_bytes(statement, index) == 23 else {
            return StoreDate.date(String(cString: text).databaseValue)
        }
        func number(_ start: Int, _ count: Int) -> Int32? {
            var result: Int32 = 0
            for offset in start..<start + count {
                let byte = text[offset]
                guard byte >= 48, byte <= 57 else { return nil }
                result = result * 10 + Int32(byte - 48)
            }
            return result
        }
        guard let year = number(0, 4), let month = number(5, 2), let day = number(8, 2), let hour = number(11, 2),
            let minute = number(14, 2), let second = number(17, 2), let millis = number(20, 3)
        else { return StoreDate.date(String(cString: text).databaseValue) }
        var parts = tm()
        parts.tm_year = year - 1900
        parts.tm_mon = month - 1
        parts.tm_mday = day
        parts.tm_hour = hour
        parts.tm_min = minute
        parts.tm_sec = second
        let seconds = Int64(timegm(&parts))
        return Date(timeIntervalSince1970: Double(seconds * 1000 + Int64(millis)) / 1000)
    }
}
