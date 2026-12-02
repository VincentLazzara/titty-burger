import Foundation
import SaverCore
import XCTest

@testable import SaverMac

/// WP-2.11 (SYS-05, `03` Account deletion): the flow behind `AccountDeletionUITests`, through the
/// app model where XCUITest cannot run (no Automation Mode). A wrong email changes nothing; the
/// right email asks the server, signs out and removes this account's data from this Mac only.
@MainActor
final class AccountDeletionFlowTests: XCTestCase {
    private var harness: MacHarness!

    override func setUp() async throws {
        harness = try MacHarness()
    }

    override func tearDown() async throws {
        harness?.cleanUp()
    }

    func testWrongEmailChangesNothingAndTheRightEmailRemovesOnlyThisAccount() async throws {
        let keep = try await harness.stack.createUser()
        let doomed = try await harness.stack.createUser()
        let app = await harness.signedInApp(keep)
        let keptEngine = try XCTUnwrap(app.library).engine
        let keptItem = EntityID()
        try await keptEngine.write(.items, id: keptItem, fields: ["type": .string("note"), "title": .string("Keep me")])
        let keptSync = try await keptEngine.sync()
        XCTAssertEqual(keptSync, .completed)

        await app.signIn(email: doomed.email, password: doomed.password)
        let engine = try XCTUnwrap(app.library).engine
        let directory = harness.container.accountDirectory(for: doomed.id)
        let keptDirectory = harness.container.accountDirectory(for: keep.id)
        XCTAssertEqual(app.accounts.count, 2)
        XCTAssertFalse(AccountDeletionConfirmation.matches("someone.else@test.local", email: doomed.email))
        XCTAssertTrue(AccountDeletionConfirmation.matches("  \(doomed.email.uppercased()) ", email: doomed.email))
        XCTAssertFalse(AccountDeletionConfirmation.matches("", email: ""), "no email on file: the form stays blocked")

        // A wrong email: the server says so and nothing changes.
        let wrong = await app.deleteAccount(confirmEmail: "someone.else@test.local")
        XCTAssertEqual(wrong, .emailMismatch)
        XCTAssertEqual(app.phase, .signedIn)
        XCTAssertTrue(app.library?.engine === engine)
        XCTAssertTrue(FileManager.default.fileExists(atPath: directory.path))
        XCTAssertEqual(app.currentAccount?.userID, doomed.id)

        // The right email, typed with other case and outer spaces.
        let deleted = await app.deleteAccount(confirmEmail: "  \(doomed.email.uppercased()) ")
        XCTAssertEqual(deleted, .deleted)
        XCTAssertEqual(app.phase, .signedOut)
        XCTAssertNil(app.library)
        XCTAssertNil(app.settings)
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
        XCTAssertEqual(app.accounts.map(\.userID), [keep.id])
        XCTAssertNil(app.currentAccount)
        XCTAssertFalse(app.onboardingPending, "the sign-in screen shows, not onboarding")

        // The other account is untouched: its files, its registry entry and its rows.
        XCTAssertTrue(FileManager.default.fileExists(atPath: keptDirectory.path))
        let keptAccount = try XCTUnwrap(app.accounts.first)
        await app.switchTo(keptAccount)
        XCTAssertEqual(app.phase, .signedIn)
        let titles = try await XCTUnwrap(app.library).engine.rows(.items).compactMap { $0["title"]?.stringValue }
        XCTAssertEqual(titles, ["Keep me"])
        await app.shutDown()
    }

    func testARequestMadeOnAnotherDeviceStillRemovesThisMacsData() async throws {
        let user = try await harness.stack.createUser()
        let app = await harness.signedInApp(user)
        let library = try XCTUnwrap(app.library)
        let directory = library.engine.store.directoryURL

        // Another device already asked: the server answers `account_deleted` to the next request.
        let first = try await AccountDeparture.requestDeletion(remote: library.remote, confirmEmail: user.email)
        XCTAssertEqual(first, .requested)
        let again = try await AccountDeparture.requestDeletion(remote: library.remote, confirmEmail: user.email)
        XCTAssertEqual(again, .requested, "a repeated request counts as requested")

        let result = await app.deleteAccount(confirmEmail: user.email)
        XCTAssertEqual(result, .deleted)
        XCTAssertEqual(app.phase, .signedOut)
        XCTAssertFalse(FileManager.default.fileExists(atPath: directory.path))
        XCTAssertTrue(app.accounts.isEmpty)
        await app.shutDown()
    }

    func testAFailedRequestKeepsTheAccount() async throws {
        let user = try await harness.stack.createUser()
        let app = await harness.signedInApp(user)
        let directory = try XCTUnwrap(app.library).engine.store.directoryURL
        // The server does not know this session any more: the request fails and nothing is removed.
        try await harness.stack.revokeAllSessions(user)
        try? await app.library?.remote.refreshSession()
        let result = await app.deleteAccount(confirmEmail: user.email)
        XCTAssertEqual(result, .failed)
        XCTAssertTrue(FileManager.default.fileExists(atPath: directory.path))
        XCTAssertEqual(app.accounts.map(\.userID), [user.id])
        XCTAssertNotNil(app.library)
        await app.shutDown()
    }
}
