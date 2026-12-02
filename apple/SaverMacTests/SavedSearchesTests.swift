import SaverCore
import XCTest

@testable import SaverMac

/// WP-9.2 (LIB-07 Rev 07): saved searches are kept per account in `local-settings.json` on this
/// Mac and never sync.
@MainActor
final class SavedSearchesTests: XCTestCase {
    private var root: URL!
    private var store: LocalSettingsStore!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("SavedSearches-\(UUID().uuidString)")
        store = LocalSettingsStore(container: StoreContainer(rootURL: root))
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: root)
    }

    func testSaveRenameDeleteAndReload() throws {
        let user = EntityID()
        let searches = SavedSearches(store: store, userID: user)
        let saved = try XCTUnwrap(
            searches.save(name: "  ", chips: [SearchChip("images"), SearchChip("last week"), SearchChip(" ")]))
        XCTAssertEqual(saved.name, "images · last week", "a blank name takes the chips' text")
        XCTAssertEqual(saved.chips, ["images", "last week"])
        XCTAssertNil(searches.save(name: "Empty", chips: []))

        let named = try XCTUnwrap(searches.save(name: "Chairs", chips: [SearchChip("chair"), SearchChip("#mid-century")]))
        XCTAssertEqual(SavedSearches(store: store, userID: user).searches.map(\.name), ["images · last week", "Chairs"])
        XCTAssertEqual(SavedSearches(store: store, userID: EntityID()).searches, [], "another account has its own")

        searches.rename(named.id, to: "Mid-century chairs")
        searches.rename(named.id, to: "   ")
        XCTAssertEqual(SavedSearches(store: store, userID: user).searches.last?.name, "Mid-century chairs")

        let chips = searches.chips(of: named)
        XCTAssertEqual(chips.map(\.text), ["chair", "#mid-century"])
        XCTAssertNotEqual(chips.map(\.id), searches.chips(of: named).map(\.id), "new chips each time")

        searches.delete(saved.id)
        searches.delete(named.id)
        XCTAssertEqual(searches.searches, [])
        XCTAssertNil(store.load().savedSearches, "the last one removes the key")
    }

    func testFileKeepsOtherSettings() throws {
        let user = EntityID()
        let searches = SavedSearches(store: store, userID: user)
        searches.save(name: "Red", chips: [SearchChip("red")])
        let text = try String(contentsOf: store.url, encoding: .utf8)
        XCTAssertTrue(text.contains("savedSearches"))
        XCTAssertTrue(text.contains(user.string))
    }
}
