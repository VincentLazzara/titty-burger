import SaverCore
import XCTest

@testable import SaverMac

/// WP-9.3 (LIB-07 Rev 07): Return turns the text into a chip, Backspace removes the last one, the
/// chips narrow the grid together, and the suggestions under the bar follow what is typed.
@MainActor
final class SearchBarModelTests: XCTestCase {
    private var seed: LibrarySeed!
    private var browser: LibraryBrowser!

    override func setUp() async throws {
        seed = try LibrarySeed()
        let defaults = UserDefaults(suiteName: "SearchBarModel-\(UUID().uuidString)")!
        browser = LibraryBrowser(library: seed.library, defaults: defaults)
    }

    override func tearDown() async throws {
        await seed.close()
    }

    private func model() -> LibrarySearchModel {
        let model = LibrarySearchModel(browser: browser, library: seed.library, server: nil, app: nil)
        model.typingDelay = .zero
        return model
    }

    func testChipsNarrowTogether() async throws {
        let seeded = try seed.seed(count: 22)
        await seed.library.reload()
        let model = model()
        let images = Set(seeded.filter { [.image, .snip].contains($0.type) }.map(\.id))

        model.chips.typing = "images"
        model.commitTyping()
        XCTAssertEqual(model.chips.chips.map(\.text), ["images"])
        XCTAssertEqual(model.chips.typing, "")
        await model.refresh()
        XCTAssertEqual(Set(browser.visibleIDs), images)

        model.chips.typing = "-snip"
        model.commitTyping()
        await model.refresh()
        XCTAssertTrue(Set(browser.visibleIDs).isSubset(of: images))

        model.removeLastChip()
        XCTAssertEqual(model.chips.chips.map(\.text), ["images"])
        await model.refresh()
        XCTAssertEqual(Set(browser.visibleIDs), images)

        model.chips.typing = "   "
        model.commitTyping()
        XCTAssertEqual(model.chips.chips.count, 1, "blank text makes no chip")

        model.clear()
        XCTAssertFalse(model.active)
        XCTAssertNil(browser.narrowing)
    }

    func testSavedChipsReplaceTheBar() {
        let model = model()
        model.addChip("chair")
        model.apply([SearchChip("images"), SearchChip("today")])
        XCTAssertEqual(model.chips.chips.map(\.text), ["images", "today"])
        let first = model.chips.chips[0].id
        model.removeChip(first)
        XCTAssertEqual(model.chips.chips.map(\.text), ["today"])
    }

    func testEveryTypeSuggestionIsATypeChip() {
        for category in LibraryCategory.allCases {
            let text = LibraryScope.category(category).title.lowercased()
            XCTAssertEqual(
                SearchChipParser.parse(text, now: Date()), .types(Set(category.types)),
                "the \(category) suggestion must narrow to its types")
        }
    }

    func testSuggestions() {
        let saved = SavedSearch(name: "Chairs", chips: ["chair"])
        let collection = CollectionEntry(id: EntityID(), name: "Garden", parentID: nil, sortKey: "a")
        let tags = [TagEntry(norm: "garden", display: "Garden"), TagEntry(norm: "kitchen", display: "Kitchen")]
        let counts: [LibraryScope: Int] = [.category(.images): 9, .category(.links): 3, .category(.files): 0]

        let idle = SearchSuggestions.make(
            typing: "", counts: counts, tags: tags, collections: [collection], saved: [saved], now: Date())
        XCTAssertEqual(idle.map(\.id), ["type.images", "type.links", "saved.\(saved.id)", "collection.\(collection.id)"])
        XCTAssertEqual(idle[0].action, .chip("images"))

        let typed = SearchSuggestions.make(
            typing: "ga", counts: counts, tags: tags, collections: [collection], saved: [saved], now: Date())
        XCTAssertEqual(typed.map(\.id), ["tag.garden", "collection.\(collection.id)"])
        XCTAssertEqual(typed[0].action, .chip("#Garden"))

        let parsed = SearchSuggestions.make(
            typing: "last week", counts: counts, tags: tags, collections: [], saved: [], now: Date())
        XCTAssertEqual(parsed.first?.id, "parsed", "a recognized chip says what it becomes")
        XCTAssertEqual(parsed.first?.action, .chip("last week"))
    }
}
