import ServiceManagement
import SwiftUI

/// The Shortcuts settings: one row per capture with the recorder, "Test shortcut" and "Use
/// default", then "Open Saver at login". The Settings window's Shortcuts tab (WP-2.11) can show
/// it as `ShortcutsSettingsView()`.
struct ShortcutsSettingsView: View {
    var center: HotkeyCenter = .live
    @State private var loginItem = LoginItem()
    @State private var recording = ShortcutRecording()

    var body: some View {
        Form {
            Section {
                ForEach(CaptureAction.allCases, id: \.self) { action in
                    ShortcutRow(action: action, center: center, recording: recording)
                }
            } header: {
                Text("Shortcuts", tableName: "Hotkeys")
            } footer: {
                Text(
                    "Shortcuts work in every app while Saver is open. They are saved on this Mac only.",
                    tableName: "Hotkeys"
                )
                .foregroundStyle(.secondary)
            }
            Section {
                Toggle(isOn: Binding(get: { loginItem.isOn }, set: { loginItem.set($0) })) {
                    Text("Open Saver at login", tableName: "Hotkeys")
                }
                .accessibilityIdentifier("shortcuts.loginItem")
                if let message = loginItem.message {
                    Text(message)
                        .foregroundStyle(.secondary)
                    if loginItem.needsApproval {
                        Button {
                            loginItem.openSystemSettings()
                        } label: {
                            Text("Open Login Items Settings", tableName: "Hotkeys")
                        }
                    }
                }
            }
        }
        .formStyle(.grouped)
        .frame(minWidth: 520, minHeight: 360)
        .onAppear { loginItem.refresh() }
        .onDisappear {
            recording.stop()
            center.endTest()
        }
    }
}

private struct ShortcutRow: View {
    let action: CaptureAction
    let center: HotkeyCenter
    let recording: ShortcutRecording

    private var isRecording: Bool { recording.action == action }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            LabeledContent {
                HStack {
                    recorderButton
                    Button {
                        center.beginTest(action)
                    } label: {
                        Text("Test shortcut", tableName: "Hotkeys")
                    }
                    .disabled(center.menuShortcut(for: action) == nil || isRecording)
                    .accessibilityIdentifier("shortcut.test.\(action.rawValue)")
                    Button {
                        recording.stop()
                        recording.report(action, center.resetToDefault(action))
                    } label: {
                        Text("Use default", tableName: "Hotkeys")
                    }
                    .disabled(center.isDefault(action) && center.menuShortcut(for: action) != nil)
                }
            } label: {
                Text(action.title)
            }
            if let message {
                Text(message.text)
                    .font(.callout)
                    .foregroundStyle(message.isProblem ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("shortcut.message.\(action.rawValue)")
            }
        }
    }

    private var recorderButton: some View {
        Button {
            if isRecording { recording.stop() } else { recording.start(action, center: center) }
        } label: {
            Text(recorderTitle)
                .monospaced()
                .frame(minWidth: 130)
        }
        .accessibilityIdentifier("shortcut.record.\(action.rawValue)")
    }

    private var recorderTitle: String {
        if isRecording { return String(localized: "Type a shortcut", table: "Hotkeys") }
        switch center.state(of: action) {
        case .off: return String(localized: "Record shortcut", table: "Hotkeys")
        case let .active(shortcut), let .unavailable(shortcut, _): return shortcut.displayString
        }
    }

    private var message: (text: String, isProblem: Bool)? {
        if isRecording {
            return (String(localized: "Type the new shortcut. Press Delete to turn it off, or Escape to stop.", table: "Hotkeys"), false)
        }
        if let problem = recording.problem(for: action) { return (problem.message, true) }
        switch center.test {
        case .waiting(action):
            let keys = center.menuShortcut(for: action)?.displayString ?? ""
            return (
                String(
                    localized: "Press \(keys) now. If nothing happens, another app is using this shortcut.",
                    table: "Hotkeys"), false
            )
        case .received(action):
            return (String(localized: "Saver received the shortcut. It works.", table: "Hotkeys"), false)
        case .notReceived(action):
            return (
                String(
                    localized: "Saver did not receive the shortcut. Another app is probably using it. Choose another one.",
                    table: "Hotkeys"), true
            )
        default:
            break
        }
        if case let .unavailable(shortcut, problem) = center.state(of: action) {
            return (
                String(localized: "\(shortcut.displayString) does not work. \(problem.message)", table: "Hotkeys"), true
            )
        }
        return nil
    }
}
