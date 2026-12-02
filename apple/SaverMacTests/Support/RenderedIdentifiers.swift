import AppKit
import SwiftUI

/// The accessibility identifiers of a view hosted in an offscreen window, as `InspectorFlowTests`
/// reads them. SwiftUI builds the accessibility tree only for an assistive client, so the helper
/// says it is one first. The tree fills in over a few run loop turns: the answer is the first one
/// that holds still, or the last one before `timeout`. It waits with `Task.sleep`, not a nested
/// run loop, so the view's own main-actor tasks run in between.
@MainActor
enum RenderedIdentifiers {
    static func of(_ view: some View, size: CGSize = CGSize(width: 580, height: 900), timeout: TimeInterval = 5)
        async -> Set<String>
    {
        let attributes = ["AXEnhancedUserInterface", "AXManualAccessibility"].map(NSAccessibility.Attribute.init)
        for attribute in attributes { NSApp.accessibilitySetValue(true, forAttribute: attribute) }
        // Other classes share this test host: switch the tree off again.
        defer { for attribute in attributes { NSApp.accessibilitySetValue(false, forAttribute: attribute) } }
        let window = NSWindow(contentRect: CGRect(origin: .zero, size: size), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let hosting = NSHostingView(rootView: view.frame(width: size.width, height: size.height))
        window.contentView = hosting
        hosting.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
        var found = Set<String>()
        var stable = 0
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline, stable < 3 {
            try? await Task.sleep(for: .milliseconds(150))
            let now = identifiers(in: hosting)
            stable = !now.isEmpty && now == found ? stable + 1 : 0
            found = now
        }
        return found
    }

    /// Every accessibility identifier under `root`. SwiftUI's own nodes answer the
    /// `NSAccessibility` messages without declaring the protocol, so the walk sends messages.
    private static func identifiers(in root: NSView) -> Set<String> {
        var found = Set<String>()
        var seen = Set<ObjectIdentifier>()
        func send(_ object: NSObject, _ name: String) -> Any? {
            let selector = Selector((name))
            guard object.responds(to: selector) else { return nil }
            return object.perform(selector)?.takeUnretainedValue()
        }
        func visit(_ element: Any, depth: Int) {
            guard depth < 80, let object = element as? NSObject, seen.insert(ObjectIdentifier(object)).inserted else {
                return
            }
            if let identifier = send(object, "accessibilityIdentifier") as? String, !identifier.isEmpty {
                found.insert(identifier)
            }
            for child in send(object, "accessibilityChildren") as? [Any] ?? [] { visit(child, depth: depth + 1) }
        }
        visit(root, depth: 0)
        return found
    }
}
