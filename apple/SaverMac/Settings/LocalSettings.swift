import Foundation
import SaverCore

/// Settings of this Mac that do not sync, in `<store root>/local-settings.json`. One file for the
/// install, whichever account is open. A test run with its own store root has its own file.
struct LocalSettings: Codable, Equatable, Sendable {
    static let defaultCacheBudget = SyncEngine.defaultCacheBudget
    /// The budgets the Storage settings offer, in bytes.
    static let cacheBudgetChoices: [Int64] = [1, 2, 5, 10, 20, 50].map { $0 << 30 }

    var cacheBudget: Int64 = defaultCacheBudget
    /// Set after the first sign-in on this Mac, or when an account is already here.
    var onboardingCompleted = false
    /// Saved searches of the search bar, by account id (WP-9.2). They stay on this Mac. Optional,
    /// so a file written before WP-9.2 still decodes.
    var savedSearches: [String: [SavedSearch]]?
}

/// A chip set the user saved from the search bar, with a name.
struct SavedSearch: Codable, Equatable, Identifiable, Sendable {
    var id: UUID
    var name: String
    /// The chip texts, in order; their meaning is worked out on each run (`SearchChip`).
    var chips: [String]

    init(id: UUID = UUID(), name: String, chips: [String]) {
        self.id = id
        self.name = name
        self.chips = chips
    }
}

struct LocalSettingsStore: Sendable {
    let url: URL

    init(container: StoreContainer) {
        url = container.rootURL.appendingPathComponent("local-settings.json", isDirectory: false)
    }

    /// Defaults when the file is missing or unreadable.
    func load() -> LocalSettings {
        guard let data = try? Data(contentsOf: url), let settings = try? JSONDecoder().decode(LocalSettings.self, from: data)
        else { return LocalSettings() }
        return settings
    }

    @discardableResult
    func update(_ change: (inout LocalSettings) -> Void) -> LocalSettings {
        var settings = load()
        change(&settings)
        do {
            try FileManager.default.createDirectory(
                at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            let encoder = JSONEncoder()
            encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
            try encoder.encode(settings).write(to: url, options: .atomic)
        } catch {
            SaverLog.failure(.store, "local_settings_write_failed", error)
        }
        return settings
    }
}
