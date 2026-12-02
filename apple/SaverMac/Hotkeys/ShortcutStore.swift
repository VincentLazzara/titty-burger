import Foundation

/// Shortcuts of this Mac (they do not sync): one entry per action. No entry means the default;
/// an entry without a shortcut means the user turned the shortcut off.
struct ShortcutStore {
    private struct Entry: Codable {
        var shortcut: Shortcut?
    }

    let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    static func key(_ action: CaptureAction) -> String { "saver.hotkey.\(action.rawValue)" }

    func shortcut(for action: CaptureAction) -> Shortcut? {
        guard let data = defaults.data(forKey: Self.key(action)),
            let entry = try? JSONDecoder().decode(Entry.self, from: data)
        else { return action.defaultShortcut }
        return entry.shortcut
    }

    func isDefault(_ action: CaptureAction) -> Bool { defaults.object(forKey: Self.key(action)) == nil }

    func set(_ shortcut: Shortcut?, for action: CaptureAction) {
        guard let data = try? JSONEncoder().encode(Entry(shortcut: shortcut)) else { return }
        defaults.set(data, forKey: Self.key(action))
    }

    func reset(_ action: CaptureAction) {
        defaults.removeObject(forKey: Self.key(action))
    }
}
