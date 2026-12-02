import Foundation
import SaverCore
import XCTest

@testable import SaverMac

/// An app model on its own store root, against the local stack.
@MainActor
struct MacHarness {
    let stack: TestStack
    let root: URL

    init() throws {
        stack = try TestStack.load()
        root = FileManager.default.temporaryDirectory.appendingPathComponent("MacHarness-\(UUID().uuidString)")
    }

    var container: StoreContainer { StoreContainer(rootURL: root) }

    func makeApp(skipOnboarding: Bool = false) -> AppModel {
        AppModel(
            environment: AppEnvironment(
                remote: stack.configuration, container: container, inMemorySessions: true, deviceName: "Test Mac",
                sessionCheckInterval: 0, skipOnboarding: skipOnboarding))
    }

    /// A started app with `user` signed in.
    func signedInApp(_ user: TestStack.User) async -> AppModel {
        let app = makeApp()
        await app.start()
        await app.signIn(email: user.email, password: user.password)
        return app
    }

    func cleanUp() {
        try? FileManager.default.removeItem(at: root)
    }
}

/// Polls `condition` on the main actor until it holds.
@MainActor
func waitUntil(_ what: String, timeout: TimeInterval = 45, _ condition: () async -> Bool) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if await condition() { return }
        try await Task.sleep(for: .milliseconds(200))
    }
    throw TestStackError("timed out waiting for \(what)")
}
