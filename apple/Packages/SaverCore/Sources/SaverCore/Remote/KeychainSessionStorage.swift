import Supabase
import Foundation
import Security

public struct KeychainError: Error, Equatable, Sendable {
    public let status: OSStatus
}

/// Session storage in the Keychain: one generic-password item per key, so each account has its
/// own item (`AccountAuth.sessionKey(for:)`). Items are readable after first unlock, so the share
/// extension and background sessions can read them, and never leave this device.
///
/// With an access group the item is in the data-protection keychain and shared by every target
/// that has the group in `keychain-access-groups`. Without one (the Mac app) it is in the login
/// keychain, under `LoginKeychain`'s rules: no Keychain UI, and an item of another code signature
/// reads as missing (the user signs in again) instead of stopping the app on a password dialog.
public struct KeychainSessionStorage: AuthLocalStorage {
    public let service: String
    public let accessGroup: String?

    public init(service: String = RemoteConfiguration.defaultKeychainService, accessGroup: String? = nil) {
        self.service = service
        self.accessGroup = accessGroup
    }

    public func store(key: String, value: Data) throws {
        try withoutUI {
            let update: [String: Any] = [
                kSecValueData as String: value,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            ]
            var status = SecItemUpdate(query(key) as CFDictionary, update as CFDictionary)
            if status == errSecItemNotFound {
                status = SecItemAdd(query(key).merging(update) { $1 } as CFDictionary, nil)
            }
            guard status == errSecSuccess else { throw KeychainError(status: status) }
        }
    }

    public func retrieve(key: String) throws -> Data? {
        try withoutUI {
            var search = query(key)
            search[kSecReturnData as String] = true
            search[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: CFTypeRef?
            let status = SecItemCopyMatching(search as CFDictionary, &result)
            if status == errSecItemNotFound || unavailable(status) { return nil }
            guard status == errSecSuccess else { throw KeychainError(status: status) }
            return result as? Data
        }
    }

    public func remove(key: String) throws {
        try withoutUI {
            let status = SecItemDelete(query(key) as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound || unavailable(status) else {
                throw KeychainError(status: status)
            }
        }
    }

    /// The item's account: the key, tagged with this build's signature in the login keychain.
    func itemAccount(_ key: String) -> String {
        #if os(macOS)
        if accessGroup == nil { return LoginKeychain.account(key) }
        #endif
        return key
    }

    private func withoutUI<T>(_ body: () throws -> T) rethrows -> T {
        #if os(macOS)
        if accessGroup == nil { return try LoginKeychain.withoutUI(body) }
        #endif
        return try body()
    }

    private func unavailable(_ status: OSStatus) -> Bool {
        #if os(macOS)
        if accessGroup == nil { return LoginKeychain.isUnavailable(status) }
        #endif
        return false
    }

    private func query(_ key: String) -> [String: Any] {
        var query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: itemAccount(key),
        ]
        if let accessGroup {
            query[kSecAttrAccessGroup as String] = accessGroup
            query[kSecUseDataProtectionKeychain as String] = true
        }
        return query
    }
}

/// Session storage in memory: the sign-in flow before the user id is known, and tests.
public final class InMemorySessionStorage: AuthLocalStorage, @unchecked Sendable {
    private let lock = NSLock()
    private var items: [String: Data] = [:]

    public init() {}

    public func store(key: String, value: Data) throws { lock.withLock { items[key] = value } }

    public func retrieve(key: String) throws -> Data? { lock.withLock { items[key] } }

    public func remove(key: String) throws { _ = lock.withLock { items.removeValue(forKey: key) } }
}
