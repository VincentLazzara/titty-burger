import AppKit
import CoreGraphics
import GRDB
import ImageIO
import SaverCore
import XCTest

@testable import SaverMac

/// WP-2.22 (CAP-04, CAP-06, CAP-09, TEST-02, TEST-15): the Mac region snip.
/// - Rectangle math across displays (negative origins, a display above the main one) and scale factors.
/// - The captured image has exactly the selection's pixel size, through the draft to the saved asset;
///   a wrong-size image saves nothing.
/// - Cancel saves nothing; Save makes one `snip` item; a draft survives a restart.
/// - Screen Recording: explain first, then denied with retry.
/// The capture is a fake that answers like `SCScreenshotManager` (an image of the configured size),
/// because hosted tests have no Screen Recording permission. `testRealCaptureSize` uses
/// ScreenCaptureKit when the permission is on and is skipped otherwise.
@MainActor
final class MacSnipTests: XCTestCase {
    /// A 14-inch MacBook Pro (scaled), an external 1x display to its right and lower, and a 2x
    /// display above and to the left (negative x).
    private let main = SnipDisplay(id: 1, frame: CGRect(x: 0, y: 0, width: 1512, height: 982), scale: 2)
    private let right = SnipDisplay(id: 2, frame: CGRect(x: 1512, y: -200, width: 1920, height: 1080), scale: 1)
    private let aboveLeft = SnipDisplay(id: 3, frame: CGRect(x: -2560, y: 982, width: 2560, height: 1440), scale: 2)

    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var userID: EntityID!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("MacSnip-\(UUID().uuidString)")
        userID = EntityID()
        try open()
    }

    override func tearDown() async throws {
        try? store?.close()
        try? FileManager.default.removeItem(at: root)
    }

    private func open() throws {
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: userID)
        engine = try SyncEngine(store: store, transport: OfflineTransport(), platform: .mac, deviceName: "Snip Mac")
    }

    private var drafts: SnipDrafts { SnipDrafts(engine: engine) }

    // MARK: - Rectangle math

    func testRegionOnMainRetinaDisplay() throws {
        let selection = SnipGeometry.selection(from: CGPoint(x: 100, y: 800), to: CGPoint(x: 300, y: 700), on: main)
        XCTAssertEqual(selection, CGRect(x: 100, y: 700, width: 200, height: 100))
        let region = try XCTUnwrap(SnipGeometry.region(for: selection, on: main))
        // Display-local, top-left origin: y = 982 - 800.
        XCTAssertEqual(region.sourceRect, CGRect(x: 100, y: 182, width: 200, height: 100))
        XCTAssertEqual(region.pixelWidth, 400)
        XCTAssertEqual(region.pixelHeight, 200)
        XCTAssertEqual(region.displayID, 1)
        XCTAssertEqual(region.selection, selection)
        // Every drag direction gives the same rectangle.
        for (start, end) in [
            (CGPoint(x: 300, y: 700), CGPoint(x: 100, y: 800)), (CGPoint(x: 100, y: 700), CGPoint(x: 300, y: 800)),
            (CGPoint(x: 300, y: 800), CGPoint(x: 100, y: 700)),
        ] {
            XCTAssertEqual(SnipGeometry.selection(from: start, to: end, on: main), selection)
        }
    }

    func testRegionOnSecondaryDisplays() throws {
        // The 1x display to the right; its top is at 880 in AppKit coordinates.
        let onRight = SnipGeometry.selection(from: CGPoint(x: 1612, y: 780), to: CGPoint(x: 1812, y: 580), on: right)
        let rightRegion = try XCTUnwrap(SnipGeometry.region(for: onRight, on: right))
        XCTAssertEqual(rightRegion.sourceRect, CGRect(x: 100, y: 100, width: 200, height: 200))
        XCTAssertEqual([rightRegion.pixelWidth, rightRegion.pixelHeight], [200, 200])
        XCTAssertEqual(rightRegion.displayID, 2)

        // The 2x display above the main one, at negative x; its top is at 982 + 1440.
        let above = SnipGeometry.selection(from: CGPoint(x: -2460, y: 2300), to: CGPoint(x: -2360, y: 2200), on: aboveLeft)
        let aboveRegion = try XCTUnwrap(SnipGeometry.region(for: above, on: aboveLeft))
        XCTAssertEqual(aboveRegion.sourceRect, CGRect(x: 100, y: 122, width: 100, height: 100))
        XCTAssertEqual([aboveRegion.pixelWidth, aboveRegion.pixelHeight], [200, 200])
    }

    func testDragOffTheDisplayIsClampedToIt() throws {
        // From the main display onto the right one: the selection stays on the main display.
        let selection = SnipGeometry.selection(from: CGPoint(x: 1400, y: 500), to: CGPoint(x: 1700, y: 400), on: main)
        XCTAssertEqual(selection, CGRect(x: 1400, y: 400, width: 112, height: 100))
        let region = try XCTUnwrap(SnipGeometry.region(for: selection, on: main))
        XCTAssertEqual(region.sourceRect, CGRect(x: 1400, y: 482, width: 112, height: 100))
        XCTAssertEqual([region.pixelWidth, region.pixelHeight], [224, 200])
        // Past every edge: the whole display.
        let all = SnipGeometry.selection(from: CGPoint(x: -50, y: -50), to: CGPoint(x: 5000, y: 5000), on: main)
        let whole = try XCTUnwrap(SnipGeometry.region(for: all, on: main))
        XCTAssertEqual(whole.sourceRect, CGRect(x: 0, y: 0, width: 1512, height: 982))
        XCTAssertEqual([whole.pixelWidth, whole.pixelHeight], [3024, 1964])
    }

    func testFractionalSelectionMovesOutToWholePixels() throws {
        // 2x: edges move out to the half-point grid.
        let retina = try XCTUnwrap(
            SnipGeometry.region(for: CGRect(x: 10.25, y: 20.25, width: 40.35, height: 40.35), on: main))
        XCTAssertEqual(retina.sourceRect, CGRect(x: 10, y: 921, width: 41, height: 41))
        XCTAssertEqual([retina.pixelWidth, retina.pixelHeight], [82, 82])
        XCTAssertEqual(retina.selection, CGRect(x: 10, y: 20, width: 41, height: 41))
        // 1x: edges move out to whole points.
        let plain = try XCTUnwrap(
            SnipGeometry.region(for: CGRect(x: 1612.4, y: 600.4, width: 88.2, height: 100.2), on: right))
        XCTAssertEqual(plain.sourceRect, CGRect(x: 100, y: 179, width: 89, height: 101))
        XCTAssertEqual([plain.pixelWidth, plain.pixelHeight], [89, 101])
        // A half point on 2x is already on the grid: nothing moves.
        let exact = try XCTUnwrap(SnipGeometry.region(for: CGRect(x: 10.5, y: 10.5, width: 20.5, height: 20), on: main))
        XCTAssertEqual(exact.sourceRect, CGRect(x: 10.5, y: 951.5, width: 20.5, height: 20))
        XCTAssertEqual([exact.pixelWidth, exact.pixelHeight], [41, 40])
        // The source rectangle times the scale is always the pixel size.
        for region in [retina, plain, exact] {
            let scale: CGFloat = region.displayID == 2 ? 1 : 2
            XCTAssertEqual(region.sourceRect.width * scale, CGFloat(region.pixelWidth))
            XCTAssertEqual(region.sourceRect.height * scale, CGFloat(region.pixelHeight))
        }
    }

    func testClickIsNoSelection() {
        let click = SnipGeometry.selection(from: CGPoint(x: 100, y: 100), to: CGPoint(x: 102, y: 101), on: main)
        XCTAssertNil(SnipGeometry.region(for: click, on: main))
        XCTAssertNil(SnipGeometry.region(for: CGRect(x: 100, y: 100, width: 300, height: 3), on: main))
    }

    func testDisplayLookupAndCoreGraphicsPoints() {
        let displays = [main, right, aboveLeft]
        XCTAssertEqual(SnipGeometry.display(containing: CGPoint(x: 10, y: 10), in: displays)?.id, 1)
        XCTAssertEqual(SnipGeometry.display(containing: CGPoint(x: 2000, y: -100), in: displays)?.id, 2)
        XCTAssertEqual(SnipGeometry.display(containing: CGPoint(x: -1000, y: 2000), in: displays)?.id, 3)
        XCTAssertNil(SnipGeometry.display(containing: CGPoint(x: 1000, y: -100), in: displays))
        // Core Graphics: origin at the top-left of the main display, y down.
        XCTAssertEqual(SnipGeometry.coreGraphicsPoint(CGPoint(x: 100, y: 900), mainHeight: 982), CGPoint(x: 100, y: 82))
        XCTAssertEqual(SnipGeometry.coreGraphicsPoint(CGPoint(x: -100, y: 2000), mainHeight: 982), CGPoint(x: -100, y: -1018))
    }

    // MARK: - Source

    func testSourceIsTheWindowUnderTheSelection() {
        let own = ProcessInfo.processInfo.processIdentifier
        let windows = [
            SnipWindowInfo(ownerPID: own, ownerName: "Saver", title: "Snip", layer: 0, bounds: CGRect(x: 0, y: 0, width: 2000, height: 2000)),
            SnipWindowInfo(ownerPID: 10, ownerName: "Window Server", title: "Menubar", layer: 25, bounds: CGRect(x: 0, y: 0, width: 2000, height: 30)),
            SnipWindowInfo(ownerPID: 11, ownerName: "Preview", title: "lamp.png", layer: 0, bounds: CGRect(x: 500, y: 500, width: 100, height: 100)),
            SnipWindowInfo(ownerPID: 12, ownerName: "Safari", title: "Lamp shop", layer: 0, bounds: CGRect(x: 0, y: 0, width: 1000, height: 800)),
        ]
        let source = SnipSourceReader.source(at: CGPoint(x: 10, y: 10), windows: windows, ownPID: own, frontApp: "Notes")
        XCTAssertEqual(source, SnipSource(appName: "Safari", windowTitle: "Lamp shop"))
        XCTAssertEqual(source.title, "Safari — Lamp shop")
        let nothing = SnipSourceReader.source(at: CGPoint(x: 5000, y: 5000), windows: windows, ownPID: own, frontApp: "Notes")
        XCTAssertEqual(nothing.title, "Notes")
        XCTAssertEqual(SnipSource(appName: "Finder", windowTitle: "Finder").title, "Finder")
        XCTAssertEqual(SnipSource(appName: "Safari", windowTitle: "  ").title, "Safari")
        XCTAssertNil(SnipSource(appName: nil, windowTitle: nil).title)
    }

    // MARK: - Capture size

    func testCapturedImageSizeMatchesTheSelection() async throws {
        let cases: [(SnipDisplay, CGPoint, CGPoint)] = [
            (main, CGPoint(x: 100.25, y: 800), CGPoint(x: 333.6, y: 650.4)),
            (right, CGPoint(x: 1612.4, y: 780), CGPoint(x: 1900, y: 501)),
            (aboveLeft, CGPoint(x: -2460, y: 2300), CGPoint(x: -2000.5, y: 2001)),
        ]
        for (display, start, end) in cases {
            let selection = SnipGeometry.selection(from: start, to: end, on: display)
            let region = try XCTUnwrap(SnipGeometry.region(for: selection, on: display))
            let capturer = FakeCapturer()
            let draft = try await SnipFlow.makeDraft(
                region, overlays: [41, 42], source: SnipSource(appName: "Preview", windowTitle: "lamp.png"),
                capturer: capturer, drafts: drafts)
            let request = try XCTUnwrap(capturer.requests.first)
            XCTAssertEqual(request.excludedWindowIDs, [41, 42])
            XCTAssertEqual(request.region.sourceRect, region.sourceRect)
            XCTAssertEqual([draft.width, draft.height], [region.pixelWidth, region.pixelHeight])
            XCTAssertEqual(try Self.pixelSize(of: drafts.imageURL(draft)), [region.pixelWidth, region.pixelHeight])

            let itemID = try await drafts.save(draft)
            let assets = try await engine.rows(.assets).filter { $0["item_id"] == .string(itemID.string) }
            let screenshot = try XCTUnwrap(assets.first { $0["role"] == .string("screenshot") })
            XCTAssertEqual(screenshot["width"], .number(Double(region.pixelWidth)))
            XCTAssertEqual(screenshot["height"], .number(Double(region.pixelHeight)))
            guard case let .string(sha) = screenshot["sha256"] else { return XCTFail("no sha256") }
            XCTAssertEqual(try Self.pixelSize(of: store.blobURL(sha256: sha)), [region.pixelWidth, region.pixelHeight])
        }
    }

    func testWrongSizeImageSavesNothing() async throws {
        let region = try XCTUnwrap(SnipGeometry.region(for: CGRect(x: 0, y: 0, width: 100, height: 50), on: main))
        let capturer = FakeCapturer()
        capturer.sizeOverride = (100, 50)  // points, not pixels
        do {
            _ = try await SnipFlow.makeDraft(
                region, overlays: [], source: SnipSource(appName: "Safari", windowTitle: nil), capturer: capturer,
                drafts: drafts)
            XCTFail("a wrong-size image was accepted")
        } catch let error as SnipCaptureError {
            XCTAssertEqual(error, .wrongSize(width: 100, height: 50))
        }
        try await assertNothingSaved()
    }

    func testEncoderRejectsAnImageOfAnotherSize() throws {
        let region = try XCTUnwrap(SnipGeometry.region(for: CGRect(x: 0, y: 0, width: 100, height: 50), on: main))
        XCTAssertThrowsError(try ScreenCaptureKitCapturer.encode(Self.image(width: 100, height: 50), expecting: region)) {
            XCTAssertEqual($0 as? SnipCaptureError, .wrongSize(width: 100, height: 50))
        }
        let image = try ScreenCaptureKitCapturer.encode(Self.image(width: 200, height: 100), expecting: region)
        XCTAssertEqual([image.width, image.height], [200, 100])
    }

    func testOverlayMissingFromTheContentHidesOverlaysAndCapturesAgain() async throws {
        let region = try XCTUnwrap(SnipGeometry.region(for: CGRect(x: 0, y: 0, width: 100, height: 50), on: main))
        let capturer = FakeCapturer()
        capturer.failFirstWith = .overlayNotListed
        let hidden = Counter()
        let image = try await SnipFlow.capture(region, overlays: [7], capturer: capturer) { hidden.value += 1 }
        XCTAssertEqual(hidden.value, 1)
        XCTAssertEqual(capturer.requests.map(\.excludedWindowIDs), [[7], []])
        XCTAssertEqual([image.width, image.height], [200, 100])
    }

    /// Runs only when this test host has Screen Recording permission (never asked from a test).
    func testRealCaptureSize() async throws {
        guard CGPreflightScreenCaptureAccess() else { throw XCTSkip("Screen Recording is off for the test host") }
        let screen = try XCTUnwrap(NSScreen.screens.first)
        let display = try XCTUnwrap(SnipOverlay.display(of: screen))
        let selection = CGRect(x: screen.frame.minX + 10.25, y: screen.frame.minY + 20, width: 120, height: 61.5)
        let region = try XCTUnwrap(SnipGeometry.region(for: selection, on: display))
        let image = try await ScreenCaptureKitCapturer().capture(SnipCaptureRequest(region: region, excludedWindowIDs: []))
        XCTAssertEqual([image.width, image.height], [region.pixelWidth, region.pixelHeight])
        XCTAssertEqual(try Self.pixelSize(ofData: image.png), [region.pixelWidth, region.pixelHeight])
    }

    // MARK: - Overlay and panels

    /// The overlay on the real displays: one non-activating panel per display above other apps;
    /// a drag in window coordinates reports the region of that display; Escape reports none.
    func testOverlayDragReportsTheRegionAndEscapeCancels() throws {
        let overlay = SnipOverlay()
        var results: [SnipRegion?] = []
        overlay.onFinish = { results.append($0) }
        overlay.show()
        defer { overlay.close() }
        let panels = NSApp.windows.compactMap { $0 as? SnipOverlayPanel }.filter(\.isVisible)
        XCTAssertEqual(panels.count, NSScreen.screens.count)
        XCTAssertEqual(overlay.windowIDs.count, NSScreen.screens.count)
        XCTAssertTrue(overlay.windowIDs.allSatisfy { $0 > 0 })
        for panel in panels {
            XCTAssertEqual(panel.level, .screenSaver)
            XCTAssertTrue(panel.styleMask.contains(.nonactivatingPanel))
            XCTAssertTrue(panel.canBecomeKey)
        }

        let screen = try XCTUnwrap(NSScreen.screens.first)
        let display = try XCTUnwrap(SnipOverlay.display(of: screen))
        let panel = try XCTUnwrap(panels.first { $0.frame == screen.frame })
        let view = try XCTUnwrap(panel.contentView)
        // Window coordinates: the panel covers the screen, so they are offsets from its origin.
        view.mouseDown(with: try Self.mouse(.leftMouseDown, at: CGPoint(x: 40, y: 300), in: panel))
        view.mouseDragged(with: try Self.mouse(.leftMouseDragged, at: CGPoint(x: 100, y: 260), in: panel))
        view.mouseUp(with: try Self.mouse(.leftMouseUp, at: CGPoint(x: 160.25, y: 220), in: panel))
        let expected = SnipGeometry.region(
            for: CGRect(x: screen.frame.minX + 40, y: screen.frame.minY + 220, width: 120.25, height: 80), on: display)
        XCTAssertEqual(results, [expected])
        XCTAssertEqual(expected?.pixelWidth, Int((120.25 * display.scale).rounded(.up)))

        // A second overlay: Escape ends it with no region.
        let second = SnipOverlay()
        var cancelled: [SnipRegion?] = []
        second.onFinish = { cancelled.append($0) }
        second.show()
        defer { second.close() }
        let escape = try XCTUnwrap(
            NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
                characters: "\u{1b}", charactersIgnoringModifiers: "\u{1b}", isARepeat: false, keyCode: 53))
        let secondPanel = try XCTUnwrap(
            NSApp.windows.compactMap { $0 as? SnipOverlayPanel }.first { $0.isVisible && !panels.contains($0) })
        secondPanel.contentView?.keyDown(with: escape)
        XCTAssertEqual(cancelled, [nil])
    }

    func testPreviewPanelShowsTheDraft() async throws {
        let draft = try await makeDraft()
        var finished: [Bool] = []
        let model = SnipPreviewModel(draft: draft, drafts: drafts, collections: []) { finished.append($0) }
        XCTAssertEqual(model.image.map { [$0.representations.first?.pixelsWide, $0.representations.first?.pixelsHigh] }, [400, 200])
        let panel = SnipPanel(title: "Snip", content: SnipPreviewView(model: model))
        defer { panel.close() }
        XCTAssertTrue(panel.styleMask.contains(.nonactivatingPanel))
        XCTAssertFalse(panel.hidesOnDeactivate)
        XCTAssertGreaterThanOrEqual(panel.contentLayoutRect.width, 500)
        await model.cancel()
        XCTAssertEqual(finished, [false])
        try await assertNothingSaved()
    }

    // MARK: - Draft, Cancel and Save

    func testCancelSavesNothing() async throws {
        let draft = try await makeDraft()
        let rows = try await store.pool.read { db in try Draft.fetchAll(db) }
        XCTAssertEqual(rows.map(\.id), [draft.id])
        XCTAssertEqual(rows.first?.kind, .snip)
        XCTAssertEqual(rows.first?.assetRefs, [draft.sha256])
        XCTAssertTrue(FileManager.default.fileExists(atPath: drafts.imageURL(draft).path))
        // A draft is local only: no item and no outbox row.
        try await assertCount(.items, 0)
        let outbox = try await engine.outbox()
        XCTAssertEqual(outbox.count, 0)

        var edited = draft
        edited.caption = "Not this one"
        try await drafts.update(edited)
        try await drafts.discard(edited)
        try await assertNothingSaved()
    }

    func testSaveCreatesOneSnipItem() async throws {
        let collection = try await engine.createCollection(name: "Lighting")
        let outboxBefore = try await engine.outbox().count
        var draft = try await makeDraft()
        draft.caption = "  Brass arm, check the hinge  "
        draft.collectionID = collection
        draft.tags = "Lamps, lamps , Brass,,"
        let itemID = try await drafts.save(draft)
        XCTAssertEqual(itemID, draft.id)

        let items = try await engine.rows(.items)
        XCTAssertEqual(items.count, 1)
        let item = try XCTUnwrap(items.first)
        XCTAssertEqual(item["type"], .string("snip"))
        XCTAssertEqual(item["captured_by"], .string("mac"))
        XCTAssertEqual(item["source_title"], .string("Safari — Lamp shop"))
        XCTAssertNil(item["source_url"].flatMap { $0 == .null ? nil : $0 })
        guard case .string = item["dominant_color"] else { return XCTFail("no dominant color") }

        let assets = try await engine.rows(.assets)
        XCTAssertEqual(assets.count, 2)
        let screenshot = try XCTUnwrap(assets.first { $0["role"] == .string("screenshot") })
        XCTAssertEqual(screenshot["acquisition"], .string("screenshot"))
        XCTAssertEqual(screenshot["mime"], .string("image/png"))
        XCTAssertEqual(screenshot["bucket"], .string("originals"))
        XCTAssertEqual(item["cover_asset_id"], screenshot["id"])
        let thumbnail = try XCTUnwrap(assets.first { $0["role"] == .string("thumbnail") })
        XCTAssertEqual(thumbnail["width"], .number(400))
        XCTAssertEqual(thumbnail["height"], .number(200))

        let notes = try await engine.rows(.noteRevisions)
        XCTAssertEqual(notes.map { $0["body_md"] }, [.string("Brass arm, check the hinge")])
        let memberships = try await engine.rows(.itemCollections).filter { $0["deleted_at"] == nil || $0["deleted_at"] == .null }
        XCTAssertEqual(memberships.map { $0["collection_id"] }, [.string(collection.string)])
        let tags = try await engine.rows(.itemTags).compactMap { row -> String? in
            if case let .string(tag) = row["tag"] { tag } else { nil }
        }
        XCTAssertEqual(tags.sorted(), ["Brass", "Lamps"])

        // One op per row: item, two assets, cover, note, collection, two tags.
        let outboxAfter = try await engine.outbox().count
        XCTAssertGreaterThan(outboxAfter, outboxBefore)
        let uploads = try await engine.uploadQueue()
        XCTAssertEqual(uploads.count, 2)
        let draftRows = try await store.pool.read { db in try Draft.fetchAll(db) }
        XCTAssertTrue(draftRows.isEmpty)
        XCTAssertEqual(try contents(of: drafts.directory), [])
        XCTAssertEqual(try contents(of: store.stagingDirectory), [])
    }

    func testSaveWithoutCaptionOrDestination() async throws {
        let draft = try await makeDraft()
        try await drafts.save(draft)
        try await assertCount(.items, 1)
        try await assertCount(.noteRevisions, 0)
        try await assertCount(.itemCollections, 0)
        try await assertCount(.itemTags, 0)
    }

    func testNewDraftStartsInTheRememberedCollection() async throws {
        let inboxDraft = try await makeDraft()
        XCTAssertNil(inboxDraft.collectionID)
        let apartment = try await engine.createCollection(name: "Apartment")
        try await engine.rememberDestination(apartment)
        let draft = try await makeDraft()
        XCTAssertEqual(draft.collectionID, apartment)
        try await drafts.save(draft)
        try await assertCount(.itemCollections, 1)
    }

    func testDraftSurvivesARestart() async throws {
        let collection = try await engine.createCollection(name: "Lighting")
        var draft = try await makeDraft()
        draft.caption = "Hinge detail"
        draft.collectionID = collection
        draft.tags = "Brass"
        try await drafts.update(draft)

        try store.close()
        try open()
        let pending = try await drafts.pending()
        XCTAssertEqual(pending, [draft])
        XCTAssertEqual(try Self.pixelSize(of: drafts.imageURL(draft)), [400, 200])
    }

    func testPendingRemovesADraftWhoseSaveCommitted() async throws {
        let draft = try await makeDraft()
        let row = try await store.pool.read { db in try Draft.fetchOne(db, key: draft.id) }
        try await drafts.save(draft)
        // The app stopped after the commit and before the draft was removed.
        let image = try XCTUnwrap(capturedPNG)
        try FileManager.default.createDirectory(at: drafts.directory, withIntermediateDirectories: true)
        try image.write(to: drafts.imageURL(draft))
        try await store.pool.write { db in try row?.insert(db) }

        let pending = try await drafts.pending()
        XCTAssertEqual(pending, [])
        let rows = try await store.pool.read { db in try Draft.fetchAll(db) }
        XCTAssertTrue(rows.isEmpty)
        try await assertCount(.items, 1)
    }

    func testTagsAreSplitAndNormalizedOnce() {
        XCTAssertEqual(SnipDrafts.tags(in: " Lamps, lamps ,Brass ,, LAMPS,  "), ["Lamps", "Brass"])
        XCTAssertEqual(SnipDrafts.tags(in: ""), [])
    }

    func testCollectionChoicesListParentsThenSubcollections() async throws {
        let lighting = try await engine.createCollection(name: "Lighting")
        let desk = try await engine.createCollection(name: "Desk lamps", parentID: lighting)
        let chairs = try await engine.createCollection(name: "Chairs")
        let choices = try await drafts.collections()
        XCTAssertEqual(choices.map(\.id), [lighting, desk, chairs])
        XCTAssertEqual(choices.map(\.isSubcollection), [false, true, false])
    }

    // MARK: - Permission

    func testPermissionExplainsFirstThenReportsDenied() throws {
        let suite = "MacSnipTests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let granted = Counter()
        let requests = Counter()
        let access = ScreenRecordingAccess(
            isGranted: { granted.value > 0 },
            request: {
                requests.value += 1
                return granted.value > 0
            }, defaults: defaults)
        XCTAssertEqual(access.step(), .explain)
        XCTAssertFalse(access.ask())
        XCTAssertEqual(requests.value, 1)
        XCTAssertEqual(access.step(), .denied)
        granted.value = 1
        XCTAssertEqual(access.step(), .granted)
        // The messages come from the onboarding permission list (WP-2.11).
        XCTAssertFalse(MacPermission.screenRecording.reason.isEmpty)
        XCTAssertTrue(MacPermission.screenRecording.deniedMessage.contains("System Settings"))
        XCTAssertEqual(MacPermission.screenRecording.settingsURL.scheme, "x-apple.systempreferences")
    }

    // MARK: - Helpers

    private var capturedPNG: Data?

    private func makeDraft() async throws -> SnipDraft {
        let region = try XCTUnwrap(SnipGeometry.region(for: CGRect(x: 10, y: 10, width: 200, height: 100), on: main))
        let capturer = FakeCapturer()
        let draft = try await SnipFlow.makeDraft(
            region, overlays: [], source: SnipSource(appName: "Safari", windowTitle: "Lamp shop"), capturer: capturer,
            drafts: drafts)
        capturedPNG = try Data(contentsOf: drafts.imageURL(draft))
        return draft
    }

    private func assertNothingSaved(file: StaticString = #filePath, line: UInt = #line) async throws {
        let rows = try await store.pool.read { db in try Draft.fetchAll(db) }
        XCTAssertTrue(rows.isEmpty, "drafts", file: file, line: line)
        try await assertCount(.items, 0, file: file, line: line)
        try await assertCount(.assets, 0, file: file, line: line)
        let outbox = try await engine.outbox()
        XCTAssertEqual(outbox.count, 0, file: file, line: line)
        XCTAssertEqual(try contents(of: drafts.directory), [], file: file, line: line)
        XCTAssertEqual(try contents(of: store.blobsDirectory), [], file: file, line: line)
        XCTAssertEqual(try contents(of: store.stagingDirectory), [], file: file, line: line)
    }

    private func assertCount(
        _ entity: SyncEntity, _ expected: Int, file: StaticString = #filePath, line: UInt = #line
    ) async throws {
        let actual = try await engine.rows(entity).count
        XCTAssertEqual(actual, expected, entity.rawValue, file: file, line: line)
    }

    private static func mouse(_ type: NSEvent.EventType, at point: CGPoint, in window: NSWindow) throws -> NSEvent {
        try XCTUnwrap(
            NSEvent.mouseEvent(
                with: type, location: point, modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber,
                context: nil, eventNumber: 0, clickCount: 1, pressure: 1))
    }

    private func contents(of directory: URL) throws -> [String] {
        guard FileManager.default.fileExists(atPath: directory.path) else { return [] }
        return try FileManager.default.contentsOfDirectory(atPath: directory.path).sorted()
    }

    nonisolated static func image(width: Int, height: Int) -> CGImage {
        let context = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        context.setFillColor(CGColor(red: 0.8, green: 0.6, blue: 0.2, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        context.setFillColor(CGColor(red: 0.1, green: 0.2, blue: 0.7, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: max(1, width / 3), height: max(1, height / 3)))
        return context.makeImage()!
    }

    nonisolated static func pixelSize(of url: URL) throws -> [Int] {
        try pixelSize(ofData: Data(contentsOf: url))
    }

    nonisolated static func pixelSize(ofData data: Data) throws -> [Int] {
        let source = try XCTUnwrap(CGImageSourceCreateWithData(data as CFData, nil))
        let properties = try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
        return [properties[kCGImagePropertyPixelWidth] as? Int ?? -1, properties[kCGImagePropertyPixelHeight] as? Int ?? -1]
    }
}

@MainActor
private final class Counter {
    var value = 0
}

/// Answers like `SCScreenshotManager`: an image of the configured pixel size.
private final class FakeCapturer: SnipCapturer, @unchecked Sendable {
    var requests: [SnipCaptureRequest] = []
    var sizeOverride: (Int, Int)?
    var failFirstWith: SnipCaptureError?

    func capture(_ request: SnipCaptureRequest) async throws -> SnipImage {
        requests.append(request)
        if let error = failFirstWith {
            failFirstWith = nil
            throw error
        }
        let (width, height) = sizeOverride ?? (request.region.pixelWidth, request.region.pixelHeight)
        let image = MacSnipTests.image(width: width, height: height)
        let data = NSMutableData()
        let destination = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, image, nil)
        CGImageDestinationFinalize(destination)
        return SnipImage(png: data as Data, width: width, height: height)
    }
}
