import Foundation

extension LocalizedStringResource {
    /// A string of `Storage.xcstrings`. The key is the English text.
    static func storage(_ key: String.LocalizationValue) -> LocalizedStringResource {
        LocalizedStringResource(key, table: "Storage")
    }
}
