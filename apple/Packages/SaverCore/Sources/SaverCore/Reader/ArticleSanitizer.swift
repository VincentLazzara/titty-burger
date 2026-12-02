import Foundation

/// The client-side pass over a stored `article_html` fragment before it renders (ADR-0007, `03`
/// "Archive output": clients sanitize again). An allow-list tokenizer: the output is built only
/// from allowed tags and attributes, so markup the list does not name never reaches the reader.
///
/// - Tags and attributes are those of the worker's nh3 list. `img` keeps only
///   `src="saver-asset://<uuid>"` (else the image goes); `a` keeps `href` with http, https or
///   mailto and gets `rel="noopener noreferrer"`.
/// - `script`, `style` and the other raw-text or foreign elements go with their content. Other
///   tags go, their text stays. Comments, doctypes and processing instructions go.
/// - Closing tags are emitted only for elements this pass opened, so the fragment cannot close
///   the reader's own page structure.
public enum ArticleSanitizer {
    public static let assetScheme = "saver-asset"

    static let allowedTags: Set<String> = [
        "a", "abbr", "article", "aside", "b", "blockquote", "br", "caption", "cite", "code", "col", "colgroup", "dd",
        "del", "details", "div", "dl", "dt", "em", "figcaption", "figure", "h1", "h2", "h3", "h4", "h5", "h6", "hr",
        "i", "img", "ins", "kbd", "li", "mark", "ol", "p", "pre", "q", "s", "samp", "section", "small", "span",
        "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "time", "tr", "u", "ul",
        "wbr",
    ]
    static let voidTags: Set<String> = ["br", "col", "hr", "img", "wbr"]
    /// Elements whose content is dropped with them.
    static let droppedWithContent: Set<String> = [
        "script", "style", "template", "iframe", "noscript", "noembed", "noframes", "textarea", "title", "xmp",
        "object", "svg", "math", "select", "head", "plaintext",
    ]

    public static func sanitize(_ html: String) -> String {
        var scanner = Scanner(Array(html.utf8))
        return scanner.run()
    }

    /// The `article_image` id of a `saver-asset://<uuid>` address, or nil for any other value.
    public static func assetID(_ value: String) -> EntityID? {
        let prefix = "\(assetScheme)://"
        guard value.count == prefix.count + 36, value.lowercased().hasPrefix(prefix) else { return nil }
        return EntityID(String(value.dropFirst(prefix.count)))
    }

    /// An `href` the reader may keep: http, https or mailto, without control characters.
    static func safeLink(_ raw: String) -> String? {
        let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !value.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) else { return nil }
        let lower = value.lowercased()
        guard ["http://", "https://", "mailto:"].contains(where: { lower.hasPrefix($0) }) else { return nil }
        return value
    }

    // MARK: - Scanner

    private struct Tag {
        var name: String
        var attributes: [(String, String)]
        var selfClosing: Bool
    }

    private struct Scanner {
        let bytes: [UInt8]
        var index = 0
        var output: [UInt8] = []
        var open: [String] = []

        init(_ bytes: [UInt8]) {
            self.bytes = bytes
            output.reserveCapacity(bytes.count)
        }

        mutating func run() -> String {
            while index < bytes.count {
                let byte = bytes[index]
                switch byte {
                case UInt8(ascii: "<"): markup()
                case UInt8(ascii: "&"):
                    if let end = ArticleSanitizer.referenceEnd(bytes, from: index) {
                        output.append(contentsOf: bytes[index..<end])
                        index = end
                    } else {
                        append("&amp;")
                        index += 1
                    }
                case UInt8(ascii: ">"):
                    append("&gt;")
                    index += 1
                case 0:
                    index += 1
                default:
                    output.append(byte)
                    index += 1
                }
            }
            for name in open.reversed() { append("</\(name)>") }
            return String(decoding: output, as: UTF8.self)
        }

        private mutating func markup() {
            let next = peek(1)
            if starts(with: "<!--") {
                index = find("-->", from: index + 4).map { $0 + 3 } ?? bytes.count
            } else if starts(with: "<![CDATA[") {
                index = find("]]>", from: index + 9).map { $0 + 3 } ?? bytes.count
            } else if next == UInt8(ascii: "!") || next == UInt8(ascii: "?") {
                index = find(">", from: index + 2).map { $0 + 1 } ?? bytes.count
            } else if next == UInt8(ascii: "/"), isLetter(peek(2)) {
                index += 2
                guard let tag = readTag() else { return }
                close(tag.name)
            } else if isLetter(next) {
                index += 1
                guard let tag = readTag() else { return }
                start(tag)
            } else {
                append("&lt;")
                index += 1
            }
        }

        private mutating func start(_ tag: Tag) {
            if ArticleSanitizer.droppedWithContent.contains(tag.name) {
                if !tag.selfClosing { skipContent(of: tag.name) }
                return
            }
            guard ArticleSanitizer.allowedTags.contains(tag.name) else { return }
            guard let attributes = ArticleSanitizer.attributes(of: tag) else { return }
            append("<\(tag.name)")
            for (name, value) in attributes { append(" \(name)=\"\(ArticleSanitizer.escapeAttribute(value))\"") }
            append(">")
            if !ArticleSanitizer.voidTags.contains(tag.name) { open.append(tag.name) }
        }

        private mutating func close(_ name: String) {
            guard let position = open.lastIndex(of: name) else { return }
            for element in open[position...].reversed() { append("</\(element)>") }
            open.removeSubrange(position...)
        }

        /// Skips to after the matching end tag (or to the end of the input).
        private mutating func skipContent(of name: String) {
            let closing = Array("</\(name)".utf8)
            var position = index
            while position + closing.count <= bytes.count {
                if lowercasedEqual(at: position, closing) {
                    let after = position + closing.count
                    if after >= bytes.count || isSpace(bytes[after]) || bytes[after] == UInt8(ascii: ">")
                        || bytes[after] == UInt8(ascii: "/")
                    {
                        index = find(">", from: after).map { $0 + 1 } ?? bytes.count
                        return
                    }
                }
                position += 1
            }
            index = bytes.count
        }

        /// Reads a tag name and its attributes up to `>`. Nil (and the rest dropped) at the end of
        /// the input, as a browser drops an unfinished tag.
        private mutating func readTag() -> Tag? {
            let nameStart = index
            while index < bytes.count, !isSpace(bytes[index]), bytes[index] != UInt8(ascii: "/"),
                bytes[index] != UInt8(ascii: ">")
            {
                index += 1
            }
            let name = String(decoding: bytes[nameStart..<index], as: UTF8.self).lowercased()
            var attributes: [(String, String)] = []
            var selfClosing = false
            while index < bytes.count {
                let byte = bytes[index]
                if isSpace(byte) {
                    index += 1
                } else if byte == UInt8(ascii: ">") {
                    index += 1
                    return Tag(name: name, attributes: attributes, selfClosing: selfClosing)
                } else if byte == UInt8(ascii: "/") {
                    selfClosing = peek(1) == UInt8(ascii: ">")
                    index += 1
                } else {
                    guard let attribute = readAttribute() else { break }
                    if !attributes.contains(where: { $0.0 == attribute.0 }) { attributes.append(attribute) }
                    selfClosing = false
                }
            }
            index = bytes.count
            return nil
        }

        private mutating func readAttribute() -> (String, String)? {
            let nameStart = index
            index += 1
            while index < bytes.count, !isSpace(bytes[index]), ![UInt8(ascii: "/"), UInt8(ascii: ">"), UInt8(ascii: "=")]
                .contains(bytes[index])
            {
                index += 1
            }
            let name = String(decoding: bytes[nameStart..<index], as: UTF8.self).lowercased()
            while index < bytes.count, isSpace(bytes[index]) { index += 1 }
            guard index < bytes.count, bytes[index] == UInt8(ascii: "=") else { return (name, "") }
            index += 1
            while index < bytes.count, isSpace(bytes[index]) { index += 1 }
            guard index < bytes.count else { return nil }
            let quote = bytes[index]
            if quote == UInt8(ascii: "\"") || quote == UInt8(ascii: "'") {
                guard let end = bytes[(index + 1)...].firstIndex(of: quote) else { return nil }
                let value = String(decoding: bytes[(index + 1)..<end], as: UTF8.self)
                index = end + 1
                return (name, value)
            }
            let valueStart = index
            while index < bytes.count, !isSpace(bytes[index]), bytes[index] != UInt8(ascii: ">") { index += 1 }
            return (name, String(decoding: bytes[valueStart..<index], as: UTF8.self))
        }

        // MARK: Bytes

        private func peek(_ offset: Int) -> UInt8? {
            index + offset < bytes.count ? bytes[index + offset] : nil
        }

        private func starts(with text: String) -> Bool { lowercasedEqual(at: index, Array(text.utf8)) }

        private func lowercasedEqual(at position: Int, _ pattern: [UInt8]) -> Bool {
            guard position + pattern.count <= bytes.count else { return false }
            for offset in 0..<pattern.count where lower(bytes[position + offset]) != lower(pattern[offset]) {
                return false
            }
            return true
        }

        private func find(_ text: String, from start: Int) -> Int? {
            let pattern = Array(text.utf8)
            var position = start
            while position + pattern.count <= bytes.count {
                if bytes[position..<(position + pattern.count)].elementsEqual(pattern) { return position }
                position += 1
            }
            return nil
        }

        private mutating func append(_ text: String) { output.append(contentsOf: text.utf8) }

        private func isLetter(_ byte: UInt8?) -> Bool {
            guard let byte else { return false }
            return (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(lower(byte))
        }

        private func isSpace(_ byte: UInt8) -> Bool { byte == 0x20 || byte == 0x09 || byte == 0x0A || byte == 0x0C || byte == 0x0D }

        private func lower(_ byte: UInt8) -> UInt8 {
            (UInt8(ascii: "A")...UInt8(ascii: "Z")).contains(byte) ? byte + 32 : byte
        }
    }

    // MARK: - Attributes

    /// The attributes an allowed tag keeps, in a fixed order; nil drops the tag (an `img`
    /// without a `saver-asset` source).
    private static func attributes(of tag: Tag) -> [(String, String)]? {
        func value(_ name: String) -> String? { tag.attributes.first { $0.0 == name }?.1 }
        switch tag.name {
        case "a":
            let href = value("href").map(decodeReferences).flatMap(safeLink)
            return href.map { [("href", $0), ("rel", "noopener noreferrer")] } ?? []
        case "img":
            guard let id = value("src").map(decodeReferences).flatMap(assetID) else { return nil }
            var kept = [("src", "\(assetScheme)://\(id.string)")]
            if let alt = value("alt") { kept.append(("alt", decodeReferences(alt))) }
            return kept
        case "ol":
            return number(value("start"), in: -1_000_000...1_000_000).map { [("start", $0)] } ?? []
        case "td", "th":
            var kept: [(String, String)] = []
            for name in ["colspan", "rowspan"] {
                if let number = number(value(name), in: 1...1000) { kept.append((name, number)) }
            }
            if tag.name == "th", let scope = value("scope")?.lowercased(),
                ["row", "col", "rowgroup", "colgroup"].contains(scope)
            {
                kept.append(("scope", scope))
            }
            return kept
        case "time":
            return value("datetime").map { [("datetime", decodeReferences($0))] } ?? []
        default:
            return []
        }
    }

    private static func number(_ raw: String?, in range: ClosedRange<Int>) -> String? {
        guard let raw, let value = Int(raw.trimmingCharacters(in: .whitespaces)), range.contains(value) else {
            return nil
        }
        return String(value)
    }

    static func escapeAttribute(_ value: String) -> String {
        var result = ""
        result.reserveCapacity(value.utf8.count)
        for scalar in value.unicodeScalars {
            switch scalar {
            case "&": result += "&amp;"
            case "\"": result += "&quot;"
            case "<": result += "&lt;"
            case ">": result += "&gt;"
            case "\0": break
            default: result.unicodeScalars.append(scalar)
            }
        }
        return result
    }

    // MARK: - Character references

    private static let named: [String: String] = [
        "amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'", "nbsp": "\u{A0}", "colon": ":", "sol": "/",
        "tab": "\t", "newline": "\n", "period": ".", "comma": ",", "lpar": "(", "rpar": ")", "num": "#",
        "percnt": "%", "quest": "?", "equals": "=", "commat": "@",
    ]

    /// Decodes numeric references (with or without `;`) and common named ones. A reference it does
    /// not know stays as text and is escaped on output, so it cannot become markup or a scheme.
    static func decodeReferences(_ value: String) -> String {
        guard value.contains("&") else { return value }
        let scalars = Array(value.unicodeScalars)
        var result = String.UnicodeScalarView()
        var index = 0
        while index < scalars.count {
            guard scalars[index] == "&" else {
                result.append(scalars[index])
                index += 1
                continue
            }
            var cursor = index + 1
            if cursor < scalars.count, scalars[cursor] == "#" {
                cursor += 1
                let hex = cursor < scalars.count && (scalars[cursor] == "x" || scalars[cursor] == "X")
                if hex { cursor += 1 }
                let digitsStart = cursor
                while cursor < scalars.count, cursor - digitsStart < 8,
                    hex ? scalars[cursor].properties.isASCIIHexDigit : ("0"..."9").contains(scalars[cursor])
                {
                    cursor += 1
                }
                if cursor > digitsStart,
                    let code = UInt32(String(String.UnicodeScalarView(scalars[digitsStart..<cursor])), radix: hex ? 16 : 10)
                {
                    let decoded = Unicode.Scalar(code).flatMap { $0.value == 0 ? nil : $0 } ?? "\u{FFFD}"
                    result.append(decoded)
                    if cursor < scalars.count, scalars[cursor] == ";" { cursor += 1 }
                    index = cursor
                    continue
                }
            } else {
                let nameStart = cursor
                while cursor < scalars.count, cursor - nameStart < 32,
                    scalars[cursor].properties.isAlphabetic || ("0"..."9").contains(scalars[cursor])
                {
                    cursor += 1
                }
                if cursor < scalars.count, scalars[cursor] == ";",
                    let decoded = named[String(String.UnicodeScalarView(scalars[nameStart..<cursor])).lowercased()]
                {
                    result.append(contentsOf: decoded.unicodeScalars)
                    index = cursor + 1
                    continue
                }
            }
            result.append("&")
            index += 1
        }
        return String(result)
    }

    /// The end of a well-formed reference at `start` (`&name;`, `&#123;`, `&#x1F;`), or nil.
    static func referenceEnd(_ bytes: [UInt8], from start: Int) -> Int? {
        var cursor = start + 1
        let isDigit = { (byte: UInt8) in (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte) }
        let isHex = { (byte: UInt8) in
            isDigit(byte) || (UInt8(ascii: "a")...UInt8(ascii: "f")).contains(byte | 0x20)
        }
        let isAlnum = { (byte: UInt8) in
            isDigit(byte) || (UInt8(ascii: "a")...UInt8(ascii: "z")).contains(byte | 0x20)
        }
        var check = isAlnum
        if cursor < bytes.count, bytes[cursor] == UInt8(ascii: "#") {
            cursor += 1
            check = isDigit
            if cursor < bytes.count, bytes[cursor] | 0x20 == UInt8(ascii: "x") {
                cursor += 1
                check = isHex
            }
        } else if cursor >= bytes.count || !(UInt8(ascii: "a")...UInt8(ascii: "z")).contains(bytes[cursor] | 0x20) {
            return nil
        }
        let first = cursor
        while cursor < bytes.count, cursor - first < 32, check(bytes[cursor]) { cursor += 1 }
        guard cursor > first, cursor < bytes.count, bytes[cursor] == UInt8(ascii: ";") else { return nil }
        return cursor + 1
    }
}
