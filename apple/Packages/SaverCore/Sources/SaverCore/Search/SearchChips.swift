import Foundation

/// One term of the search bar (WP-9.2, LIB-07 Rev 07). The user types a term and presses Return;
/// it becomes a chip. A chip keeps the text the user typed and its meaning is worked out again on
/// each search, so "yesterday" stays yesterday. Chips narrow together (AND).
public struct SearchChip: Hashable, Sendable, Codable, Identifiable {
    public var id: UUID
    public var text: String

    public init(_ text: String, id: UUID = UUID()) {
        self.id = id
        self.text = text
    }

    public func meaning(now: Date, calendar: Calendar = .current) -> SearchChipMeaning {
        SearchChipParser.parse(text, now: now, calendar: calendar)
    }
}

/// What a chip asks for.
public enum SearchChipMeaning: Hashable, Sendable {
    /// Words matched as prefixes, like the search field.
    case text(String)
    /// A quoted phrase: its words, kept together as one chip.
    case phrase(String)
    /// `-word`: items whose title, source, note or tags have a word starting with it are left out.
    case exclude(String)
    case types(Set<ItemType>)
    /// `#tag`: the normalized tag.
    case tag(String)
    /// `site:host`: the item's source host is the host or a subdomain of it.
    case site(String)
    case color(ColorBucket)
    /// `created_at` at or after `start` and before `end`.
    case dates(start: Date, end: Date)

    /// The label kind the bar shows next to the chip's text.
    public var kind: Kind {
        switch self {
        case .text, .phrase: .text
        case .exclude: .exclude
        case .types: .type
        case .tag: .tag
        case .site: .site
        case .color: .color
        case .dates: .date
        }
    }

    public enum Kind: String, Hashable, Sendable {
        case text, exclude, type, tag, site, color, date
    }
}

/// Text to chip meanings. Pure: the caller passes "now" and the calendar, so tests are stable.
public enum SearchChipParser {
    public static func parse(_ raw: String, now: Date, calendar: Calendar = .current) -> SearchChipMeaning {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = text.lowercased()
        if text.count >= 2, let first = text.first, let last = text.last, quotes.contains(first), quotes.contains(last) {
            let inner = String(text.dropFirst().dropLast()).trimmingCharacters(in: .whitespaces)
            if !inner.isEmpty { return .phrase(inner) }
        }
        if text.hasPrefix("-"), text.count > 1 {
            return .exclude(String(text.dropFirst()).trimmingCharacters(in: .whitespaces))
        }
        if text.hasPrefix("#"), text.count > 1 {
            let norm = TagNormalization.normalize(String(text.dropFirst()))
            if !norm.isEmpty { return .tag(norm) }
        }
        if lower.hasPrefix("site:"), let host = TagRules.normalizeHost(String(text.dropFirst(5))) {
            return .site(host)
        }
        if let types = typeWords[lower] { return .types(types) }
        if let color = color(lower) { return .color(color) }
        if let range = dates(lower, now: now, calendar: calendar) { return .dates(start: range.start, end: range.end) }
        return .text(text)
    }

    private static let quotes: Set<Character> = ["\"", "“", "”", "'", "‘", "’"]

    // MARK: - Types

    /// The chip text that filters by `category`. Type words are English in every language, so a
    /// suggestion takes this word, not the sidebar's localized title.
    public static func typeWord(for category: LibraryCategory) -> String {
        switch category {
        case .quickNotes: "notes"
        default: category.rawValue
        }
    }

    /// Type words, singular and plural, as the sidebar names them.
    static let typeWords: [String: Set<ItemType>] = {
        var words: [String: Set<ItemType>] = [:]
        func add(_ names: [String], _ types: Set<ItemType>) {
            for name in names {
                words[name] = types
                words[name + "s"] = types
            }
        }
        add(["image", "picture", "photo"], [.image, .snip])
        add(["snip", "screenshot"], [.snip])
        add(["bookmark"], [.bookmark])
        add(["link"], [.link])
        add(["note", "quick note"], [.note])
        add(["idea"], [.text])
        add(["file", "document", "pdf"], [.file])
        add(["product"], [.product])
        add(["auction"], [.auction])
        add(["item"], [.product, .auction])
        add(["article"], [.article])
        add(["video"], [.video])
        words["reading"] = [.article, .video]
        words["shopping"] = [.product, .auction]
        return words
    }()

    // MARK: - Colors

    private static func color(_ word: String) -> ColorBucket? {
        switch word {
        case "gray", "grey": .grey
        case "purple": .violet
        case "pink": .rose
        case "teal": .cyan
        case "lime": .chartreuse
        default: ColorBucket.allCases.first { $0.rawValue == word }
        }
    }

    // MARK: - Dates

    /// A plain-language date: a day, a week, a month or a year, or "N units ago" (that unit).
    static func dates(_ text: String, now: Date, calendar: Calendar) -> (start: Date, end: Date)? {
        let words = text.split(whereSeparator: { $0 == " " || $0 == "," }).map(String.init)
        guard !words.isEmpty else { return nil }
        switch text {
        case "today": return unit(.day, containing: now, calendar)
        case "yesterday": return unit(.day, containing: now, offset: -1, calendar)
        case "this week": return unit(.weekOfYear, containing: now, calendar)
        case "last week": return unit(.weekOfYear, containing: now, offset: -1, calendar)
        case "this month": return unit(.month, containing: now, calendar)
        case "last month": return unit(.month, containing: now, offset: -1, calendar)
        case "this year": return unit(.year, containing: now, calendar)
        case "last year": return unit(.year, containing: now, offset: -1, calendar)
        default: break
        }
        // "3 days ago", "a week ago", "2 months ago", "1 year ago".
        if words.count == 3, words[2] == "ago", let count = count(words[0]), let component = component(words[1]) {
            return unit(component, containing: now, offset: -count, calendar)
        }
        // "past 7 days", "last 2 weeks": a rolling range that ends today.
        if words.count == 3, ["past", "last"].contains(words[0]), let count = count(words[1]),
            let component = component(words[2]), let today = unit(.day, containing: now, calendar),
            let start = calendar.date(byAdding: component, value: -count, to: today.end)
        {
            return (start, today.end)
        }
        // "2024".
        if words.count == 1, let year = year(words[0]) {
            return range(DateComponents(year: year), .year, calendar)
        }
        guard let month = month(words[0]) else { return nil }
        // "May": the latest May that has started.
        if words.count == 1 {
            let current = calendar.component(.month, from: now)
            let year = calendar.component(.year, from: now) - (month > current ? 1 : 0)
            return range(DateComponents(year: year, month: month), .month, calendar)
        }
        guard words.count <= 3 else { return nil }
        // "May 2024".
        if words.count == 2, let year = year(words[1]) {
            return range(DateComponents(year: year, month: month), .month, calendar)
        }
        // "May 19", "May 19th", "May 19 2024".
        guard let day = day(words[1]) else { return nil }
        if words.count == 3 {
            guard let year = year(words[2]) else { return nil }
            return validDay(year: year, month: month, day: day, calendar)
        }
        // Without a year: the latest such day that has started.
        let thisYear = calendar.component(.year, from: now)
        if let candidate = validDay(year: thisYear, month: month, day: day, calendar), candidate.start <= now {
            return candidate
        }
        return validDay(year: thisYear - 1, month: month, day: day, calendar)
    }

    private static func unit(_ component: Calendar.Component, containing date: Date, offset: Int = 0, _ calendar: Calendar)
        -> (start: Date, end: Date)?
    {
        guard let moved = calendar.date(byAdding: component, value: offset, to: date),
            let interval = calendar.dateInterval(of: component, for: moved)
        else { return nil }
        return (interval.start, interval.end)
    }

    private static func range(_ components: DateComponents, _ unit: Calendar.Component, _ calendar: Calendar)
        -> (start: Date, end: Date)?
    {
        guard let start = calendar.date(from: components), let interval = calendar.dateInterval(of: unit, for: start)
        else { return nil }
        return (interval.start, interval.end)
    }

    private static func validDay(year: Int, month: Int, day: Int, _ calendar: Calendar) -> (start: Date, end: Date)? {
        let components = DateComponents(year: year, month: month, day: day)
        guard let date = calendar.date(from: components),
            calendar.component(.day, from: date) == day, calendar.component(.month, from: date) == month
        else { return nil }
        return range(components, .day, calendar)
    }

    private static func count(_ word: String) -> Int? {
        if ["a", "an", "one"].contains(word) { return 1 }
        guard let value = Int(word), value > 0, value <= 1000 else { return nil }
        return value
    }

    private static func component(_ word: String) -> Calendar.Component? {
        switch word {
        case "day", "days": .day
        case "week", "weeks": .weekOfYear
        case "month", "months": .month
        case "year", "years": .year
        default: nil
        }
    }

    private static func year(_ word: String) -> Int? {
        guard word.count == 4, let value = Int(word), (1970...2200).contains(value) else { return nil }
        return value
    }

    private static func day(_ word: String) -> Int? {
        let digits = word.replacingOccurrences(of: #"(st|nd|rd|th)$"#, with: "", options: .regularExpression)
        guard let value = Int(digits), (1...31).contains(value) else { return nil }
        return value
    }

    private static let months = [
        "january", "february", "march", "april", "may", "june", "july", "august", "september", "october",
        "november", "december",
    ]

    /// A month name or its first three letters ("sept" too).
    private static func month(_ word: String) -> Int? {
        if let index = months.firstIndex(of: word) { return index + 1 }
        if word == "sept" { return 9 }
        guard word.count == 3, let index = months.firstIndex(where: { $0.hasPrefix(word) }) else { return nil }
        return index + 1
    }
}

/// The chips of the bar plus the text still being typed, as one search (AND of every part).
public struct ChipSearch: Hashable, Sendable {
    public var chips: [SearchChip]
    /// What is in the field but not a chip yet; it searches as text while the user types.
    public var typing: String

    public init(chips: [SearchChip] = [], typing: String = "") {
        self.chips = chips
        self.typing = typing
    }

    public var isEmpty: Bool { chips.isEmpty && typing.trimmingCharacters(in: .whitespaces).isEmpty }

    /// The parts this search sets. `impossible` is true when two chips cannot both match (two types
    /// with no type in common, two colors, dates that do not overlap).
    public struct Resolved: Hashable, Sendable {
        public var criteria = SearchCriteria()
        public var tags: Set<String> = []
        public var sites: [String] = []
        public var excluded: [String] = []
        public var impossible = false

        /// Whether the parts that run in memory (tags, sites, exclusions) let `item` through.
        /// `tags` are the item's live `tag_norm` values.
        public func passesLocal(_ item: Item, tags itemTags: Set<String>) -> Bool {
            guard !impossible else { return false }
            if !tags.isSubset(of: itemTags) { return false }
            for site in sites where !TagRules.domainMatches(site, item.sourceDomain ?? item.sourceUrl) {
                return false
            }
            if !excluded.isEmpty {
                let haystack = ([item.title, item.sourceTitle, item.sourceDomain, item.sourceUrl, item.bodyMd].compactMap { $0 }
                    + itemTags).map(Self.words)
                for word in excluded.map(Self.words) where !word.isEmpty && haystack.contains(where: { Self.starts(word, in: $0) }) {
                    return false
                }
            }
            return true
        }

        /// Words as the search index cuts them: letters and digits, without case or diacritics.
        static func words(_ text: String) -> [String] {
            text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
                .split { !$0.isLetter && !$0.isNumber }
                .map(String.init)
        }

        /// Whether `words` appear in `text` in a row, the last as a word prefix (like the search
        /// field's prefix match): `art` matches "Art deco" and "artwork", not "party" or "smartphone".
        static func starts(_ words: [String], in text: [String]) -> Bool {
            guard let last = words.last, text.count >= words.count else { return false }
            return (0...(text.count - words.count)).contains { start in
                zip(words.dropLast(), text[start...]).allSatisfy(==) && text[start + words.count - 1].hasPrefix(last)
            }
        }

        public var hasLocalFilters: Bool { !tags.isEmpty || !sites.isEmpty || !excluded.isEmpty || impossible }
    }

    public func resolve(now: Date, calendar: Calendar = .current, base: SearchCriteria = SearchCriteria()) -> Resolved {
        var resolved = Resolved()
        resolved.criteria = base
        var words: [String] = []
        if !base.trimmedText.isEmpty { words.append(base.trimmedText) }
        var types: Set<ItemType>? = base.types.isEmpty ? nil : base.types
        var colors: Set<ColorBucket>? = base.colors.isEmpty ? nil : base.colors
        var start: Date?
        var end: Date?
        var dated = false
        if let dates = base.dates {
            (start, end) = dates.interval(now: now, calendar: calendar)
        }
        let typed = typing.trimmingCharacters(in: .whitespaces)
        let meanings = chips.map { $0.meaning(now: now, calendar: calendar) } + (typed.isEmpty ? [] : [.text(typed)])
        for meaning in meanings {
            switch meaning {
            case let .text(text), let .phrase(text): words.append(text)
            case let .exclude(word): resolved.excluded.append(word)
            case let .types(set): types = types.map { $0.intersection(set) } ?? set
            case let .tag(norm): resolved.tags.insert(norm)
            case let .site(host): resolved.sites.append(host)
            case let .color(color): colors = colors.map { $0.intersection([color]) } ?? [color]
            case let .dates(from, to):
                dated = true
                start = max(start ?? from, from)
                end = min(end ?? to, to)
            }
        }
        resolved.criteria.text = words.joined(separator: " ")
        resolved.criteria.types = types ?? []
        resolved.criteria.colors = colors ?? []
        if types?.isEmpty == true || colors?.isEmpty == true { resolved.impossible = true }
        if let start, let end, start >= end { resolved.impossible = true }
        // The filter's own dates stand unless a date chip narrows them.
        if dated, start != nil || end != nil {
            // `SearchDates.range` takes whole days: the last day is the one before `end`.
            let last = end.flatMap { calendar.date(byAdding: .second, value: -1, to: $0) }
            resolved.criteria.dates = .range(from: start, to: last)
        }
        return resolved
    }
}
