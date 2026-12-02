import AppKit
import SwiftUI
import XCTest

@testable import SaverMac

/// The inspector's Quick Look of a file goes away with its window or before it, and closes once
/// (a second close aborts the app).
@MainActor
final class QuickLookFileViewTests: XCTestCase {
    @Observable final class Shown { var value = true }

    private struct Host: View {
        let shown: Shown
        let url: URL
        var body: some View {
            VStack { if shown.value { QuickLookFileView(url: url).frame(width: 200, height: 200) } }
        }
    }

    private var url: URL!

    override func setUp() async throws {
        url = FileManager.default.temporaryDirectory.appendingPathComponent("QuickLookFileViewTests-\(UUID().uuidString).txt")
        try "A note".write(to: url, atomically: true, encoding: .utf8)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: url)
    }

    func testRemovedWhileTheWindowIsOpen() async throws {
        let shown = Shown()
        let window = makeWindow(shown)
        try await Task.sleep(for: .seconds(1))
        shown.value = false
        try await Task.sleep(for: .seconds(1))
        window.close()
    }

    func testWindowClosesThenTheViewGoes() async throws {
        let window = makeWindow(Shown())
        try await Task.sleep(for: .seconds(1))
        window.close()
        window.contentView = nil
        try await Task.sleep(for: .seconds(1))
    }

    private func makeWindow(_ shown: Shown) -> NSWindow {
        let window = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: 300, height: 300), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: Host(shown: shown, url: url))
        window.orderFront(nil)
        return window
    }
}
