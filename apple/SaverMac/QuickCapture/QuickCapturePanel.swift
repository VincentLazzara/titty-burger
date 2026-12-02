import AppKit
import Carbon.HIToolbox
import SwiftUI

/// A floating panel above every app that takes typing without activating Saver, so the app in
/// front stays the active app and has the focus again when the panel closes. Escape cancels,
/// also while the note editor or a text field has the focus (an input method that is composing
/// keeps its Escape).
final class QuickCapturePanel: NSPanel {
    var onEscape: (() -> Void)?

    init(title: String, content: some View) {
        super.init(
            contentRect: CGRect(x: 0, y: 0, width: 500, height: 200), styleMask: [.titled, .nonactivatingPanel],
            backing: .buffered, defer: false)
        self.title = title
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        setAccessibilityIdentifier("quickCapture.panel")
        contentViewController = NSHostingController(rootView: content)
        fit()
    }

    override var canBecomeKey: Bool { true }

    override func sendEvent(_ event: NSEvent) {
        if Self.isEscape(event), !isComposing {
            onEscape?()
            return
        }
        super.sendEvent(event)
    }

    static func isEscape(_ event: NSEvent) -> Bool {
        event.type == .keyDown && event.keyCode == UInt16(kVK_Escape)
            && event.modifierFlags.intersection([.command, .option, .control, .shift]).isEmpty
    }

    private var isComposing: Bool { (firstResponder as? NSTextView)?.hasMarkedText() ?? false }

    /// Sizes the panel to its content and keeps its top edge in place.
    func fit() {
        guard let view = contentViewController?.view else { return }
        let size = view.fittingSize
        let top = frame.maxY
        setContentSize(size)
        setFrameOrigin(CGPoint(x: frame.minX, y: top - frame.height))
    }

    /// Shows the panel in the upper middle of the display that has the pointer.
    func present() {
        let pointer = NSEvent.mouseLocation
        let screen = NSScreen.screens.first { $0.frame.contains(pointer) } ?? NSScreen.main ?? NSScreen.screens.first
        if let area = screen?.visibleFrame {
            setFrameOrigin(CGPoint(x: area.midX - frame.width / 2, y: area.maxY - area.height / 4 - frame.height / 2))
            if frame.minY < area.minY { setFrameOrigin(CGPoint(x: frame.minX, y: area.minY)) }
        }
        bringToFront()
    }

    func bringToFront() {
        orderFrontRegardless()
        makeKey()
    }
}
