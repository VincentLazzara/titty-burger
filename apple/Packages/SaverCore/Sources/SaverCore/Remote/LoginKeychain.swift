#if os(macOS)
import CryptoKit
import Foundation
import Security

/// The login keychain as the Mac app uses it: without an access group, items are guarded by an
/// access list that names the app by its code signature.
///
/// Two rules keep that from ever stopping the app:
/// - No call shows Keychain UI. An item this build may not read fails at once
///   (`errSecAuthFailed`) instead of asking for the login password, and reads as missing, so the
///   app shows sign-in rather than waiting on a dialog.
/// - Each item's account carries `owner`, a hash of the app's designated requirement. A Developer
///   ID build keeps the same requirement across updates and reinstalls, so it always finds its own
///   items. A build with another signature (an ad hoc rebuild, another app) never touches them: it
///   could neither read nor delete them.
enum LoginKeychain {
    /// The tag of this build's code signature: the first 12 hex digits of the SHA-256 of its
    /// designated requirement. "unsigned" when the process has none.
    static let owner: String = {
        guard let requirement = designatedRequirement() else { return "unsigned" }
        return SHA256.hash(data: Data(requirement.utf8)).prefix(6).map { String(format: "%02x", $0) }.joined()
    }()

    /// The item account of `account` for this build.
    static func account(_ account: String) -> String { "\(account)@\(owner)" }

    /// Runs `body` with Keychain UI off for this process, then restores the previous setting.
    static func withoutUI<T>(_ body: () throws -> T) rethrows -> T {
        try lock.withLock {
            var allowed: DarwinBoolean = true
            SecKeychainGetUserInteractionAllowed(&allowed)
            SecKeychainSetUserInteractionAllowed(false)
            defer { SecKeychainSetUserInteractionAllowed(allowed.boolValue) }
            return try body()
        }
    }

    /// Statuses that mean "this build may not use the item" (it belongs to another signature, or
    /// the keychain is locked and asking is not allowed): the item reads as missing.
    static func isUnavailable(_ status: OSStatus) -> Bool {
        [errSecAuthFailed, errSecInteractionNotAllowed, errSecInvalidOwnerEdit, errSecNoAccessForItem].contains(status)
    }

    private static let lock = NSLock()

    private static func designatedRequirement() -> String? {
        var code: SecCode?
        var staticCode: SecStaticCode?
        var requirement: SecRequirement?
        var text: CFString?
        guard SecCodeCopySelf([], &code) == errSecSuccess, let code,
            SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode,
            SecCodeCopyDesignatedRequirement(staticCode, [], &requirement) == errSecSuccess, let requirement,
            SecRequirementCopyString(requirement, [], &text) == errSecSuccess
        else { return nil }
        return text as String?
    }
}
#endif
