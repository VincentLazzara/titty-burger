import AppKit
import SaverCore

/// The APNs callbacks (SwiftUI forwards them to the adaptor delegate) and the wake-from-sleep
/// notification, passed to `PushRegistrar.live`.
final class PushAppDelegate: NSObject, NSApplicationDelegate {
    private var wakeObserver: (any NSObjectProtocol)?

    func applicationDidFinishLaunching(_ notification: Notification) {
        guard !AppEnvironment.isHostingUnitTests else { return }
        // Tokens can change, so the app registers at every launch.
        NSApp.registerForRemoteNotifications()
        wakeObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didWakeNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { PushRegistrar.live.systemDidWake() }
        }
    }

    func application(_ application: NSApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        PushRegistrar.live.didRegister(deviceToken: deviceToken)
    }

    func application(_ application: NSApplication, didFailToRegisterForRemoteNotificationsWithError error: any Error) {
        PushRegistrar.live.didFailToRegister(error)
    }

    func application(_ application: NSApplication, didReceiveRemoteNotification userInfo: [String: Any]) {
        PushRegistrar.live.didReceiveRemoteNotification()
    }
}

extension PushRegistrar {
    /// The app's registrar. Hosted unit tests never touch it.
    static let live = PushRegistrar(configuration: .load(), authorization: SystemNotificationAuthorization())
}
