import Foundation

public struct RemoteConfiguration: Sendable {
    /// On the redirect allow-list in `supabase/config.toml`.
    public static let defaultRedirectURL = URL(string: "saver://auth-callback")!
    public static let defaultKeychainService = "com.saver.session"

    public var url: URL
    /// The publishable (or anon) key. Not a secret.
    public var apiKey: String
    public var redirectURL: URL
    public var keychainService: String
    /// iOS: `<TeamID>.<prefix>.shared`. Nil on the Mac, which uses the login keychain.
    public var keychainAccessGroup: String?

    public init(
        url: URL, apiKey: String, redirectURL: URL = Self.defaultRedirectURL,
        keychainService: String = Self.defaultKeychainService, keychainAccessGroup: String? = nil
    ) {
        self.url = url
        self.apiKey = apiKey
        self.redirectURL = redirectURL
        self.keychainService = keychainService
        self.keychainAccessGroup = keychainAccessGroup
    }

    var authURL: URL { url.appendingPathComponent("auth/v1") }
}

public enum SyncProtocol {
    /// 2 adds the auction tracker entities (WP-6.1); the server accepts 1 and 2.
    public static let version = 2
}

/// The `session` input of status derivation (`02` §12). `expired`: the account is current but
/// the server rejected its refresh token; local data and pending work stay.
public enum SessionState: String, Sendable, Codable {
    case valid, expired, none
}

extension StoreRole {
    /// With refresh-token rotation, two processes that refresh at once can invalidate each other.
    var refreshesSessions: Bool { self != .shareExtension }
}
