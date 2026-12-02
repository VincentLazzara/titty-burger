import Foundation

/// Search inside one transcript. Words are split at every character that is not a letter or digit
/// (the library search rule, `02`); a word of the query matches the start of a word in the text,
/// ignoring case and accents.
public enum TranscriptSearch {
    public struct Hit: Equatable, Identifiable, Sendable {
        public var paragraph: TranscriptParagraph
        /// Ranges in `paragraph.text` of the words that matched.
        public var ranges: [Range<String.Index>]
        public var id: Int { paragraph.id }

        /// The paragraph text with `highlight` applied to every matched range.
        public func attributed(highlight: (inout AttributedSubstring) -> Void) -> AttributedString {
            var text = AttributedString(paragraph.text)
            for range in ranges {
                if let target = Range(range, in: text) { highlight(&text[target]) }
            }
            return text
        }
    }

    public static let maxWords = 16

    public static func words(_ query: String) -> [String] {
        Array(wordRanges(query).map { fold(String(query[$0])) }.prefix(maxWords))
    }

    /// Paragraphs that hold every word of the query; when none does, those that hold any word.
    /// Empty for an empty query.
    public static func hits(_ paragraphs: [TranscriptParagraph], query: String) -> [Hit] {
        let wanted = words(query)
        guard !wanted.isEmpty else { return [] }
        var all: [Hit] = []
        var any: [Hit] = []
        for paragraph in paragraphs {
            var ranges: [Range<String.Index>] = []
            var matched = Set<String>()
            for range in wordRanges(paragraph.text) {
                let word = fold(String(paragraph.text[range]))
                let found = wanted.filter { word.hasPrefix($0) }
                if !found.isEmpty {
                    ranges.append(range)
                    matched.formUnion(found)
                }
            }
            guard !ranges.isEmpty else { continue }
            let hit = Hit(paragraph: paragraph, ranges: ranges)
            any.append(hit)
            if matched.count == Set(wanted).count { all.append(hit) }
        }
        return all.isEmpty ? any : all
    }

    private static func fold(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
    }

    private static func wordRanges(_ text: String) -> [Range<String.Index>] {
        var ranges: [Range<String.Index>] = []
        var start: String.Index?
        for index in text.indices {
            let isWord = text[index].isLetter || text[index].isNumber
            if isWord, start == nil { start = index }
            if !isWord, let begin = start {
                ranges.append(begin..<index)
                start = nil
            }
        }
        if let begin = start { ranges.append(begin..<text.endIndex) }
        return ranges
    }
}
