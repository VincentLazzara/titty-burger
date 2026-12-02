import Foundation

/// A value in a log entry: an id, a state, a count or a flag. Never content.
public enum LogValue: Equatable, Sendable, Codable {
    case string(String)
    case int(Int)
    case bool(Bool)
    case null

    public init(from decoder: any Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Int.self) {
            self = .int(value)
        } else {
            self = .string(try container.decode(String.self))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case let .string(value): try container.encode(value)
        case let .int(value): try container.encode(value)
        case let .bool(value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }

    var text: String {
        switch self {
        case let .string(value): value
        case let .int(value): String(value)
        case let .bool(value): String(value)
        case .null: "null"
        }
    }
}

extension LogValue: ExpressibleByStringLiteral, ExpressibleByIntegerLiteral, ExpressibleByBooleanLiteral,
    ExpressibleByNilLiteral
{
    public init(stringLiteral value: String) { self = .string(value) }
    public init(integerLiteral value: Int) { self = .int(value) }
    public init(booleanLiteral value: Bool) { self = .bool(value) }
    public init(nilLiteral: ()) { self = .null }
}

/// Log redaction (`10` WP-0.12). Titles, notes, URLs and tokens never reach a log: a key that
/// names one loses its value, and a string value loses URLs, tokens and email addresses. The
/// rules are `tools/fixtures/log-redaction-cases.json`, which every layer's tests read.
public enum LogRedaction {
    public struct Rule: Equatable, Sendable {
        public let name: String
        public let pattern: String
        public let flags: String
        public let replace: String
    }

    public static let redacted = "[redacted]"
    public static let maxChars = 120

    public static let keyWords = [
        "authorization", "cookie", "token", "secret", "password", "apikey", "key", "url", "uri", "href", "title",
        "note", "body", "text", "html", "email", "name",
    ]

    public static let rules: [Rule] = [
        Rule(
            name: "authorization", pattern: #"\bauthorization\s*[:=]\s*(?:bearer\s+|basic\s+)?\S+"#, flags: "i",
            replace: "Authorization: [redacted]"),
        Rule(name: "bearer", pattern: #"\bbearer\s+[A-Za-z0-9._~+/=-]+"#, flags: "i", replace: "Bearer [redacted]"),
        Rule(
            name: "jwt", pattern: #"\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*"#, flags: "", replace: "[jwt]"),
        Rule(name: "url", pattern: #"[A-Za-z][A-Za-z0-9+.-]*://\S+"#, flags: "", replace: "[url]"),
        Rule(
            name: "email", pattern: #"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"#, flags: "", replace: "[email]"),
    ]

    private static let compiled: [(NSRegularExpression, String)] = rules.map { rule in
        let options: NSRegularExpression.Options = rule.flags.contains("i") ? [.caseInsensitive] : []
        // The patterns are constants; a bad one is a programming error.
        let expression = try! NSRegularExpression(pattern: rule.pattern, options: options)
        return (expression, NSRegularExpression.escapedTemplate(for: rule.replace))
    }

    /// One field as it is stored.
    public static func field(key: String, value: LogValue) -> LogValue {
        if case .null = value { return .null }
        let plain = key.lowercased().replacingOccurrences(of: "_", with: "").replacingOccurrences(of: "-", with: "")
        if keyWords.contains(where: { plain.contains($0) }) { return .string(redacted) }
        if case let .string(text) = value { return .string(cut(self.text(text))) }
        return value
    }

    /// The value rules only: for event names, and for text that has no key.
    public static func text(_ text: String) -> String {
        compiled.reduce(text) { out, rule in
            rule.0.stringByReplacingMatches(
                in: out, range: NSRange(out.startIndex..., in: out), withTemplate: rule.1)
        }
    }

    static func cut(_ text: String, to limit: Int = maxChars) -> String {
        let scalars = text.unicodeScalars
        guard scalars.count > limit else { return text }
        var out = String.UnicodeScalarView()
        out.append(contentsOf: scalars.prefix(limit))
        return String(out) + "…"
    }

    public static let maxFields = 12

    public static func fields(_ fields: [String: LogValue]) -> [String: LogValue] {
        var out: [String: LogValue] = [:]
        for key in fields.keys.sorted().prefix(maxFields) {
            out[String(key.prefix(40))] = field(key: key, value: fields[key]!)
        }
        return out
    }
}
