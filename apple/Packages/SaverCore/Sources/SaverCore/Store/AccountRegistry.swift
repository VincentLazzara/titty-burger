import Foundation

/// A Google account that has signed in on this device. Its files stay until it is removed.
public struct LocalAccount: Codable, Hashable, Sendable {
    public var userID: EntityID
    public var email: String?
    public var displayName: String?
    public var addedAt: Date
    public var lastActiveAt: Date

    public init(userID: EntityID, email: String? = nil, displayName: String? = nil, addedAt: Date, lastActiveAt: Date) {
        self.userID = userID
        self.email = email
        self.displayName = displayName
        self.addedAt = addedAt
        self.lastActiveAt = lastActiveAt
    }
}

/// The local accounts and the current one, in `<container>/accounts.json`. The app and the
/// share extension read and write it under `NSFileCoordinator`. It holds no tokens: sessions
/// live in the Keychain (WP-0.8b).
///
/// Signing out clears the current account and keeps its files, so pending work resumes when
/// that account signs in again. Only `remove` deletes an account's files.
public struct AccountRegistry: Sendable {
    public let container: StoreContainer

    public init(container: StoreContainer) {
        self.container = container
    }

    /// Most recently active first.
    public func accounts() throws -> [LocalAccount] {
        try read().accounts.sorted { $0.lastActiveAt > $1.lastActiveAt }
    }

    public func currentAccount() throws -> LocalAccount? {
        let file = try read()
        return file.accounts.first { $0.userID == file.currentUserID }
    }

    /// Adds the account if it is new, updates its details, and makes it current.
    @discardableResult
    public func activate(
        userID: EntityID, email: String? = nil, displayName: String? = nil, now: Date = Date()
    ) throws -> LocalAccount {
        try update { file in
            var account: LocalAccount
            if let index = file.accounts.firstIndex(where: { $0.userID == userID }) {
                account = file.accounts[index]
                account.email = email ?? account.email
                account.displayName = displayName ?? account.displayName
                account.lastActiveAt = now
                file.accounts[index] = account
            } else {
                account = LocalAccount(
                    userID: userID, email: email, displayName: displayName, addedAt: now, lastActiveAt: now)
                file.accounts.append(account)
            }
            file.currentUserID = userID
            return account
        }
    }

    /// Clears the current account. Its database, blobs and pending work stay on disk.
    public func signOut() throws {
        try update { $0.currentUserID = nil }
    }

    /// Deletes the account's directory and forgets it. Close its `LocalStore` first.
    public func remove(userID: EntityID) throws {
        let known = try read().accounts.contains { $0.userID == userID }
        guard known else { throw LocalStoreError.unknownAccount(userID) }
        let directory = container.accountDirectory(for: userID)
        var coordinatorError: NSError?
        var removeError: (any Error)?
        NSFileCoordinator(filePresenter: nil).coordinate(
            writingItemAt: directory, options: .forDeleting, error: &coordinatorError
        ) { url in
            do {
                if FileManager.default.fileExists(atPath: url.path) {
                    try FileManager.default.removeItem(at: url)
                }
            } catch {
                removeError = error
            }
        }
        if let error = coordinatorError ?? removeError { throw error }
        try update { file in
            file.accounts.removeAll { $0.userID == userID }
            if file.currentUserID == userID { file.currentUserID = nil }
        }
    }

    // MARK: - File

    private struct RegistryFile: Codable {
        var version = 1
        var currentUserID: EntityID?
        var accounts: [LocalAccount] = []
    }

    private static func decode(_ url: URL) throws -> RegistryFile {
        guard FileManager.default.fileExists(atPath: url.path) else { return RegistryFile() }
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try decoder.decode(RegistryFile.self, from: Data(contentsOf: url))
    }

    private func read() throws -> RegistryFile {
        var coordinatorError: NSError?
        var result: Result<RegistryFile, any Error>?
        NSFileCoordinator(filePresenter: nil).coordinate(
            readingItemAt: container.registryURL, options: [], error: &coordinatorError
        ) { url in
            result = Result { try Self.decode(url) }
        }
        if let coordinatorError { throw coordinatorError }
        return try result?.get() ?? RegistryFile()
    }

    /// Read-modify-write under one coordinated write, so concurrent processes do not lose updates.
    @discardableResult
    private func update<T>(_ change: (inout RegistryFile) throws -> T) throws -> T {
        try FileManager.default.createDirectory(at: container.rootURL, withIntermediateDirectories: true)
        var coordinatorError: NSError?
        var result: Result<T, any Error>?
        NSFileCoordinator(filePresenter: nil).coordinate(
            writingItemAt: container.registryURL, options: .forMerging, error: &coordinatorError
        ) { url in
            result = Result {
                var file = try Self.decode(url)
                let value = try change(&file)
                let encoder = JSONEncoder()
                encoder.dateEncodingStrategy = .iso8601
                encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
                try encoder.encode(file).write(to: url, options: .atomic)
                return value
            }
        }
        if let coordinatorError { throw coordinatorError }
        guard let result else { throw CocoaError(.fileWriteUnknown) }
        return try result.get()
    }
}
