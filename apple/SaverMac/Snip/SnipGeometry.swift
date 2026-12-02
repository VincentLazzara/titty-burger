import CoreGraphics

/// A display. `frame` is `NSScreen.frame`: AppKit global points, origin bottom-left of the main display, y up.
struct SnipDisplay: Equatable, Sendable {
    var id: CGDirectDisplayID
    var frame: CGRect
    var scale: CGFloat
}

struct SnipRegion: Equatable, Sendable {
    var displayID: CGDirectDisplayID
    /// AppKit global coordinates, moved out to whole pixels.
    var selection: CGRect
    /// `SCStreamConfiguration.sourceRect`: display-local points, origin at the display's top-left, y down.
    var sourceRect: CGRect
    var pixelWidth: Int
    var pixelHeight: Int
}

/// Rectangle math. A selection stays on the display where the drag started, as in the macOS screenshot tool.
enum SnipGeometry {
    /// A drag smaller than this (points, on either side) is a click: no selection.
    static let minimumSide: CGFloat = 4

    /// The rectangle between the drag's start and end, clamped to `display`.
    static func selection(from start: CGPoint, to end: CGPoint, on display: SnipDisplay) -> CGRect {
        let frame = display.frame
        func clamp(_ point: CGPoint) -> CGPoint {
            CGPoint(x: min(max(point.x, frame.minX), frame.maxX), y: min(max(point.y, frame.minY), frame.maxY))
        }
        let a = clamp(start)
        let b = clamp(end)
        return CGRect(x: min(a.x, b.x), y: min(a.y, b.y), width: abs(a.x - b.x), height: abs(a.y - b.y))
    }

    /// nil under `minimumSide`. Edges move out to the pixel grid, so the image is exactly
    /// `pixelWidth` x `pixelHeight` and holds the whole selection.
    static func region(for selection: CGRect, on display: SnipDisplay) -> SnipRegion? {
        let frame = display.frame
        let scale = display.scale
        let clipped = selection.intersection(frame)
        guard !clipped.isNull, clipped.width >= minimumSide, clipped.height >= minimumSide, scale > 0 else {
            return nil
        }
        let maxX = snap(frame.width * scale, .toNearestOrAwayFromZero)
        let maxY = snap(frame.height * scale, .toNearestOrAwayFromZero)
        // Display-local pixels, origin top-left: AppKit's y grows up, the display's grows down.
        let left = max(0, snap((clipped.minX - frame.minX) * scale, .down))
        let right = min(maxX, snap((clipped.maxX - frame.minX) * scale, .up))
        let top = max(0, snap((frame.maxY - clipped.maxY) * scale, .down))
        let bottom = min(maxY, snap((frame.maxY - clipped.minY) * scale, .up))
        let source = CGRect(x: left / scale, y: top / scale, width: (right - left) / scale, height: (bottom - top) / scale)
        let global = CGRect(
            x: frame.minX + source.minX, y: frame.maxY - source.maxY, width: source.width, height: source.height)
        return SnipRegion(
            displayID: display.id, selection: global, sourceRect: source, pixelWidth: Int(right - left),
            pixelHeight: Int(bottom - top))
    }

    /// The display that holds `point` (AppKit global); the first match on a shared edge.
    static func display(containing point: CGPoint, in displays: [SnipDisplay]) -> SnipDisplay? {
        displays.first { display in
            let frame = display.frame
            return point.x >= frame.minX && point.x <= frame.maxX && point.y >= frame.minY && point.y <= frame.maxY
        }
    }

    /// AppKit global to Core Graphics global (`kCGWindowBounds`).
    static func coreGraphicsPoint(_ point: CGPoint, mainHeight: CGFloat) -> CGPoint {
        CGPoint(x: point.x, y: mainHeight - point.y)
    }

    /// Rounds by `rule`; a value within 0.001 of a whole number is that number.
    private static func snap(_ value: CGFloat, _ rule: FloatingPointRoundingRule) -> CGFloat {
        let nearest = value.rounded()
        return abs(value - nearest) < 0.001 ? nearest : value.rounded(rule)
    }
}
