import Foundation
import SaverCore
import UserNotifications

/// Build values for `register_device`. `SAVER_APNS_ENV` in `apple/project.yml` sets both
/// `SaverAPNsEnvironment` in Info.plist and the Developer ID entitlement, so they agree.
struct PushConfiguration: Sendable, Equatable {
    let environment: APNsEnvironment
    /// The bundle id: APNs routes a push by `apns-topic`.
    let topic: String
    let appVersion: String?

    static func load(bundle: Bundle = .main) -> PushConfiguration {
        let raw = bundle.object(forInfoDictionaryKey: "SaverAPNsEnvironment") as? String ?? ""
        #if DEBUG
            let fallback = APNsEnvironment.development
        #else
            let fallback = APNsEnvironment.production
        #endif
        return PushConfiguration(
            environment: raw.isEmpty ? fallback : APNsEnvironment(rawValue: raw),
            topic: bundle.bundleIdentifier ?? "com.saver.mac",
            appVersion: bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String)
    }
}

/// One `register_device` payload for this Mac. The server ignores a payload it already has.
struct PushRegistration: Equatable, Sendable {
    let userID: EntityID
    let deviceID: EntityID
    let deviceName: String
    /// The APNs device token in hex; nil until APNs answers, and in builds without the entitlement.
    let token: String?
    let permission: NotificationPermission

    /// `platform` and `name` go in every call: this call can create the device row, and
    /// `platform` is required. Without a token the APNs keys are absent, so they stay unchanged.
    func request(_ configuration: PushConfiguration) -> RegisterDeviceRequest {
        var request = RegisterDeviceRequest(
            deviceID: deviceID, platform: .some(.mac), name: .some(deviceName), notifications: .some(permission))
        if let token {
            request.apnsToken = .some(token)
            request.apnsEnv = .some(configuration.environment)
            request.apnsTopic = .some(configuration.topic)
        }
        if let version = configuration.appVersion { request.appVersion = .some(version) }
        return request
    }

    static func hex(_ token: Data) -> String {
        token.map { String(format: "%02x", $0) }.joined()
    }
}

/// The notification permission, behind a protocol so tests never ask the system.
protocol NotificationAuthorizing: Sendable {
    func permission() async -> NotificationPermission
    /// Shows the system prompt. The system shows it only while the user has not decided.
    func request() async throws
}

struct SystemNotificationAuthorization: NotificationAuthorizing {
    func permission() async -> NotificationPermission {
        let status = await withCheckedContinuation { continuation in
            UNUserNotificationCenter.current().getNotificationSettings {
                continuation.resume(returning: $0.authorizationStatus)
            }
        }
        return Self.permission(status)
    }

    func request() async throws {
        _ = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
    }

    static func permission(_ status: UNAuthorizationStatus) -> NotificationPermission {
        switch status {
        case .authorized, .provisional: .allowed
        case .denied: .denied
        case .notDetermined: .unknown
        @unknown default: .unknown
        }
    }
}
