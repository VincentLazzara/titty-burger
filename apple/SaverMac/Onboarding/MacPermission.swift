import Foundation

/// A permission that the Mac app asks for when the user first picks the feature that needs it.
/// Each one says why before the system asks, and what did not happen if the user says no.
/// The feature code (reminders, region snip) shows `reason` first and `deniedMessage` after a no.
enum MacPermission: CaseIterable, Identifiable {
    case notifications
    case screenRecording

    var id: Self { self }

    var title: String {
        switch self {
        case .notifications: String(localized: .onboarding("Notifications"))
        case .screenRecording: String(localized: .onboarding("Screen recording"))
        }
    }

    var feature: String {
        switch self {
        case .notifications: String(localized: .onboarding("Reminders"))
        case .screenRecording: String(localized: .onboarding("Region snip"))
        }
    }

    /// Why Saver asks. Shown before the system dialog.
    var reason: String {
        switch self {
        case .notifications: String(localized: .onboarding("Saver shows a notification when a reminder is due."))
        case .screenRecording: String(localized: .onboarding("Saver needs it to save a part of your screen."))
        }
    }

    /// What did not happen when the user said no.
    var ifDenied: String {
        switch self {
        case .notifications: String(localized: .onboarding("This Mac shows no notification for your reminders."))
        case .screenRecording: String(localized: .onboarding("Saver could not save a part of your screen. Nothing was saved."))
        }
    }

    /// How to try again.
    var howToRetry: String {
        switch self {
        case .notifications:
            String(localized: .onboarding("Open System Settings, choose Notifications, choose Saver, and turn on Allow Notifications."))
        case .screenRecording:
            String(localized: .onboarding("Open System Settings, choose Privacy & Security, choose Screen & System Audio Recording, and turn on Saver. Then try again."))
        }
    }

    /// The pane of System Settings that holds the permission.
    var settingsURL: URL {
        switch self {
        case .notifications: URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension")!
        case .screenRecording: URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!
        }
    }

    var deniedMessage: String { "\(ifDenied) \(howToRetry)" }

    var systemImage: String {
        switch self {
        case .notifications: "bell"
        case .screenRecording: "rectangle.dashed.badge.record"
        }
    }
}
