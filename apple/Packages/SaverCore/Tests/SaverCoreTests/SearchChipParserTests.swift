import Foundation
import XCTest

@testable import SaverCore

/// WP-9.2 (LIB-07 Rev 07, TEST-33): every chip kind, plain-language dates at month and year edges,
/// unknown words stay text, and chips combine with AND.
final class SearchChipParserTests: XCTestCase {
    private var calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        calendar.firstWeekday = 1
        return calendar
    }()

    /// Saturday 24 October 2026, 15:00 UTC.
    private lazy var now = date(2026, 10, 24, hour: 15)

    private func date(_ year: Int, _ month: Int, _ day: Int, hour: Int = 0) -> Date {
        calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour))!
    }

    private func parse(_ text: String, now: Date? = nil) -> SearchChipMeaning {
        SearchChipParser.parse(text, now: now ?? self.now, calendar: calendar)
    }

    private func assertDates(
        _ text: String, _ start: Date, _ end: Date, now: Date? = nil, file: StaticString = #filePath, line: UInt = #line
    ) {
        XCTAssertEqual(parse(text, now: now), .dates(start: start, end: end), text, file: file, line: line)
    }

    func testTypesTagsSitesColorsExclusionsPhrases() {
        XCTAssertEqual(parse("images"), .types([.image, .snip]))
        XCTAssertEqual(parse("Image"), .types([.image, .snip]), "case does not matter")
        XCTAssertEqual(parse("notes"), .types([.note]))
        XCTAssertEqual(parse("quick notes"), .types([.note]))
        XCTAssertEqual(parse("ideas"), .types([.text]))
        XCTAssertEqual(parse("pdf"), .types([.file]))
        XCTAssertEqual(parse("reading"), .types([.article, .video]))
        XCTAssertEqual(parse("#Mid Century"), .tag(TagNormalization.normalize("Mid Century")))
        XCTAssertEqual(parse("site:www.HiBid.com/catalog/1"), .site("hibid.com"))
        XCTAssertEqual(parse("orange"), .color(.orange))
        XCTAssertEqual(parse("gray"), .color(.grey))
        XCTAssertEqual(parse("-walnut"), .exclude("walnut"))
        XCTAssertEqual(parse("\"brass floor lamp\""), .phrase("brass floor lamp"))
        XCTAssertEqual(parse("“brass lamp”"), .phrase("brass lamp"), "curly quotes")
        XCTAssertEqual(parse("walnut table"), .text("walnut table"))
        XCTAssertEqual(parse("-"), .text("-"), "a lone dash is text")
        XCTAssertEqual(parse("#"), .text("#"))
        XCTAssertEqual(parse("may 40"), .text("may 40"), "not a day")
        XCTAssertEqual(parse("February 30"), .text("February 30"), "no such day")
        XCTAssertEqual(parse("19"), .text("19"), "a bare number is text")
    }

    func testRelativeDays() {
        assertDates("today", date(2026, 10, 24), date(2026, 10, 25))
        assertDates("yesterday", date(2026, 10, 23), date(2026, 10, 24))
        assertDates("2 days ago", date(2026, 10, 22), date(2026, 10, 23))
        assertDates("a week ago", date(2026, 10, 11), date(2026, 10, 18))
        assertDates("past 7 days", date(2026, 10, 18), date(2026, 10, 25))
        // Weeks start on Sunday in this calendar.
        assertDates("this week", date(2026, 10, 18), date(2026, 10, 25))
        assertDates("last week", date(2026, 10, 11), date(2026, 10, 18))
        assertDates("this month", date(2026, 10, 1), date(2026, 11, 1))
        assertDates("last month", date(2026, 9, 1), date(2026, 10, 1))
        assertDates("this year", date(2026, 1, 1), date(2027, 1, 1))
        assertDates("last year", date(2025, 1, 1), date(2026, 1, 1))
        assertDates("2 months ago", date(2026, 8, 1), date(2026, 9, 1))
    }

    func testEdgesOfMonthsAndYears() {
        let newYear = date(2026, 1, 1, hour: 9)
        assertDates("yesterday", date(2025, 12, 31), date(2026, 1, 1), now: newYear)
        assertDates("last month", date(2025, 12, 1), date(2026, 1, 1), now: newYear)
        assertDates("last year", date(2025, 1, 1), date(2026, 1, 1), now: newYear)
        let march = date(2024, 3, 31, hour: 12)
        assertDates("last month", date(2024, 2, 1), date(2024, 3, 1), now: march)
        assertDates("February 29", date(2024, 2, 29), date(2024, 3, 1), now: march)
        assertDates("feb 29 2024", date(2024, 2, 29), date(2024, 3, 1))
    }

    func testMonthsDaysAndYears() {
        assertDates("May 19", date(2026, 5, 19), date(2026, 5, 20))
        assertDates("may 19th", date(2026, 5, 19), date(2026, 5, 20))
        assertDates("December 25", date(2025, 12, 25), date(2025, 12, 26), now: nil)
        assertDates("October 24", date(2026, 10, 24), date(2026, 10, 25), now: nil)
        assertDates("October 25", date(2025, 10, 25), date(2025, 10, 26), now: nil)
        assertDates("May 19, 2024", date(2024, 5, 19), date(2024, 5, 20))
        assertDates("December 2024", date(2024, 12, 1), date(2025, 1, 1))
        assertDates("sept 2025", date(2025, 9, 1), date(2025, 10, 1))
        assertDates("December", date(2025, 12, 1), date(2026, 1, 1))
        assertDates("October", date(2026, 10, 1), date(2026, 11, 1))
        assertDates("2024", date(2024, 1, 1), date(2025, 1, 1))
    }

    func testChipsCombineWithAnd() {
        let search = ChipSearch(chips: [SearchChip("images"), SearchChip("last week"), SearchChip("#rug")], typing: "wool")
        let resolved = search.resolve(now: now, calendar: calendar)
        XCTAssertEqual(resolved.criteria.types, [.image, .snip])
        XCTAssertEqual(resolved.criteria.text, "wool")
        XCTAssertEqual(resolved.tags, [TagNormalization.normalize("rug")])
        XCTAssertFalse(resolved.impossible)
        let (start, end) = resolved.criteria.dates!.interval(now: now, calendar: calendar)
        XCTAssertEqual(start, date(2026, 10, 11))
        XCTAssertEqual(end, date(2026, 10, 18))

        let both = ChipSearch(chips: [SearchChip("images"), SearchChip("snips")]).resolve(now: now, calendar: calendar)
        XCTAssertEqual(both.criteria.types, [.snip], "types narrow")
        let none = ChipSearch(chips: [SearchChip("images"), SearchChip("notes")]).resolve(now: now, calendar: calendar)
        XCTAssertTrue(none.impossible, "no item is both an image and a note")
        let colors = ChipSearch(chips: [SearchChip("red"), SearchChip("blue")]).resolve(now: now, calendar: calendar)
        XCTAssertTrue(colors.impossible)
        let dates = ChipSearch(chips: [SearchChip("2024"), SearchChip("may 2024")]).resolve(now: now, calendar: calendar)
        XCTAssertFalse(dates.impossible)
        XCTAssertEqual(dates.criteria.dates?.interval(now: now, calendar: calendar).start, date(2024, 5, 1))
        XCTAssertEqual(dates.criteria.dates?.interval(now: now, calendar: calendar).end, date(2024, 6, 1))
        let apart = ChipSearch(chips: [SearchChip("2024"), SearchChip("2025")]).resolve(now: now, calendar: calendar)
        XCTAssertTrue(apart.impossible)
        let words = ChipSearch(chips: [SearchChip("brass"), SearchChip("\"floor lamp\"")]).resolve(now: now, calendar: calendar)
        XCTAssertEqual(words.criteria.text, "brass floor lamp")
    }

    /// Type suggestions add `typeWord`, so they filter by type in every language.
    func testEveryCategoryHasATypeWord() {
        for category in LibraryCategory.allCases {
            XCTAssertEqual(parse(SearchChipParser.typeWord(for: category)), .types(Set(category.types)), "\(category)")
        }
    }

    func testLocalFilters() {
        let search = ChipSearch(chips: [SearchChip("site:hibid.com"), SearchChip("-walnut"), SearchChip("#lamp")])
        let resolved = search.resolve(now: now, calendar: calendar)
        let lamp = TagNormalization.normalize("lamp")
        let item = Item(type: .auction, title: "Brass lamp", sourceDomain: "laughlin.hibid.com", capturedBy: .mac)
        XCTAssertTrue(resolved.passesLocal(item, tags: [lamp]), "a subdomain matches the site")
        XCTAssertFalse(resolved.passesLocal(item, tags: []), "the tag is missing")
        var walnut = item
        walnut.title = "Walnut lamp"
        XCTAssertFalse(resolved.passesLocal(walnut, tags: [lamp]), "excluded word")
        var other = item
        other.sourceDomain = "amazon.com"
        XCTAssertFalse(resolved.passesLocal(other, tags: [lamp]), "another site")
        XCTAssertTrue(ChipSearch().resolve(now: now, calendar: calendar).passesLocal(other, tags: []))
    }

    /// `-word` leaves out items with a word that starts with it, not every item that contains it.
    func testExclusionMatchesWordsNotSubstrings() {
        let resolved = ChipSearch(chips: [SearchChip("-art")]).resolve(now: now, calendar: calendar)
        func passes(_ title: String, tags: Set<String> = []) -> Bool {
            resolved.passesLocal(Item(type: .image, title: title, capturedBy: .mac), tags: tags)
        }
        XCTAssertTrue(passes("Party lights"))
        XCTAssertTrue(passes("Smartphone stand"))
        XCTAssertFalse(passes("Art deco lamp"))
        XCTAssertFalse(passes("Wall artwork"), "a word prefix, like the search field")
        XCTAssertFalse(passes("Lamp", tags: ["art-deco"]), "tags count")
        let accented = ChipSearch(chips: [SearchChip("-cafe")]).resolve(now: now, calendar: calendar)
        XCTAssertFalse(accented.passesLocal(Item(type: .image, title: "Café chairs", capturedBy: .mac), tags: []))
        let two = ChipSearch(chips: [SearchChip("-floor lamp")]).resolve(now: now, calendar: calendar)
        XCTAssertFalse(two.passesLocal(Item(type: .image, title: "Brass floor lamps", capturedBy: .mac), tags: []))
        XCTAssertTrue(two.passesLocal(Item(type: .image, title: "Lamp on the floor", capturedBy: .mac), tags: []))
    }

    func testChipsKeepTheirTextAndAreCodable() throws {
        let chip = SearchChip("yesterday")
        let decoded = try JSONDecoder().decode(SearchChip.self, from: JSONEncoder().encode(chip))
        XCTAssertEqual(decoded, chip)
        let later = date(2026, 10, 30, hour: 8)
        XCTAssertEqual(
            decoded.meaning(now: later, calendar: calendar), .dates(start: date(2026, 10, 29), end: date(2026, 10, 30)),
            "the meaning follows the day it runs")
        XCTAssertEqual(SearchChipMeaning.types([.note]).kind, .type)
    }
}
