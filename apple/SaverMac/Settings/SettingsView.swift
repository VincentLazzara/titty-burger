import SaverCore
import SwiftUI

/// The Settings window (⌘,): Account, Library, Capture, Shortcuts, Reminders, Shopping, Storage, Assistant.
struct SettingsView: View {
    var body: some View {
        TabView {
            AccountSettingsPane()
                .tabItem { Label(.settings("Account"), systemImage: "person.crop.circle") }
            SyncedSettingsPane { LibrarySettingsPane(settings: $0) }
                .tabItem { Label(.settings("Library"), systemImage: "photo.on.rectangle") }
            SyncedSettingsPane { CaptureSettingsPane(settings: $0) }
                .tabItem { Label(.settings("Capture"), systemImage: "camera.viewfinder") }
            ShortcutsSettingsPane()
                .tabItem { Label(.settings("Shortcuts"), systemImage: "keyboard") }
            SyncedSettingsPane { RemindersSettingsPane(settings: $0) }
                .tabItem { Label(.settings("Reminders"), systemImage: "bell") }
            SyncedSettingsPane { ShoppingSettingsPane(settings: $0) }
                .tabItem { Label(.settings("Shopping"), systemImage: "cart") }
            SyncedSettingsPane { StorageSettingsPane(settings: $0) }
                .tabItem { Label(.settings("Storage"), systemImage: "internaldrive") }
            AssistantSettingsPane()  // WP-7.3
                .tabItem { Label(AssistantText.tab, systemImage: "sparkles") }
        }
        .frame(width: 580, height: 480)
    }
}

/// A pane that edits the open account's settings; signed out, it says so.
struct SyncedSettingsPane<Content: View>: View {
    @Environment(AppModel.self) private var model
    @ViewBuilder let content: (SettingsModel) -> Content

    var body: some View {
        if let settings = model.settings {
            Form {
                content(settings)
                if let message = settings.failureMessage {
                    Text(message).foregroundStyle(.red).accessibilityIdentifier("settings.error")
                }
            }
            .formStyle(.grouped)
        } else {
            ContentUnavailableView(
                String(localized: .settings("You are signed out")), systemImage: "person.crop.circle.badge.questionmark",
                description: Text(.settings("Sign in to change these settings.")))
        }
    }
}

struct LibrarySettingsPane: View {
    let settings: SettingsModel

    var body: some View {
        Section {
            Picker(.settings("Default collection"), selection: collection) {
                Text(.settings("None (Inbox)")).tag(EntityID?.none)
                ForEach(settings.collections) { Text($0.name).tag(EntityID?.some($0.id)) }
            }
            .accessibilityIdentifier("settings.defaultCollection")
        } footer: {
            Text(.settings("New saves go to this collection. With none, they stay in the Inbox. The setting syncs to your other devices."))
        }
    }

    private var collection: Binding<EntityID?> {
        Binding(
            get: { settings.collections.contains { $0.id == settings.values.defaultCollectionID } ? settings.values.defaultCollectionID : nil },
            set: { value in Task { await settings.setDefaultCollection(value) } })
    }
}

struct CaptureSettingsPane: View {
    let settings: SettingsModel

    var body: some View {
        Section {
            Picker(.settings("Minimum image size"), selection: minimum) {
                ForEach(sizes, id: \.self) { Text(.settings("\($0) pixels")).tag($0) }
            }
            .accessibilityIdentifier("settings.minImage")
        } footer: {
            Text(.settings("Firefox hover-save ignores images that are smaller than this. The setting syncs to Firefox."))
        }
        Section {
            if settings.values.hoverSaveSites.isEmpty {
                Text(.settings("No sites yet. Turn on hover-save for a site in Firefox, and it appears here."))
                    .foregroundStyle(.secondary)
            }
            ForEach(settings.values.hoverSaveSites.keys.sorted(), id: \.self) { host in
                HStack {
                    Toggle(host, isOn: hover(host))
                    Button(.settings("Remove")) { Task { await settings.removeHoverSave(host: host) } }
                        .buttonStyle(.link)
                }
            }
        } header: {
            Text(.settings("Hover-save sites"))
        }
    }

    private var sizes: [Int] {
        Set(SettingsValues.minImageChoices + [settings.values.minImagePx]).sorted()
    }

    private var minimum: Binding<Int> {
        Binding(get: { settings.values.minImagePx }, set: { value in Task { await settings.setMinImagePx(value) } })
    }

    private func hover(_ host: String) -> Binding<Bool> {
        Binding(
            get: { settings.values.hoverSaveSites[host] ?? false },
            set: { value in Task { await settings.setHoverSave(host: host, enabled: value) } })
    }
}

/// WP-2.21 fills this pane with the global shortcuts.
struct ShortcutsSettingsPane: View {
    var body: some View {
        ContentUnavailableView(
            String(localized: .settings("No shortcuts yet")), systemImage: "keyboard",
            description: Text(.settings("Global shortcuts for capture appear here.")))
    }
}

struct RemindersSettingsPane: View {
    let settings: SettingsModel

    var body: some View {
        Section {
            Picker(.settings("Remind me"), selection: lead) {
                ForEach(leads, id: \.self) { Text(leadTitle($0)).tag($0) }
            }
            .accessibilityIdentifier("settings.reminderLead")
        } footer: {
            Text(.settings("A new reminder uses this time before the end. You can change it for each reminder."))
        }
        Section {
            Toggle(.settings("All my Apple devices"), isOn: allDevices)
                .accessibilityIdentifier("settings.reminderAllDevices")
            if let selected = settings.values.reminderDevices {
                ForEach(settings.devices) { device in
                    Toggle(device.name, isOn: member(device.id, of: selected))
                }
            }
        } header: {
            Text(.settings("Remind on"))
        } footer: {
            Text(.settings("Reminders go to these devices. You can change the devices for each reminder."))
        }
    }

    private var leads: [Int] {
        Set(SettingsValues.reminderLeadChoices + [settings.values.reminderLeadSeconds]).sorted(by: >)
    }

    private func leadTitle(_ seconds: Int) -> String {
        switch seconds {
        case 3600: String(localized: .settings("1 hour before the end"))
        case let value where value % 60 == 0: String(localized: .settings("\(value / 60) minutes before the end"))
        default: String(localized: .settings("\(seconds) seconds before the end"))
        }
    }

    private var lead: Binding<Int> {
        Binding(
            get: { settings.values.reminderLeadSeconds },
            set: { value in Task { await settings.setReminderLead(seconds: value) } })
    }

    private var allDevices: Binding<Bool> {
        Binding(
            get: { settings.values.reminderDevices == nil },
            set: { all in
                Task { await settings.setReminderDevices(all ? nil : settings.devices.map(\.id)) }
            })
    }

    private func member(_ id: EntityID, of selected: [EntityID]) -> Binding<Bool> {
        Binding(
            get: { selected.contains(id) },
            set: { on in
                let rest = selected.filter { $0 != id }
                Task { await settings.setReminderDevices(on ? rest + [id] : rest) }
            })
    }
}

struct ShoppingSettingsPane: View {
    let settings: SettingsModel
    @State private var home = ""
    @FocusState private var homeFocused: Bool

    var body: some View {
        Section {
            TextField(text: $home, prompt: Text(.settings("Address or place"))) { Text(.settings("Home location")) }
                .focused($homeFocused)
                .onSubmit { commit() }
                .onChange(of: homeFocused) { _, focused in if !focused { commit() } }
                .accessibilityIdentifier("settings.home")
        } header: {
            Text(.settings("Distance"))
        } footer: {
            Text(.settings("Saver uses your home location to show the distance to a pickup place. It finds the place on your device."))
        }
        .onAppear { home = settings.values.homeLabel }
        .onChange(of: settings.values.homeLabel) { _, label in if !homeFocused { home = label } }
        Section {
            Toggle(.settings("Refresh saved listings"), isOn: refresh)
                .accessibilityIdentifier("settings.refresh")
        } header: {
            Text(.settings("Refresh"))
        } footer: {
            Text(.settings("Saver checks the price and end time of saved listings in Firefox, on this Mac, and on your iPhone. Nothing refreshes when those are closed or asleep."))
        }
        Section {
            Toggle(.settings("Refresh from Saver's servers"), isOn: .constant(false))
                .disabled(true)
                .accessibilityIdentifier("settings.serverRefresh")
        } footer: {
            Text(.settings("Not available. Saver servers never open shopping or auction sites. Your devices read the listings."))
        }
        KeepaSettingsSection()
    }

    private var refresh: Binding<Bool> {
        Binding(
            get: { settings.values.refreshEnabled },
            set: { value in Task { await settings.setRefreshEnabled(value) } })
    }

    private func commit() {
        let text = home
        Task { await settings.setHomeLocation(text) }
    }
}
