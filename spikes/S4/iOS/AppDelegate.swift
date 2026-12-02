import UIKit
import UserNotifications

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        S4.shared.record("launch", ["remote_in_options": launchOptions?[.remoteNotification] != nil])
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        S4.shared.didRegister(deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        S4.shared.record("register-failed", ["error": "\(error)"])
    }

    func application(
        _ application: UIApplication,
        didReceiveRemoteNotification userInfo: [AnyHashable: Any],
        fetchCompletionHandler completionHandler: @escaping (UIBackgroundFetchResult) -> Void
    ) {
        S4.shared.record("push-background", S4.shared.fields(from: userInfo))
        completionHandler(.noData)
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
