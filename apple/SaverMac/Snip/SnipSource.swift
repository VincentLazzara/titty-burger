import AppKit
import CoreGraphics

/// Where a snip came from: an app and one of its windows. Items have no app column, so the item's
/// `source_title` is "App — Window title".
struct SnipSource: Codable, Equatable, Sendable {
    var appName: String?
    var windowTitle: String?

    var title: String? {
        let app = appName.flatMap(Self.nonEmpty)
        let window = windowTitle.flatMap(Self.nonEmpty)
        switch (app, window) {
        case let (app?, window?) where app != window: return "\(app) — \(window)"
        case let (app?, _): return app
        case let (nil, window?): return window
        case (nil, nil): return nil
        }
    }

    private static func nonEmpty(_ text: String) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}

/// One entry of `CGWindowListCopyWindowInfo`, front to back.
struct SnipWindowInfo: Equatable, Sendable {
    var ownerPID: pid_t
    var ownerName: String?
    /// Needs Screen Recording permission; nil without it.
    var title: String?
    var layer: Int
    /// Core Graphics global coordinates.
    var bounds: CGRect
}

enum SnipSourceReader {
    /// The topmost normal window of another process that holds `point` (Core Graphics global),
    /// else the app that was in front when the snip started.
    static func source(
        at point: CGPoint, windows: [SnipWindowInfo], ownPID: pid_t, frontApp: String?
    ) -> SnipSource {
        if let window = windows.first(where: { $0.layer == 0 && $0.ownerPID != ownPID && $0.bounds.contains(point) }) {
            return SnipSource(appName: window.ownerName, windowTitle: window.title)
        }
        return SnipSource(appName: frontApp, windowTitle: nil)
    }

    /// The on-screen windows of this Mac, front to back.
    static func onScreenWindows() -> [SnipWindowInfo] {
        let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
        guard let list = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else { return [] }
        return list.compactMap { entry in
            guard let pid = entry[kCGWindowOwnerPID as String] as? Int,
                let boundsDictionary = entry[kCGWindowBounds as String] as? NSDictionary,
                let bounds = CGRect(dictionaryRepresentation: boundsDictionary as CFDictionary)
            else { return nil }
            return SnipWindowInfo(
                ownerPID: pid_t(pid), ownerName: entry[kCGWindowOwnerName as String] as? String,
                title: entry[kCGWindowName as String] as? String, layer: entry[kCGWindowLayer as String] as? Int ?? 0,
                bounds: bounds)
        }
    }

    /// The source of a selection (AppKit global) on this Mac now.
    @MainActor
    static func current(for selection: CGRect, frontApp: NSRunningApplication?) -> SnipSource {
        let mainHeight = NSScreen.screens.first?.frame.height ?? 0
        let center = SnipGeometry.coreGraphicsPoint(CGPoint(x: selection.midX, y: selection.midY), mainHeight: mainHeight)
        return source(
            at: center, windows: onScreenWindows(), ownPID: ProcessInfo.processInfo.processIdentifier,
            frontApp: frontApp?.localizedName)
    }
}
