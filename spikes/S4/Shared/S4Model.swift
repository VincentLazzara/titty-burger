import Foundation
import SwiftUI
import UserNotifications
#if os(iOS)
import UIKit
#else
import AppKit
#endif

/// Everything the spike records goes to one JSON lines file and an in-memory list for the screen.
final class S4: ObservableObject {
    static let shared = S4()

    @Published var token = ""
    @Published var authStatus = "unknown"
    @Published var lines: [String] = []

    let launchUptime = ProcessInfo.processInfo.systemUptime
    let logURL: URL
    private let queue = DispatchQueue(label: "s4.log")
    private let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    static let replaceID = "s4-replace"

    var apnsEnvironment: String {
        #if DEBUG
        return "sandbox (development build)"
        #else
        return "production (release build)"
        #endif
    }

    init() {
        #if os(iOS)
        let base = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
        #else
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent(Bundle.main.bundleIdentifier ?? "S4")
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        #endif
        logURL = base.appendingPathComponent("s4-log.jsonl")
    }

    var appState: String {
        #if os(iOS)
        switch UIApplication.shared.applicationState {
        case .active: return "active"
        case .inactive: return "inactive"
        case .background: return "background"
        @unknown default: return "unknown"
        }
        #else
        if NSApp.isActive { return "active" }
        return NSApp.isHidden ? "hidden" : "inactive"
        #endif
    }

    /// Writes one JSON line. `fields` may carry `seq` and `sent_at` from the push payload.
    func record(_ event: String, _ fields: [String: Any] = [:]) {
        let now = Date()
        var entry: [String: Any] = [
            "t": iso.string(from: now),
            "t_epoch": now.timeIntervalSince1970,
            "event": event,
            "state": appState,
            "process_age_s": ProcessInfo.processInfo.systemUptime - launchUptime,
        ]
        for (k, v) in fields { entry[k] = v }
        if let sent = fields["sent_at"] as? Double { entry["latency_s"] = now.timeIntervalSince1970 - sent }
        guard let data = try? JSONSerialization.data(withJSONObject: entry, options: [.sortedKeys]) else { return }
        let line = String(decoding: data, as: UTF8.self)
        queue.async {
            if let handle = try? FileHandle(forWritingTo: self.logURL) {
                handle.seekToEndOfFile()
                handle.write(Data((line + "\n").utf8))
                try? handle.close()
            } else {
                try? Data((line + "\n").utf8).write(to: self.logURL)
            }
        }
        DispatchQueue.main.async {
            self.lines.append(line)
            if self.lines.count > 200 { self.lines.removeFirst(self.lines.count - 200) }
        }
    }

    func fields(from userInfo: [AnyHashable: Any]) -> [String: Any] {
        var out: [String: Any] = [:]
        if let seq = userInfo["seq"] as? Int { out["seq"] = seq }
        if let sent = userInfo["sent_at"] as? Double { out["sent_at"] = sent }
        if let label = userInfo["label"] as? String { out["label"] = label }
        return out
    }

    func clearLog() {
        try? FileManager.default.removeItem(at: logURL)
        DispatchQueue.main.async { self.lines = [] }
    }

    func requestPermission() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge]) { granted, error in
            self.record("authorization", ["granted": granted, "error": error.map { "\($0)" } ?? ""])
            self.refreshAuthStatus()
        }
    }

    func refreshAuthStatus() {
        UNUserNotificationCenter.current().getNotificationSettings { settings in
            DispatchQueue.main.async { self.authStatus = "\(settings.authorizationStatus.rawValue)" }
            self.record("settings", [
                "authorization": settings.authorizationStatus.rawValue,
                "alert": settings.alertSetting.rawValue,
                "lock_screen": settings.lockScreenSetting.rawValue,
            ])
        }
    }

    func registerForRemote() {
        DispatchQueue.main.async {
            #if os(iOS)
            UIApplication.shared.registerForRemoteNotifications()
            #else
            NSApplication.shared.registerForRemoteNotifications()
            #endif
        }
    }

    func didRegister(_ deviceToken: Data) {
        let hex = deviceToken.map { String(format: "%02x", $0) }.joined()
        DispatchQueue.main.async { self.token = hex }
        record("token", ["token": hex, "build_environment": apnsEnvironment])
    }

    /// Schedules a local notification with a fixed identifier. A second call with the same identifier must replace the first.
    func scheduleLocal(version: String, seconds: TimeInterval) {
        let content = UNMutableNotificationContent()
        content.title = "S4 local"
        content.body = "version \(version)"
        let request = UNNotificationRequest(
            identifier: Self.replaceID,
            content: content,
            trigger: UNTimeIntervalNotificationTrigger(timeInterval: seconds, repeats: false)
        )
        UNUserNotificationCenter.current().add(request) { error in
            UNUserNotificationCenter.current().getPendingNotificationRequests { pending in
                let same = pending.filter { $0.identifier == Self.replaceID }
                self.record("local-scheduled", [
                    "version": version,
                    "error": error.map { "\($0)" } ?? "",
                    "pending_total": pending.count,
                    "pending_same_id": same.count,
                    "pending_body": same.first?.content.body ?? "",
                ])
            }
        }
    }

    func logPending() {
        UNUserNotificationCenter.current().getPendingNotificationRequests { pending in
            self.record("pending", ["ids": pending.map(\.identifier), "bodies": pending.map(\.content.body)])
        }
        UNUserNotificationCenter.current().getDeliveredNotifications { delivered in
            self.record("delivered", ["ids": delivered.map(\.request.identifier), "bodies": delivered.map(\.request.content.body)])
        }
    }

    func copyToken() {
        #if os(iOS)
        UIPasteboard.general.string = token
        #else
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(token, forType: .string)
        #endif
    }
}
