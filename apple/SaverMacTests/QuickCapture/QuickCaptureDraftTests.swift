import AppKit
import Carbon.HIToolbox
import CryptoKit
import GRDB
import SaverCore
import UniformTypeIdentifiers
import XCTest

@testable import SaverMac

/// WP-2.23 acceptance (CAP-11, CAP-05, TEST-03 and TEST-15 on the Mac): the quick-capture panel
/// reads the clipboard only when it opens; it is a draft until Save; Cancel and Escape create
/// nothing; Save creates one item per clipboard item (or one note), also when it runs again; a
/// draft survives a restart. A private pasteboard stands in for the general one. No server.
@MainActor
final class QuickCaptureDraftTests: XCTestCase {
    private var root: URL!
    private var userID: EntityID!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var pasteboard: NSPasteboard!
    private var reads = 0
    private var signedOut = false
    private var controllers: [QuickCaptureController] = []

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("QuickCapture-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        userID = EntityID()
        pasteboard = NSPasteboard(name: NSPasteboard.Name("com.saver.tests.quickcapture.\(UUID().uuidString)"))
        pasteboard.clearContents()
        try open()
    }

    override func tearDown() async throws {
        signedOut = true
        for controller in controllers { controller.accountChanged() }
        pasteboard.releaseGlobally()
        try? store?.close()
        try? FileManager.default.removeItem(at: root)
    }

    private func open() throws {
        store = try LocalStore.open(container: StoreContainer(rootURL: root.appendingPathComponent("store")), userID: userID)
        engine = try SyncEngine(store: store, transport: OfflineTransport(), platform: .mac, deviceName: "Capture Mac")
    }

    /// The app quits (the open draft is written, the panel goes) and starts again.
    private func restart() async throws {
        for controller in controllers { controller.flushBeforeExit() }
        signedOut = true
        for controller in controllers { controller.accountChanged() }
        await engine.stop()
        try store.close()
        try open()
        signedOut = false
    }

    private func controller(clipboard: QuickCaptureClipboard? = nil) async -> QuickCaptureController {
        let source = clipboard ?? .pasteboard(pasteboard)
        let counting = QuickCaptureClipboard(access: source.access) { [unowned self] in
            reads += 1
            return source.read()
        }
        let controller = QuickCaptureController(engine: { [unowned self] in signedOut ? nil : engine }, clipboard: counting)
        controllers.append(controller)
        controller.accountChanged()
        await controller.settle()
        return controller
    }

    private func openPanel(_ controller: QuickCaptureController, _ mode: QuickCaptureDraft.Mode) async throws
        -> QuickCaptureModel
    {
        controller.open(mode)
        await controller.settle()
        return try XCTUnwrap(controller.session?.model, "the panel shows the draft")
    }

    // MARK: - Reads

    func testPasteboardIsReadOnlyOnOpen() async throws {
        let png = Self.png(width: 6, height: 4)
        pasteboard.clearContents()
        pasteboard.setData(png, forType: .png)
        let controller = await controller()
        XCTAssertEqual(reads, 0, "nothing reads the clipboard before the panel opens")

        let model = try await openPanel(controller, .capture)
        XCTAssertEqual(reads, 1)
        XCTAssertEqual(model.draft.clipboard, .read)
        XCTAssertEqual(model.draft.clips.map(\.kind), [.image])
        XCTAssertTrue(model.draft.saveClipboard, "Save clipboard is on when the clipboard has content")
        let panel = try XCTUnwrap(controller.panel)
        XCTAssertTrue(panel.styleMask.contains(.nonactivatingPanel), "the app in front stays active")
        XCTAssertEqual(panel.level, .floating)
        XCTAssertTrue(panel.isVisible)

        // The clipboard changes while the panel is open: nothing reads it again.
        pasteboard.clearContents()
        pasteboard.setString("copied later", forType: .string)
        controller.open(.capture)
        controller.open(.note)
        await controller.settle()
        XCTAssertTrue(controller.session?.model === model, "a second press brings the same panel to the front")
        model.draft.note = "Kitchen tiles"
        await model.flush()
        let saved = await model.save()
        XCTAssertTrue(saved)
        XCTAssertEqual(reads, 1)

        let item = try await engine.row(.items, id: model.draft.id)
        XCTAssertEqual(item?["type"], .string("image"))
        XCTAssertEqual(item?["body_md"], .string("Kitchen tiles"))
        let original = try await assets(of: model.draft.id).first { $0["role"] == .string("original") }
        XCTAssertEqual(original?["sha256"], .string(Self.sha256(png)), "the bytes from when the panel opened")
        XCTAssertEqual(original?["acquisition"], .string("import"))
        try await waitUntil("the panel closes", timeout: 5) { controller.panel == nil }

        // Quick note never reads the clipboard.
        let note = try await openPanel(controller, .note)
        XCTAssertEqual(note.draft.clipboard, .notRead)
        XCTAssertEqual(note.draft.clips, [])
        XCTAssertEqual(reads, 1)
        await note.cancel()
    }

    func testEmptyAndDeniedClipboardStillTakeANote() async throws {
        let controller = await controller()
        let empty = try await openPanel(controller, .capture)
        XCTAssertEqual(empty.draft.clipboard, .empty)
        XCTAssertFalse(empty.canSave, "nothing to save yet")
        empty.draft.note = "Idea"
        XCTAssertTrue(empty.canSave)
        await empty.cancel()
        try await waitUntil("the panel closes", timeout: 5) { controller.panel == nil }

        let denying = await self.controller(clipboard: QuickCaptureClipboard(access: { .denied }, read: { .denied }))
        let denied = try await openPanel(denying, .capture)
        XCTAssertEqual(denied.draft.clipboard, .denied, "the panel says that macOS did not let Saver read")
        denied.draft.note = "Still saved"
        let saved = await denied.save()
        XCTAssertTrue(saved)
        let item = try await engine.row(.items, id: denied.draft.id)
        XCTAssertEqual(item?["type"], .string("note"))
    }

    // MARK: - Cancel

    func testCancelAndEscapeCreateNothing() async throws {
        let file = root.appendingPathComponent("Floor plan.pdf")
        try Data("%PDF-1.4 plan".utf8).write(to: file)
        pasteboard.clearContents()
        pasteboard.writeObjects([file as NSURL])
        let controller = await controller()
        let model = try await openPanel(controller, .capture)
        XCTAssertEqual(model.draft.clips.map(\.name), ["Floor plan.pdf"])
        let folder = model.drafts.folder(model.draft.id)
        let copy = folder.appendingPathComponent("files/0/Floor plan.pdf")
        XCTAssertEqual(try Data(contentsOf: copy), Data("%PDF-1.4 plan".utf8), "the draft keeps a copy")
        XCTAssertEqual(try draftKinds(), ["quick_capture"], "the draft is in the database before the user types")
        model.draft.note = "Check the hallway"
        model.draft.tags = "home"
        await model.flush()
        XCTAssertEqual(try draftBody(model.draft.id), "Check the hallway")
        XCTAssertEqual(try itemCount(), 0, "a draft is not an item")
        let outboxBefore = try await engine.outbox()
        XCTAssertEqual(outboxBefore.count, 0, "drafts never sync")

        let panel = try XCTUnwrap(controller.panel)
        panel.sendEvent(Self.escape(in: panel))
        try await waitUntil("Escape closes the panel", timeout: 5) { controller.panel == nil }
        XCTAssertEqual(model.outcome, .cancelled)
        XCTAssertEqual(try itemCount(), 0)
        let outbox = try await engine.outbox()
        XCTAssertEqual(outbox.count, 0)
        XCTAssertEqual(try draftKinds(), [])
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.path), "the copies go with the draft")
        XCTAssertTrue(FileManager.default.fileExists(atPath: file.path), "the original is not touched")

        // The Cancel button does the same.
        let second = try await openPanel(controller, .note)
        second.draft.note = "Never mind"
        controller.session?.onCancel()
        try await waitUntil("Cancel closes the panel", timeout: 5) { controller.panel == nil }
        XCTAssertEqual(second.outcome, .cancelled)

        // Nothing comes back after a restart either.
        try await restart()
        let after = await self.controller()
        XCTAssertNil(after.panel)
        XCTAssertEqual(try itemCount(), 0)
    }

    // MARK: - Save

    func testSaveCreatesExactlyOneItem() async throws {
        let collection = EntityID()
        try await engine.write(.collections, id: collection, fields: ["name": .string("Apartment"), "sort_key": .string("a0")])
        let link = NSPasteboardItem()
        link.setString("https://example.com/lamp", forType: .URL)
        link.setString("Brass lamp", forType: NSPasteboard.PasteboardType("public.url-name"))
        pasteboard.clearContents()
        pasteboard.writeObjects([link])
        let controller = await controller()
        let model = try await openPanel(controller, .capture)
        XCTAssertEqual(model.collections.map(\.id), [collection], "the destination picker lists the collections")
        model.draft.note = "For the **hallway**"
        model.draft.tags = "lighting, Lighting, home"
        model.draft.collectionID = collection

        let saved = await model.save()
        XCTAssertTrue(saved)
        XCTAssertEqual(model.outcome, .saved([model.draft.id]))
        XCTAssertEqual(try itemCount(), 1)
        let item = try await engine.row(.items, id: model.draft.id)
        XCTAssertEqual(item?["type"], .string("link"))
        XCTAssertEqual(item?["source_url"], .string("https://example.com/lamp"))
        XCTAssertEqual(item?["source_title"], .string("Brass lamp"))
        XCTAssertEqual(item?["captured_by"], .string("import"))
        XCTAssertEqual(item?["body_md"], .string("For the **hallway**"))
        let tags = try await engine.rows(.itemTags).compactMap { $0["tag"]?.stringValue }
        XCTAssertEqual(tags.sorted(), ["home", "lighting"])
        let memberships = try await engine.rows(.itemCollections)
        XCTAssertEqual(memberships.map { $0["collection_id"] }, [.string(collection.string)])
        XCTAssertEqual(try draftKinds(), [], "the draft went with the Save")
        try await waitUntil("the panel closes", timeout: 5) { controller.panel == nil }

        // A second Save of the same draft (a retry) makes no second item and no second ops.
        let outbox = try await engine.outbox().count
        let again = try await model.drafts.save(model.draft)
        XCTAssertEqual(again, [model.draft.id])
        XCTAssertEqual(try itemCount(), 1)
        let after = try await engine.outbox().count
        XCTAssertEqual(after, outbox)

        // A saved draft does not reopen after a restart.
        try await restart()
        let next = await self.controller()
        XCTAssertNil(next.panel)
        XCTAssertEqual(try itemCount(), 1)
    }

    func testQuickNoteSavesOneNote() async throws {
        let controller = await controller()
        let model = try await openPanel(controller, .note)
        XCTAssertFalse(model.canSave, "a blank note is not saved")
        model.draft.note = "# Call the framer\n- oak"
        let saved = await model.save()
        XCTAssertTrue(saved)
        let item = try await engine.row(.items, id: model.draft.id)
        XCTAssertEqual(item?["type"], .string("note"))
        XCTAssertEqual(item?["captured_by"], .string("mac"))
        XCTAssertEqual(item?["body_md"], .string("# Call the framer\n- oak"))
        XCTAssertEqual(item?["title"] ?? .null, .null, "no title is made up")
        let assets = try await assets(of: model.draft.id)
        XCTAssertEqual(assets.count, 0)
        XCTAssertEqual(try itemCount(), 1)
    }

    func testTextClipboardKeepsTheNoteAfterTheText() async throws {
        pasteboard.clearContents()
        pasteboard.setString("Oak, 2 m", forType: .string)
        let controller = await controller()
        let model = try await openPanel(controller, .capture)
        XCTAssertEqual(model.draft.clips.map(\.kind), [.text])
        model.draft.note = "Ask for a quote"
        let saved = await model.save()
        XCTAssertTrue(saved)
        let item = try await engine.row(.items, id: model.draft.id)
        XCTAssertEqual(item?["type"], .string("text"))
        XCTAssertEqual(item?["body_md"], .string("Oak, 2 m\n\nAsk for a quote"))
        XCTAssertEqual(try itemCount(), 1)
    }

    func testClipboardOffSavesOnlyTheNote() async throws {
        pasteboard.clearContents()
        pasteboard.setString("account number 1234", forType: .string)
        let controller = await controller()
        let model = try await openPanel(controller, .capture)
        model.draft.saveClipboard = false
        XCTAssertFalse(model.canSave, "with Save clipboard off, an empty note saves nothing")
        model.draft.note = "Only this"
        let saved = await model.save()
        XCTAssertTrue(saved)
        XCTAssertEqual(try itemCount(), 1)
        let item = try await engine.row(.items, id: model.draft.id)
        XCTAssertEqual(item?["type"], .string("note"))
        XCTAssertEqual(item?["body_md"], .string("Only this"))
    }

    func testEachCopiedFileBecomesOneItem() async throws {
        let png = Self.png(width: 3, height: 3)
        let image = root.appendingPathComponent("swatch.png")
        let text = root.appendingPathComponent("notes.txt")
        let folder = root.appendingPathComponent("Samples", isDirectory: true)
        try png.write(to: image)
        try Data("measurements".utf8).write(to: text)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        pasteboard.clearContents()
        pasteboard.writeObjects([image as NSURL, text as NSURL, folder as NSURL])
        let controller = await controller()
        let model = try await openPanel(controller, .capture)
        XCTAssertEqual(model.draft.clips.map(\.name), ["swatch.png", "notes.txt"])
        XCTAssertEqual(model.draft.skipped, ["Samples"], "a folder is named as not included")
        XCTAssertEqual(model.draft.clips.first?.itemID, model.draft.id)
        model.draft.tags = "samples"
        let saved = await model.save()
        XCTAssertTrue(saved)
        XCTAssertEqual(try itemCount(), 2)
        let ids = model.draft.clips.map(\.itemID)
        let first = try await engine.row(.items, id: ids[0])
        let second = try await engine.row(.items, id: ids[1])
        XCTAssertEqual(first?["type"], .string("image"))
        XCTAssertEqual(first?["title"], .string("swatch.png"))
        XCTAssertEqual(second?["type"], .string("file"))
        XCTAssertEqual(second?["title"], .string("notes.txt"))
        let bytes = try await assets(of: ids[1]).first?["sha256"]
        XCTAssertEqual(bytes, .string(Self.sha256(Data("measurements".utf8))), "original bytes")
        let tags = try await engine.rows(.itemTags)
        XCTAssertEqual(tags.count, 2, "the tag goes on each item")
    }

    // MARK: - Restart

    func testDraftSurvivesARestart() async throws {
        let collection = EntityID()
        try await engine.write(.collections, id: collection, fields: ["name": .string("Bathroom"), "sort_key": .string("a0")])
        let png = Self.png(width: 5, height: 5)
        pasteboard.clearContents()
        pasteboard.setData(png, forType: .png)
        let first = await controller()
        let model = try await openPanel(first, .capture)
        let draftID = model.draft.id
        model.draft.tags = "tile"
        model.draft.collectionID = collection
        // The app quits before the delayed write: the quit handler writes it.
        model.draft.note = "Blue tiles"

        try await restart()
        pasteboard.clearContents()
        pasteboard.setString("something else", forType: .string)
        let second = await controller()
        let reopened = try XCTUnwrap(second.session?.model, "the unfinished draft opens again")
        XCTAssertEqual(reopened.draft.id, draftID)
        XCTAssertEqual(reopened.draft.note, "Blue tiles")
        XCTAssertEqual(reopened.draft.tags, "tile")
        XCTAssertEqual(reopened.draft.collectionID, collection)
        XCTAssertEqual(reopened.draft.clips.map(\.kind), [.image])
        XCTAssertNotNil(reopened.image(reopened.draft.clips[0]), "the copied image is still there")
        XCTAssertEqual(reads, 1, "reopening a draft does not read the clipboard")
        XCTAssertTrue(second.panel?.isVisible ?? false)
        XCTAssertEqual(try itemCount(), 0)

        let saved = await reopened.save()
        XCTAssertTrue(saved)
        let item = try await engine.row(.items, id: draftID)
        XCTAssertEqual(item?["type"], .string("image"))
        XCTAssertEqual(item?["body_md"], .string("Blue tiles"))
        let original = try await assets(of: draftID).first { $0["role"] == .string("original") }
        XCTAssertEqual(original?["sha256"], .string(Self.sha256(png)))
        let memberships = try await engine.rows(.itemCollections)
        XCTAssertEqual(memberships.map { $0["collection_id"] }, [.string(collection.string)])
    }

    // MARK: - Helpers

    private func assets(of itemID: EntityID) async throws -> [JSONMap] {
        try await engine.rows(.assets).filter { $0["item_id"] == .string(itemID.string) }
    }

    private func itemCount() throws -> Int {
        try store.pool.read { db in try Int.fetchOne(db, sql: "SELECT count(*) FROM items") ?? 0 }
    }

    private func draftKinds() throws -> [String] {
        try store.pool.read { db in try String.fetchAll(db, sql: "SELECT kind FROM drafts") }
    }

    private func draftBody(_ id: EntityID) throws -> String? {
        try store.pool.read { db in try Draft.fetchOne(db, key: id)?.body }
    }

    private static func escape(in window: NSWindow) -> NSEvent {
        NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber, context: nil, characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}",
            isARepeat: false, keyCode: UInt16(kVK_Escape))!
    }

    static func png(width: Int, height: Int) -> Data {
        let context = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.setFillColor(CGColor(red: 0.2, green: 0.4, blue: 0.8, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let output = NSMutableData()
        let destination = CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, context.makeImage()!, nil)
        CGImageDestinationFinalize(destination)
        return output as Data
    }

    static func sha256(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }
}
