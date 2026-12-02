import Carbon.HIToolbox

/// Shortcuts macOS reserves (System Settings > Keyboard > Keyboard Shortcuts), read with
/// `CopySymbolicHotKeys`. Registration cannot detect them: an exclusive registration of ⌘⇧4
/// succeeds, then macOS keeps the key. Checked on macOS 27.0 (2026-10-05).
enum SystemShortcuts {
    /// Entries for characters, not key codes, have code 0xFFFF.
    private static let noKeyCode = 0xFFFF

    static func contains(_ shortcut: Shortcut) -> Bool {
        shortcuts(from: entries()).contains(shortcut)
    }

    static func entries() -> [[String: Any]] {
        var array: Unmanaged<CFArray>?
        guard CopySymbolicHotKeys(&array) == noErr, let array else { return [] }
        return array.takeRetainedValue() as? [[String: Any]] ?? []
    }

    /// Enabled entries with a key code. `Shortcut` drops the fn and keypad bits macOS adds.
    static func shortcuts(from entries: [[String: Any]]) -> Set<Shortcut> {
        var result = Set<Shortcut>()
        for entry in entries {
            guard entry[kHISymbolicHotKeyEnabled as String] as? Bool == true,
                let code = entry[kHISymbolicHotKeyCode as String] as? Int, code >= 0, code != noKeyCode,
                let modifiers = entry[kHISymbolicHotKeyModifiers as String] as? Int, modifiers >= 0
            else { continue }
            result.insert(Shortcut(keyCode: UInt32(code), modifiers: UInt32(truncatingIfNeeded: modifiers)))
        }
        return result
    }
}
