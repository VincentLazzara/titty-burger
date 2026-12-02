import Foundation
import XCTest

@testable import SaverMac

/// WP-2.11: first-run onboarding shows once, and every permission explains itself.
@MainActor
final class OnboardingTests: XCTestCase {
    func testEveryPermissionSaysWhyWhatDidNotHappenAndHowToRetry() {
        XCTAssertFalse(MacPermission.allCases.isEmpty)
        for permission in MacPermission.allCases {
            XCTAssertFalse(permission.reason.isEmpty)
            XCTAssertFalse(permission.ifDenied.isEmpty)
            XCTAssertTrue(permission.howToRetry.contains("System Settings"), permission.title)
            XCTAssertTrue(permission.deniedMessage.contains(permission.ifDenied))
            XCTAssertTrue(permission.deniedMessage.contains(permission.howToRetry))
            XCTAssertTrue(permission.settingsURL.absoluteString.hasPrefix("x-apple.systempreferences:"))
        }
    }

    func testOnboardingShowsOnFirstRunAndNeverAgainOnceAnAccountSignedIn() async throws {
        let harness = try MacHarness()
        defer { harness.cleanUp() }
        let user = try await harness.stack.createUser()

        let skipped = harness.makeApp(skipOnboarding: true)
        await skipped.start()
        XCTAssertEqual(skipped.phase, .signedOut)
        XCTAssertFalse(skipped.onboardingPending, "UI tests skip it")
        await skipped.shutDown()

        let first = harness.makeApp()
        await first.start()
        XCTAssertEqual(first.phase, .signedOut)
        XCTAssertTrue(first.onboardingPending)
        await first.signIn(email: user.email, password: user.password)
        XCTAssertEqual(first.phase, .signedIn)
        XCTAssertFalse(first.onboardingPending)
        XCTAssertEqual(first.localSettings?.load().onboardingCompleted, true)
        await first.signOut()
        XCTAssertEqual(first.phase, .signedOut)
        XCTAssertFalse(first.onboardingPending, "sign-out shows the sign-in screen, not onboarding")
        await first.shutDown()

        let relaunched = harness.makeApp()
        await relaunched.start()
        XCTAssertFalse(relaunched.onboardingPending)
        await relaunched.shutDown()
    }
}
