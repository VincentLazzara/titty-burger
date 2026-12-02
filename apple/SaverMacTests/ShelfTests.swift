import AppKit
import CryptoKit
import Foundation
import GRDB
import SaverCore
import SwiftUI
import UniformTypeIdentifiers
import XCTest

@testable import SaverMac

/// WP-2.12: the shelf's order and persistence, Copy all, Export, download-first for originals
/// that are not on this Mac, paste and drop imports, and the strip's tiles. No local stack: the
/// engine runs over a transport that serves blobs from memory. The drag session itself needs a
/// real mouse event (ShelfUITests are not part of this WP); the tests check the writers it starts
/// with and call the file promise the way the receiving app does.
@MainActor
final class ShelfTests: XCTestCase {
    private var fixture: ShelfFixture!
    private var pasteboards: [NSPasteboard] = []
    private var folders: [URL] = []

    override func setUp() async throws {
        fixture = try ShelfFixture()
    }

    override func tearDown() async throws {
        await fixture.close()
        for board in pasteboards { board.releaseGlobally() }
        for folder in folders { try? FileManager.default.removeItem(at: folder) }
    }

    // MARK: - Helpers

    private func pasteboard() -> NSPasteboard {
        let board = NSPasteboard(name: NSPasteboard.Name("ShelfTests-\(UUID().uuidString)"))
        pasteboards.append(board)
        return board
    }

    private func folder() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("ShelfTests-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        folders.append(url)
        return url
    }

    private func makeShelf(_ ids: [EntityID]) async throws -> ShelfModel {
        await fixture.library.reload()
        let model = ShelfModel(library: fixture.library, defaults: fixture.defaults)
        await model.load()
        model.add(ids)
        await model.flush()
        return model
    }

    /// Local images titled "Image 0", "Image 1", ...
    private func images(_ count: Int) async throws -> [EntityID] {
        var ids: [EntityID] = []
        for index in 0..<count { ids.append(try await fixture.saveLocalImage(title: "Image \(index)", width: 41 + index)) }
        return ids
    }

    private func fileURL(_ item: NSPasteboardItem) -> URL? {
        item.string(forType: .fileURL).flatMap { URL(string: $0) }
    }

    // MARK: - Order and persistence

    func testOrderPersistsAcrossLaunches() async throws {
        let ids = try await images(4)
        let (a, b, c, d) = (ids[0], ids[1], ids[2], ids[3])
        let model = try await makeShelf([])
        XCTAssertEqual(model.add([c, a]), 2)
        XCTAssertEqual(model.add([b, a]), 1, "an item on the shelf keeps its place and is not added twice")
        XCTAssertEqual(model.order, [c, a, b])
        model.move(a, toIndex: 0)
        XCTAssertEqual(model.order, [a, c, b])
        model.remove(c)
        model.add([d], at: 1)
        XCTAssertEqual(model.order, [a, d, b])
        XCTAssertEqual(model.entries.map(\.position), [1, 2, 3])
        XCTAssertEqual(model.entries.map(\.snapshot.title), ["Image 0", "Image 3", "Image 1"])
        await model.flush()

        let second = ShelfModel(library: fixture.library, defaults: fixture.defaults)
        await second.load()
        XCTAssertEqual(second.order, [a, d, b], "a new model reads the saved order")

        // A new launch: the store is closed and opened again.
        try fixture.store.close()
        let reopened = try LocalStore.open(container: fixture.container, userID: fixture.userID)
        defer { try? reopened.close() }
        let saved = try await ShelfStore(store: reopened).load()
        XCTAssertEqual(saved, [a, d, b])
        let rows = try await reopened.pool.read { db in
            try Int64.fetchAll(db, sql: "SELECT position FROM shelf ORDER BY position")
        }
        XCTAssertEqual(rows, [0, 1, 2])
        let outbox = try await reopened.pool.read { db in
            try Int.fetchOne(db, sql: "SELECT count(*) FROM outbox WHERE entity = 'shelf'") ?? 0
        }
        XCTAssertEqual(outbox, 0, "the shelf never syncs")
    }

    func testTrashedItemsStayAndPurgedItemsLeave() async throws {
        let kept = try await fixture.saveLocalImage(title: "Kept", width: 41)
        let trashed = try fixture.insertItem(type: .note, title: "Trashed", body: "x", deleted: true)
        let purged = try fixture.insertItem(type: .note, title: "Purged", body: "x")
        let model = try await makeShelf([kept, trashed, purged])
        XCTAssertEqual(model.entries.map(\.id), [kept, trashed, purged])
        XCTAssertTrue(model.entries[1].snapshot.inTrash, "a trashed item stays, so the numbers hold")

        try await fixture.store.pool.write { db in
            try db.execute(sql: "UPDATE items SET purged_at = updated_at WHERE id = ?", arguments: [purged])
        }
        let second = ShelfModel(library: fixture.library, defaults: fixture.defaults)
        await second.load()
        XCTAssertEqual(second.order, [kept, trashed], "a purged item cannot come back, so it leaves the saved shelf")
    }

    func testAddToShelfCommandUsesGridOrder() async throws {
        let ids = try await images(4)
        await fixture.library.reload()
        let feature = ShelfFeature()
        let browser = LibraryBrowser(library: fixture.library, defaults: fixture.defaults)
        let context = LibraryContext(app: AppModel(environment: nil), library: fixture.library, browser: browser)
        let shown = browser.visibleIDs
        XCTAssertEqual(Set(shown), Set(ids))
        // Selected in reverse; the shelf takes them in the order the grid shows.
        browser.selection.click(shown[3], .replace, order: shown)
        browser.selection.click(shown[1], .toggle, order: shown)
        let command = try XCTUnwrap(feature.commands(context).first { $0.id == "shelf.add" })
        XCTAssertTrue(command.isEnabled(browser.selectedItems))
        command.perform(browser.selectedItems)
        let shelf = feature.model(for: fixture.library)
        XCTAssertEqual(shelf.order, [shown[1], shown[3]])
        XCTAssertFalse(command.isEnabled(browser.selectedItems), "both are on the shelf")
        XCTAssertTrue(shelf.isShown, "adding shows the strip")
        XCTAssertNotNil(feature.accessory(context))
        XCTAssertTrue(feature.model(for: fixture.library) === shelf, "one shelf per account")
    }

    // MARK: - Copy all

    func testCopyAllWritesEveryItemInShelfOrder() async throws {
        let first = try await fixture.saveLocalImage(title: "Walnut table", width: 41)
        let second = try await fixture.saveLocalImage(title: "Oak chair", width: 52)
        let third = try await fixture.saveLocalImage(title: "Brass lamp", width: 63)
        let note = try fixture.insertItem(type: .note, title: "Measure first", body: "Table is 140 cm.")
        let link = try fixture.insertItem(type: .bookmark, title: "Shop", body: nil, sourceURL: "https://example.com/lamp")
        let model = try await makeShelf([third, note, first, link, second])
        let board = pasteboard()
        let outcome = await model.copyAll(to: board)

        XCTAssertEqual(outcome.delivered, [third, note, first, link, second])
        XCTAssertTrue(outcome.skipped.isEmpty)
        let items = try XCTUnwrap(board.pasteboardItems)
        XCTAssertEqual(items.count, 5, "one pasteboard item per shelf item, not just the last one")
        let expected = [
            try fixture.data(of: third), nil, try fixture.data(of: first), nil, try fixture.data(of: second),
        ]
        for (index, item) in items.enumerated() {
            if let data = expected[index] {
                let url = try XCTUnwrap(fileURL(item), "item \(index + 1) is a file")
                XCTAssertEqual(try Data(contentsOf: url), data, "item \(index + 1) has the original's bytes")
                XCTAssertEqual(url.pathExtension, "png")
            } else {
                XCTAssertNil(fileURL(item))
            }
        }
        XCTAssertEqual(
            items.map { fileURL($0)?.lastPathComponent }, ["Brass lamp.png", nil, "Walnut table.png", nil, "Oak chair.png"])
        XCTAssertEqual(items[1].string(forType: .string), "Table is 140 cm.")
        XCTAssertEqual(items[3].string(forType: .URL), "https://example.com/lamp")
        XCTAssertEqual(model.notice?.isWarning, false)
        XCTAssertNil(model.progress)
        XCTAssertFalse(model.busy)
    }

    func testCopyDoesNotLetAnAppChangeTheLibraryOriginal() async throws {
        let id = try await fixture.saveLocalImage(title: "Original", width: 45)
        let model = try await makeShelf([id])
        let board = pasteboard()
        await model.copyAll(to: board)
        let copy = try XCTUnwrap(board.pasteboardItems?.first.flatMap(fileURL))
        let handle = try FileHandle(forWritingTo: copy)
        try handle.seekToEnd()
        try handle.write(contentsOf: Data("edited".utf8))
        try handle.close()
        let found = try await fixture.engine.localFile(assetID: try fixture.originalAssetID(of: id))
        let blob = try XCTUnwrap(found)
        XCTAssertEqual(try Data(contentsOf: blob), try fixture.data(of: id))
    }

    // MARK: - Export

    func testExportNumbersFilesInShelfOrder() async throws {
        let first = try await fixture.saveLocalImage(title: "First", width: 41)
        let second = try await fixture.saveLocalImage(title: "Second", width: 52)
        let note = try fixture.insertItem(type: .note, title: "A note", body: "text")
        let model = try await makeShelf([second, note, first])
        let destination = try folder()
        let outcome = await model.export(to: destination)

        XCTAssertEqual(outcome.delivered, [second, first])
        XCTAssertEqual(outcome.skipped, [ShelfSkip(id: note, title: "A note", reason: .noFile)])
        let names = try FileManager.default.contentsOfDirectory(atPath: destination.path).sorted()
        XCTAssertEqual(names, ["01 Second.png", "03 First.png"], "the number is the place on the shelf; the note leaves a gap")
        XCTAssertEqual(try Data(contentsOf: destination.appendingPathComponent("01 Second.png")), try fixture.data(of: second))
        XCTAssertEqual(try Data(contentsOf: destination.appendingPathComponent("03 First.png")), try fixture.data(of: first))
        XCTAssertEqual(outcome.files.map(\.lastPathComponent), ["01 Second.png", "03 First.png"])
        XCTAssertEqual(model.notice?.isWarning, true)
        XCTAssertTrue(model.notice?.text.contains("A note") == true, "the notice names the item that has no file")

        // A second export never overwrites.
        await model.export(to: destination)
        let again = try FileManager.default.contentsOfDirectory(atPath: destination.path).sorted()
        XCTAssertEqual(again, ["01 Second 2.png", "01 Second.png", "03 First 2.png", "03 First.png"])
    }

    func testFileNames() {
        XCTAssertEqual(ShelfFileName.name(title: "Table", mime: "image/png", number: 7, of: 12), "07 Table.png")
        XCTAssertEqual(ShelfFileName.name(title: "Table", mime: "image/png", number: 7, of: 120), "007 Table.png")
        XCTAssertEqual(ShelfFileName.name(title: "Table", mime: "image/png", number: 7, of: 3), "07 Table.png")
        XCTAssertEqual(ShelfFileName.name(title: "photo.jpg", mime: "image/jpeg"), "photo.jpg", "an extension of the type stays")
        XCTAssertEqual(ShelfFileName.name(title: "photo", mime: "image/jpeg"), "photo.jpeg")
        XCTAssertEqual(ShelfFileName.name(title: "report.pdf", mime: "application/pdf", number: 2, of: 3), "02 report.pdf")
        XCTAssertEqual(ShelfFileName.name(title: "a/b: c", mime: "image/png"), "a-b- c.png")
        XCTAssertEqual(ShelfFileName.name(title: ".hidden", mime: "image/png"), "hidden.png")
        XCTAssertEqual(ShelfFileName.name(title: "data.xyz", mime: "application/octet-stream"), "data.xyz", "an unknown type keeps its extension")
        XCTAssertEqual(ShelfFileName.name(title: "  ", mime: "image/png"), "Untitled.png")
        XCTAssertEqual(ShelfFileName.name(title: String(repeating: "x", count: 300), mime: "image/png").count, 104)
    }

    // MARK: - Originals that are not here

    func testOriginalsNotOnThisMacDownloadFirst() async throws {
        let remoteA = try fixture.insertServerImage(title: "Remote A", width: 41)
        let local = try await fixture.saveLocalImage(title: "Local", width: 52)
        let remoteB = try fixture.insertServerImage(title: "Remote B", width: 63)
        let model = try await makeShelf([remoteA, local, remoteB])
        let assetA = try fixture.originalAssetID(of: remoteA)
        let assetB = try fixture.originalAssetID(of: remoteB)
        let hasA = try await fixture.engine.hasLocalBytes(assetID: assetA)
        XCTAssertFalse(hasA)
        XCTAssertNil(model.entries[0].snapshot.primaryFile)

        let seen = ShelfProgressLog()
        fixture.transport.onDownload = { await seen.record(await MainActor.run { model.progress }) }
        let board = pasteboard()
        let outcome = await model.copyAll(to: board)

        XCTAssertEqual(outcome.delivered, [remoteA, local, remoteB])
        let items = try XCTUnwrap(board.pasteboardItems)
        XCTAssertEqual(items.count, 3)
        for (index, id) in [remoteA, local, remoteB].enumerated() {
            let url = try XCTUnwrap(fileURL(items[index]))
            XCTAssertEqual(try Data(contentsOf: url), try fixture.data(of: id), "item \(index + 1)")
        }
        let (hasAfterA, hasAfterB) = (
            try await fixture.engine.hasLocalBytes(assetID: assetA), try await fixture.engine.hasLocalBytes(assetID: assetB)
        )
        XCTAssertTrue(hasAfterA && hasAfterB, "the originals are in the library after the copy")
        XCTAssertEqual(fixture.transport.downloaded, 2, "only the originals that were missing downloaded")
        let progress = await seen.values
        XCTAssertEqual(progress.count, 2)
        XCTAssertEqual(progress.first??.total, 2, "progress counts the downloads")
        XCTAssertNil(model.progress, "progress ends with the action")
    }

    func testExportDownloadsFirstAndOfflineItemsAreNamed() async throws {
        let remote = try fixture.insertServerImage(title: "Remote", width: 41)
        let local = try await fixture.saveLocalImage(title: "Local", width: 52)
        let model = try await makeShelf([remote, local])
        fixture.transport.offline = true
        let destination = try folder()
        var outcome = await model.export(to: destination)
        XCTAssertEqual(outcome.skipped, [ShelfSkip(id: remote, title: "Remote", reason: .needsConnection)])
        XCTAssertEqual(outcome.files.map(\.lastPathComponent), ["02 Local.png"])
        XCTAssertTrue(model.notice?.text.contains("Remote") == true)

        fixture.transport.offline = false
        let other = try folder()
        outcome = await model.export(to: other)
        XCTAssertTrue(outcome.skipped.isEmpty)
        XCTAssertEqual(
            try FileManager.default.contentsOfDirectory(atPath: other.path).sorted(), ["01 Remote.png", "02 Local.png"])
        XCTAssertEqual(try Data(contentsOf: other.appendingPathComponent("01 Remote.png")), try fixture.data(of: remote))
    }

    func testCopyAllNeverSubstitutesAndKeepsThePasteboardWhenNothingCanBeCopied() async throws {
        let remote = try fixture.insertServerImage(title: "Remote", width: 41)
        let arriving = try fixture.insertServerImage(title: "Arriving", width: 52, state: "pending_upload", origin: EntityID())
        let model = try await makeShelf([remote, arriving])
        fixture.transport.offline = true
        let board = pasteboard()
        board.clearContents()
        board.setString("before", forType: .string)
        let outcome = await model.copyAll(to: board)
        XCTAssertTrue(outcome.delivered.isEmpty)
        XCTAssertEqual(
            outcome.skipped.map(\.reason), [.needsConnection, .arriving])
        XCTAssertEqual(board.string(forType: .string), "before", "nothing was written, so the clipboard is as it was")
        XCTAssertEqual(model.notice?.isWarning, true)

        // One item can be copied: the others are named, and the copy has only that one.
        let local = try await fixture.saveLocalImage(title: "Local", width: 63)
        await fixture.library.reload()
        model.add([local])
        let partial = await model.copyAll(to: board)
        XCTAssertEqual(partial.delivered, [local])
        XCTAssertEqual(board.pasteboardItems?.count, 1)
        let text = try XCTUnwrap(model.notice?.text)
        XCTAssertTrue(text.contains("Copied 1 of 3 items"), text)
        XCTAssertTrue(text.contains("Remote") && text.contains("Arriving"), text)
    }

    func testAnActionRunsOnceAtATime() async throws {
        let id = try await fixture.saveLocalImage(title: "One", width: 41)
        let model = try await makeShelf([id])
        let board = pasteboard()
        let first = Task { @MainActor in await model.copyAll(to: board) }
        let second = Task { @MainActor in await model.copyAll(to: board) }
        let results = await [first.value, second.value]
        XCTAssertEqual(results.filter(\.ignored).count, 1, "the second request is ignored while the first runs")
        XCTAssertEqual(results.filter { !$0.delivered.isEmpty }.count, 1)
    }

    // MARK: - Drag all

    func testDragAllStartsOneSessionWithEveryItemInOrder() async throws {
        let local = try await fixture.saveLocalImage(title: "Local", width: 41)
        let remote = try fixture.insertServerImage(title: "Remote", width: 52)
        let note = try fixture.insertItem(type: .note, title: "Note", body: "text")
        let arriving = try fixture.insertServerImage(title: "Arriving", width: 63, state: "pending_upload", origin: EntityID())
        let model = try await makeShelf([remote, note, local, arriving])
        let drag = model.dragWriters()

        XCTAssertEqual(drag.delivered, [remote, note, local])
        XCTAssertEqual(drag.skipped, [ShelfSkip(id: arriving, title: "Arriving", reason: .arriving)])
        XCTAssertEqual(drag.writers.count, 3, "one dragging item per shelf item")
        let promise = try XCTUnwrap(drag.writers[0] as? NSFilePromiseProvider, "a file that is not here is promised")
        XCTAssertEqual(promise.fileType, UTType.png.identifier)
        XCTAssertEqual((drag.writers[1] as? NSPasteboardItem)?.string(forType: .string), "text")
        let url = try XCTUnwrap(fileURL(try XCTUnwrap(drag.writers[2] as? NSPasteboardItem)))
        XCTAssertEqual(try Data(contentsOf: url), try fixture.data(of: local))
        XCTAssertEqual(model.notice?.isWarning, true)

        // The receiving app asks for the file: the original downloads then.
        let delegate = try XCTUnwrap(drag.retained.first as? ShelfFilePromise)
        XCTAssertEqual(delegate.filePromiseProvider(promise, fileNameForType: UTType.png.identifier), "Remote.png")
        let target = try folder().appendingPathComponent("Remote.png")
        let failure: Error? = await withCheckedContinuation { continuation in
            delegate.filePromiseProvider(promise, writePromiseTo: target) { continuation.resume(returning: $0) }
        }
        XCTAssertNil(failure)
        XCTAssertEqual(try Data(contentsOf: target), try fixture.data(of: remote))
    }

    // MARK: - Paste and drop

    func testPasteImportsFilesToInboxAndAddsThemToTheShelf() async throws {
        let existing = try await fixture.saveLocalImage(title: "Existing", width: 41)
        let model = try await makeShelf([existing])
        let directory = try folder()
        let png = try TestImage.png(width: 90, height: 60)
        let imageFile = directory.appendingPathComponent("Sketch.png")
        try png.write(to: imageFile)
        let textFile = directory.appendingPathComponent("notes.txt")
        try Data("plain".utf8).write(to: textFile)
        let board = pasteboard()
        board.clearContents()
        board.writeObjects([imageFile as NSURL, textFile as NSURL])
        XCTAssertTrue(ShelfImporter.canImport(from: board))

        let outcome = await model.importPasteboard(board)
        XCTAssertEqual(outcome.delivered.count, 2)
        await model.flush()
        await fixture.library.reload()
        XCTAssertEqual(model.order, [existing] + outcome.delivered, "the pasted items follow the existing ones")
        let contents = fixture.library.contents
        let inbox = Set(LibraryScope.inbox.filter(contents).map(\.id))
        XCTAssertTrue(Set(outcome.delivered).isSubset(of: inbox), "imports land in Inbox")

        let image = try XCTUnwrap(contents.items.first { $0.id == outcome.delivered[0] })
        XCTAssertEqual(image.item.type, .image)
        XCTAssertEqual(image.item.title, "Sketch")
        XCTAssertEqual(image.primary?.role, .original)
        XCTAssertEqual(image.primary?.acquisition, .import)
        XCTAssertEqual(image.primary?.mime, "image/png")
        XCTAssertEqual(image.primary?.width, 90)
        XCTAssertNotNil(image.thumbnail)
        XCTAssertEqual(try Data(contentsOf: try XCTUnwrap(image.primaryFile)), png, "the original keeps its bytes")
        let file = try XCTUnwrap(contents.items.first { $0.id == outcome.delivered[1] })
        XCTAssertEqual(file.item.type, .file)
        XCTAssertEqual(file.item.title, "notes.txt")
        XCTAssertEqual(try Data(contentsOf: try XCTUnwrap(file.primaryFile)), Data("plain".utf8))
        let outbox = try await fixture.engine.outbox()
        XCTAssertTrue(outbox.contains { $0.entity == .items && $0.entityId == image.id }, "the item syncs like any other")
        XCTAssertEqual(model.notice?.isWarning, false)
        XCTAssertEqual(model.entries.map(\.position), [1, 2, 3])
    }

    func testPastedBitmapIsStoredAsPNGAndFilesWinOverIconData() async throws {
        let model = try await makeShelf([])
        let png = try TestImage.png(width: 64, height: 48)
        let tiff = try XCTUnwrap(NSBitmapImageRep(data: png)?.tiffRepresentation)
        let board = pasteboard()
        board.clearContents()
        board.setData(tiff, forType: .tiff)
        guard case let .image(data) = try XCTUnwrap(ShelfImporter.inputs(from: board).first) else {
            return XCTFail("a bitmap is an image input")
        }
        XCTAssertEqual(Array(data.prefix(8)), [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

        let outcome = await model.importPasteboard(board)
        await fixture.library.reload()
        let item = try XCTUnwrap(fixture.library.contents.items.first { $0.id == outcome.delivered.first })
        XCTAssertEqual(item.item.type, .image)
        XCTAssertEqual(item.primary?.mime, "image/png")
        XCTAssertEqual(item.primary?.acquisition, .import)
        XCTAssertEqual(Array(try Data(contentsOf: try XCTUnwrap(item.primaryFile)).prefix(4)), [0x89, 0x50, 0x4E, 0x47])

        // A copy in Finder carries the file and its icon: the file is what comes in.
        let file = try folder().appendingPathComponent("Photo.png")
        try png.write(to: file)
        board.clearContents()
        board.writeObjects([file as NSURL])
        board.setData(tiff, forType: .tiff)
        XCTAssertEqual(ShelfImporter.inputs(from: board), [.file(file)])
    }

    func testPasteWithNothingToImportSaysSo() async throws {
        let model = try await makeShelf([])
        let board = pasteboard()
        board.clearContents()
        board.setString("just text", forType: .string)
        XCTAssertFalse(ShelfImporter.canImport(from: board))
        let outcome = await model.importPasteboard(board)
        XCTAssertTrue(outcome.delivered.isEmpty)
        XCTAssertEqual(model.notice?.isWarning, true)
        XCTAssertTrue(model.order.isEmpty)
        await fixture.library.reload()
        XCTAssertTrue(fixture.library.contents.items.isEmpty, "nothing was saved")
    }

    func testAnUndecodableImageFileIsSavedAsAFileAndABadBitmapIsReported() async throws {
        let model = try await makeShelf([])
        let bogus = try folder().appendingPathComponent("broken.png")
        try Data("not an image".utf8).write(to: bogus)
        var outcome = await model.importInputs([.file(bogus), .image(Data("nope".utf8))])
        XCTAssertEqual(outcome.delivered.count, 1)
        await fixture.library.reload()
        let item = try XCTUnwrap(fixture.library.contents.items.first { $0.id == outcome.delivered.first })
        XCTAssertEqual(item.item.type, .file, "bytes ImageIO cannot read are kept as a file")
        XCTAssertEqual(model.notice?.isWarning, true)
        XCTAssertTrue(model.notice?.text.contains("1 item could not be saved") == true, model.notice?.text ?? "")
        outcome = await model.importInputs([])
        XCTAssertTrue(outcome.delivered.isEmpty)
    }

    // MARK: - The strip

    private func stripHost(_ model: ShelfModel) -> (window: NSWindow, collection: ShelfCollectionView, context: LibraryContext) {
        let browser = LibraryBrowser(library: fixture.library, defaults: fixture.defaults)
        let context = LibraryContext(app: AppModel(environment: nil), library: fixture.library, browser: browser)
        let window = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: 1000, height: 260), styleMask: [.titled], backing: .buffered,
            defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: ShelfStripView(model: model, context: context))
        window.contentView?.layoutSubtreeIfNeeded()
        func find(_ view: NSView) -> ShelfCollectionView? {
            if let view = view as? ShelfCollectionView { return view }
            return view.subviews.lazy.compactMap(find).first
        }
        return (window, find(window.contentView!)!, context)
    }

    func testStripShowsNumberedTilesInOrderAndHandlesDrops() async throws {
        let ids = try await images(3)
        let model = try await makeShelf([ids[2], ids[0], ids[1]])
        let (window, collection, context) = stripHost(model)
        defer { window.close() }
        try await libraryEventually("three tiles") { collection.numberOfItems(inSection: 0) == 3 }
        window.contentView?.layoutSubtreeIfNeeded()
        func numbers() -> [(Int, String)] {
            (0..<collection.numberOfItems(inSection: 0)).compactMap { index in
                guard let tile = collection.item(at: IndexPath(item: index, section: 0)) as? ShelfTileItem,
                    let content = tile.content
                else { return nil }
                return (content.entry.position, content.entry.snapshot.title)
            }
        }
        XCTAssertEqual(numbers().map(\.0), [1, 2, 3])
        XCTAssertEqual(numbers().map(\.1), ["Image 2", "Image 0", "Image 1"])
        snapshot(window, "shelf-strip")

        let coordinator = try XCTUnwrap(collection.input as? ShelfTilesCoordinator)
        var proposed: NSIndexPath = IndexPath(item: 0, section: 0) as NSIndexPath
        var operation = NSCollectionView.DropOperation.on

        // Reorder: the first tile dropped before the end.
        let reorder = ShelfStubDragging(pasteboard: pasteboard(), source: coordinator)
        reorder.pasteboard.clearContents()
        reorder.pasteboard.setString(ids[2].string, forType: ShelfTilesCoordinator.itemType)
        let move = coordinator.collectionView(
            collection, validateDrop: reorder, proposedIndexPath: &proposed, dropOperation: &operation)
        XCTAssertEqual(move, .move)
        XCTAssertEqual(operation, .before)
        XCTAssertTrue(
            coordinator.collectionView(
                collection, acceptDrop: reorder, indexPath: IndexPath(item: 3, section: 0), dropOperation: .before))
        XCTAssertEqual(model.order, [ids[0], ids[1], ids[2]])
        try await libraryEventually("tiles renumbered") { numbers().map(\.1) == ["Image 0", "Image 1", "Image 2"] }

        // Remove: the click on the first tile's remove mark.
        coordinator.tileClick(at: 0, removeHit: true)
        XCTAssertEqual(model.order, [ids[1], ids[2]])
        coordinator.tileClick(at: 0, removeHit: false)
        XCTAssertEqual(model.order, [ids[1], ids[2]], "a click outside the mark removes nothing")

        // A drag that started in the library grid adds the grid's selection, it does not import.
        let browser = context.browser
        let shown = browser.visibleIDs
        let target = try XCTUnwrap(shown.first { $0 == ids[0] })
        browser.selection.click(target, .replace, order: shown)
        let fromGrid = ShelfStubDragging(pasteboard: pasteboard(), source: LibraryGridView.Coordinator())
        fromGrid.pasteboard.clearContents()
        fromGrid.pasteboard.writeObjects([URL(fileURLWithPath: "/tmp/not-imported.png") as NSURL])
        XCTAssertEqual(
            coordinator.collectionView(collection, validateDrop: fromGrid, proposedIndexPath: &proposed, dropOperation: &operation),
            .copy)
        XCTAssertTrue(
            coordinator.collectionView(
                collection, acceptDrop: fromGrid, indexPath: IndexPath(item: 0, section: 0), dropOperation: .before))
        XCTAssertEqual(model.order, [target, ids[1], ids[2]], "inserted where it was dropped")

        // A drop from another app imports; text is refused.
        let outside = ShelfStubDragging(pasteboard: pasteboard(), source: nil)
        outside.pasteboard.clearContents()
        outside.pasteboard.setString("text", forType: .string)
        XCTAssertEqual(
            coordinator.collectionView(collection, validateDrop: outside, proposedIndexPath: &proposed, dropOperation: &operation),
            [])
        let file = try folder().appendingPathComponent("Dropped.png")
        try TestImage.png(width: 50, height: 50).write(to: file)
        outside.pasteboard.clearContents()
        outside.pasteboard.writeObjects([file as NSURL])
        XCTAssertEqual(
            coordinator.collectionView(collection, validateDrop: outside, proposedIndexPath: &proposed, dropOperation: &operation),
            .copy)
        XCTAssertTrue(
            coordinator.collectionView(
                collection, acceptDrop: outside, indexPath: IndexPath(item: 1, section: 0), dropOperation: .before))
        try await libraryEventually("the dropped file is on the shelf", timeout: 20) { model.order.count == 4 }
        await fixture.library.reload()
        let imported = model.order[1]
        XCTAssertEqual(fixture.library.contents.items.first { $0.id == imported }?.item.title, "Dropped")
    }

    /// With `TEST_RUNNER_SAVER_SNAPSHOT_DIR` set, writes a PNG of the window, for a look at the layout.
    private func snapshot(_ window: NSWindow, _ name: String) {
        guard let directory = ProcessInfo.processInfo.environment["SAVER_SNAPSHOT_DIR"],
            let view = window.contentView, let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)
        else { return }
        view.displayIfNeeded()
        view.cacheDisplay(in: view.bounds, to: bitmap)
        try? FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
        try? bitmap.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: "\(directory)/\(name).png"))
    }

    func testStripStatesAreHonestAboutOriginals() async throws {
        let trashed = try fixture.insertItem(type: .note, title: "Gone", body: "x", deleted: true)
        let remote = try fixture.insertServerImage(title: "Remote", width: 41)
        let arriving = try fixture.insertServerImage(title: "Arriving", width: 52, state: "pending_upload", origin: EntityID())
        let model = try await makeShelf([trashed, remote, arriving])
        let (window, collection, _) = stripHost(model)
        defer { window.close() }
        try await libraryEventually("three tiles") { collection.numberOfItems(inSection: 0) == 3 }
        let captions = model.entries.map { ShelfTileContent(entry: $0, image: nil).caption }
        XCTAssertEqual(captions, ["In Trash", "Not on this Mac yet", "Still arriving"])
        XCTAssertEqual(
            String(localized: "Some apps paste only the first item.", table: "Shelf"), "Some apps paste only the first item.")
    }
}

// MARK: - Fixture

/// An account store with an engine over `ShelfTransport`, and the library model on it.
@MainActor
final class ShelfFixture {
    let root: URL
    let container: StoreContainer
    let userID = EntityID()
    private(set) var store: LocalStore
    let engine: SyncEngine
    let library: LibraryModel
    let transport = ShelfTransport()
    let defaults = UserDefaults(suiteName: "ShelfTests-\(UUID().uuidString)")!
    private let clock = SeedClock()
    private var payloads: [EntityID: Data] = [:]
    private var originals: [EntityID: EntityID] = [:]

    init() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("ShelfFixture-\(UUID().uuidString)")
        container = StoreContainer(rootURL: root)
        store = try LocalStore.open(container: container, userID: userID)
        engine = try SyncEngine(store: store, transport: transport, platform: .mac, deviceName: "Shelf Mac")
        let auth = AccountAuth(
            configuration: RemoteConfiguration(url: URL(string: "http://127.0.0.1:9")!, apiKey: "offline"),
            registry: AccountRegistry(container: container), role: .standalone,
            sessionStorage: InMemorySessionStorage())
        library = LibraryModel(engine: engine, remote: auth.account(for: userID))
    }

    func close() async {
        await library.stop()
        try? store.close()
        try? FileManager.default.removeItem(at: root)
        try? FileManager.default.removeItem(at: ShelfFiles.root(for: userID))
    }

    /// An image captured on this Mac: the bytes are here.
    func saveLocalImage(title: String, width: Int) async throws -> EntityID {
        let data = try TestImage.png(width: width, height: 30)
        let staged = try store.stage(data: data)
        let asset = CaptureAsset(
            role: .original, acquisition: .import, mime: "image/png", file: staged,
            fields: ["width": .number(Double(width)), "height": .number(30)], cover: true)
        let capture = Capture(
            item: ["type": .string("image"), "captured_by": .string("mac"), "title": .string(title)], assets: [asset])
        try await engine.saveCapture(capture)
        payloads[capture.itemID] = data
        originals[capture.itemID] = asset.id
        return capture.itemID
    }

    /// An image on the server only: the rows are here, the bytes are not, and the transport has them.
    func insertServerImage(
        title: String, width: Int, state: String = "uploaded", origin: EntityID? = nil
    ) throws -> EntityID {
        let data = try TestImage.png(width: width, height: 31)
        let sha = transport.serve(data)
        let id = EntityID()
        let assetID = EntityID()
        let now = clock.next()
        try store.pool.write { db in
            try db.execute(
                sql: """
                    INSERT INTO items (id, created_at, updated_at, seq, type, title, captured_by, cover_asset_id)
                    VALUES (?, ?, ?, 1, 'image', ?, 'mac', ?)
                    """,
                arguments: [id, now, now, title, assetID])
            try db.execute(
                sql: """
                    INSERT INTO assets (id, created_at, updated_at, seq, item_id, role, acquisition, mime, width, height,
                        bytes, sha256, bucket, storage_path, state, origin_device_id)
                    VALUES (?, ?, ?, 1, ?, 'original', 'page_local', 'image/png', ?, 31, ?, ?, 'originals', ?, ?, ?)
                    """,
                arguments: [assetID, now, now, id, width, data.count, sha, "\(userID.string)/\(sha)", state, origin])
            // Images also require a thumbnail (`02` §12); it is on the server and not here either.
            let thumbSHA = SHA256.hash(data: Data(id.string.utf8)).map { String(format: "%02x", $0) }.joined()
            try db.execute(
                sql: """
                    INSERT INTO assets (id, created_at, updated_at, seq, item_id, role, acquisition, mime, width, height,
                        bytes, sha256, bucket, storage_path, state, origin_device_id)
                    VALUES (?, ?, ?, 1, ?, 'thumbnail', 'page_local', 'image/jpeg', 40, 20, 100, ?, 'derived', ?, ?, ?)
                    """,
                arguments: [EntityID(), now, now, id, thumbSHA, "\(userID.string)/\(thumbSHA)", state, origin])
        }
        payloads[id] = data
        originals[id] = assetID
        return id
    }

    func insertItem(
        type: ItemType, title: String, body: String?, sourceURL: String? = nil, deleted: Bool = false
    ) throws -> EntityID {
        let id = EntityID()
        let now = clock.next()
        try store.pool.write { db in
            try db.execute(
                sql: """
                    INSERT INTO items (id, created_at, updated_at, deleted_at, seq, type, title, body_md, source_url,
                        captured_by)
                    VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, 'mac')
                    """,
                arguments: [id, now, now, deleted ? now : nil, type, title, body, sourceURL])
        }
        return id
    }

    func data(of item: EntityID) throws -> Data {
        try XCTUnwrap(payloads[item])
    }

    func originalAssetID(of item: EntityID) throws -> EntityID {
        try XCTUnwrap(originals[item])
    }
}

/// Serves blobs from memory; the other calls fail as a Mac with no connection does.
final class ShelfTransport: SyncTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var blobs: [String: Data] = [:]
    private var count = 0
    private var hook: (@Sendable () async -> Void)?
    private var isOffline = false

    var offline: Bool {
        get { lock.withLock { isOffline } }
        set { lock.withLock { isOffline = newValue } }
    }

    var onDownload: (@Sendable () async -> Void)? {
        get { lock.withLock { hook } }
        set { lock.withLock { hook = newValue } }
    }

    var downloaded: Int { lock.withLock { count } }

    func serve(_ data: Data) -> String {
        let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        lock.withLock { blobs[sha] = data }
        return sha
    }

    func download(bucket: StorageBucket, sha256: String) async throws -> Data {
        if let hook = onDownload { await hook() }
        let data: Data? = lock.withLock {
            guard !isOffline else { return nil }
            count += 1
            return blobs[sha256]
        }
        guard let data else { throw URLError(.notConnectedToInternet) }
        return data
    }

    func registerDevice(_ request: RegisterDeviceRequest) async throws -> RegisterDeviceResponse { throw URLError(.notConnectedToInternet) }
    func push(_ request: PushRequest) async throws -> PushResponse { throw URLError(.notConnectedToInternet) }
    func pull(_ request: PullRequest) async throws -> PullResponse { throw URLError(.notConnectedToInternet) }
    func snapshot(_ request: SnapshotRequest) async throws -> SnapshotResponse { throw URLError(.notConnectedToInternet) }
    func markUploaded(assetID: EntityID) async throws -> MarkUploadedResponse { throw URLError(.notConnectedToInternet) }
    func upload(fileURL: URL, bucket: StorageBucket, sha256: String, mime: String) async throws { throw URLError(.notConnectedToInternet) }
    func subscribeToChanges() async throws -> any ChangeSubscription { throw URLError(.notConnectedToInternet) }
    func sessionState() -> SessionState { .valid }
}

actor ShelfProgressLog {
    private(set) var values: [ShelfProgress?] = []
    func record(_ value: ShelfProgress?) { values.append(value) }
}

/// A dragging session's `NSDraggingInfo`, for the strip's drop methods.
final class ShelfStubDragging: NSObject, NSDraggingInfo, @unchecked Sendable {
    let pasteboard: NSPasteboard
    let source: Any?

    init(pasteboard: NSPasteboard, source: Any?) {
        self.pasteboard = pasteboard
        self.source = source
    }

    var draggingDestinationWindow: NSWindow? { nil }
    var draggingSourceOperationMask: NSDragOperation { .every }
    var draggingLocation: NSPoint { .zero }
    var draggedImageLocation: NSPoint { .zero }
    var draggedImage: NSImage? { nil }
    var draggingPasteboard: NSPasteboard { pasteboard }
    var draggingSource: Any? { source }
    var draggingSequenceNumber: Int { 1 }
    var draggingFormation: NSDraggingFormation = .default
    var animatesToDestination = false
    var numberOfValidItemsForDrop = 0
    var springLoadingHighlight: NSSpringLoadingHighlight { .none }
    func slideDraggedImage(to screenPoint: NSPoint) {}
    func resetSpringLoading() {}
    func enumerateDraggingItems(
        options enumOpts: NSDraggingItemEnumerationOptions, for view: NSView?, classes classArray: [AnyClass],
        searchOptions: [NSPasteboard.ReadingOptionKey: Any],
        using block: @escaping (NSDraggingItem, Int, UnsafeMutablePointer<ObjCBool>) -> Void
    ) {}
}
