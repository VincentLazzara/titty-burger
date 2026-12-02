import Carbon.HIToolbox
import Observation
import SaverCore

/// The captures a global shortcut or the menu bar starts. Defaults are DEC-05.
enum CaptureAction: String, CaseIterable, Codable, Sendable {
    case snip, quickNote, quickCapture

    var defaultShortcut: Shortcut {
        let controlShift = UInt32(controlKey | shiftKey)
        return switch self {
        case .snip: Shortcut(keyCode: UInt32(kVK_ANSI_4), modifiers: controlShift)
        case .quickNote: Shortcut(keyCode: UInt32(kVK_ANSI_N), modifiers: controlShift)
        case .quickCapture: Shortcut(keyCode: UInt32(kVK_ANSI_S), modifiers: controlShift)
        }
    }

    var title: String {
        switch self {
        case .snip: String(localized: "Snip", table: "Hotkeys")
        case .quickNote: String(localized: "Quick note", table: "Hotkeys")
        case .quickCapture: String(localized: "Quick capture", table: "Hotkeys")
        }
    }
}

/// What each capture does. The capture features register their handler when the app starts
/// (`setHandler(_:_:)`); an action without a handler is shown disabled and does nothing.
@MainActor
@Observable
final class CaptureCommands {
    private var handlers: [CaptureAction: @MainActor () -> Void] = [:]

    func setHandler(_ action: CaptureAction, _ handler: (@MainActor () -> Void)?) {
        handlers[action] = handler
    }

    func isAvailable(_ action: CaptureAction) -> Bool { handlers[action] != nil }

    func perform(_ action: CaptureAction) {
        guard let handler = handlers[action] else {
            SaverLog.log(.info, .capture, "capture_unavailable", ["action": .string(action.rawValue)])
            return
        }
        handler()
    }
}
