import AppKit
import CryptoKit
import Foundation
import GRDB
import ImageIO
import SaverCore
import UniformTypeIdentifiers
import XCTest

@testable import SaverMac

/// WP-2.8 (CAP-11): Paste, drag and the open panel create library items.
/// - Each input kind creates the right item type with the original bytes and provenance `import`.
/// - A file URL beats image data; bitmap-only data is stored as PNG; promised files are read in a drop only.
/// - Nothing reads the pasteboard before the user pastes.
/// - A folder or an unreadable file is reported and saves nothing; the other inputs are saved.
/// - Imported items sync like any other: outbox ops and upload queue.
/// Every pasteboard here is a private named one, so the test never touches the user's clipboard.
@MainActor
final class ImportTests: XCTestCase {
    private var root: URL!
    private var sources: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var service: ImportService!
    private var pasteboards: [NSPasteboard] = []
    private var keepAlive: [AnyObject] = []

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("ImportTests-\(UUID().uuidString)")
        sources = root.appendingPathComponent("sources", isDirectory: true)
        try FileManager.default.createDirectory(at: sources, withIntermediateDirectories: true)
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        engine = try SyncEngine(store: store, transport: OfflineTransport(), platform: .mac, deviceName: "Import Mac")
        service = ImportService(engine: engine)
        ImportActivity.shared.dismiss()
    }

    override func tearDown() async throws {
        for board in pasteboards { board.releaseGlobally() }
        pasteboards = []
        keepAlive = []
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - Files

    func testImageFilesKeepTheirOriginalBytes() async throws {
        var made: [(url: URL, mime: String, width: Int, height: Int)] = [
            (try imageFile("lamp.jpg", .jpeg, width: 640, height: 400), "image/jpeg", 640, 400),
            (try imageFile("plan.png", .png, width: 300, height: 900), "image/png", 300, 900),
        ]
        if let heic = try? imageFile("photo.heic", .heic, width: 512, height: 384) {
            made.append((heic, "image/heic", 512, 384))
        }
        XCTAssertGreaterThanOrEqual(made.count, 2)
        let board = pasteboard()
        board.writeObjects(made.map { $0.url as NSURL })

        let outcome = try await importInputs(of: board)
        XCTAssertEqual(outcome.failed, [])
        XCTAssertEqual(outcome.saved.map(\.type), Array(repeating: .image, count: made.count))

        for file in made {
            let bytes = try Data(contentsOf: file.url)
            let sha = Self.sha256(bytes)
            let item = try await item(titled: file.url.lastPathComponent)
            XCTAssertEqual(item["type"], .string("image"))
            XCTAssertEqual(item["captured_by"], .string("import"))
            guard case .string = item["dominant_color"] else { return XCTFail("no dominant color") }
            let original = try await asset(of: item, role: "original")
            XCTAssertEqual(original["acquisition"], .string("import"))
            XCTAssertEqual(original["mime"], .string(file.mime))
            XCTAssertEqual(original["sha256"], .string(sha))
            XCTAssertEqual(original["bytes"], .number(Double(bytes.count)))
            XCTAssertEqual(original["width"], .number(Double(file.width)))
            XCTAssertEqual(original["height"], .number(Double(file.height)))
            XCTAssertEqual(original["bucket"], .string("originals"))
            XCTAssertEqual(original["state"], .string("pending_upload"))
            XCTAssertEqual(item["cover_asset_id"], original["id"])
            XCTAssertEqual(try Data(contentsOf: store.blobURL(sha256: sha)), bytes, "the original is the file, byte for byte")
            let thumbnail = try await asset(of: item, role: "thumbnail")
            XCTAssertEqual(thumbnail["acquisition"], .string("import"))
            XCTAssertEqual(thumbnail["bucket"], .string("derived"))
            if case let .number(side)? = thumbnail["width"], case let .number(height)? = thumbnail["height"] {
                XCTAssertLessThanOrEqual(max(side, height), 512)
            } else {
                XCTFail("no thumbnail size")
            }
        }
        try assertStagingEmpty()
    }

    func testOtherFilesBecomeFileItemsWithTheirBytes() async throws {
        let pdf = try write("Contract.pdf", Data("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n".utf8))
        let archive = try write("backup.zip", Data((0..<5000).map { UInt8($0 % 251) }))
        let bare = try write("data-0042", Data((0..<300).map { UInt8(($0 * 7) % 256) }))
        let empty = try write("empty.txt", Data())
        let board = pasteboard()
        board.writeObjects([pdf, archive, bare, empty].map { $0 as NSURL })

        let outcome = try await importInputs(of: board)
        XCTAssertEqual(outcome.failed, [])
        XCTAssertEqual(outcome.saved.map(\.type), [.file, .file, .file, .file])
        XCTAssertEqual(outcome.saved.map(\.name), ["Contract.pdf", "backup.zip", "data-0042", "empty.txt"])

        let expectedMime = [
            "Contract.pdf": "application/pdf", "backup.zip": "application/zip",
            "data-0042": "application/octet-stream", "empty.txt": "text/plain",
        ]
        for url in [pdf, archive, bare, empty] {
            let name = url.lastPathComponent
            let bytes = try Data(contentsOf: url)
            let item = try await item(titled: name)
            XCTAssertEqual(item["type"], .string("file"), name)
            XCTAssertEqual(item["captured_by"], .string("import"), name)
            XCTAssertTrue(item["cover_asset_id"] == nil || item["cover_asset_id"] == .null, "a file has no cover")
            let assets = try await engine.rows(.assets).filter { $0["item_id"] == item["id"] }
            XCTAssertEqual(assets.count, 1, name)
            let original = try XCTUnwrap(assets.first)
            XCTAssertEqual(original["role"], .string("original"), name)
            XCTAssertEqual(original["acquisition"], .string("import"), name)
            XCTAssertEqual(original["mime"], .string(expectedMime[name] ?? ""), name)
            XCTAssertEqual(original["sha256"], .string(Self.sha256(bytes)), name)
            XCTAssertEqual(try Data(contentsOf: store.blobURL(sha256: Self.sha256(bytes))), bytes, name)
        }
        try assertStagingEmpty()
    }

    func testAnImageThatImageIOCannotReadIsAFile() async throws {
        let fake = try write("broken.png", Data("not really a png".utf8))
        let outcome = await service.run([.file(fake)], destination: nil)
        XCTAssertEqual(outcome.failed, [])
        XCTAssertEqual(outcome.saved.map(\.type), [.file])
        let broken = try await item(titled: "broken.png")
        let original = try await asset(of: broken, role: "original")
        XCTAssertEqual(original["mime"], .string("image/png"))
        try await assertCount(.assets, 1)
    }

    func testTheSameFileTwiceMakesTwoItemsAndOneBlob() async throws {
        let file = try imageFile("same.png", .png, width: 64, height: 64)
        let outcome = await service.run([.file(file), .file(file)], destination: nil)
        XCTAssertEqual(outcome.saved.count, 2)
        try await assertCount(.items, 2)
        let blobs = try FileManager.default.contentsOfDirectory(atPath: store.blobsDirectory.path)
        // The original and its thumbnail: equal bytes share one blob.
        XCTAssertEqual(blobs.count, 2)
        try assertStagingEmpty()
    }

    func testAFolderAndAMissingFileAreReportedAndSaveNothing() async throws {
        let folder = sources.appendingPathComponent("Photos", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let missing = sources.appendingPathComponent("gone.pdf")
        let good = try write("keep.pdf", Data("%PDF-1.4".utf8))
        let log = StepLog()
        let outcome = await service.run([.file(folder), .file(missing), .file(good)], destination: nil) { step in
            switch step {
            case .saved: log.add("saved")
            case .failed: log.add("failed")
            }
        }
        XCTAssertEqual(
            outcome.failed,
            [ImportFailure(name: "Photos", reason: .folder), ImportFailure(name: "gone.pdf", reason: .unreadable)])
        XCTAssertEqual(outcome.saved.map(\.name), ["keep.pdf"])
        XCTAssertEqual(log.steps, ["failed", "failed", "saved"])
        try await assertCount(.items, 1)
        try await assertCount(.assets, 1)
        let uploads = try await engine.uploadQueue()
        XCTAssertEqual(uploads.count, 1)
        try assertStagingEmpty()
    }

    func testAFileThatCannotBeReadSavesNothing() async throws {
        let locked = try write("locked.pdf", Data("%PDF-1.4".utf8))
        try FileManager.default.setAttributes([.posixPermissions: 0o000], ofItemAtPath: locked.path)
        defer { try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: locked.path) }
        try XCTSkipIf(getuid() == 0, "root can read every file")
        let outcome = await service.run([.file(locked)], destination: nil)
        XCTAssertEqual(outcome.failed, [ImportFailure(name: "locked.pdf", reason: .unreadable)])
        XCTAssertEqual(outcome.saved, [])
        try await assertCount(.items, 0)
        try await assertCount(.assets, 0)
        try assertStagingEmpty()
    }

    // MARK: - Bitmap data

    func testBitmapOnlyPasteIsStoredAsPNG() async throws {
        let png = try imageData(.png, width: 120, height: 80)
        let tiff = try imageData(.tiff, width: 120, height: 80)
        let jpeg = try imageData(.jpeg, width: 120, height: 80)

        let tiffBoard = pasteboard()
        tiffBoard.setData(tiff, forType: .tiff)
        let jpegBoard = pasteboard()
        jpegBoard.setData(jpeg, forType: NSPasteboard.PasteboardType("public.jpeg"))
        let pngBoard = pasteboard()
        pngBoard.setData(png, forType: .png)
        pngBoard.setData(tiff, forType: .tiff)

        var stored: [Data] = []
        for board in [tiffBoard, jpegBoard, pngBoard] {
            let outcome = try await importInputs(of: board)
            XCTAssertEqual(outcome.failed, [])
            let id = try XCTUnwrap(outcome.saved.first).id
            let item = try present(try await engine.row(.items, id: id))
            XCTAssertEqual(item["type"], .string("image"))
            XCTAssertEqual(item["captured_by"], .string("import"))
            XCTAssertTrue(item["title"] == nil || item["title"] == .null, "pasted data has no name")
            let original = try await asset(of: item, role: "original")
            XCTAssertEqual(original["mime"], .string("image/png"))
            XCTAssertEqual(original["acquisition"], .string("import"))
            XCTAssertEqual(original["width"], .number(120))
            XCTAssertEqual(original["height"], .number(80))
            let sha = try XCTUnwrap(original["sha256"]?.stringValue)
            let bytes = try Data(contentsOf: store.blobURL(sha256: sha))
            XCTAssertEqual(Self.sha256(bytes), sha)
            XCTAssertTrue(bytes.starts(with: [0x89, 0x50, 0x4E, 0x47]), "PNG signature")
            XCTAssertEqual(try Self.pixelSize(bytes), [120, 80])
            stored.append(bytes)
        }
        XCTAssertEqual(stored[2], png, "PNG data is kept as it is")
        try assertStagingEmpty()
    }

    func testBytesThatAreNoImageAreReportedAndSaveNothing() async throws {
        let board = pasteboard()
        board.setData(Data("not an image at all".utf8), forType: .tiff)
        let outcome = try await importInputs(of: board)
        XCTAssertEqual(outcome.failed, [ImportFailure(name: "Pasted image", reason: .notAnImage)])
        try await assertCount(.items, 0)
        try await assertCount(.assets, 0)
        try assertStagingEmpty()
    }

    func testAFileURLBeatsImageDataOnTheSamePasteboard() async throws {
        let file = try imageFile("finder.jpg", .jpeg, width: 200, height: 100)
        let entry = NSPasteboardItem()
        entry.setString(file.absoluteString, forType: .fileURL)
        entry.setData(try imageData(.tiff, width: 32, height: 32), forType: .tiff)
        let board = pasteboard()
        board.writeObjects([entry])

        let outcome = try await importInputs(of: board)
        XCTAssertEqual(outcome.saved.count, 1)
        let item = try present(try await engine.row(.items, id: outcome.saved[0].id))
        let original = try await asset(of: item, role: "original")
        XCTAssertEqual(original["mime"], .string("image/jpeg"))
        XCTAssertEqual(original["sha256"], .string(Self.sha256(try Data(contentsOf: file))))
    }

    // MARK: - Promised files

    func testPromisedFilesAreOnlyReceivedDuringADrop() {
        let delegate = PromiseSource(name: "dragged.jpg", bytes: Data([1, 2, 3]))
        keepAlive.append(delegate)
        let board = pasteboard()
        board.writeObjects([NSFilePromiseProvider(fileType: UTType.jpeg.identifier, delegate: delegate)])

        // AppKit raises an exception that cannot be caught when a promise is received outside a drop.
        XCTAssertFalse(ImportPasteboard.canImport(board), "Paste does not read promises")
        XCTAssertTrue(ImportPasteboard.read(board).isEmpty)
        XCTAssertTrue(ImportPasteboard.canImport(board, drop: true))
        XCTAssertTrue(ImportFeature().dropTypes.contains(NSPasteboard.PasteboardType("com.apple.NSFilePromiseItemMetaData")))
        XCTAssertFalse(ImportPasteboard.pasteableTypes.contains(NSPasteboard.PasteboardType("com.apple.NSFilePromiseItemMetaData")))
    }

    // MARK: - Links and text

    func testWebLinkBecomesALink() async throws {
        let entry = NSPasteboardItem()
        entry.setString("https://www.Example.com/lamps?id=7#top", forType: .URL)
        entry.setString("Brass lamp - Example Shop", forType: NSPasteboard.PasteboardType("public.url-name"))
        let board = pasteboard()
        board.writeObjects([entry])

        let outcome = try await importInputs(of: board)
        XCTAssertEqual(outcome.saved.map(\.type), [.link])
        let item = try present(try await engine.row(.items, id: outcome.saved[0].id))
        XCTAssertEqual(item["type"], .string("link"))
        XCTAssertEqual(item["captured_by"], .string("import"))
        XCTAssertEqual(item["source_url"], .string("https://www.Example.com/lamps?id=7#top"))
        XCTAssertEqual(item["source_domain"], .string("example.com"))
        XCTAssertEqual(item["source_title"], .string("Brass lamp - Example Shop"))
        try await assertCount(.assets, 0)
        let uploads = try await engine.uploadQueue()
        XCTAssertEqual(uploads, [])
    }

    func testSeveralLinksMakeSeveralItemsAndOtherSchemesAreIgnored() async throws {
        func entry(_ url: String) -> NSPasteboardItem {
            let entry = NSPasteboardItem()
            entry.setString(url, forType: .URL)
            return entry
        }
        let board = pasteboard()
        board.writeObjects([
            entry("https://example.com/a"), entry("http://shop.example.org/b"), entry("mailto:someone@example.com"),
            entry("https://example.com/a"),
        ])
        let outcome = try await importInputs(of: board)
        XCTAssertEqual(outcome.saved.map(\.type), [.link, .link])
        let urls = try await engine.rows(.items).compactMap { $0["source_url"]?.stringValue }
        XCTAssertEqual(urls.sorted(), ["http://shop.example.org/b", "https://example.com/a"])
    }

    func testTextBecomesATextItemWithTheTextAsNote() async throws {
        let text = "Ask about the brass hinge.\nCheck the second shelf, too.\n"
        let board = pasteboard()
        board.setString(text, forType: .string)

        let outcome = try await importInputs(of: board)
        XCTAssertEqual(outcome.saved.map(\.type), [.text])
        let item = try present(try await engine.row(.items, id: outcome.saved[0].id))
        XCTAssertEqual(item["type"], .string("text"))
        XCTAssertEqual(item["captured_by"], .string("import"))
        XCTAssertEqual(item["body_md"], .string(text))
        let revisions = try await engine.rows(.noteRevisions)
        XCTAssertEqual(revisions.map { $0["body_md"] }, [.string(text)])
        try await assertCount(.assets, 0)
    }

    func testTextThatIsOnlyAnAddressBecomesALink() async throws {
        let only = pasteboard()
        only.setString("  https://example.com/lamps \n", forType: .string)
        let words = pasteboard()
        words.setString("See https://example.com/lamps for the lamp", forType: .string)
        let two = pasteboard()
        two.setString("https://example.com/a\nhttps://example.com/b", forType: .string)

        let first = try await importInputs(of: only)
        XCTAssertEqual(first.saved.map(\.type), [.link])
        let second = try await importInputs(of: words)
        XCTAssertEqual(second.saved.map(\.type), [.text])
        let third = try await importInputs(of: two)
        XCTAssertEqual(third.saved.map(\.type), [.text])
        let link = try present(try await engine.row(.items, id: first.saved[0].id))
        XCTAssertEqual(link["source_url"], .string("https://example.com/lamps"))
        XCTAssertEqual(link["source_domain"], .string("example.com"))
    }

    func testBlankTextImportsNothing() {
        let board = pasteboard()
        board.setString(" \n\t ", forType: .string)
        XCTAssertTrue(ImportPasteboard.read(board).isEmpty)
        XCTAssertTrue(ImportPasteboard.read(pasteboard()).isEmpty)
    }

    func testTextTooLongForOneNoteIsSavedAsATextFile() async throws {
        let text = String(repeating: "A line of text that goes on.\n", count: 16_000)
        XCTAssertGreaterThan(text.utf8.count, ImportBuilder.maxTextBytes)
        let board = pasteboard()
        board.setString(text, forType: .string)
        let outcome = try await importInputs(of: board)
        XCTAssertEqual(outcome.saved.map(\.type), [.file])
        let item = try present(try await engine.row(.items, id: outcome.saved[0].id))
        XCTAssertEqual(item["title"], .string("Pasted text.txt"))
        let original = try await asset(of: item, role: "original")
        XCTAssertEqual(original["mime"], .string("text/plain"))
        XCTAssertEqual(original["sha256"], .string(Self.sha256(Data(text.utf8))))
        try await assertCount(.noteRevisions, 0)
        let longest = try await engine.outbox().map { try JSONEncoder().encode($0.fields).count }.max() ?? 0
        XCTAssertLessThan(longest, 100_000, "no outbox op comes near the 1 MB push limit")
    }

    // MARK: - The pasteboard

    func testNothingIsReadBeforeTheUserPastes() async throws {
        let provider = CountingProvider(text: "A copied note")
        keepAlive.append(provider)
        let entry = NSPasteboardItem()
        entry.setDataProvider(provider, forTypes: [.string])
        let board = pasteboard()
        board.writeObjects([entry])

        let seed = try LibrarySeed()
        addTeardownBlock { await seed.close() }
        let context = LibraryContext(
            app: AppModel(environment: nil), library: seed.library,
            browser: LibraryBrowser(library: seed.library, defaults: UserDefaults(suiteName: "Import-\(UUID())")!))
        let feature = ImportFeature()

        XCTAssertTrue(ImportPasteboard.canImport(board))
        XCTAssertTrue(feature.canPaste(board, context: context))
        XCTAssertEqual(feature.dropTypes, ImportPasteboard.droppableTypes)
        XCTAssertEqual(provider.requests, 0, "validating the menu looks at type names only")

        XCTAssertTrue(feature.paste(board, context: context))
        XCTAssertGreaterThanOrEqual(provider.requests, 1, "Paste reads the content")
        try await waitForActivity()
        let items = try await seed.engine.rows(.items)
        XCTAssertEqual(items.map { $0["body_md"] }, [.string("A copied note")])
    }

    func testNothingImportableMeansNoPaste() {
        let board = pasteboard()
        board.setData(Data([1, 2, 3]), forType: NSPasteboard.PasteboardType("com.example.private"))
        XCTAssertFalse(ImportPasteboard.canImport(board))
        XCTAssertTrue(ImportPasteboard.read(board).isEmpty)
    }

    // MARK: - Library flow

    func testPasteInACollectionPutsTheItemsThereAndTheStripSaysSo() async throws {
        let seed = try LibrarySeed()
        addTeardownBlock { await seed.close() }
        let collection = try await seed.engine.createCollection(name: "Lighting")
        await seed.library.reload()
        let context = LibraryContext(
            app: AppModel(environment: nil), library: seed.library,
            browser: LibraryBrowser(library: seed.library, defaults: UserDefaults(suiteName: "Import-\(UUID())")!))
        context.browser.destination = .collection(collection)
        let file = try imageFile("shade.png", .png, width: 80, height: 80)
        let folder = sources.appendingPathComponent("Folder", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let board = pasteboard()
        board.writeObjects([file as NSURL, folder as NSURL])

        XCTAssertTrue(ImportFeature().drop(board, context: context))
        try await waitForActivity()

        let activity = ImportActivity.shared
        XCTAssertEqual(ImportText.summary(activity), "Saved 1 of 2. These were not saved:")
        XCTAssertEqual(activity.failures, [ImportFailure(name: "Folder", reason: .folder)])
        XCTAssertEqual(ImportText.reason(.folder), "It is a folder. Import the files in it.")
        let memberships = try await seed.engine.rows(.itemCollections)
        XCTAssertEqual(memberships.map { $0["collection_id"] }, [.string(collection.string)])
        let items = try await seed.engine.rows(.items)
        XCTAssertEqual(memberships.first?["item_id"], items.first?["id"])
        activity.dismiss()
        XCTAssertFalse(activity.isVisible)
    }

    func testDestinationIsTheShownCollectionThenTheDefaultThenInbox() async throws {
        let shown = try await engine.createCollection(name: "Shown")
        let preferred = try await engine.createCollection(name: "Default")
        let removed = try await engine.createCollection(name: "Removed")
        var destination = await service.destination(preferred: nil)
        XCTAssertNil(destination)

        try await engine.write(
            .userSettings, id: engine.userID, fields: ["default_collection_id": .string(preferred.string)])
        destination = await service.destination(preferred: nil)
        XCTAssertEqual(destination, preferred)
        destination = await service.destination(preferred: shown)
        XCTAssertEqual(destination, shown)

        try await engine.deleteCollection(removed)
        destination = await service.destination(preferred: removed)
        XCTAssertEqual(destination, preferred, "a deleted collection does not count")
        try await engine.deleteCollection(preferred)
        destination = await service.destination(preferred: removed)
        XCTAssertNil(destination)

        let outcome = await service.run([.text("Into the collection")], destination: shown)
        XCTAssertEqual(outcome.notPlaced, 0)
        let memberships = try await engine.rows(.itemCollections)
        XCTAssertEqual(memberships.map { $0["collection_id"] }, [.string(shown.string)])
    }

    // MARK: - Sync

    func testImportedItemsSyncLikeAnyOtherItem() async throws {
        let file = try imageFile("sync.jpg", .jpeg, width: 300, height: 200)
        let before = try await engine.outbox().count
        let outcome = await service.run([.file(file)], destination: nil)
        let item = try present(try await engine.row(.items, id: outcome.saved[0].id))

        let ops = try await engine.outbox().dropFirst(before)
        // The item, its original, its thumbnail, then the cover (`02`: cover_asset_id follows the asset).
        XCTAssertEqual(ops.map(\.entity), [.items, .assets, .assets, .items])
        XCTAssertEqual(ops.map(\.op), [.upsert, .upsert, .upsert, .upsert])
        XCTAssertEqual(ops.first?.fields["captured_by"], .string("import"))
        XCTAssertEqual(ops.first?.fields["type"], .string("image"))
        XCTAssertNil(ops.first?.fields["cover_asset_id"])
        XCTAssertEqual(ops.last?.fields["cover_asset_id"], item["cover_asset_id"])
        let assets = try await engine.rows(.assets)
        let uploads = Set(try await engine.uploadQueue())
        XCTAssertEqual(uploads, Set(assets.compactMap { $0["id"]?.stringValue.flatMap(EntityID.init) }))
        for asset in assets {
            XCTAssertEqual(asset["state"], .string("pending_upload"))
            XCTAssertEqual(asset["origin_device_id"], .string(engine.deviceID.string))
        }
    }

    func testSourceDomainFollowsTheSharedFixture() throws {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "url-normalization", withExtension: "json"))
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let cases = try XCTUnwrap(root["url_cases"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(cases.count, 15)
        for fixture in cases {
            let name = try XCTUnwrap(fixture["name"] as? String)
            let text = try XCTUnwrap(fixture["url"] as? String)
            XCTAssertEqual(ImportSourceDomain.of(text), fixture["source_domain"] as? String, name)
        }
    }

    // MARK: - Helpers

    private func pasteboard() -> NSPasteboard {
        let board = NSPasteboard(name: NSPasteboard.Name("saver.import.\(UUID().uuidString)"))
        board.clearContents()
        pasteboards.append(board)
        return board
    }

    /// What Paste does for `board`: read it, wait for promised files, save every input.
    private func importInputs(of board: NSPasteboard, destination: EntityID? = nil) async throws -> ImportOutcome {
        let read = ImportPasteboard.read(board)
        var inputs = read.inputs
        for promised in read.promised {
            inputs.append(.file(try await promised.file().get()))
        }
        defer {
            if let directory = read.promiseDirectory { try? FileManager.default.removeItem(at: directory) }
        }
        return await service.run(inputs, destination: destination)
    }

    private func waitForActivity() async throws {
        let activity = ImportActivity.shared
        let deadline = Date().addingTimeInterval(20)
        while Date() < deadline {
            if activity.isVisible && !activity.isRunning { return }
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTFail("the import did not finish")
    }

    private func write(_ name: String, _ bytes: Data) throws -> URL {
        let url = sources.appendingPathComponent(name)
        try bytes.write(to: url)
        return url
    }

    private func imageFile(_ name: String, _ type: UTType, width: Int, height: Int) throws -> URL {
        try write(name, try imageData(type, width: width, height: height))
    }

    /// A gradient with a little noise, so the bytes are not trivial.
    private func imageData(_ type: UTType, width: Int, height: Int) throws -> Data {
        guard
            let context = CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { throw XCTSkip("no bitmap context") }
        for x in stride(from: 0, to: width, by: 4) {
            context.setFillColor(
                red: CGFloat(x) / CGFloat(width), green: CGFloat((x * 7) % 100) / 100, blue: 0.6, alpha: 1)
            context.fill(CGRect(x: x, y: 0, width: 4, height: height))
        }
        let data = NSMutableData()
        guard let image = context.makeImage(),
            let destination = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil)
        else { throw XCTSkip("no encoder for \(type.identifier)") }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { throw XCTSkip("\(type.identifier) encoding failed") }
        return data as Data
    }

    private func item(titled title: String) async throws -> JSONMap {
        let rows = try await engine.rows(.items).filter { $0["title"] == .string(title) }
        XCTAssertEqual(rows.count, 1, title)
        return try XCTUnwrap(rows.first)
    }

    private func asset(of item: JSONMap, role: String) async throws -> JSONMap {
        let rows = try await engine.rows(.assets).filter { $0["item_id"] == item["id"] && $0["role"] == .string(role) }
        XCTAssertEqual(rows.count, 1, role)
        return try XCTUnwrap(rows.first)
    }

    private func assertCount(_ entity: SyncEntity, _ count: Int, file: StaticString = #filePath, line: UInt = #line) async throws {
        let rows = try await engine.rows(entity).filter { $0["deleted_at"] == nil || $0["deleted_at"] == .null }
        XCTAssertEqual(rows.count, count, "\(entity)", file: file, line: line)
    }

    private func assertStagingEmpty(file: StaticString = #filePath, line: UInt = #line) throws {
        let staged = (try? FileManager.default.contentsOfDirectory(atPath: store.stagingDirectory.path)) ?? []
        XCTAssertEqual(staged, [], "staging/ is empty", file: file, line: line)
    }

    private static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static func pixelSize(_ data: Data) throws -> [Int] {
        let source = try XCTUnwrap(CGImageSourceCreateWithData(data as CFData, nil))
        let properties = try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
        return [
            try XCTUnwrap(properties[kCGImagePropertyPixelWidth] as? Int),
            try XCTUnwrap(properties[kCGImagePropertyPixelHeight] as? Int),
        ]
    }
}

/// The steps of a run, in the order they were reported.
private final class StepLog: @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String] = []

    func add(_ step: String) { lock.withLock { values.append(step) } }
    var steps: [String] { lock.withLock { values } }
}

/// Counts how often the pasteboard asks for the copied content.
private final class CountingProvider: NSObject, NSPasteboardItemDataProvider, @unchecked Sendable {
    private let text: String
    private let lock = NSLock()
    private var count = 0

    init(text: String) { self.text = text }

    var requests: Int { lock.withLock { count } }

    func pasteboard(_ pasteboard: NSPasteboard?, item: NSPasteboardItem, provideDataForType type: NSPasteboard.PasteboardType) {
        lock.withLock { count += 1 }
        item.setString(text, forType: type)
    }
}

/// The source side of a file promise, as Photos or a web page offers one.
private final class PromiseSource: NSObject, NSFilePromiseProviderDelegate, @unchecked Sendable {
    private let name: String
    private let bytes: Data

    init(name: String, bytes: Data) {
        self.name = name
        self.bytes = bytes
    }

    func filePromiseProvider(_ filePromiseProvider: NSFilePromiseProvider, fileNameForType fileType: String) -> String {
        name
    }

    func filePromiseProvider(
        _ filePromiseProvider: NSFilePromiseProvider, writePromiseTo url: URL,
        completionHandler: @escaping (Error?) -> Void
    ) {
        do {
            try bytes.write(to: url)
            completionHandler(nil)
        } catch {
            completionHandler(error)
        }
    }
}

/// `XCTUnwrap` takes an autoclosure, which cannot hold an `await`.
private func present<T>(_ value: T?, file: StaticString = #filePath, line: UInt = #line) throws -> T {
    try XCTUnwrap(value, file: file, line: line)
}
