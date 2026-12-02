import Foundation
import XCTest

@testable import SaverCore

/// WP-2.5: the formatting bar and live styling. The cases are those of `vitest:markdown`
/// (`extension/src/panel/markdown.test.ts`), so the Mac and the extension write the same Markdown.
final class NoteFormattingTests: XCTestCase {
    /// `|` marks a collapsed cursor; `[` and `]` mark a selection.
    private func parse(_ marked: String) -> NoteTextState {
        if let caret = marked.range(of: "|") {
            let offset = marked[..<caret.lowerBound].utf16.count
            let text = marked.replacingCharacters(in: caret, with: "")
            return NoteTextState(text: text, start: offset, end: offset)
        }
        let start = marked[..<marked.range(of: "[")!.lowerBound].utf16.count
        let end = marked[..<marked.range(of: "]")!.lowerBound].utf16.count - 1
        let text = marked.replacingOccurrences(of: "[", with: "", options: [], range: marked.range(of: "["))
        return NoteTextState(
            text: text.replacingOccurrences(of: "]", with: "", options: [], range: text.range(of: "]")), start: start,
            end: end)
    }

    private func show(_ s: NoteTextState) -> String {
        let units = Array(s.text.utf16)
        func slice(_ a: Int, _ b: Int) -> String { String(utf16CodeUnits: Array(units[a..<b]), count: b - a) }
        if s.start == s.end { return slice(0, s.start) + "|" + slice(s.start, units.count) }
        return slice(0, s.start) + "[" + slice(s.start, s.end) + "]" + slice(s.end, units.count)
    }

    private func apply(_ marked: String, _ format: NoteFormat) -> String {
        show(NoteFormatting.apply(format, to: parse(marked)))
    }

    func testFormattingBarMatchesTheExtension() {
        let cases: [(NoteFormat, String, String)] = [
            (.heading, "Walnut| table", "# Walnut| table"),
            (.heading, "# Walnut| table", "Walnut| table"),
            (.heading, "### Old|", "Old|"),
            (.heading, "|", "# |"),
            (.bullets, "[legs\nscrews]", "[- legs\n- screws]"),
            (.bullets, "[- legs\n- screws]", "[legs\nscrews]"),
            (.bullets, "a\n[b\n\nc]\nd", "a\n[- b\n\n- c]\nd"),
            (.numbers, "[one\ntwo\nthree]", "[1. one\n2. two\n3. three]"),
            (.numbers, "[1. one\n2. two]", "[one\ntwo]"),
            (.bold, "a [word] b", "a **[word]** b"),
            (.bold, "a **[word]** b", "a [word] b"),
            (.bold, "a [**word**] b", "a [word] b"),
            (.bold, "a [word ]b", "a **[word]** b"),
            (.bold, "a | b", "a **|** b"),
            (.italic, "[word]", "_[word]_"),
            (.link, "see [the shop]", "see [the shop]([https://])"),
            (.link, "[https://example.com/x]", "[|](https://example.com/x)"),
            (.link, "|", "[]([https://])"),
            (.code, "x\n[let a = 1;\nlet b = 2;]\ny", "x\n```\n[let a = 1;\nlet b = 2;]\n```\ny"),
            (.code, "|", "```\n|\n```"),
            (.code, "x\n```\n[let a = 1;]\n```\ny", "x\n[let a = 1;]\ny"),
            (.code, "```\nlet| a\n```", "[let a]"),
        ]
        for (format, before, after) in cases {
            XCTAssertEqual(apply(before, format), after, "\(format): \(before.debugDescription)")
        }
        XCTAssertEqual(apply("[one\n]two", .bullets), "[- one]\ntwo", "a selection that ends at a line start")
    }

    func testOffsetsAreUTF16() {
        // The emoji is two UTF-16 units, as NSTextView counts them.
        XCTAssertEqual(apply("🛋️ [sofa]", .bold), "🛋️ **[sofa]**")
        XCTAssertEqual(apply("🛋️ sofa|", .heading), "# 🛋️ sofa|")
    }

    func testDiff() {
        let cases: [(String, String, Int, Int, String)] = [
            ("abc", "abc", 3, 3, ""),
            ("word", "**word**", 0, 4, "**word**"),
            ("a b", "a **b**", 2, 3, "**b**"),
            ("a\nb", "# a\nb", 0, 0, "# "),
            ("# x", "x", 0, 2, ""),
            ("aaa", "aaaa", 3, 3, "a"),
        ]
        for (before, after, from, to, insert) in cases {
            let d = NoteFormatting.diff(before, after)
            XCTAssertEqual(d.from, from, before)
            XCTAssertEqual(d.to, to, before)
            XCTAssertEqual(d.insert, insert, before)
            let units = Array(before.utf16)
            let rebuilt = String(utf16CodeUnits: Array(units[0..<d.from]), count: d.from) + d.insert
                + String(utf16CodeUnits: Array(units[d.to...]), count: units.count - d.to)
            XCTAssertEqual(rebuilt, after)
        }
    }

    func testStylingFindsHeadingsListsLinksAndCode() {
        let text = "# Title\n- item with **bold** and _it_\n1. [shop](https://x.test) `code`\n```\n# not a heading\n```\nplain"
        let spans = NoteStyling.spans(in: text)
        let source = text as NSString
        func texts(_ kind: NoteStyleSpan.Kind) -> [String] {
            spans.filter { $0.kind == kind }.map { source.substring(with: $0.range) }
        }
        XCTAssertEqual(texts(.heading(1)), ["# Title"])
        XCTAssertEqual(texts(.bold), ["**bold**"])
        XCTAssertEqual(texts(.italic), ["_it_"])
        XCTAssertEqual(texts(.link), ["shop"])
        XCTAssertEqual(texts(.inlineCode), ["`code`"])
        XCTAssertEqual(texts(.codeBlock), ["```", "# not a heading", "```"])
        let markup = texts(.markup)
        XCTAssertTrue(markup.contains("# "))
        XCTAssertTrue(markup.contains("-"))
        XCTAssertTrue(markup.contains("1."))
        XCTAssertTrue(markup.contains("](https://x.test)"))
        XCTAssertFalse(spans.contains { source.substring(with: $0.range).contains("plain") }, "plain text has no style")
        XCTAssertEqual(NoteStyling.spans(in: ""), [])
    }
}
