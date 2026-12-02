import AppKit
import CryptoKit
import Foundation
import SaverCore
import UniformTypeIdentifiers
import XCTest

@testable import SaverMac

/// WP-2.2 acceptance: dragging an original that is not on this Mac downloads it first and
/// delivers the original bytes (a file promise, LIB-08). Against the local stack: another
/// device saves and uploads an image; this Mac has its rows and thumbnail, not the original.
@MainActor
final class DragOutTests: XCTestCase {
    private var harness: MacHarness!
    private var app: AppModel?
    private var peer: PeerDevice?
    private var folder: URL!

    override func setUp() async throws {
        harness = try MacHarness()
        folder = FileManager.default.temporaryDirectory.appendingPathComponent("DragOut-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        await peer?.close()
        await app?.shutDown()
        harness.cleanUp()
        try? FileManager.default.removeItem(at: folder)
    }

    /// A signed-in Mac and a peer image whose original is on the server and not here.
    private func remoteImage(title: String) async throws -> (LibraryContext, ItemSnapshot, original: String) {
        let user = try await harness.stack.createUser()
        let peer = try await PeerDevice.signIn(harness.stack, user: user, name: "Studio Firefox")
        self.peer = peer
        let saved = try await peer.saveImage(title: title, source: "https://example.com/lamp", note: "For the hall")
        // The asset rows go first: `asset_mark_uploaded` needs them on the server.
        try await peer.pushRows()
        try await peer.uploadBlobs()
        let sha = try await peer.engine.row(.assets, id: saved.originalID)?["sha256"]?.stringValue
        let app = await harness.signedInApp(user)
        self.app = app
        let library = try XCTUnwrap(app.library)
        var snapshot: ItemSnapshot?
        try await waitUntil("the item with its thumbnail") {
            snapshot = library.contents.items.first { $0.id == saved.itemID && $0.thumbnailFile != nil }
            return snapshot != nil
        }
        let item = try XCTUnwrap(snapshot)
        XCTAssertNil(item.primaryFile, "the original is not on this Mac")
        XCTAssertEqual(item.primary?.state, .uploaded)
        let browser = LibraryBrowser(library: library, defaults: UserDefaults(suiteName: "DragOut-\(UUID().uuidString)")!)
        return (LibraryContext(app: app, library: library, browser: browser), item, try XCTUnwrap(sha))
    }

    func testDraggingAnOriginalThatIsNotHereDownloadsItAndDeliversTheOriginalBytes() async throws {
        let (context, item, sha) = try await remoteImage(title: "Lamp: hall/left")
        let promise = try XCTUnwrap(InspectorFeature().dragWriter(item, context: context) as? OriginalPromise)
        XCTAssertEqual(promise.fileType, UTType.png.identifier)
        let name = promise.filePromiseProvider(promise, fileNameForType: UTType.png.identifier)
        XCTAssertEqual(name, "Lamp- hall-left.png")

        // Progress of this original while the drop waits.
        let assetID = try XCTUnwrap(item.primary?.id)
        let stream = context.engine.downloadProgress.updates()
        let updates = Task {
            var seen: [DownloadProgress] = []
            for await update in stream {
                seen.append(update)
                if update.assetID == nil, seen.contains(where: { $0.assetID == assetID }) { break }
            }
            return seen
        }

        // The drop: the receiver asks the promise to write into its folder.
        let destination = folder.appendingPathComponent(name)
        try await write(promise, to: destination)
        let bytes = try Data(contentsOf: destination)
        XCTAssertEqual(Self.sha256(bytes), sha, "the original bytes, not the thumbnail")
        let seen = await updates.value
        XCTAssertTrue(seen.contains { $0.assetID == assetID }, "progress for the original")

        // The original is on this Mac now; a second drop copies it without a download.
        let local = try await context.engine.localFile(assetID: assetID)
        XCTAssertNotNil(local)
        let second = folder.appendingPathComponent("again.png")
        try await write(promise, to: second)
        XCTAssertEqual(try Data(contentsOf: second), bytes)
    }

    func testCopyAndQuickLookDownloadFirst() async throws {
        let (context, item, sha) = try await remoteImage(title: "Rug")
        let transfers = OriginalTransfers.shared(for: context.library)

        // Quick Look gets the named path at once; the file appears when the download ends.
        let preview = try XCTUnwrap(transfers.previewURL(item))
        XCTAssertEqual(preview.lastPathComponent, "Rug.png")
        try await waitUntil("the preview file") { FileManager.default.fileExists(atPath: preview.path) }
        XCTAssertEqual(Self.sha256(try Data(contentsOf: preview)), sha)

        // Copy writes the same original.
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("DragOutTests-\(UUID().uuidString)"))
        defer { pasteboard.releaseGlobally() }
        let copied = await transfers.copy([item], to: pasteboard)
        XCTAssertEqual(copied, 1)
        let url = try XCTUnwrap(pasteboard.string(forType: .fileURL).flatMap(URL.init(string:)))
        XCTAssertEqual(Self.sha256(try Data(contentsOf: url)), sha)
    }

    func testOfflineDropFailsWithoutAFileAndSaysWhy() async throws {
        let (context, item, _) = try await remoteImage(title: "Desk")
        await context.engine.setOnline(false)
        let promise = try XCTUnwrap(InspectorFeature().dragWriter(item, context: context) as? OriginalPromise)
        let destination = folder.appendingPathComponent("Desk.png")
        do {
            try await write(promise, to: destination)
            XCTFail("an offline drop cannot deliver the original")
        } catch {
            XCTAssertEqual(error as? FetchNowError, .interrupted(.offline))
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: destination.path))
        let notice = try XCTUnwrap(OriginalTransfers.shared(for: context.library).notice)
        XCTAssertTrue(notice.isError)
        XCTAssertTrue(notice.text.contains("Connect to the internet"), notice.text)
    }

    /// An image another device has not uploaded yet cannot be dragged: there are no bytes to give.
    func testArrivingOriginalIsNotOffered() async throws {
        let user = try await harness.stack.createUser()
        let peer = try await PeerDevice.signIn(harness.stack, user: user, name: "Studio Firefox")
        self.peer = peer
        let saved = try await peer.saveImage(title: "Lamp", source: "https://example.com/lamp", note: "")
        try await peer.pushRows()
        let app = await harness.signedInApp(user)
        self.app = app
        let library = try XCTUnwrap(app.library)
        var snapshot: ItemSnapshot?
        try await waitUntil("the arriving item") {
            snapshot = library.contents.items.first { $0.id == saved.itemID }
            return snapshot?.status.isArriving == true
        }
        let item = try XCTUnwrap(snapshot)
        let context = LibraryContext(
            app: app, library: library,
            browser: LibraryBrowser(library: library, defaults: UserDefaults(suiteName: "DragOut-\(UUID().uuidString)")!))
        XCTAssertNil(InspectorFeature().dragWriter(item, context: context))
        XCTAssertFalse(InspectorFeature().canCopy([item], context: context))
        XCTAssertNil(InspectorFeature().previewURL(item, context: context))
    }

    // MARK: - Helpers

    private func write(_ promise: OriginalPromise, to url: URL) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
            promise.operationQueue(for: promise).addOperation {
                promise.filePromiseProvider(promise, writePromiseTo: url) { error in
                    if let error { continuation.resume(throwing: error) } else { continuation.resume() }
                }
            }
        }
    }

    static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
