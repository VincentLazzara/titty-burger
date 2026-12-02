import Foundation

/// A button of the note formatting bar (CAP-05, LIB-09).
public enum NoteFormat: String, CaseIterable, Sendable {
    case heading, bold, italic, bullets, numbers, link, code
}

/// Editor text and selection. Offsets count UTF-16 code units, as `NSRange` and `NSTextView` do.
public struct NoteTextState: Equatable, Sendable {
    public var text: String
    public var start: Int
    public var end: Int

    public init(text: String, start: Int, end: Int) {
        self.text = text
        self.start = start
        self.end = end
    }
}

/// The formatting bar as Markdown text, the same rules as the extension's quick note
/// (`extension/src/panel/markdown.ts`): headings, bold, italic, lists, links and code blocks.
/// Applying a format a second time removes it, except for links.
public enum NoteFormatting {
    static let fence = "```"
    static let linkTarget = "https://"

    public static func apply(_ format: NoteFormat, to state: NoteTextState) -> NoteTextState {
        let s = Text(state)
        switch format {
        case .heading: return prefixLines(s, pattern: "^#{1,6} ") { _ in "# " }
        case .bullets: return prefixLines(s, pattern: "^[-*+] ") { _ in "- " }
        case .numbers: return prefixLines(s, pattern: "^\\d+\\. ") { "\($0). " }
        case .bold: return wrap(s, marker: "**")
        case .italic: return wrap(s, marker: "_")
        case .link: return link(s)
        case .code: return code(s)
        }
    }

    /// The smallest replacement that turns `before` into `after`: UTF-16 range `from..<to` of
    /// `before` gets `insert`. The editor applies this, so undo and the cursor stay local.
    public static func diff(_ before: String, _ after: String) -> (from: Int, to: Int, insert: String) {
        let a = Array(before.utf16)
        let b = Array(after.utf16)
        let limit = min(a.count, b.count)
        var p = 0
        while p < limit && a[p] == b[p] { p += 1 }
        var q = 0
        while q < limit - p && a[a.count - 1 - q] == b[b.count - 1 - q] { q += 1 }
        return (p, a.count - q, String(utf16CodeUnits: Array(b[p..<(b.count - q)]), count: b.count - q - p))
    }

    // MARK: - Formats

    private static func prefixLines(_ s: Text, pattern: String, prefix: (Int) -> String) -> NoteTextState {
        let (from, to) = s.lineRange()
        let lines = s.slice(from, to).components(separatedBy: "\n")
        let regex = try! NSRegularExpression(pattern: pattern)
        func matches(_ line: String) -> Bool {
            regex.firstMatch(in: line, range: NSRange(location: 0, length: line.utf16.count)) != nil
        }
        func strip(_ line: String) -> String {
            regex.stringByReplacingMatches(in: line, range: NSRange(location: 0, length: line.utf16.count), withTemplate: "")
        }
        let filled = lines.filter { !isBlank($0) }
        let remove = !filled.isEmpty && filled.allSatisfy(matches)
        var n = 0
        let out = lines.map { line -> String in
            if remove { return strip(line) }
            if isBlank(line) && lines.count > 1 { return line }
            n += 1
            return prefix(n) + strip(line)
        }
        let block = out.joined(separator: "\n")
        let length = block.utf16.count
        let text = s.slice(0, from) + block + s.slice(to, s.count)
        if s.start == s.end && lines.count == 1 {
            let cursor = max(from, s.start + length - (to - from))
            return NoteTextState(text: text, start: cursor, end: cursor)
        }
        return NoteTextState(text: text, start: from, end: from + length)
    }

    private static func wrap(_ s: Text, marker: String) -> NoteTextState {
        var start = s.start
        var end = s.end
        // "**word **" is not bold in Markdown, so spaces at the edges stay outside the markers.
        while start < end && s.isSpace(at: start) { start += 1 }
        while end > start && s.isSpace(at: end - 1) { end -= 1 }
        let m = marker.utf16.count
        let inner = s.slice(start, end)
        let innerLength = end - start
        if innerLength > 0, start - m >= 0, s.slice(start - m, start) == marker, s.slice(end, end + m) == marker {
            return NoteTextState(
                text: s.slice(0, start - m) + inner + s.slice(end + m, s.count), start: start - m, end: end - m)
        }
        if innerLength >= 2 * m && inner.hasPrefix(marker) && inner.hasSuffix(marker) {
            let bare = s.slice(start + m, end - m)
            return NoteTextState(
                text: s.slice(0, start) + bare + s.slice(end, s.count), start: start, end: start + innerLength - 2 * m)
        }
        return NoteTextState(
            text: s.slice(0, start) + marker + inner + marker + s.slice(end, s.count), start: start + m, end: end + m)
    }

    private static func link(_ s: Text) -> NoteTextState {
        let selected = s.slice(s.start, s.end)
        let before = s.slice(0, s.start)
        let after = s.slice(s.end, s.count)
        if selected.range(of: "^https?://\\S+$", options: .regularExpression) != nil {
            return NoteTextState(text: "\(before)[](\(selected))\(after)", start: s.start + 1, end: s.start + 1)
        }
        let target = s.start + selected.utf16.count + 3
        return NoteTextState(
            text: "\(before)[\(selected)](\(linkTarget))\(after)", start: target, end: target + linkTarget.utf16.count)
    }

    private static func code(_ s: Text) -> NoteTextState {
        let (from, to) = s.lineRange()
        let prevStart = s.lastNewline(before: from - 1) + 1
        let nextEnd = s.firstNewline(from: to + 1)
        let prev = from > 0 ? s.slice(prevStart, from - 1) : nil
        let next = to < s.count ? s.slice(to + 1, nextEnd ?? s.count) : nil
        let inner = s.slice(from, to)
        let innerLength = to - from
        if prev == fence && next == fence {
            let tail = nextEnd.map { s.slice($0, s.count) } ?? ""
            return NoteTextState(
                text: s.slice(0, prevStart) + inner + tail, start: prevStart, end: prevStart + innerLength)
        }
        let innerStart = from + fence.utf16.count + 1
        return NoteTextState(
            text: s.slice(0, from) + "\(fence)\n\(inner)\n\(fence)" + s.slice(to, s.count), start: innerStart,
            end: innerStart + innerLength)
    }

    private static func isBlank(_ line: String) -> Bool {
        line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// The text as UTF-16, with the selection clamped to it.
    private struct Text {
        let units: [UInt16]
        let start: Int
        let end: Int

        init(_ state: NoteTextState) {
            units = Array(state.text.utf16)
            start = min(max(0, state.start), units.count)
            end = min(max(start, state.end), units.count)
        }

        var count: Int { units.count }

        func slice(_ from: Int, _ to: Int) -> String {
            let a = min(max(0, from), count)
            let b = min(max(a, to), count)
            return String(utf16CodeUnits: Array(units[a..<b]), count: b - a)
        }

        func isSpace(at index: Int) -> Bool {
            guard let scalar = Unicode.Scalar(units[index]) else { return false }
            return CharacterSet.whitespacesAndNewlines.contains(scalar)
        }

        /// The last newline before `index`, or -1.
        func lastNewline(before index: Int) -> Int {
            var i = min(index, count) - 1
            while i >= 0 {
                if units[i] == 10 { return i }
                i -= 1
            }
            return -1
        }

        func firstNewline(from index: Int) -> Int? {
            var i = max(0, index)
            while i < count {
                if units[i] == 10 { return i }
                i += 1
            }
            return nil
        }

        /// The full lines the selection touches, without the last newline. A selection that
        /// ends at the start of a line leaves that line alone.
        func lineRange() -> (Int, Int) {
            let from = lastNewline(before: start) + 1
            let last = end > start && units[end - 1] == 10 ? end - 1 : end
            let to = firstNewline(from: last) ?? count
            return (from, max(from, to))
        }
    }
}
