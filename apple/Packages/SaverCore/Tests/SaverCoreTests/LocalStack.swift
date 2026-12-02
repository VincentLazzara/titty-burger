import Foundation
import Supabase
import XCTest

@testable import SaverCore

/// The local Supabase stack (`supabase start`) for tests in `APPLE_STACK_TESTS`.
///
/// URL and keys come from `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`
/// (set them with the `TEST_RUNNER_` prefix for `xcodebuild`). On macOS, missing values are read
/// from `supabase status -o env` in the repository.
struct LocalStack: Sendable {
    let url: URL
    let anonKey: String
    let serviceRoleKey: String

    static func load() throws -> LocalStack {
        let environment = ProcessInfo.processInfo.environment
        let names = ["API_URL": "SUPABASE_URL", "ANON_KEY": "SUPABASE_ANON_KEY", "SERVICE_ROLE_KEY": "SUPABASE_SERVICE_ROLE_KEY"]
        var values = names.compactMapValues { environment[$0] }
        if values.count < names.count {
            values.merge(try statusEnv()) { current, _ in current }
        }
        guard let rawURL = values["API_URL"], let url = URL(string: rawURL), let anon = values["ANON_KEY"],
            let service = values["SERVICE_ROLE_KEY"]
        else { throw StackError("local stack not found: run `supabase start`") }
        return LocalStack(url: url, anonKey: anon, serviceRoleKey: service)
    }

    var configuration: RemoteConfiguration { RemoteConfiguration(url: url, apiKey: anonKey) }

    /// A new confirmed user (`enable_confirmations = false` on the local stack).
    func createUser() async throws -> (id: EntityID, email: String, password: String) {
        let email = "wp08b-\(UUID().uuidString.lowercased())@test.local"
        let password = "pw-\(UUID().uuidString)"
        let client = SupabaseClient(
            supabaseURL: url, supabaseKey: anonKey,
            options: SupabaseClientOptions(auth: .init(storage: InMemorySessionStorage(), autoRefreshToken: false)))
        let response = try await client.auth.signUp(email: email, password: password)
        return (EntityID(response.user.id), email, password)
    }

    /// Signs in on a second client and signs out every session of the user, which revokes the
    /// refresh tokens held by other clients.
    func revokeAllSessions(email: String, password: String) async throws {
        let client = SupabaseClient(
            supabaseURL: url, supabaseKey: anonKey,
            options: SupabaseClientOptions(auth: .init(storage: InMemorySessionStorage(), autoRefreshToken: false)))
        try await client.auth.signIn(email: email, password: password)
        try await client.auth.signOut(scope: .global)
    }

    /// Sends a broadcast as the service role, the way `app_private.broadcast` does after WP-0.5e.
    func broadcast(topic: String, event: String, payload: [String: Any]) async throws {
        var request = URLRequest(url: url.appendingPathComponent("realtime/v1/api/broadcast"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(serviceRoleKey, forHTTPHeaderField: "apikey")
        request.setValue("Bearer \(serviceRoleKey)", forHTTPHeaderField: "Authorization")
        let message: [String: Any] = ["topic": topic, "event": event, "payload": payload, "private": true]
        request.httpBody = try JSONSerialization.data(withJSONObject: ["messages": [message]])
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            throw StackError("broadcast failed with HTTP \(status): \(String(decoding: data, as: UTF8.self))")
        }
    }

    private static func statusEnv() throws -> [String: String] {
        #if os(macOS)
            let repository = URL(fileURLWithPath: #filePath)
                .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
                .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            let home = FileManager.default.homeDirectoryForCurrentUser.path
            let path = (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":").map(String.init)
            let candidates = path + ["\(home)/.local/bin", "/opt/homebrew/bin", "/usr/local/bin"]
            guard let binary = candidates.map({ "\($0)/supabase" }).first(where: FileManager.default.isExecutableFile)
            else { throw StackError("supabase CLI not found") }
            let process = Process()
            process.executableURL = URL(fileURLWithPath: binary)
            process.arguments = ["status", "-o", "env"]
            process.currentDirectoryURL = repository
            let output = Pipe()
            let errors = Pipe()
            process.standardOutput = output
            process.standardError = errors
            try process.run()
            let data = output.fileHandleForReading.readDataToEndOfFile()
            let messages = errors.fileHandleForReading.readDataToEndOfFile()
            process.waitUntilExit()
            guard process.terminationStatus == 0 else {
                throw StackError("`supabase status` failed: \(String(decoding: messages, as: UTF8.self))")
            }
            var values: [String: String] = [:]
            for line in String(decoding: data, as: UTF8.self).split(separator: "\n") {
                guard let equals = line.firstIndex(of: "=") else { continue }
                let value = line[line.index(after: equals)...].trimmingCharacters(in: CharacterSet(charactersIn: "\""))
                values[String(line[..<equals])] = value
            }
            return values
        #else
            throw StackError("set SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY")
        #endif
    }
}

struct StackError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

/// A per-test registry, container and Keychain service, removed in `tearDown`.
final class StackFixture {
    let stack: LocalStack
    let root: URL
    let container: StoreContainer
    let registry: AccountRegistry
    let keychain: KeychainSessionStorage
    private var userIDs: [EntityID] = []

    init() throws {
        stack = try LocalStack.load()
        root = FileManager.default.temporaryDirectory.appendingPathComponent("Remote-\(UUID().uuidString)")
        container = StoreContainer(rootURL: root)
        registry = AccountRegistry(container: container)
        keychain = KeychainSessionStorage(service: "com.saver.tests.\(UUID().uuidString)")
    }

    func auth(role: StoreRole = .app) -> AccountAuth {
        AccountAuth(configuration: stack.configuration, registry: registry, role: role, sessionStorage: keychain)
    }

    func createUser() async throws -> (id: EntityID, email: String, password: String) {
        let user = try await stack.createUser()
        userIDs.append(user.id)
        return user
    }

    func tearDown() {
        for id in userIDs { try? keychain.remove(key: AccountAuth.sessionKey(for: id)) }
        try? FileManager.default.removeItem(at: root)
    }
}

/// HLC version strings (`02` §6) for test pushes.
func hlc(_ date: Date = Date(), counter: Int = 0, device: EntityID) -> String {
    let ms = Int64(date.timeIntervalSince1970 * 1000)
    return String(format: "%015lld:%05d:%@", ms, counter, device.string)
}

/// The first value of `stream`, or nil after `seconds`.
func first<T: Sendable>(of stream: AsyncStream<T>, within seconds: Double) async -> T? {
    await withTaskGroup(of: T?.self) { group in
        group.addTask {
            var iterator = stream.makeAsyncIterator()
            return await iterator.next()
        }
        group.addTask {
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            return nil
        }
        let value = await group.next() ?? nil
        group.cancelAll()
        return value
    }
}
