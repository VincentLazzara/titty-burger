import Foundation

extension LocalizedStringResource {
    /// A string of `Status.xcstrings`. The key is the English text.
    static func status(_ key: String.LocalizationValue) -> LocalizedStringResource {
        LocalizedStringResource(key, table: "Status")
    }
}
