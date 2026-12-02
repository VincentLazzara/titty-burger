import Foundation
import GRDB

/// Past purchases from pasted CSV (WP-7.3, SHOP-14): a header row names the columns; title is
/// required, the rest are optional. Columns: title, category, house, price (or price_paid),
/// currency, date (or bought_at, yyyy-MM-dd or M/d/yyyy), verdict (glad, regret or neutral; also
/// "yes"/"no"), note. Rows without a title are skipped.
public enum PastPurchaseImport {
    public struct Row: Equatable, Sendable {
        public var title: String
        public var category: String?
        public var house: String?
        public var price: Decimal?
        public var currency: String?
        public var boughtAt: String?
        public var verdict: String
        public var note: String?
    }

    public static func parse(_ text: String) -> [Row] {
        let lines = records(text)
        guard let header = lines.first else { return [] }
        let names = header.map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
        func column(_ keys: String...) -> Int? { names.firstIndex { keys.contains($0) } }
        let title = column("title", "item", "name")
        guard let title else { return [] }
        let category = column("category")
        let house = column("house", "auction house", "store", "seller")
        let price = column("price", "price_paid", "paid")
        let currency = column("currency")
        let date = column("date", "bought_at", "bought")
        let verdict = column("verdict", "glad")
        let note = column("note", "notes")
        return lines.dropFirst().compactMap { cells in
            func value(_ index: Int?) -> String? {
                guard let index, index < cells.count else { return nil }
                let text = cells[index].trimmingCharacters(in: .whitespacesAndNewlines)
                return text.isEmpty ? nil : text
            }
            guard let name = value(title) else { return nil }
            return Row(
                title: name, category: value(category)?.lowercased(), house: value(house),
                price: value(price).flatMap { Decimal(string: $0.filter { "0123456789.".contains($0) }) },
                currency: value(currency)?.uppercased() ?? (value(price)?.contains("$") == true ? "USD" : nil),
                boughtAt: value(date).flatMap(isoDate), verdict: verdictOf(value(verdict)), note: value(note))
        }
    }

    static func verdictOf(_ text: String?) -> String {
        switch text?.lowercased() {
        case "glad", "yes", "good", "happy", "+": "glad"
        case "regret", "no", "bad", "-": "regret"
        default: "neutral"
        }
    }

    static func isoDate(_ text: String) -> String? {
        let formats = ["yyyy-MM-dd", "M/d/yyyy", "M/d/yy"]
        for format in formats {
            let parser = DateFormatter()
            parser.locale = Locale(identifier: "en_US_POSIX")
            parser.timeZone = TimeZone(identifier: "UTC")
            parser.dateFormat = format
            if let date = parser.date(from: text) {
                parser.dateFormat = "yyyy-MM-dd"
                return parser.string(from: date)
            }
        }
        return nil
    }

    /// CSV records with quoted cells ("a, b" and "" escapes).
    static func records(_ text: String) -> [[String]] {
        var rows: [[String]] = []
        var row: [String] = []
        var cell = ""
        var quoted = false
        var iterator = Array(text).makeIterator()
        var pending: Character? = nil
        while let char = pending ?? iterator.next() {
            pending = nil
            if quoted {
                if char == "\"" {
                    if let next = iterator.next() {
                        if next == "\"" { cell.append("\"") } else { quoted = false; pending = next }
                    } else {
                        quoted = false
                    }
                } else {
                    cell.append(char)
                }
            } else if char == "\"" {
                quoted = true
            } else if char == "," || char == "\t" {
                row.append(cell)
                cell = ""
            } else if char == "\n" || char == "\r\n" || char == "\r" {
                row.append(cell)
                if row.contains(where: { !$0.isEmpty }) { rows.append(row) }
                row = []
                cell = ""
            } else {
                cell.append(char)
            }
        }
        row.append(cell)
        if row.contains(where: { !$0.isEmpty }) { rows.append(row) }
        return rows
    }
}

extension SyncEngine {
    /// Saves pasted past purchases; returns how many.
    @discardableResult
    public func addPastPurchases(_ rows: [PastPurchaseImport.Row]) throws -> Int {
        try dbWrite { db in
            for row in rows {
                var fields: JSONMap = ["title": .string(row.title), "verdict": .string(row.verdict)]
                fields["category"] = row.category.map(JSONValue.string)
                fields["house"] = row.house.map(JSONValue.string)
                fields["price_paid"] = row.price.map { .number(NSDecimalNumber(decimal: $0).doubleValue) }
                fields["currency"] = row.currency.map(JSONValue.string)
                fields["bought_at"] = row.boughtAt.map(JSONValue.string)
                fields["note"] = row.note.map(JSONValue.string)
                try write(.pastPurchases, id: EntityID(), fields: fields, db: db)
            }
        }
        trigger(.localChange)
        return rows.count
    }

    /// The household's profile text and monthly cap (Settings > Assistant).
    public func setAssistantProfile(profile: String?, monthlyBudget: Decimal?) throws {
        var fields: JSONMap = [:]
        if let profile { fields["profile_md"] = .string(profile) }
        if let monthlyBudget { fields["monthly_budget_usd"] = .number(NSDecimalNumber(decimal: monthlyBudget).doubleValue) }
        guard !fields.isEmpty else { return }
        try write(.assistantProfile, id: userID, fields: fields)
    }

    /// This calendar month's (UTC) Claude spend from the pulled call log.
    public func assistantSpendThisMonth(now: Date = Date()) throws -> Decimal {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        let start = calendar.dateInterval(of: .month, for: now)?.start ?? now
        return try dbRead { db in
            try AssistantCall.filter(Column("at") >= StoreDate.text(start)).fetchAll(db).reduce(Decimal(0)) { $0 + $1.costUsd }
        }
    }
}
