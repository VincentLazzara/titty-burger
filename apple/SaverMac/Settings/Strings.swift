import Foundation

extension LocalizedStringResource {
    /// A string of `Settings.xcstrings`. The key is the English text.
    static func settings(_ key: String.LocalizationValue) -> LocalizedStringResource {
        LocalizedStringResource(key, table: "Settings")
    }

    /// A string of `Onboarding.xcstrings`.
    static func onboarding(_ key: String.LocalizationValue) -> LocalizedStringResource {
        LocalizedStringResource(key, table: "Onboarding")
    }
}
