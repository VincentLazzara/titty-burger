import AppKit
import Carbon.HIToolbox
import SwiftUI

/// A global shortcut: a virtual key code (a key position, independent of the layout) and Carbon
/// modifiers. Only Command, Shift, Option and Control count; other bits are dropped.
struct Shortcut: Codable, Hashable, Sendable {
    static let modifierMask = UInt32(cmdKey | shiftKey | optionKey | controlKey)

    let keyCode: UInt32
    let modifiers: UInt32

    init(keyCode: UInt32, modifiers: UInt32) {
        self.keyCode = keyCode
        self.modifiers = modifiers & Self.modifierMask
    }

    init(keyCode: UInt16, flags: NSEvent.ModifierFlags) {
        var modifiers = 0
        if flags.contains(.command) { modifiers |= cmdKey }
        if flags.contains(.shift) { modifiers |= shiftKey }
        if flags.contains(.option) { modifiers |= optionKey }
        if flags.contains(.control) { modifiers |= controlKey }
        self.init(keyCode: UInt32(keyCode), modifiers: UInt32(modifiers))
    }

    init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.init(
            keyCode: try container.decode(UInt32.self, forKey: .keyCode),
            modifiers: try container.decode(UInt32.self, forKey: .modifiers))
    }

    private func has(_ modifier: Int) -> Bool { modifiers & UInt32(modifier) != 0 }

    var isFunctionKey: Bool { KeyNames.functionKeys[Int(keyCode)] != nil }

    /// Shift alone is not enough: Shift-letter is how people type capitals. F-keys need nothing.
    var hasRequiredModifier: Bool {
        isFunctionKey || has(cmdKey) || has(optionKey) || has(controlKey)
    }

    /// For example "⌃⇧4", in the order macOS menus use.
    @MainActor var displayString: String {
        var text = ""
        if has(controlKey) { text += "⌃" }
        if has(optionKey) { text += "⌥" }
        if has(shiftKey) { text += "⇧" }
        if has(cmdKey) { text += "⌘" }
        return text + KeyNames.name(of: Int(keyCode))
    }

    /// The menu form, where SwiftUI can show it; nil for keys it has no equivalent for.
    @MainActor var keyboardShortcut: KeyboardShortcut? {
        guard let key = KeyNames.keyEquivalent(of: Int(keyCode)) else { return nil }
        var flags: SwiftUI.EventModifiers = []
        if has(cmdKey) { flags.insert(.command) }
        if has(shiftKey) { flags.insert(.shift) }
        if has(optionKey) { flags.insert(.option) }
        if has(controlKey) { flags.insert(.control) }
        return KeyboardShortcut(key, modifiers: flags)
    }
}

/// Key names: fixed symbols for keys that type no character, the current layout for the others.
/// Text Input Sources calls belong on the main thread.
@MainActor
enum KeyNames {
    nonisolated static let functionKeys: [Int: Int] = [
        kVK_F1: 1, kVK_F2: 2, kVK_F3: 3, kVK_F4: 4, kVK_F5: 5, kVK_F6: 6, kVK_F7: 7, kVK_F8: 8, kVK_F9: 9,
        kVK_F10: 10, kVK_F11: 11, kVK_F12: 12, kVK_F13: 13, kVK_F14: 14, kVK_F15: 15, kVK_F16: 16,
        kVK_F17: 17, kVK_F18: 18, kVK_F19: 19, kVK_F20: 20,
    ]

    private static let symbols: [Int: String] = [
        kVK_Return: "↩", kVK_Tab: "⇥", kVK_Delete: "⌫", kVK_Escape: "⎋", kVK_ForwardDelete: "⌦",
        kVK_Home: "↖", kVK_End: "↘", kVK_PageUp: "⇞", kVK_PageDown: "⇟", kVK_LeftArrow: "←",
        kVK_RightArrow: "→", kVK_DownArrow: "↓", kVK_UpArrow: "↑", kVK_ANSI_KeypadEnter: "⌤",
    ]

    private static let equivalents: [Int: KeyEquivalent] = [
        kVK_Return: .return, kVK_Tab: .tab, kVK_Space: .space, kVK_Delete: .delete, kVK_Escape: .escape,
        kVK_ForwardDelete: .deleteForward, kVK_Home: .home, kVK_End: .end, kVK_PageUp: .pageUp,
        kVK_PageDown: .pageDown, kVK_LeftArrow: .leftArrow, kVK_RightArrow: .rightArrow,
        kVK_DownArrow: .downArrow, kVK_UpArrow: .upArrow,
    ]

    static func name(of keyCode: Int) -> String {
        if let number = functionKeys[keyCode] { return "F\(number)" }
        if let symbol = symbols[keyCode] { return symbol }
        if keyCode == kVK_Space { return String(localized: "Space", table: "Hotkeys") }
        return character(of: keyCode)?.uppercased() ?? String(localized: "Key \(keyCode)", table: "Hotkeys")
    }

    static func keyEquivalent(of keyCode: Int) -> KeyEquivalent? {
        if let number = functionKeys[keyCode], let scalar = UnicodeScalar(NSF1FunctionKey + number - 1) {
            return KeyEquivalent(Character(scalar))
        }
        if let key = equivalents[keyCode] { return key }
        guard let text = character(of: keyCode), text.count == 1, let first = text.first else { return nil }
        return KeyEquivalent(first)
    }

    /// The character the key types without modifiers on the current layout, or on the ASCII
    /// layout when the current input source has no key layout (some input methods).
    static func character(of keyCode: Int) -> String? {
        character(of: keyCode, in: TISCopyCurrentKeyboardLayoutInputSource()?.takeRetainedValue())
            ?? character(of: keyCode, in: TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue())
    }

    private static func character(of keyCode: Int, in source: TISInputSource?) -> String? {
        guard let source, let raw = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData) else {
            return nil
        }
        let data = Unmanaged<CFData>.fromOpaque(raw).takeUnretainedValue() as Data
        guard let text = translate(keyCode, layout: data), !text.isEmpty else { return nil }
        return text
    }

    private static func translate(_ keyCode: Int, layout: Data) -> String? {
        layout.withUnsafeBytes { bytes -> String? in
            guard let layout = bytes.bindMemory(to: UCKeyboardLayout.self).baseAddress else { return nil }
            var deadKeys: UInt32 = 0
            var length = 0
            var chars = [UniChar](repeating: 0, count: 4)
            let status = UCKeyTranslate(
                layout, UInt16(keyCode), UInt16(kUCKeyActionDisplay), 0, UInt32(LMGetKbdType()),
                OptionBits(kUCKeyTranslateNoDeadKeysBit), &deadKeys, chars.count, &length, &chars)
            guard status == noErr, length > 0 else { return nil }
            let text = String(utf16CodeUnits: chars, count: length)
            return text.unicodeScalars.allSatisfy({ CharacterSet.controlCharacters.contains($0) }) ? nil : text
        }
    }
}
