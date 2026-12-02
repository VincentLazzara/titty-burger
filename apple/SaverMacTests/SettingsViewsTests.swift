import AppKit
import SwiftUI
import XCTest

@testable import SaverMac

/// WP-2.11: every settings pane, the onboarding pages and both sheets lay out with a signed-in
/// account, and signed out the panes say so. With `SAVER_SNAPSHOT_DIR` set the test writes a PNG
/// of each, for a look at the layout.
@MainActor
final class SettingsViewsTests: XCTestCase {
    func testSettingsAndOnboardingViewsLayOut() async throws {
        let harness = try MacHarness()
        defer { harness.cleanUp() }
        let user = try await harness.stack.createUser()
        let app = harness.makeApp()
        await app.start()
        render(OnboardingView(), "onboarding-welcome", app: app)
        render(SettingsView(), "settings-signed-out", app: app)

        await app.signIn(email: user.email, password: user.password)
        let settings = try XCTUnwrap(app.settings)
        await settings.setHomeLocation("12 Main Street")
        await settings.setHoverSave(host: "example.com", enabled: true)
        let email = user.email
        render(SettingsView(), "settings-account", app: app)
        render(SignOutSheet(email: email), "sign-out-sheet", app: app)
        render(DeleteAccountSheet(email: email), "delete-sheet", app: app)
        render(Form { LibrarySettingsPane(settings: settings) }.formStyle(.grouped), "pane-library", app: app)
        render(Form { CaptureSettingsPane(settings: settings) }.formStyle(.grouped), "pane-capture", app: app)
        render(Form { RemindersSettingsPane(settings: settings) }.formStyle(.grouped), "pane-reminders", app: app)
        render(Form { ShoppingSettingsPane(settings: settings) }.formStyle(.grouped), "pane-shopping", app: app)
        render(Form { StorageSettingsPane(settings: settings) }.formStyle(.grouped), "pane-storage", app: app)
        await app.shutDown()
    }

    /// The Storage pane loads its model in a task and then shows its rows (it was empty when the
    /// task sat on a Group that had no content until the task ran).
    func testStoragePaneShowsItsRows() async throws {
        let harness = try MacHarness()
        defer { harness.cleanUp() }
        let user = try await harness.stack.createUser()
        let app = harness.makeApp()
        await app.start()
        await app.signIn(email: user.email, password: user.password)
        let settings = try XCTUnwrap(app.settings)
        let found = await RenderedIdentifiers.of(Form { StorageSettingsPane(settings: settings) }.formStyle(.grouped).environment(app))
        XCTAssertTrue(found.contains("storage.total"), "\(found.sorted())")
        XCTAssertTrue(found.contains("storage.keepLibrary"))
        await app.shutDown()
    }

    private func render(_ view: some View, _ name: String, app: AppModel) {
        let host = NSHostingView(rootView: view.environment(app).frame(width: 580).background(Color(nsColor: .windowBackgroundColor)))
        let size = host.fittingSize
        XCTAssertGreaterThan(size.height, 20, name)
        host.frame = NSRect(origin: .zero, size: NSSize(width: 580, height: max(size.height, 200)))
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        guard let directory = ProcessInfo.processInfo.environment["SAVER_SNAPSHOT_DIR"],
            let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds)
        else { return }
        host.cacheDisplay(in: host.bounds, to: bitmap)
        try? FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
        try? bitmap.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: "\(directory)/\(name).png"))
    }
}
