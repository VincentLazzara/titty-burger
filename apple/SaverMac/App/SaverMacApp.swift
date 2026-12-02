import AppKit
import SwiftUI

@main
struct SaverMacApp: App {
    @NSApplicationDelegateAdaptor(PushAppDelegate.self) private var pushDelegate
    @State private var model: AppModel

    init() {
        let model = AppModel.launch()
        _model = State(initialValue: model)
        // Captures connect to the menu bar and the global shortcuts (WP-2.21).
        SnipFeature.install(model: model)
        // WP-2.5: note drafts reopen per account; pending note text is written when the app quits.
        NotesFeature.install(model: model)
        // WP-2.23: Quick capture and Quick note open the floating panel.
        QuickCaptureFeature.install(model: model)
        // WP-3.10: pending listing reads run when an account opens and when the app is active.
        TrackListingService.install(model: model)
        // WP-3.3: due auction items are checked every minute while the app runs.
        RefreshService.install(model: model)
        // WP-3.4: local reminder notifications per account; the notification delegate.
        ReminderService.install(model: model)
        // WP-6.3: tracked auction catalogs are read on their cadence; WP-6.4 suggests attributes.
        CatalogRefreshService.install(model: model)
        AttributeService.install()
    }

    var body: some Scene {
        Window("Saver", id: "main") {
            RootView()
                .environment(model)
                .frame(minWidth: 640, minHeight: 420)
                .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
                    Task { await model.appBecameActive() }
                }
        }
        .commands {
            CommandGroup(replacing: .newItem) { NewNoteCommand() }  // WP-2.5
            ImportCommands()  // WP-2.8
            TrackListingCommands()  // WP-3.10
            TrackAuctionCommands()  // WP-6.3
            ExportCommands()  // WP-2.10
        }
        // WP-3.10: Track Listing (File menu, menu bar).
        Window(Text("Track Listing", tableName: "TrackListing"), id: TrackListingFeature.windowID) {
            TrackListingWindow().environment(model)
        }
        .windowResizability(.contentSize)
        // WP-6.3: Track Auction (File menu).
        Window(Text("Track Auction", tableName: "Auctions"), id: TrackAuctionWindow.windowID) {
            TrackAuctionWindow().environment(model)
        }
        .windowResizability(.contentSize)
        Settings {
            SettingsView().environment(model)
        }
        // WP-2.21: menu bar item, global shortcuts, Shortcuts window.
        SaverMenuBar(model: model)
    }
}

