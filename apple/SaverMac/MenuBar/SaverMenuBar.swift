import AppKit
import SaverCore
import SwiftUI

/// Window ids of the menu bar's windows. The library window is "main" (`SaverMacApp`).
enum MenuBarWindow {
    static let library = "main"
    static let shortcuts = "shortcuts"
    static let item = "item"
}

/// The menu bar item and the windows it opens: the Shortcuts window and a window for an item
/// picked under "Recent saves".
struct SaverMenuBar: Scene {
    let model: AppModel
    var hotkeys: HotkeyCenter = .live

    var body: some Scene {
        MenuBarExtra {
            SaverMenu(model: model, hotkeys: hotkeys)
        } label: {
            Image(systemName: "tray.and.arrow.down")
                .accessibilityLabel(Text("Saver", tableName: "MenuBar"))
        }
        .menuBarExtraStyle(.menu)

        Window(Text("Shortcuts", tableName: "MenuBar"), id: MenuBarWindow.shortcuts) {
            ShortcutsSettingsView(center: hotkeys)
        }
        .windowResizability(.contentSize)

        WindowGroup(id: MenuBarWindow.item, for: EntityID.self) { $itemID in
            RecentItemWindow(itemID: itemID)
                .environment(model)
        }
    }
}

/// The menu: the three captures with their shortcuts, Open Library, the last saves, Shortcuts…
/// and Quit. A capture whose feature has not registered a handler is disabled.
struct SaverMenu: View {
    static let recentLimit = 5

    let model: AppModel
    let hotkeys: HotkeyCenter
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        ForEach(CaptureAction.allCases, id: \.self) { action in
            Button {
                hotkeys.commands.perform(action)
            } label: {
                Text(action.title)
            }
            .keyboardShortcut(hotkeys.menuShortcut(for: action)?.keyboardShortcut)
            .disabled(!hotkeys.commands.isAvailable(action))
        }
        TrackListingMenuButton()  // WP-3.10
        if hotkeys.hasUnavailable {
            Button {
                open(MenuBarWindow.shortcuts)
            } label: {
                Text("A shortcut does not work. Open Shortcuts…", tableName: "MenuBar")
            }
        }
        Divider()
        Button {
            open(MenuBarWindow.library)
        } label: {
            Text("Open Library", tableName: "MenuBar")
        }
        let recent = Self.recentSaves(model.library?.items ?? [])
        if !recent.isEmpty {
            Section {
                ForEach(recent) { snapshot in
                    Button(snapshot.title) {
                        openWindow(id: MenuBarWindow.item, value: snapshot.id)
                        NSApp.activate()
                    }
                }
            } header: {
                Text("Recent saves", tableName: "MenuBar")
            }
        }
        Divider()
        Button {
            open(MenuBarWindow.shortcuts)
        } label: {
            Text("Shortcuts…", tableName: "MenuBar")
        }
        Divider()
        Button {
            NSApp.terminate(nil)
        } label: {
            Text("Quit Saver", tableName: "MenuBar")
        }
    }

    /// The newest saves; the library lists items newest first.
    static func recentSaves(_ items: [ItemSnapshot]) -> [ItemSnapshot] {
        Array(items.prefix(recentLimit))
    }

    private func open(_ id: String) {
        openWindow(id: id)
        NSApp.activate()
    }
}

/// An item picked under "Recent saves", in the open account's library.
struct RecentItemWindow: View {
    @Environment(AppModel.self) private var model
    let itemID: EntityID?

    var body: some View {
        Group {
            if let itemID, let library = model.library {
                ItemDetailView(itemID: itemID, engine: library.engine)
                    .id(itemID)
            } else {
                ContentUnavailableView {
                    Text("Sign in to see this item", tableName: "MenuBar")
                }
            }
        }
        .frame(minWidth: 360, minHeight: 420)
    }
}
