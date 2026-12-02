#if os(macOS)
import Foundation
import XCTest

@testable import SaverCore

/// The Mac session store never shows Keychain UI: an item that another code signature made (an
/// earlier ad hoc build, a reinstall with another signature, another app) reads as missing at once,
/// so the app shows sign-in instead of waiting on a password dialog; signing in again stores a
/// session this build can read.
final class KeychainSessionStorageTests: XCTestCase {
    private let service = "com.saver.test.\(UUID().uuidString)"
    private var storage: KeychainSessionStorage { KeychainSessionStorage(service: service) }

    override func tearDown() {
        for key in ["session.a", "session.b"] {
            try? storage.remove(key: key)
            security(["delete-generic-password", "-s", service, "-a", storage.itemAccount(key)])
        }
    }

    func testRoundTrip() throws {
        XCTAssertNil(try storage.retrieve(key: "session.a"))
        try storage.store(key: "session.a", value: Data("one".utf8))
        try storage.store(key: "session.a", value: Data("two".utf8))
        XCTAssertEqual(try storage.retrieve(key: "session.a"), Data("two".utf8))
        try storage.remove(key: "session.a")
        XCTAssertNil(try storage.retrieve(key: "session.a"))
        XCTAssertTrue(storage.itemAccount("session.a").hasPrefix("session.a@"), "tagged with this build's signature")
    }

    func testAnItemOfAnotherSignatureReadsAsMissingWithoutADialog() throws {
        // `security` owns this item, so its access list does not name the test runner: an
        // interactive read would ask for the login password.
        security(["add-generic-password", "-s", service, "-a", storage.itemAccount("session.b"), "-w", "foreign"])
        let storage = storage
        let read = expectation(description: "the read returns")
        let result = ReadResult()
        // On its own thread: a read that waits on a dialog fails the test instead of hanging it.
        Thread.detachNewThread {
            result.set(Result { try storage.retrieve(key: "session.b") })
            read.fulfill()
        }
        wait(for: [read], timeout: 5)
        let value = try XCTUnwrap(result.value).get()
        XCTAssertNil(value, "missing, not an error and not a dialog")
    }

    func testAnotherSignaturesItemIsNotOurs() throws {
        // An item from before the tag (or from another build) sits under the plain key.
        security(["add-generic-password", "-s", service, "-a", "session.a", "-w", "old"])
        defer { security(["delete-generic-password", "-s", service, "-a", "session.a"]) }
        XCTAssertNil(try storage.retrieve(key: "session.a"))
        try storage.store(key: "session.a", value: Data("new".utf8))
        XCTAssertEqual(try storage.retrieve(key: "session.a"), Data("new".utf8))
    }

    private final class ReadResult: @unchecked Sendable {
        private let lock = NSLock()
        private var stored: Result<Data?, any Error>?
        var value: Result<Data?, any Error>? { lock.withLock { stored } }
        func set(_ value: Result<Data?, any Error>) { lock.withLock { stored = value } }
    }

    @discardableResult
    private func security(_ arguments: [String]) -> Int32 {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/security")
        process.arguments = arguments
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try? process.run()
        process.waitUntilExit()
        return process.terminationStatus
    }
}
#endif
