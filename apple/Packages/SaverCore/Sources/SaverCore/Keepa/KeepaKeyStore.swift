import Foundation
import Security

/// The user's Keepa API key (`05` "Amazon and Keepa", DEC-08). It stays on this device: in the
/// Keychain, never in a synced row and never on the server.
public protocol KeepaKeyStore: Sendable {
    func key() throws -> String?
    /// Nil or blank removes the key.
    func setKey(_ key: String?) throws
}

extension KeepaKeyStore {
    public var hasKey: Bool { ((try? key()) ?? nil) != nil }
}

/// One generic-password item, this device only. On the Mac it is in the login keychain under
/// `LoginKeychain`'s rules (no Keychain UI; another signature's item reads as no key).
public struct KeychainKeepaKeyStore: KeepaKeyStore {
    public static let defaultService = "com.saver.keepa"
    public let service: String
    public let account: String

    public init(service: String = Self.defaultService, account: String = "api-key") {
        self.service = service
        self.account = account
    }

    public func key() throws -> String? {
        try withoutUI {
            var search = query
            search[kSecReturnData as String] = true
            search[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: CFTypeRef?
            let status = SecItemCopyMatching(search as CFDictionary, &result)
            if status == errSecItemNotFound || unavailable(status) { return nil }
            guard status == errSecSuccess else { throw KeychainError(status: status) }
            return (result as? Data).flatMap { String(data: $0, encoding: .utf8) }.flatMap(KeepaKey.normalized)
        }
    }

    public func setKey(_ key: String?) throws {
        try withoutUI {
            guard let key = key.flatMap(KeepaKey.normalized) else {
                let status = SecItemDelete(query as CFDictionary)
                guard status == errSecSuccess || status == errSecItemNotFound || unavailable(status) else {
                    throw KeychainError(status: status)
                }
                return
            }
            let update: [String: Any] = [
                kSecValueData as String: Data(key.utf8),
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ]
            var status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
            if status == errSecItemNotFound {
                status = SecItemAdd(query.merging(update) { $1 } as CFDictionary, nil)
            }
            guard status == errSecSuccess else { throw KeychainError(status: status) }
        }
    }

    private var query: [String: Any] {
        #if os(macOS)
        let account = LoginKeychain.account(account)
        #endif
        return [
            kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
            kSecAttrAccount as String: account,
        ]
    }

    private func withoutUI<T>(_ body: () throws -> T) rethrows -> T {
        #if os(macOS)
        return try LoginKeychain.withoutUI(body)
        #else
        return try body()
        #endif
    }

    private func unavailable(_ status: OSStatus) -> Bool {
        #if os(macOS)
        return LoginKeychain.isUnavailable(status)
        #else
        return false
        #endif
    }
}

/// Tests and previews.
public final class InMemoryKeepaKeyStore: KeepaKeyStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: String?

    public init(key: String? = nil) { value = key.flatMap(KeepaKey.normalized) }

    public func key() throws -> String? { lock.withLock { value } }

    public func setKey(_ key: String?) throws { lock.withLock { value = key.flatMap(KeepaKey.normalized) } }
}

enum KeepaKey {
    /// Keepa keys are 64 letters and digits; a pasted key can carry spaces or a line break.
    static func normalized(_ raw: String) -> String? {
        let key = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        return key.isEmpty ? nil : key
    }
}
