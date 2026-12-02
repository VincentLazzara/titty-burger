import Foundation

/// A styled range of note text for the live-styling editor. Ranges count UTF-16 code units.
public struct NoteStyleSpan: Equatable, Sendable {
    public enum Kind: Equatable, Sendable {
        case heading(Int)
        case bold, italic, inlineCode, codeBlock, link
        /// Markdown syntax: `#`, list markers, `**`, `_`, backticks, link brackets and targets.
        case markup
    }

    public var kind: Kind
    public var range: NSRange

    public init(_ kind: Kind, _ range: NSRange) {
        self.kind = kind
        self.range = range
    }
}

/// Finds headings, lists, links, emphasis and code in Markdown source, line by line. It styles
/// the source in place; it never changes the text. Not a full Markdown parser.
public enum NoteStyling {
    private static let heading = try! NSRegularExpression(pattern: "^(#{1,6}) ")
    private static let listMarker = try! NSRegularExpression(pattern: "^\\s*([-*+]|\\d+\\.) ")
    private static let inlineCode = try! NSRegularExpression(pattern: "`[^`]+`")
    private static let bold = try! NSRegularExpression(pattern: "\\*\\*(?=\\S)(.+?)(?<=\\S)\\*\\*")
    private static let italic = try! NSRegularExpression(
        pattern: "(?<![\\w*])_(?=\\S)(.+?)(?<=\\S)_(?!\\w)|(?<!\\*)\\*(?=[^\\s*])(.+?)(?<=[^\\s*])\\*(?!\\*)")
    private static let link = try! NSRegularExpression(pattern: "\\[([^\\]]*)\\]\\(([^)\\s]*)\\)")

    public static func spans(in text: String) -> [NoteStyleSpan] {
        let source = text as NSString
        var spans: [NoteStyleSpan] = []
        var inFence = false
        var location = 0
        repeat {
            let lineRange = source.lineRange(for: NSRange(location: location, length: 0))
            var line = lineRange
            // Without its line break.
            while line.length > 0, [10, 13].contains(source.character(at: line.location + line.length - 1)) {
                line.length -= 1
            }
            let content = source.substring(with: line)
            if content.trimmingCharacters(in: .whitespaces).hasPrefix(NoteFormatting.fence) {
                spans.append(NoteStyleSpan(.codeBlock, line))
                spans.append(NoteStyleSpan(.markup, line))
                inFence.toggle()
            } else if inFence {
                if line.length > 0 { spans.append(NoteStyleSpan(.codeBlock, line)) }
            } else if line.length > 0 {
                spans += lineSpans(source, line)
            }
            location = NSMaxRange(lineRange)
        } while location < source.length
        return spans
    }

    private static func lineSpans(_ source: NSString, _ line: NSRange) -> [NoteStyleSpan] {
        var spans: [NoteStyleSpan] = []
        if let match = heading.firstMatch(in: source as String, range: line) {
            spans.append(NoteStyleSpan(.heading(match.range(at: 1).length), line))
            spans.append(NoteStyleSpan(.markup, match.range))
        } else if let match = listMarker.firstMatch(in: source as String, range: line) {
            spans.append(NoteStyleSpan(.markup, match.range(at: 1)))
        }
        var code: [NSRange] = []
        for match in inlineCode.matches(in: source as String, range: line) {
            code.append(match.range)
            spans.append(NoteStyleSpan(.inlineCode, match.range))
            spans.append(NoteStyleSpan(.markup, NSRange(location: match.range.location, length: 1)))
            spans.append(NoteStyleSpan(.markup, NSRange(location: NSMaxRange(match.range) - 1, length: 1)))
        }
        func outsideCode(_ range: NSRange) -> Bool {
            !code.contains { NSIntersectionRange($0, range).length > 0 }
        }
        for match in link.matches(in: source as String, range: line) where outsideCode(match.range) {
            let label = match.range(at: 1)
            spans.append(NoteStyleSpan(.link, label))
            spans.append(NoteStyleSpan(.markup, NSRange(location: match.range.location, length: 1)))
            spans.append(NoteStyleSpan(.markup, NSRange(location: NSMaxRange(label), length: NSMaxRange(match.range) - NSMaxRange(label))))
        }
        for (regex, kind, marker) in [(bold, NoteStyleSpan.Kind.bold, 2), (italic, .italic, 1)] {
            for match in regex.matches(in: source as String, range: line) where outsideCode(match.range) {
                spans.append(NoteStyleSpan(kind, match.range))
                spans.append(NoteStyleSpan(.markup, NSRange(location: match.range.location, length: marker)))
                spans.append(NoteStyleSpan(.markup, NSRange(location: NSMaxRange(match.range) - marker, length: marker)))
            }
        }
        return spans
    }
}
