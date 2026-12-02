import AppKit
import Carbon.HIToolbox
import Observation
import SwiftUI

/// Listens for one key press in the app's windows. The global shortcuts are suspended
/// meanwhile, so the current shortcut reaches the recorder instead of starting a capture.
@MainActor
@Observable
final class ShortcutRecording {
    private(set) var action: CaptureAction?
    private(set) var problem: (action: CaptureAction, problem: ShortcutProblem)?
    @ObservationIgnored private var monitor: Any?
    @ObservationIgnored private var center: HotkeyCenter?

    func start(_ action: CaptureAction, center: HotkeyCenter) {
        stop()
        self.action = action
        self.center = center
        problem = nil
        center.suspend()
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            MainActor.assumeIsolated { self?.handle(event) }
            return nil
        }
    }

    func stop() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        action = nil
        center?.resume()
        center = nil
    }

    func problem(for action: CaptureAction) -> ShortcutProblem? {
        problem?.action == action ? problem?.problem : nil
    }

    /// The last rejected change of `action`, or nil to clear it.
    func report(_ action: CaptureAction, _ problem: ShortcutProblem?) {
        self.problem = problem.map { (action, $0) }
    }

    /// Escape stops; Delete turns the shortcut off; any other key with its modifiers is the
    /// new shortcut.
    private func handle(_ event: NSEvent) {
        guard let action, let center else { return }
        let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
        let key = Int(event.keyCode)
        stop()
        if flags.isEmpty && key == kVK_Escape { return }
        if flags.isEmpty && (key == kVK_Delete || key == kVK_ForwardDelete) {
            center.turnOff(action)
            return
        }
        report(action, center.remap(action, to: Shortcut(keyCode: event.keyCode, flags: flags)))
    }
}
