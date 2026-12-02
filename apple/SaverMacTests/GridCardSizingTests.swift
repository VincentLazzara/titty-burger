import AppKit
import Foundation
import SaverCore
import XCTest

@testable import SaverMac

/// The cards on screen take their image boxes from the layout in force: after the density slider
/// moves and after the window is resized, not only when a cell is reused.
@MainActor
final class GridCardSizingTests: XCTestCase {
    func testCardsFollowTheDensityAndTheWindowWidth() async throws {
        let seed = try LibrarySeed()
        defer { Task { await seed.close() } }
        try seed.seed(count: 60)
        await seed.library.reload()
        let host = GridHost(seed: seed)
        defer { host.close() }
        host.display()
        XCTAssertEqual(try mismatches(host), [], "first draw")

        let width = try XCTUnwrap(CardDensity.widths.first { $0 != host.browser.thumbnailSize })
        host.browser.thumbnailSize = width
        host.display()
        XCTAssertEqual(try mismatches(host), [], "after the slider")

        host.window.setContentSize(CGSize(width: 860, height: 800))
        host.display()
        try await libraryEventually("cards follow the new width") { (try? self.mismatches(host))?.isEmpty == true }
    }

    /// The visible cards whose image height is not the layout's, as "index: card vs layout".
    private func mismatches(_ host: GridHost) throws -> [String] {
        let collection = try XCTUnwrap(host.collection)
        let layout = try XCTUnwrap(host.coordinator?.layout).current()
        let cells = collection.visibleItems().compactMap { $0 as? LibraryCardItem }
        XCTAssertFalse(cells.isEmpty, "cards on screen")
        return cells.compactMap { cell in
            guard let index = collection.indexPath(for: cell)?.item, let model = cell.model else { return nil }
            let expected = layout.imageFrame(index).height
            return abs(model.imageHeight - expected) < 0.5 ? nil : "\(index): \(model.imageHeight) vs \(expected)"
        }
    }
}
