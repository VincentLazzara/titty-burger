import AppKit
import XCTest

extension XCUIApplication {
    /// The app under test. macOS 27 restores no window for an app the test runner launches
    /// (there is no saved state and the library window is not presented), so every UI test
    /// launch ignores saved state; a launch from the Finder or the Dock opens the window. The
    /// library window also takes a fixed frame, not the one a person's own copy of Saver saved
    /// in the shared `com.saver.mac` defaults.
    static func saver() -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += ["-ApplePersistenceIgnoreState", "YES"]
        if let screen = NSScreen.main {
            let visible = screen.visibleFrame
            let full = screen.frame
            let width = min(1280, visible.width)
            let height = min(820, visible.height)
            let frame = [visible.minX, visible.minY, width, height, full.minX, full.minY, full.width, full.height]
            app.launchArguments += ["-NSWindow Frame main", frame.map { String(Int($0)) }.joined(separator: " ")]
        }
        return app
    }
}

extension XCUIElement {
    /// Grid cards pass clicks through to the collection view, and AppKit can leave an empty
    /// accessibility element over a card (seen after the grid's items change), so XCTest finds
    /// the card but reports it not hittable. A card is clicked at its center instead.
    func clickCard() { coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).click() }
    func doubleClickCard() { coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).doubleClick() }
    func rightClickCard() { coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).rightClick() }
}
