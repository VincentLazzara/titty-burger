import Foundation
import GRDB
import SaverCore
import XCTest

@testable import SaverMac

/// WP-2.1 acceptance: the masonry keeps image proportions, and the selection is kept across
/// filter and layout changes (LIB-05).
@MainActor
final class GridLayoutTests: XCTestCase {
    private let aspects: [Double] = [1, 4.0 / 3, 3.0 / 4, 16.0 / 9, 9.0 / 16, 3, 1.0 / 3, 3.0 / 2, 2.0 / 3, 1.2, 0.8]

    // MARK: - Layout

    func testMasonryKeepsEveryImageProportion() {
        for width in [480.0, 900, 1440] {
            for size in [120.0, 200, 420] + CardDensity.widths {
                var metrics = GridLayout.Metrics()
                metrics.thumbnailSize = size
                let layout = GridLayout(aspects: aspects + aspects, width: width, mode: .grid, metrics: metrics)
                for (index, aspect) in (aspects + aspects).enumerated() {
                    let box = layout.imageFrame(index)
                    XCTAssertEqual(box.width / box.height, aspect, accuracy: 0.0001, "width \(width), size \(size)")
                    XCTAssertEqual(box.width, layout.columnWidth, accuracy: 0.0001)
                }
            }
        }
    }

    func testExtremeProportionsFitInsideALimitedBox() {
        let metrics = GridLayout.Metrics()
        let layout = GridLayout(aspects: [10, 0.1], width: 600, mode: .grid, metrics: metrics)
        // The box stops at 4:1 and 1:3; the card draws the image fitted inside it, unstretched.
        XCTAssertEqual(layout.imageFrame(0).height, layout.columnWidth / metrics.maxWide, accuracy: 0.0001)
        XCTAssertEqual(layout.imageFrame(1).height, layout.columnWidth * metrics.maxTall, accuracy: 0.0001)
    }

    func testCardsDoNotOverlapAndFillTheShortestColumn() {
        let items = Array(repeating: aspects, count: 20).flatMap { $0 }
        let layout = GridLayout(aspects: items, width: 1000, mode: .grid)
        XCTAssertGreaterThan(layout.columns.count, 2)
        for column in layout.columns {
            for (upper, lower) in zip(column, column.dropFirst()) {
                XCTAssertLessThanOrEqual(layout.frames[upper].maxY, layout.frames[lower].minY)
                XCTAssertEqual(layout.frames[upper].minX, layout.frames[lower].minX)
            }
        }
        let bottoms = layout.columns.map { layout.frames[$0.last!].maxY }
        // Greedy shortest-column placement keeps the columns within one tall card of each other.
        XCTAssertLessThan(bottoms.max()! - bottoms.min()!, layout.columnWidth * 3 + 40 + 14)
        XCTAssertEqual(layout.contentSize.height, bottoms.max()! + layout.metrics.inset, accuracy: 0.0001)
    }

    func testThumbnailSizeChangesTheColumnCount() {
        var small = GridLayout.Metrics()
        small.thumbnailSize = 120
        var large = GridLayout.Metrics()
        large.thumbnailSize = 400
        let narrow = GridLayout(aspects: aspects, width: 1200, mode: .grid, metrics: small)
        let wide = GridLayout(aspects: aspects, width: 1200, mode: .grid, metrics: large)
        XCTAssertGreaterThan(narrow.columns.count, wide.columns.count)
        XCTAssertEqual(wide.columns.count, 2)
    }

    func testListLayoutIsOneRowPerItem() {
        let layout = GridLayout(aspects: aspects, width: 800, mode: .list)
        XCTAssertEqual(layout.columns.count, 1)
        for (index, frame) in layout.frames.enumerated() {
            XCTAssertEqual(frame.height, layout.metrics.listRowHeight)
            XCTAssertEqual(frame.minY, layout.metrics.inset + CGFloat(index) * layout.metrics.listRowHeight)
        }
        XCTAssertEqual(layout.neighbor(of: 3, .down), 4)
        XCTAssertEqual(layout.neighbor(of: 3, .up), 2)
        XCTAssertNil(layout.neighbor(of: 3, .right))
        XCTAssertNil(layout.neighbor(of: 0, .up))
    }

    func testVisibleRectQueryMatchesEveryIntersectingCard() {
        let items = Array(repeating: aspects, count: 40).flatMap { $0 }
        let layout = GridLayout(aspects: items, width: 1100, mode: .grid)
        for top in stride(from: 0.0, to: layout.contentSize.height, by: 333) {
            let rect = CGRect(x: 0, y: top, width: 1100, height: 700)
            let expected = layout.frames.indices.filter { layout.frames[$0].intersects(rect) }
            XCTAssertEqual(layout.indices(in: rect), expected)
        }
    }

    func testArrowNeighborsFollowTheScreen() {
        let items = Array(repeating: aspects, count: 4).flatMap { $0 }
        let layout = GridLayout(aspects: items, width: 1000, mode: .grid)
        for index in items.indices {
            let column = layout.columnOf[index]
            let cards = layout.columns[column]
            let position = cards.firstIndex(of: index)!
            XCTAssertEqual(layout.neighbor(of: index, .down), position + 1 < cards.count ? cards[position + 1] : nil)
            XCTAssertEqual(layout.neighbor(of: index, .up), position > 0 ? cards[position - 1] : nil)
            if let right = layout.neighbor(of: index, .right) {
                XCTAssertEqual(layout.columnOf[right], column + 1)
                let middle = layout.frames[index].midY
                let gap = Self.distance(layout.frames[right], middle)
                for other in layout.columns[column + 1] {
                    XCTAssertLessThanOrEqual(gap, Self.distance(layout.frames[other], middle))
                }
            } else {
                XCTAssertEqual(column, layout.columns.count - 1)
            }
            if layout.neighbor(of: index, .left) == nil { XCTAssertEqual(column, 0) }
        }
    }

    private static func distance(_ frame: CGRect, _ y: CGFloat) -> CGFloat {
        frame.minY <= y && y <= frame.maxY ? 0 : min(abs(frame.minY - y), abs(frame.maxY - y))
    }

    // MARK: - Selection

    func testSelectionRules() {
        let ids = (0..<6).map { _ in EntityID() }
        var selection = GridSelection()
        selection.click(ids[1], .replace, order: ids)
        selection.click(ids[4], .extend, order: ids)
        XCTAssertEqual(selection.visible(in: ids), Array(ids[1...4]))
        selection.click(ids[2], .toggle, order: ids)
        XCTAssertEqual(selection.visible(in: ids), [ids[1], ids[3], ids[4]])

        // A filter that hides some selected items: they do not count, and stay selected.
        let filtered = [ids[0], ids[3], ids[5]]
        XCTAssertEqual(selection.visible(in: filtered), [ids[3]])
        XCTAssertEqual(selection.visibleFocus(in: filtered), ids[3])
        XCTAssertEqual(selection.visible(in: ids), [ids[1], ids[3], ids[4]])
        // A Command-click there starts from what is visible.
        selection.click(ids[5], .toggle, order: filtered)
        XCTAssertEqual(selection.visible(in: ids), [ids[3], ids[5]])

        selection.prune(existing: Set(ids).subtracting([ids[3]]))
        XCTAssertEqual(selection.visible(in: ids), [ids[5]])
        selection.selectAll(filtered)
        XCTAssertEqual(selection.ids, Set(filtered))
        selection.clear()
        XCTAssertTrue(selection.ids.isEmpty)
    }

    func testArrowKeysMoveAndExtendTheSelection() {
        let ids = (0..<20).map { _ in EntityID() }
        let layout = GridLayout(aspects: Array(aspects.prefix(10)) + Array(aspects.prefix(10)), width: 900, mode: .grid)
        var selection = GridSelection()
        selection.move(.right, layout: layout, order: ids, extending: false)
        XCTAssertEqual(selection.ids, [ids[0]], "with nothing selected, the first item")
        selection.move(.right, layout: layout, order: ids, extending: false)
        let right = layout.neighbor(of: 0, .right)!
        XCTAssertEqual(selection.ids, [ids[right]])
        selection.move(.down, layout: layout, order: ids, extending: true)
        let below = layout.neighbor(of: right, .down)!
        XCTAssertEqual(selection.ids, Set(ids[min(right, below)...max(right, below)]))
        XCTAssertEqual(selection.focus, ids[below])
    }

    func testBrowserKeepsSelectionAcrossFilterAndLayoutChanges() async throws {
        let seed = try LibrarySeed()
        defer { Task { await seed.close() } }
        let items = try seed.seed(count: 60)
        await seed.library.reload()
        let defaults = UserDefaults(suiteName: "GridLayoutTests-\(UUID().uuidString)")!
        let browser = LibraryBrowser(library: seed.library, defaults: defaults)
        browser.showsInspector = true  // WP-9.3: hidden by default in a new window
        XCTAssertEqual(browser.destination, .all)
        let image = try XCTUnwrap(items.last { $0.type == .image }).id
        let note = try XCTUnwrap(items.last { $0.type == .note }).id
        browser.selection.click(image, .replace, order: browser.visibleIDs)
        browser.selection.click(note, .toggle, order: browser.visibleIDs)
        XCTAssertEqual(Set(browser.selectedItems.map(\.id)), [image, note])

        browser.destination = .category(.images)
        XCTAssertEqual(browser.selectedItems.map(\.id), [image], "hidden items do not count")
        XCTAssertTrue(browser.inspectorPresented)
        let token = browser.revealToken
        browser.mode = .list
        XCTAssertEqual(browser.selectedItems.map(\.id), [image])
        XCTAssertGreaterThan(browser.revealToken, token, "the grid scrolls the selection into view")
        browser.thumbnailSize = 400  // WP-9.4: one of the five densities
        browser.mode = .grid
        XCTAssertEqual(browser.selectedItems.map(\.id), [image])
        browser.destination = .all
        XCTAssertEqual(Set(browser.selectedItems.map(\.id)), [image, note], "kept across the filter change")

        // A sync that changes the library keeps the selection; a purged item leaves it.
        try await seed.store.pool.write { db in
            try db.execute(sql: "UPDATE items SET title = 'Renamed' WHERE id = ?", arguments: [image])
            try db.execute(sql: "UPDATE items SET purged_at = updated_at WHERE id = ?", arguments: [note])
        }
        await seed.library.reload()
        try await libraryEventually("the browser refresh") { browser.selectedItems.first?.item.title == "Renamed" }
        XCTAssertEqual(browser.selectedItems.map(\.id), [image])

        // Layout settings persist for the next window.
        let next = LibraryBrowser(library: seed.library, defaults: defaults)
        XCTAssertEqual(next.thumbnailSize, 400)
        XCTAssertEqual(next.mode, .grid)
    }
}
