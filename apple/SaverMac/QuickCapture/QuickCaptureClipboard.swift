import AppKit
import SaverCore

/// The one read of the clipboard, when the Quick capture panel opens (CAP-11: no clipboard
/// history), with the Paste rules of `ImportPasteboard`. macOS 15.4 and later can ask the user
/// before a read that is not a Paste command; `access` tells the panel to say so while it reads.
@MainActor
struct QuickCaptureClipboard {
    enum Access: Equatable { case allowed, mayAsk, asks, denied }

    var access: @MainActor () -> Access
    var read: @MainActor () -> QuickClipboardContent

    static let general = pasteboard(.general)

    static func pasteboard(_ pasteboard: NSPasteboard) -> QuickCaptureClipboard {
        QuickCaptureClipboard(access: { access(of: pasteboard) }, read: { content(of: pasteboard) })
    }

    /// The System Settings pane where the user allows Saver to read the clipboard.
    static let settingsURL = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Pasteboard")!

    static func access(of pasteboard: NSPasteboard) -> Access {
        guard #available(macOS 15.4, *) else { return .allowed }
        return switch pasteboard.accessBehavior {
        case .alwaysAllow: .allowed
        case .alwaysDeny: .denied
        case .ask: .asks
        default: .mayAsk
        }
    }

    static func content(of pasteboard: NSPasteboard) -> QuickClipboardContent {
        let access = access(of: pasteboard)
        if access == .denied { return .denied }
        let read = ImportPasteboard.read(pasteboard)
        guard read.inputs.isEmpty else {
            SaverLog.log(.info, .capture, "quick_capture_clipboard_read", ["inputs": .int(read.inputs.count)])
            return .inputs(read.inputs, skipped: [])
        }
        // Types that Saver reads are listed but nothing came back: the user said no to the system.
        if access != .allowed, Self.access(of: pasteboard) != .allowed, ImportPasteboard.canImport(pasteboard) {
            return .denied
        }
        return .empty
    }
}
