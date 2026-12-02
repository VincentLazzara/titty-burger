import AppKit
import UserNotifications

final class AppDelegate: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        UNUserNotificationCenter.current().delegate = self
        S4.shared.record("launch", ["remote_in_options": notification.userInfo?[NSApplication.launchUserNotificationUserInfoKey] != nil])
        S4.shared.registerForRemote()
    }

    func application(_ application: NSApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        S4.shared.didRegister(deviceToken)
    }

    func application(_ application: NSApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        S4.shared.record("register-failed", ["error": "\(error)"])
    }

    func application(_ application: NSApplication, didReceiveRemoteNotification userInfo: [String: Any]) {
        S4.shared.record("push-background", S4.shared.fields(from: userInfo))
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        var fields = S4.shared.fields(from: notification.request.content.userInfo)
        fields["identifier"] = notification.request.identifier
        fields["trigger"] = notification.request.trigger is UNPushNotificationTrigger ? "push" : "local"
        fields["body"] = notification.request.content.body
        S4.shared.record("alert-presented", fields)
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        var fields = S4.shared.fields(from: response.notification.request.content.userInfo)
        fields["identifier"] = response.notification.request.identifier
        S4.shared.record("alert-opened", fields)
        completionHandler()
    }
}
