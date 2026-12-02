import SaverCore
import XCTest

@testable import SaverMac

/// WP-9.4 (LIB-05 Rev 07): each type gets its own card; a note in quotation marks is a quote card
/// and a note of colors a palette; five densities; the card state shows words unless synced.
@MainActor
final class CardPresentationTests: XCTestCase {
    func testDensitySnapsToFiveSteps() {
        XCTAssertEqual(CardDensity.widths.count, 5)
        XCTAssertEqual(CardDensity.step(nearest: 180), 0)
        XCTAssertEqual(CardDensity.step(nearest: 260), 1)
        XCTAssertEqual(CardDensity.step(nearest: 300), 2)
        XCTAssertEqual(CardDensity.step(nearest: 999), 4)
        XCTAssertEqual(CardDensity.width(-3), 180)
        XCTAssertEqual(CardDensity.width(9), 520)
        XCTAssertTrue(CardDensity.widths.allSatisfy { GridLayout.Metrics.thumbnailRange.contains(CGFloat($0)) })
    }

    func testBrowserKeepsTheThumbnailSizeOnAStep() throws {
        let suite = "CardPresentation-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defaults.set(333.0, forKey: "library.thumbnailSize")
        let seed = try LibrarySeed()
        let browser = LibraryBrowser(library: seed.library, defaults: defaults)
        XCTAssertEqual(browser.thumbnailSize, 300, "an old free size snaps to the nearest step")
        Task { await seed.close() }
    }

    func testTextCards() {
        XCTAssertEqual(TextCard("Buy oat milk"), .plain("Buy oat milk"))
        XCTAssertEqual(
            TextCard("“Less, but better.” — Dieter Rams"), .quote(text: "Less, but better.", attribution: "Dieter Rams"))
        XCTAssertEqual(TextCard("\"Stay hungry\""), .quote(text: "Stay hungry", attribution: nil))
        XCTAssertEqual(
            TextCard("\"A\" and then more words"), .plain("\"A\" and then more words"),
            "text after the closing mark that is not an attribution is a plain note")
        XCTAssertEqual(TextCard("#FF0000 #00ff00, 0000ff"), .palette(["#ff0000", "#00ff00", "#0000ff"]))
        XCTAssertEqual(TextCard("#ff0000"), .plain("#ff0000"), "one color is a note")
        XCTAssertEqual(TextCard("#ff0000 #zzzzzz"), .plain("#ff0000 #zzzzzz"))
        let long = String(repeating: "word ", count: 200)
        guard case let .plain(text) = TextCard(long) else { return XCTFail("plain") }
        XCTAssertEqual(text.count, TextCard.excerptLength)
    }

    func testShortTextsAreWideAndLongOnesTall() {
        XCTAssertGreaterThan(TextCard("Short").aspect, 1)
        XCTAssertLessThan(TextCard(String(repeating: "x", count: 300)).aspect, 1)
        XCTAssertEqual(TextCard("#111111 #222222").aspect, 2)
    }

    func testEachTypeHasItsStyle() async throws {
        let seed = try LibrarySeed()
        try seed.seed(count: 11)
        await seed.library.reload()
        var styles: [ItemType: CardStyle] = [:]
        for snapshot in seed.library.contents.items {
            styles[snapshot.item.type] = snapshot.cardStyle
            XCTAssertEqual(
                CardStyle.captionHeight(snapshot), snapshot.cardStyle.captionHeight, "the grid's shortcut, \(snapshot.item.type)")
        }
        XCTAssertEqual(styles[.image], .media)
        XCTAssertEqual(styles[.snip], .media)
        XCTAssertEqual(styles[.bookmark], .link)
        XCTAssertEqual(styles[.article], .link)
        XCTAssertEqual(styles[.file], .link)
        XCTAssertEqual(styles[.product], .catalog)
        if case .text = styles[.note] {} else { XCTFail("a note is a text card: \(String(describing: styles[.note]))") }
        if case .text = styles[.text] {} else { XCTFail("an idea is a text card") }
        XCTAssertEqual(CardStyle.media.captionHeight, 0)
        XCTAssertGreaterThan(CardStyle.link.captionHeight, 0)
        await seed.close()
    }
}
