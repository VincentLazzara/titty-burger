import Foundation
import GRDB
import Supabase
import XCTest

@testable import SaverCore

/// WP-0.8b, TEST-24: an expired session keeps local data and pending work; signing in to the same
/// account resumes; another account never receives that work. The share extension never refreshes.
final class SessionExpiryTests: XCTestCase {
    private var fixture: StackFixture!

    override func setUpWithError() throws {
        fixture = try StackFixture()
    }

    override func tearDown() {
        fixture?.tearDown()
    }

    func testRevokedRefreshTokenMovesToExpiredAndSignInResumes() async throws {
        let user = try await fixture.createUser()
        let auth = fixture.auth()
        let account = try await auth.signIn(email: user.email, password: user.password)
        let states = account.stateUpdates()
        let initialState = await first(of: states, within: 5)
        XCTAssertEqual(initialState, .valid)

        let device = EntityID()
        _ = try await account.rpc.registerDevice(RegisterDeviceRequest(deviceID: device, platform: .mac))
        let store = try LocalStore.open(container: fixture.container, userID: user.id)
        let entry = try savePendingNote(in: store, device: device)

        try await fixture.stack.revokeAllSessions(email: user.email, password: user.password)
        do {
            try await account.refreshSession()
            XCTFail("a revoked refresh token must not refresh")
        } catch RemoteError.sessionExpired {}

        XCTAssertEqual(account.sessionState(), .expired)
        XCTAssertEqual(auth.state(of: user.id), .expired)
        let expiredState = await first(of: states, within: 5)
        XCTAssertEqual(expiredState, .expired)
        XCTAssertNil(try fixture.keychain.retrieve(key: AccountAuth.sessionKey(for: user.id)))
        XCTAssertEqual(try fixture.registry.currentAccount()?.userID, user.id)
        do {
            _ = try await account.rpc.pull(PullRequest(since: 0))
            XCTFail("an expired account must not call the server")
        } catch RemoteError.sessionExpired {}

        // Local data and pending work are untouched.
        try assertPending([entry], in: store)
        try store.close()

        // Signing in again revives the same account, and the pending change syncs.
        let again = try await auth.signIn(email: user.email, password: user.password)
        XCTAssertTrue(again === account)
        XCTAssertEqual(account.sessionState(), .valid)
        let resumedState = await first(of: states, within: 5)
        XCTAssertEqual(resumedState, .valid)
        let reopened = try LocalStore.open(container: fixture.container, userID: user.id)
        try assertPending([entry], in: reopened)
        let push = try await account.rpc.push(
            PushRequest(deviceID: device, cursor: 0, changes: [PushChange(entry)]))
        XCTAssertEqual(push.acks.map(\.status), [.applied])
        let pull = try await account.rpc.pull(PullRequest(since: 0))
        XCTAssertTrue(pull.changes.contains { $0.id == entry.entityId })
        try reopened.close()
    }

    func testAnotherAccountNeverReceivesThePendingWork() async throws {
        let userA = try await fixture.createUser()
        let userB = try await fixture.createUser()
        let auth = fixture.auth()
        let accountA = try await auth.signIn(email: userA.email, password: userA.password)
        let deviceA = EntityID()
        _ = try await accountA.rpc.registerDevice(RegisterDeviceRequest(deviceID: deviceA, platform: .mac))
        let storeA = try LocalStore.open(container: fixture.container, userID: userA.id)
        let entry = try savePendingNote(in: storeA, device: deviceA)
        try await fixture.stack.revokeAllSessions(email: userA.email, password: userA.password)
        do {
            try await accountA.refreshSession()
            XCTFail("a revoked refresh token must not refresh")
        } catch RemoteError.sessionExpired {}

        // The user picks a different account instead of signing in to A again.
        let accountB = try await auth.signIn(email: userB.email, password: userB.password)
        XCTAssertEqual(accountB.sessionState(), .valid)
        XCTAssertEqual(accountA.sessionState(), .none)
        let storeB = try LocalStore.open(container: fixture.container, userID: userB.id)
        try assertPending([], in: storeB)
        try assertPending([entry], in: storeA)
        let pullB = try await accountB.rpc.pull(PullRequest(since: 0))
        XCTAssertFalse(pullB.changes.contains { $0.id == entry.entityId })
        do {
            _ = try await accountA.rpc.pull(PullRequest(since: 0))
            XCTFail("a signed-out account must not call the server")
        } catch RemoteError.signedOut {}

        // A's work syncs into A when A signs in again.
        _ = try await auth.signIn(email: userA.email, password: userA.password)
        let push = try await accountA.rpc.push(
            PushRequest(deviceID: deviceA, cursor: 0, changes: [PushChange(entry)]))
        XCTAssertEqual(push.acks.map(\.status), [.applied])
        try storeA.close()
        try storeB.close()
    }

    func testShareExtensionUsesTheStoredTokenAndNeverRefreshes() async throws {
        let user = try await fixture.createUser()
        _ = try await fixture.auth(role: .app).signIn(email: user.email, password: user.password)
        let extensionAuth = fixture.auth(role: .shareExtension)
        let shared = extensionAuth.account(for: user.id)
        XCTAssertEqual(shared.sessionState(), .valid)
        _ = try await shared.rpc.pull(PullRequest(since: 0))

        // The stored access token expires: the extension waits for the app instead of refreshing.
        let key = AccountAuth.sessionKey(for: user.id)
        var session = try JSONDecoder().decode(Session.self, from: XCTUnwrap(fixture.keychain.retrieve(key: key)))
        session.expiresAt = Date().timeIntervalSince1970 - 60
        let expired = try JSONEncoder().encode(session)
        try fixture.keychain.store(key: key, value: expired)
        do {
            _ = try await shared.rpc.pull(PullRequest(since: 0))
            XCTFail("the share extension must not use an expired token")
        } catch RemoteError.accessTokenUnavailable {}
        do {
            _ = try await shared.blobs.uploadTarget(bucket: .originals, sha256: String(repeating: "a", count: 64))
            XCTFail("the share extension must not use an expired token")
        } catch RemoteError.accessTokenUnavailable {}
        XCTAssertEqual(try fixture.keychain.retrieve(key: key), expired, "the refresh token was used")
        XCTAssertEqual(shared.sessionState(), .valid)

        do {
            _ = try await extensionAuth.signIn(email: user.email, password: user.password)
            XCTFail("the share extension must not sign in")
        } catch RemoteError.unsupportedInShareExtension {}
        do {
            try await shared.refreshSession()
            XCTFail("the share extension must not refresh")
        } catch RemoteError.unsupportedInShareExtension {}
    }

    // MARK: - Helpers

    /// A note saved on this device: the item row and its outbox entry in one transaction.
    private func savePendingNote(in store: LocalStore, device: EntityID) throws -> OutboxEntry {
        let id = EntityID()
        let version = hlc(device: device)
        var entry = OutboxEntry(
            entity: .items, entityId: id, op: .upsert,
            fields: ["type": .string("note"), "captured_by": .string("mac"), "title": .string("Pending note")],
            versions: ["type": version, "captured_by": version, "title": version])
        let item = Item(id: id, fieldVersions: entry.versions, type: .note, title: "Pending note", capturedBy: .mac)
        try store.pool.write { db in
            try item.insert(db)
            try entry.insert(db)
        }
        entry = try store.pool.read { db in try XCTUnwrap(OutboxEntry.fetchOne(db)) }
        return entry
    }

    private func assertPending(
        _ expected: [OutboxEntry], in store: LocalStore, file: StaticString = #filePath, line: UInt = #line
    ) throws {
        try store.pool.read { db in
            let entries = try OutboxEntry.order(Column("position")).fetchAll(db)
            XCTAssertEqual(entries.map(\.clientChangeId), expected.map(\.clientChangeId), file: file, line: line)
            for entry in expected {
                let title = try String.fetchOne(db, sql: "SELECT title FROM items WHERE id = ?", arguments: [entry.entityId])
                XCTAssertEqual(title, "Pending note", file: file, line: line)
            }
        }
    }
}
