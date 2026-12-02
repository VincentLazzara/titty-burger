import AppKit
import Carbon.HIToolbox

/// The crosshair selection: one borderless panel per display, above every app. The panels do not
/// activate Saver, so the app in front stays in front and looks the same in the snip. Escape, a
/// right click or Cancel ends the selection with no region.
@MainActor
final class SnipOverlay {
    /// Called once: the region, or nil when the user cancelled.
    var onFinish: ((SnipRegion?) -> Void)?
    private var panels: [SnipOverlayPanel] = []

    /// Window numbers of the panels, for the capture filter.
    var windowIDs: [CGWindowID] { panels.map { CGWindowID($0.windowNumber) } }

    func show() {
        for screen in NSScreen.screens {
            guard let display = Self.display(of: screen) else { continue }
            let panel = SnipOverlayPanel(display: display) { [weak self] region in self?.finish(region) }
            panel.setFrame(screen.frame, display: false)
            panel.orderFrontRegardless()
            panels.append(panel)
        }
        let mouse = NSEvent.mouseLocation
        let key = panels.first { NSMouseInRect(mouse, $0.frame, false) } ?? panels.first
        key?.makeKey()
        NSCursor.crosshair.set()
    }

    /// Takes the panels off the screen and keeps them.
    func hide() {
        panels.forEach { $0.orderOut(nil) }
    }

    func close() {
        panels.forEach { $0.close() }
        panels.removeAll()
        NSCursor.arrow.set()
    }

    static func display(of screen: NSScreen) -> SnipDisplay? {
        guard let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else {
            return nil
        }
        return SnipDisplay(id: CGDirectDisplayID(number.uint32Value), frame: screen.frame, scale: screen.backingScaleFactor)
    }

    private func finish(_ region: SnipRegion?) {
        let handler = onFinish
        onFinish = nil
        handler?(region)
    }
}

final class SnipOverlayPanel: NSPanel {
    init(display: SnipDisplay, onFinish: @escaping @MainActor (SnipRegion?) -> Void) {
        super.init(
            contentRect: display.frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        level = .screenSaver
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        acceptsMouseMovedEvents = true
        let view = SnipOverlayView(display: display, onFinish: onFinish)
        contentView = view
        initialFirstResponder = view
        makeFirstResponder(view)
    }

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    // The panel covers the menu bar and the Dock.
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }
}

/// Dims the display, shows the selection and its size in pixels, and reports the region on mouse up.
final class SnipOverlayView: NSView {
    private let display: SnipDisplay
    private let onFinish: @MainActor (SnipRegion?) -> Void
    /// AppKit global coordinates.
    private var start: CGPoint?
    private var selection: CGRect?
    private var finished = false

    init(display: SnipDisplay, onFinish: @escaping @MainActor (SnipRegion?) -> Void) {
        self.display = display
        self.onFinish = onFinish
        super.init(frame: CGRect(origin: .zero, size: display.frame.size))
        setAccessibilityLabel(String(localized: "Snip area selection", table: "Snip"))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        trackingAreas.forEach(removeTrackingArea)
        addTrackingArea(
            NSTrackingArea(
                rect: .zero, options: [.activeAlways, .mouseMoved, .cursorUpdate, .inVisibleRect], owner: self))
    }

    override func resetCursorRects() { addCursorRect(bounds, cursor: .crosshair) }
    override func cursorUpdate(with event: NSEvent) { NSCursor.crosshair.set() }
    override func mouseMoved(with event: NSEvent) { NSCursor.crosshair.set() }

    override func mouseDown(with event: NSEvent) {
        start = global(event)
        selection = nil
        needsDisplay = true
    }

    override func mouseDragged(with event: NSEvent) {
        guard let start else { return }
        selection = SnipGeometry.selection(from: start, to: global(event), on: display)
        needsDisplay = true
    }

    override func mouseUp(with event: NSEvent) {
        guard let start else { return }
        self.start = nil
        let rect = SnipGeometry.selection(from: start, to: global(event), on: display)
        // A click selects nothing: the crosshair stays.
        guard let region = SnipGeometry.region(for: rect, on: display) else {
            selection = nil
            needsDisplay = true
            return
        }
        finish(region)
    }

    override func rightMouseDown(with event: NSEvent) { finish(nil) }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == UInt16(kVK_Escape) { finish(nil) } else { super.keyDown(with: event) }
    }

    override func cancelOperation(_ sender: Any?) { finish(nil) }

    private func finish(_ region: SnipRegion?) {
        guard !finished else { return }
        finished = true
        onFinish(region)
    }

    private func global(_ event: NSEvent) -> CGPoint {
        window?.convertPoint(toScreen: event.locationInWindow) ?? event.locationInWindow
    }

    private func local(_ rect: CGRect) -> CGRect {
        guard let window else { return rect.offsetBy(dx: -display.frame.minX, dy: -display.frame.minY) }
        return convert(window.convertFromScreen(rect), from: nil)
    }

    // MARK: - Drawing

    override func draw(_ dirtyRect: NSRect) {
        NSColor.black.withAlphaComponent(0.3).setFill()
        bounds.fill()
        if let selection, selection.width > 0, selection.height > 0 {
            let rect = local(selection)
            rect.fill(using: .clear)
            NSColor.white.setStroke()
            let border = NSBezierPath(rect: rect.insetBy(dx: -0.5, dy: -0.5))
            border.lineWidth = 1
            border.stroke()
            if let region = SnipGeometry.region(for: selection, on: display) {
                let size = String(localized: "\(region.pixelWidth) × \(region.pixelHeight)", table: "Snip")
                drawLabel(size, near: CGPoint(x: rect.maxX, y: rect.minY - 6), alignRight: true)
            }
        } else if start == nil {
            let hint = String(localized: "Drag to select an area. Press Escape to cancel.", table: "Snip")
            drawLabel(hint, near: CGPoint(x: bounds.midX, y: bounds.midY), centered: true)
        }
    }

    private func drawLabel(_ text: String, near point: CGPoint, alignRight: Bool = false, centered: Bool = false) {
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: centered ? 15 : 11, weight: .medium), .foregroundColor: NSColor.white,
        ]
        let string = NSAttributedString(string: text, attributes: attributes)
        let size = string.size()
        let padding: CGFloat = centered ? 10 : 4
        var box = CGRect(
            x: point.x - size.width - 2 * padding, y: point.y - size.height - 2 * padding,
            width: size.width + 2 * padding, height: size.height + 2 * padding)
        if centered { box.origin = CGPoint(x: point.x - box.width / 2, y: point.y - box.height / 2) }
        if !alignRight && !centered { box.origin.x = point.x }
        box.origin.x = min(max(box.minX, bounds.minX + 4), bounds.maxX - box.width - 4)
        box.origin.y = min(max(box.minY, bounds.minY + 4), bounds.maxY - box.height - 4)
        NSColor.black.withAlphaComponent(0.7).setFill()
        NSBezierPath(roundedRect: box, xRadius: 6, yRadius: 6).fill()
        string.draw(at: CGPoint(x: box.minX + padding, y: box.minY + padding))
    }
}
