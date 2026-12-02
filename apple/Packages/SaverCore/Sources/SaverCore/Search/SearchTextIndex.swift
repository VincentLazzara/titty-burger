import Foundation
import GRDB

/// `search_text` (`02` client tables): the plain text of the article and transcript files that are on
/// this device, which the local FTS indexes as `item_search.article` and `.transcript`. The text
/// follows the cache: the current file (`reading_content.html_asset_id`,
/// `transcripts.segments_asset_id`) must have a `local_asset_cache` entry and bytes here. When the
/// file goes, its text goes too, so a local match on that text always opens offline.
public enum SearchTextIndex {
    /// The server keeps the first 400,000 characters of an article as search text (ADR-0007).
    public static let maxCharacters = 400_000

    public struct Update: Sendable, Equatable {
        /// Fields read from a file and written.
        public var indexed = 0
        /// Fields set to null because their file is no longer here.
        public var cleared = 0

        public init(indexed: Int = 0, cleared: Int = 0) {
            self.indexed = indexed
            self.cleared = cleared
        }
    }

    /// Brings `search_text` in line with the files here. A field is read again when its row is
    /// older than the cache entry's `last_used_at`: a new file, or one that was opened since (a
    /// cheap re-read). Files are read outside the write transaction.
    @discardableResult
    public static func update(_ store: LocalStore, now: Date = Date()) throws -> Update {
        let (sources, rows) = try store.pool.read { db in (try currentFiles(db), try storedRows(db)) }
        var read: [Key: String] = [:]
        var clear: Set<Key> = []
        for (key, source) in sources {
            let file = store.directoryURL.appendingPathComponent(source.path)
            let row = rows[key.item]
            let stored = key.field == .article ? row?.article : row?.transcript
            let fresh = row.map { source.lastUsed <= $0.updated } ?? false
            guard !(stored == true && fresh) else { continue }
            if let text = text(of: file, field: key.field) {
                read[key] = text
            } else if stored == true {
                clear.insert(key)
            }
        }
        for (item, row) in rows {
            for (field, stored) in [(Field.article, row.article), (.transcript, row.transcript)]
            where stored && sources[Key(item: item, field: field)] == nil {
                clear.insert(Key(item: item, field: field))
            }
        }
        guard !read.isEmpty || !clear.isEmpty else { return Update() }
        let stamp = StoreDate.text(now)
        try store.pool.write { db in
            for (key, value) in read.map({ ($0.key, Optional($0.value)) }) + clear.map({ ($0, nil) }) {
                let column = key.field.rawValue
                try db.execute(
                    sql: "UPDATE search_text SET \(column) = ?, updated_at = ? WHERE item_id = ?",
                    arguments: [value, stamp, key.item])
                if db.changesCount == 0, value != nil {
                    try db.execute(
                        sql: "INSERT INTO search_text (item_id, \(column), updated_at) VALUES (?, ?, ?)",
                        arguments: [key.item, value, stamp])
                }
            }
            try db.execute(sql: "DELETE FROM search_text WHERE article IS NULL AND transcript IS NULL")
        }
        return Update(indexed: read.count, cleared: clear.count)
    }

    /// Item ids whose article (or transcript) text is in `search_text`, by field.
    public static func fieldsHere(_ db: Database, items: Set<EntityID>) throws -> [EntityID: Set<SearchField>] {
        var result: [EntityID: Set<SearchField>] = [:]
        let rows = try Row.fetchCursor(
            db, sql: "SELECT item_id, article IS NOT NULL, transcript IS NOT NULL FROM search_text")
        while let row = try rows.next() {
            let id: EntityID = row[0]
            guard items.contains(id) else { continue }
            var fields = Set<SearchField>()
            if row[1] as Bool { fields.insert(.article) }
            if row[2] as Bool { fields.insert(.transcript) }
            result[id] = fields
        }
        return result
    }

    // MARK: - Plain text

    /// The text of a stored article (ADR-0007: a sanitized fragment): tags removed, a space for each
    /// block boundary, entities decoded, white space collapsed, at most `maxCharacters`.
    public static func plainText(html: String) -> String {
        var output = String.UnicodeScalarView()
        output.reserveCapacity(min(html.unicodeScalars.count, maxCharacters))
        let scalars = Array(html.unicodeScalars)
        var index = 0
        var pendingSpace = false
        var count = 0
        func append(_ scalar: Unicode.Scalar) {
            if scalar.properties.isWhitespace {
                pendingSpace = !output.isEmpty
                return
            }
            if pendingSpace {
                output.append(" ")
                count += 1
                pendingSpace = false
            }
            output.append(scalar)
            count += 1
        }
        while index < scalars.count, count < maxCharacters {
            let scalar = scalars[index]
            if scalar == "<" {
                let (end, name, closing) = tag(scalars, from: index)
                if !closing, name == "script" || name == "style" {
                    index = skip(scalars, after: end, closingTag: name)
                } else {
                    if !inline.contains(name) { pendingSpace = !output.isEmpty }
                    index = end
                }
            } else if scalar == "&", let (decoded, end) = entity(scalars, from: index) {
                decoded.unicodeScalars.forEach(append)
                index = end
            } else {
                append(scalar)
                index += 1
            }
        }
        return String(String(output).prefix(maxCharacters))
    }

    /// The segment texts of a transcript asset (ADR-0008), joined with one space, as the server's
    /// `transcripts.text`. Nil when the file is not a transcript.
    public static func plainText(transcript data: Data) -> String? {
        struct File: Decodable {
            struct Segment: Decodable { var text: String }
            var segments: [Segment]
        }
        guard let file = try? JSONDecoder().decode(File.self, from: data) else { return nil }
        return String(file.segments.map(\.text).joined(separator: " ").prefix(maxCharacters))
    }

    // MARK: - Internal

    enum Field: String {
        case article, transcript
    }

    struct Key: Hashable {
        var item: EntityID
        var field: Field
    }

    private struct Source {
        var path: String
        var lastUsed: Date
    }

    private struct Stored {
        var article: Bool
        var transcript: Bool
        var updated: Date
    }

    private static func currentFiles(_ db: Database) throws -> [Key: Source] {
        var result: [Key: Source] = [:]
        for (table, column, field) in [
            ("reading_content", "html_asset_id", Field.article), ("transcripts", "segments_asset_id", .transcript),
        ] {
            let rows = try Row.fetchCursor(
                db,
                sql: """
                    SELECT d.id, c.path, c.last_used_at FROM \(table) d
                    JOIN assets a ON a.id = d.\(column) AND a.deleted_at IS NULL
                    JOIN local_asset_cache c ON c.asset_id = a.id
                    WHERE d.deleted_at IS NULL
                    """)
            while let row = try rows.next() {
                result[Key(item: row[0], field: field)] = Source(
                    path: row[1], lastUsed: StoreDate.date(row[2] as DatabaseValue) ?? .distantFuture)
            }
        }
        return result
    }

    private static func storedRows(_ db: Database) throws -> [EntityID: Stored] {
        var result: [EntityID: Stored] = [:]
        let rows = try Row.fetchCursor(
            db, sql: "SELECT item_id, article IS NOT NULL, transcript IS NOT NULL, updated_at FROM search_text")
        while let row = try rows.next() {
            result[row[0]] = Stored(
                article: row[1], transcript: row[2], updated: StoreDate.date(row[3] as DatabaseValue) ?? .distantPast)
        }
        return result
    }

    private static func text(of file: URL, field: Field) -> String? {
        guard let data = try? Data(contentsOf: file) else { return nil }
        switch field {
        case .article: return plainText(html: String(decoding: data, as: UTF8.self))
        case .transcript: return plainText(transcript: data)
        }
    }

    /// Elements that do not separate words.
    private static let inline: Set<String> = [
        "a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "del", "dfn", "em", "i", "ins", "kbd", "mark", "q", "s",
        "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var", "",
    ]

    /// The end of the tag at `start` (after `>`), its lower-case name and whether it closes.
    private static func tag(_ scalars: [Unicode.Scalar], from start: Int) -> (Int, String, Bool) {
        var index = start + 1
        if scalars[index...].starts(with: "!--".unicodeScalars) {
            while index < scalars.count, !scalars[index...].starts(with: "-->".unicodeScalars) { index += 1 }
            return (min(index + 3, scalars.count), "!", false)
        }
        let closing = index < scalars.count && scalars[index] == "/"
        if closing { index += 1 }
        var name = String.UnicodeScalarView()
        while index < scalars.count, scalars[index].properties.isAlphabetic || ("0"..."9").contains(scalars[index]) {
            name.append(scalars[index])
            index += 1
        }
        var quote: Unicode.Scalar?
        while index < scalars.count {
            let scalar = scalars[index]
            index += 1
            if let open = quote {
                if scalar == open { quote = nil }
            } else if scalar == "\"" || scalar == "'" {
                quote = scalar
            } else if scalar == ">" {
                break
            }
        }
        return (index, String(name).lowercased(), closing)
    }

    /// The index after `</name ...>`, or the end.
    private static func skip(_ scalars: [Unicode.Scalar], after start: Int, closingTag name: String) -> Int {
        var index = start
        while index < scalars.count {
            if scalars[index] == "<" {
                let (end, found, closing) = tag(scalars, from: index)
                if closing && found == name { return end }
                index = end
            } else {
                index += 1
            }
        }
        return index
    }

    private static let named: [String: String] = [
        "amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": " ", "mdash": "\u{2014}",
        "ndash": "\u{2013}", "hellip": "\u{2026}", "lsquo": "\u{2018}", "rsquo": "\u{2019}", "ldquo": "\u{201C}",
        "rdquo": "\u{201D}", "copy": "\u{00A9}", "reg": "\u{00AE}", "trade": "\u{2122}", "shy": "",
    ]

    /// The text of the entity at `start` and the index after its `;`, or nil when it is not one.
    private static func entity(_ scalars: [Unicode.Scalar], from start: Int) -> (String, Int)? {
        var index = start + 1
        var body = String.UnicodeScalarView()
        while index < scalars.count, index - start <= 10, scalars[index] != ";" {
            body.append(scalars[index])
            index += 1
        }
        guard index < scalars.count, scalars[index] == ";", !body.isEmpty else { return nil }
        let text = String(body)
        if text.hasPrefix("#") {
            let digits = text.dropFirst()
            let value =
                digits.lowercased().hasPrefix("x") ? UInt32(digits.dropFirst(), radix: 16) : UInt32(digits, radix: 10)
            guard let value, let scalar = Unicode.Scalar(value) else { return nil }
            return (String(Character(scalar)), index + 1)
        }
        guard let decoded = named[text.lowercased()] else { return nil }
        return (decoded, index + 1)
    }
}
