import AppKit
import SaverCore
import SwiftUI
import XCTest

@testable import SaverMac

/// WP-2.1 crash: AppKit threw from `updateConstraintsIfNeeded` when a split view column's minimum
/// size changed during a constraint pass (content-derived minimums that moved as data loaded).
/// The library window in a real window: each column's minimum stays the same while the content
/// changes, the inspector opens and closes and the window is resized.
@MainActor
final class LibraryWindowLayoutTests: XCTestCase {
    private var seed: LibrarySeed!

    override func setUp() async throws {
        seed = try LibrarySeed()
    }

    override func tearDown() async throws {
        await seed.close()
    }

    func testColumnMinimumsStayFixedWhileContentChanges() async throws {
        try seed.seed(count: 40)
        await seed.library.reload()
        let defaults = UserDefaults(suiteName: "LibraryWindowLayout-\(UUID().uuidString)")!
        let browser = LibraryBrowser(library: seed.library, defaults: defaults)
        browser.showsInspector = true  // WP-9.3: hidden by default in a new window
        let app = AppModel(environment: nil)
        let window = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: 1200, height: 800), styleMask: [.titled, .resizable],
            backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        window.contentView = NSHostingView(
            rootView: LibraryWindowView(library: seed.library, browser: browser).environment(app)
                .frame(minWidth: 640, minHeight: 420))
        window.makeKeyAndOrderFront(nil)
        browser.selection.click(browser.visibleIDs[0], .replace, order: browser.visibleIDs)
        spin()

        let first = columnMinimums(window)
        XCTAssertEqual(first.count, 4, "sidebar, detail, grid and inspector: \(first)")
        var seen = first.mapValues { Set(["\($0)"]) }
        func record(_ step: String) {
            spin()
            for (column, size) in columnMinimums(window) {
                seen[column, default: []].insert("\(size)")
                XCTAssertEqual(size.height, 0, "\(column) after \(step)")
            }
        }

        for id in browser.visibleIDs.prefix(11) {
            browser.selection.click(id, .replace, order: browser.visibleIDs)
            record("select")
        }
        browser.selection.selectAll(browser.visibleIDs)
        record("select all")
        browser.showsInspector = false
        record("hide inspector")
        browser.showsInspector = true
        record("show inspector")
        browser.mode = .list
        record("list")
        browser.destination = .trash
        record("trash")
        browser.destination = .all
        browser.mode = .grid
        browser.selection.click(browser.visibleIDs[3], .replace, order: browser.visibleIDs)
        record("back")
        for width in [1000.0, 1400, 900, 1200] {
            window.setContentSize(CGSize(width: width, height: 700))
            record("width \(width)")
        }
        for (column, sizes) in seen {
            XCTAssertEqual(sizes.count, 1, "\(column) minimum changed: \(sizes)")
        }
    }

    private func spin() {
        RunLoop.main.run(until: Date().addingTimeInterval(0.25))
    }

    /// The minimum size SwiftUI gives each split view column's hosting view (its own `>=`
    /// constraints), keyed by split view depth and column index. Columns without one are left out.
    private func columnMinimums(_ window: NSWindow) -> [String: CGSize] {
        var found: [String: CGSize] = [:]
        func walk(_ view: NSView, depth: Int) {
            if let split = view as? NSSplitView, let controller = split.delegate as? NSSplitViewController {
                for (index, item) in controller.splitViewItems.enumerated() {
                    let column = item.viewController.view
                    let own = column.constraints.filter {
                        ($0.firstItem as? NSView) === column && $0.secondItem == nil && $0.relation == .greaterThanOrEqual
                    }
                    guard let width = own.first(where: { $0.firstAttribute == .width }),
                        let height = own.first(where: { $0.firstAttribute == .height })
                    else { continue }
                    found["split\(depth).column\(index)"] = CGSize(width: width.constant, height: height.constant)
                }
            }
            for sub in view.subviews { walk(sub, depth: depth + 1) }
        }
        if let content = window.contentView { walk(content, depth: 0) }
        return found
    }
}
