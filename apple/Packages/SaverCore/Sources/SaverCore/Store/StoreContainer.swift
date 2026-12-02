import Foundation

/// Holds `accounts.json` (registry), `accounts/<uid>/library.sqlite` and `accounts/<uid>/blobs/<sha256>`.
/// On iOS the root is the App Group container, shared by the app and the share extension.
public struct StoreContainer: Hashable, Sendable {
    public let rootURL: URL

    public init(rootURL: URL) {
        self.rootURL = rootURL
    }

    /// The App Group container. Throws when the process has no entitlement for `identifier`.
    public static func appGroup(_ identifier: String) throws -> StoreContainer {
        guard let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: identifier) else {
            throw LocalStoreError.containerUnavailable(identifier)
        }
        return StoreContainer(rootURL: url)
    }

    /// `~/Library/Application Support/<folder>`, for a Mac app with no App Group.
    public static func applicationSupport(folder: String = "Saver") throws -> StoreContainer {
        let base = try FileManager.default.url(
            for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
        return StoreContainer(rootURL: base.appendingPathComponent(folder, isDirectory: true))
    }

    public var registryURL: URL { rootURL.appendingPathComponent("accounts.json", isDirectory: false) }

    public var accountsDirectory: URL { rootURL.appendingPathComponent("accounts", isDirectory: true) }

    public func accountDirectory(for userID: EntityID) -> URL {
        accountsDirectory.appendingPathComponent(userID.string, isDirectory: true)
    }

    public func databaseURL(for userID: EntityID) -> URL {
        accountDirectory(for: userID).appendingPathComponent("library.sqlite", isDirectory: false)
    }

    public func blobsDirectory(for userID: EntityID) -> URL {
        accountDirectory(for: userID).appendingPathComponent("blobs", isDirectory: true)
    }
}
