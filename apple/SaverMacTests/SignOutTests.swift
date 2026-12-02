import CryptoKit
import Foundation
import SaverCore
import XCTest

@testable import SaverMac

/// WP-2.11 (SYS-05, TEST-24): sign-out counts what has not synced, keeps it on disk with its
/// account, and "remove downloaded content" deletes only files that the server holds.
@MainActor
final class SignOutTests: XCTestCase {
    private var harness: MacHarness!

    override func setUp() async throws {
        harness = try MacHarness()
    }

    override func tearDown() async throws {
        harness?.cleanUp()
    }

    func testSignOutKeepsUnsyncedWorkAndRemovesOnlyUploadedFiles() async throws {
        let user = try await harness.stack.createUser()
        let app = await harness.signedInApp(user)
        let library = try XCTUnwrap(app.library)
        let engine = library.engine

        // Another device saves an image and uploads it; this Mac downloads the thumbnail and the original.
        let peer = try await PeerDevice.signIn(harness.stack, user: user, name: "Studio Firefox")
        let saved = try await peer.saveImage(title: "Lamp", source: "https://example.com/lamp", note: "For the hall")
        try await peer.pushRows()
        try await peer.uploadBlobs()
        try await waitUntil("the thumbnail") {
            library.items.contains { $0.id == saved.itemID && $0.thumbnailFile != nil }
        }
        let detail = ItemDetailModel(itemID: saved.itemID, engine: engine)
        await detail.start()
        try await waitUntil("the original") { detail.snapshot?.primaryFile != nil }
        let downloaded = try XCTUnwrap(library.items.first { $0.id == saved.itemID }?.thumbnailFile)
        let original = try XCTUnwrap(detail.snapshot?.primaryFile)
        detail.stop()
        let none = await app.currentUnsyncedWork()
        XCTAssertTrue(none.isEmpty, "everything synced: \(none)")

        // This Mac saves an image while offline: it exists only here.
        await engine.setOnline(false)
        let mine = EntityID()
        let mineAsset = EntityID()
        let bytes = try TestImage.png(width: 320, height: 200)
        try await engine.write(.items, id: mine, fields: ["type": .string("image"), "title": .string("Mine")])
        try await engine.attachAsset(
            itemID: mine, assetID: mineAsset, role: .original, acquisition: .pageLocal, mime: "image/png", data: bytes,
            cover: true)
        let work = await app.currentUnsyncedWork()
        XCTAssertGreaterThanOrEqual(work.changes, 3, "the item, the asset and the cover are unsynced")
        XCTAssertEqual(work.files, 1)
        XCTAssertEqual(work.needingAttention, 0)
        XCTAssertFalse(work.summaryLines.isEmpty)

        let blobs = engine.store.blobsDirectory
        let database = engine.store.databaseURL
        await app.signOut(removingDownloadedContent: true)
        XCTAssertEqual(app.phase, .signedOut)

        // The server's files are gone; the unsynced file, the database and the account stay.
        XCTAssertFalse(FileManager.default.fileExists(atPath: downloaded.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: original.path))
        let remaining = try FileManager.default.contentsOfDirectory(atPath: blobs.path)
        XCTAssertEqual(remaining, [Self.sha256(bytes)])
        XCTAssertTrue(FileManager.default.fileExists(atPath: database.path))
        XCTAssertEqual(app.accounts.map(\.userID), [user.id])

        // Signing in again sends the work and downloads the removed files again.
        await app.signIn(email: user.email, password: user.password)
        let reopened = try XCTUnwrap(app.library)
        try await waitUntil("the work to sync") { await app.currentUnsyncedWork().isEmpty }
        let uploaded = try await reopened.engine.row(.assets, id: mineAsset)
        XCTAssertEqual(uploaded?["state"], .string("uploaded"))
        try await waitUntil("the thumbnail to download again") {
            reopened.items.contains { $0.id == saved.itemID && $0.thumbnailFile != nil }
        }

        await peer.close()
        await app.shutDown()
    }

    func testSignOutWithoutRemovalKeepsEveryFile() async throws {
        let user = try await harness.stack.createUser()
        let app = await harness.signedInApp(user)
        let library = try XCTUnwrap(app.library)
        let peer = try await PeerDevice.signIn(harness.stack, user: user, name: "Studio Firefox")
        let saved = try await peer.saveImage(title: "Lamp", source: "https://example.com/lamp", note: "")
        try await peer.pushRows()
        try await peer.uploadBlobs()
        try await waitUntil("the thumbnail") {
            library.items.contains { $0.id == saved.itemID && $0.thumbnailFile != nil }
        }
        let blobs = library.engine.store.blobsDirectory
        let before = try FileManager.default.contentsOfDirectory(atPath: blobs.path).sorted()
        XCTAssertFalse(before.isEmpty)
        await app.signOut()
        let after = try FileManager.default.contentsOfDirectory(atPath: blobs.path).sorted()
        XCTAssertEqual(after, before)
        await peer.close()
        await app.shutDown()
    }

    func testSwitchingWarnsOnlyWhenWorkHasNotSynced() async throws {
        let first = try await harness.stack.createUser()
        let second = try await harness.stack.createUser()
        let app = await harness.signedInApp(first)
        await app.signIn(email: second.email, password: second.password)
        let firstAccount = try XCTUnwrap(app.accounts.first { $0.userID == first.id })
        XCTAssertEqual(app.currentAccount?.userID, second.id)

        // Nothing to warn about: the switch happens at once.
        await app.requestSwitch(to: firstAccount)
        XCTAssertNil(app.pendingSwitch)
        XCTAssertEqual(app.currentAccount?.userID, first.id)

        // Offline work of the first account: the switch waits for the user.
        let engine = try XCTUnwrap(app.library).engine
        await engine.setOnline(false)
        try await engine.write(.items, id: EntityID(), fields: ["type": .string("note"), "title": .string("Unsent")])
        let secondAccount = try XCTUnwrap(app.accounts.first { $0.userID == second.id })
        await app.requestSwitch(to: secondAccount)
        let pending = try XCTUnwrap(app.pendingSwitch)
        XCTAssertEqual(pending.account.userID, second.id)
        XCTAssertGreaterThan(pending.work.changes, 0)
        XCTAssertEqual(app.currentAccount?.userID, first.id, "no switch before the user accepts")
        XCTAssertTrue(pending.message(from: first.email).contains(first.email))

        // Accepted: the work stays in the first account's store, and the second account does not get it.
        let database = engine.store.databaseURL
        await app.switchTo(pending.account)
        XCTAssertEqual(app.currentAccount?.userID, second.id)
        XCTAssertTrue(FileManager.default.fileExists(atPath: database.path))
        let titles = try await XCTUnwrap(app.library).engine.rows(.items).compactMap { $0["title"]?.stringValue }
        XCTAssertFalse(titles.contains("Unsent"))
        await app.shutDown()
    }

    static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
