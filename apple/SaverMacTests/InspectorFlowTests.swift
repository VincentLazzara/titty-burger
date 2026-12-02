import AppKit
import CryptoKit
import Foundation
import GRDB
import SaverCore
import SwiftUI
import XCTest

@testable import SaverMac

/// WP-2.2: the `InspectorUITests` steps without XCUITest (no Automation Mode). Fields shown per
/// type, in the model and in the rendered inspector; a batch edit changes every selected item
/// in one transaction; Edit > Copy and Quick Look hand out the named original. The last test
/// syncs a batch edit to another device on the local stack.
@MainActor
final class InspectorFlowTests: XCTestCase {
    private var seed: LibrarySeed!

    override func setUp() async throws {
        seed = try LibrarySeed()
    }

    override func tearDown() async throws {
        await seed.close()
    }

    // MARK: - Fixture

    /// One item per type. The image's original is on this Mac; the snip's screenshot and the
    /// file's PDF are on the server only; the product has no cover.
    private struct Fixture {
        var ids: [ItemType: EntityID] = [:]
        var originalBytes = Data()
        var collection = EntityID()
        var other = EntityID()
    }

    private func makeFixture() throws -> Fixture {
        let seed = seed!
        let png = try TestImage.png(width: 640, height: 400)
        let sha = SHA256.hash(data: png).map { String(format: "%02x", $0) }.joined()
        try png.write(to: seed.store.blobURL(sha256: sha))
        return try seed.store.pool.write { db in
            var fixture = Fixture()
            fixture.originalBytes = png
            for type in [ItemType.image, .snip, .file, .note, .text, .bookmark, .link, .product, .article, .video] {
                let id = EntityID()
                try seed.insertItem(
                    db, id: id, type: type, title: type == .file ? "Floor plan.pdf" : "My \(type.rawValue)",
                    body: [.note, .text, .image].contains(type) ? "Body of \(type.rawValue)" : nil,
                    domain: type == .note || type == .text ? nil : "example.com")
                fixture.ids[type] = id
            }
            let image = try Self.insertAsset(
                db, seed: seed, item: fixture.ids[.image]!, role: .original, acquisition: .pageLocal, mime: "image/png",
                width: 640, height: 400, bytes: Int64(png.count), sha: sha, sourceImageURL: "https://example.com/lamp.png")
            try db.execute(
                sql: "INSERT INTO local_asset_cache (asset_id, path, bytes, last_used_at) VALUES (?, ?, ?, ?)",
                arguments: [image, "blobs/\(sha)", png.count, seed.clock.now])
            try Self.insertAsset(
                db, seed: seed, item: fixture.ids[.snip]!, role: .screenshot, acquisition: .screenshot,
                mime: "image/png", width: 1200, height: 800, bytes: 90_000, sha: nil)
            try Self.insertAsset(
                db, seed: seed, item: fixture.ids[.file]!, role: .original, acquisition: .import,
                mime: "application/pdf", width: nil, height: nil, bytes: 250_000, sha: nil)
            fixture.collection = try seed.insertCollection(db, name: "Apartment", sortKey: "a")
            fixture.other = try seed.insertCollection(db, name: "Kitchen", sortKey: "b")
            try seed.insertMembership(db, item: fixture.ids[.image]!, collection: fixture.collection)
            try seed.insertTag(db, item: fixture.ids[.image]!, tag: "Walnut")
            try seed.insertTag(db, item: fixture.ids[.note]!, tag: "Hall")
            return fixture
        }
    }

    @discardableResult
    nonisolated private static func insertAsset(
        _ db: Database, seed: LibrarySeed, item: EntityID, role: AssetRole, acquisition: Acquisition, mime: String,
        width: Int?, height: Int?, bytes: Int64, sha: String?, sourceImageURL: String? = nil
    ) throws -> EntityID {
        let id = EntityID()
        let now = seed.clock.now
        let sha = sha ?? String(repeating: "a", count: 32) + id.string.replacingOccurrences(of: "-", with: "").prefix(32)
        try db.execute(
            sql: """
                INSERT INTO assets (id, created_at, updated_at, seq, item_id, role, acquisition, source_image_url, mime,
                    width, height, bytes, sha256, bucket, storage_path, state)
                VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploaded')
                """,
            arguments: [
                id, now, now, item, role, acquisition, sourceImageURL, mime, width, height, bytes, sha, role.bucket,
                "u/\(sha)",
            ])
        return id
    }

    private func snapshot(_ id: EntityID) throws -> ItemSnapshot {
        try XCTUnwrap(seed.library.contents.items.first { $0.id == id })
    }

    // MARK: - Fields per type

    func testFieldsShownPerType() async throws {
        let fixture = try makeFixture()
        await seed.library.reload()
        func fields(_ type: ItemType) throws -> Set<InspectorField> {
            Set(InspectorField.fields(for: try snapshot(fixture.ids[type]!)))
        }
        let always: Set<InspectorField> = [
            .title, .kind, .sync, .content, .tags, .collections, .favorite, .archived, .saved, .modified, .capturedBy,
        ]
        let fileRows: Set<InspectorField> = [.format, .size]
        XCTAssertEqual(
            try fields(.image),
            always.union(fileRows).union([.image, .acquisition, .dimensions, .source, .imageSource, .note]))
        XCTAssertEqual(try fields(.snip), always.union(fileRows).union([.image, .acquisition, .dimensions, .source, .note]))
        XCTAssertEqual(try fields(.file), always.union(fileRows).union([.filePreview, .source, .note]))
        XCTAssertEqual(try fields(.note), always.union([.text]))
        XCTAssertEqual(try fields(.text), always.union([.text]))
        for type in [ItemType.bookmark, .link, .article, .video] {
            XCTAssertEqual(try fields(type), always.union([.link, .note]), "\(type)")
        }
        XCTAssertEqual(try fields(.product), always.union([.source, .note]), "no cover: no image rows")

        // Labels: a screenshot is labeled as one; the image is a saved image.
        let image = try snapshot(fixture.ids[.image]!)
        let snip = try snapshot(fixture.ids[.snip]!)
        XCTAssertEqual(InspectorText.acquisition(try XCTUnwrap(image.primary)), "Saved image")
        XCTAssertEqual(InspectorText.acquisition(try XCTUnwrap(snip.primary)), "Screenshot")
        XCTAssertEqual(InspectorText.dimensions(try XCTUnwrap(image.primary)), "640 × 400 pixels")
        XCTAssertEqual(InspectorText.format(try XCTUnwrap(try snapshot(fixture.ids[.file]!).primary)), "PDF document")
    }

    func testRenderedInspectorShowsTheRowsOfEachType() async throws {
        let fixture = try makeFixture()
        await seed.library.reload()
        let host = GridHost(seed: seed)
        defer { host.close() }
        let context = LibraryContext(app: host.app, library: seed.library, browser: host.browser)
        for (type, id) in fixture.ids {
            host.browser.selection.click(id, .replace, order: host.browser.visibleIDs)
            let view = try XCTUnwrap(InspectorFeature().inspector(context))
            let shown = try render(view)
            for field in InspectorField.fields(for: try snapshot(id)) where field != .content {
                XCTAssertTrue(shown.contains(field.identifier), "\(type): \(field) is not on screen; shown: \(shown.sorted())")
            }
            XCTAssertTrue(shown.contains("detail.title"), "\(type)")
            XCTAssertTrue(shown.contains("detail.sync"), "\(type)")
            if type == .image {
                XCTAssertTrue(shown.contains("detail.image"), "the original that is here")
                XCTAssertTrue(shown.contains("detail.note"))
                XCTAssertTrue(shown.contains("inspector.tag.walnut"))
                XCTAssertTrue(shown.contains("inspector.collection.\(fixture.collection)"))
                XCTAssertTrue(shown.contains("inspector.copyOriginal"))
            }
            if type == .snip {
                XCTAssertFalse(shown.contains("detail.image"), "the thumbnail is never shown as the original")
            }
            if [.note, .text, .bookmark].contains(type) {
                XCTAssertFalse(shown.contains(InspectorField.dimensions.identifier), "\(type)")
                XCTAssertFalse(shown.contains("inspector.copyOriginal"), "\(type)")
            }
        }

        host.browser.selection.selectAll(host.browser.visibleIDs)
        let batch = try render(try XCTUnwrap(InspectorFeature().inspector(context)))
        for identifier in [
            "inspector.multiple", "inspector.types", "inspector.tags", "inspector.collections", "inspector.favorite",
            "inspector.archived", "inspector.originals", "inspector.copyOriginals",
        ] {
            XCTAssertTrue(batch.contains(identifier), identifier)
        }
        XCTAssertTrue(batch.contains("inspector.tag.walnut.addAll"), "a tag on some items offers Add to all")
    }

    /// The accessibility identifiers of `view` hosted in an offscreen window. SwiftUI builds the
    /// accessibility tree only for an assistive client, so the test says it is one first. The
    /// tree fills in over a few run loop turns: the answer is the first one that holds still.
    private func render(_ view: AnyView) throws -> Set<String> {
        let attributes = ["AXEnhancedUserInterface", "AXManualAccessibility"].map(NSAccessibility.Attribute.init)
        for attribute in attributes { NSApp.accessibilitySetValue(true, forAttribute: attribute) }
        // Other classes share this test host: switch the tree off again.
        defer { for attribute in attributes { NSApp.accessibilitySetValue(false, forAttribute: attribute) } }
        let window = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: 380, height: 1600), styleMask: [.titled], backing: .buffered,
            defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let hosting = NSHostingView(rootView: view.frame(width: 380, height: 1600))
        window.contentView = hosting
        hosting.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
        var found = Set<String>()
        var stable = 0
        let deadline = Date().addingTimeInterval(5)
        while Date() < deadline, stable < 3 {
            RunLoop.main.run(until: Date().addingTimeInterval(0.15))
            let now = Self.identifiers(in: hosting)
            stable = !now.isEmpty && now == found ? stable + 1 : 0
            found = now
        }
        return found
    }

    /// Every accessibility identifier under `root`. SwiftUI's own nodes answer the
    /// `NSAccessibility` messages without declaring the protocol, so the walk sends messages.
    private static func identifiers(in root: NSView) -> Set<String> {
        var found = Set<String>()
        var seen = Set<ObjectIdentifier>()
        func send(_ object: NSObject, _ name: String) -> Any? {
            let selector = Selector((name))
            guard object.responds(to: selector) else { return nil }
            return object.perform(selector)?.takeUnretainedValue()
        }
        func visit(_ element: Any, depth: Int) {
            guard depth < 80, let object = element as? NSObject, seen.insert(ObjectIdentifier(object)).inserted else {
                return
            }
            if let identifier = send(object, "accessibilityIdentifier") as? String, !identifier.isEmpty {
                found.insert(identifier)
            }
            for child in send(object, "accessibilityChildren") as? [Any] ?? [] { visit(child, depth: depth + 1) }
        }
        visit(root, depth: 0)
        return found
    }

    // MARK: - Batch edit

    func testBatchEditAppliesToEverySelectedItemInOneTransaction() async throws {
        let fixture = try makeFixture()
        await seed.library.reload()
        let ids = [fixture.ids[.image]!, fixture.ids[.note]!, fixture.ids[.bookmark]!]
        let commits = OutboxCommits(pool: seed.store.pool)
        defer { commits.stop() }
        func editor() throws -> BatchEditor {
            BatchEditor(library: seed.library, items: try ids.map(snapshot))
        }
        func reload() async { await seed.library.reload() }

        var batch = try editor()
        XCTAssertEqual(batch.tags.map(\.name), ["Hall", "Walnut"])
        XCTAssertEqual(batch.tags.map(\.count), [1, 1])
        XCTAssertEqual(batch.collections.map(\.id), [fixture.collection])
        XCTAssertEqual(batch.favorite, .off)

        // Each edit: every item changes, in exactly one commit.
        await batch.addTag("  Oak ")
        await reload()
        XCTAssertEqual(commits.take(), 1)
        for id in ids { XCTAssertTrue(seed.library.contents.tagsByItem[id]?.contains("oak") ?? false) }

        batch = try editor()
        await batch.addTag("walnut")
        await reload()
        XCTAssertEqual(commits.take(), 1)
        XCTAssertEqual(try editor().tags.first { $0.id == "walnut" }?.count, 3, "added only where missing")
        let walnutRows = try await seed.store.pool.read { db in
            try Int.fetchOne(db, sql: "SELECT count(*) FROM item_tags WHERE tag_norm = 'walnut' AND deleted_at IS NULL")
        }
        XCTAssertEqual(walnutRows, 3)

        try await editor().removeTag("hall")
        await reload()
        XCTAssertEqual(commits.take(), 1)
        for id in ids { XCTAssertFalse(seed.library.contents.tagsByItem[id]?.contains("hall") ?? false) }

        try await editor().addCollection(fixture.other)
        await reload()
        XCTAssertEqual(commits.take(), 1)
        for id in ids { XCTAssertTrue(seed.library.contents.collectionsByItem[id]?.contains(fixture.other) ?? false) }

        try await editor().removeCollection(fixture.collection)
        await reload()
        XCTAssertEqual(commits.take(), 1)
        for id in ids {
            XCTAssertFalse(seed.library.contents.collectionsByItem[id]?.contains(fixture.collection) ?? false)
        }

        // A mixed flag: the toggle turns it on for every item.
        try await seed.store.pool.write { db in
            try db.execute(sql: "UPDATE items SET favorite = 1 WHERE id = ?", arguments: [ids[0]])
        }
        await reload()
        XCTAssertEqual(try editor().favorite, .mixed)
        try await editor().setFavorite(true)
        await reload()
        XCTAssertEqual(commits.take(), 1)
        XCTAssertEqual(try editor().favorite, .on)
        try await editor().setArchived(true)
        await reload()
        XCTAssertEqual(commits.take(), 1)
        XCTAssertEqual(try editor().archived, .on)
        for id in ids { XCTAssertTrue(try snapshot(id).item.archived) }

        // Outbox: one op per item and change, in the order of the edits.
        let outbox = try await seed.engine.outbox()
        XCTAssertEqual(outbox.filter { $0.entity == .itemTags && $0.op == .upsert }.count, 3 + 2, "oak ×3, walnut ×2")
        XCTAssertEqual(outbox.filter { $0.entity == .itemTags && $0.op == .delete }.count, 1, "hall was on the note")
        XCTAssertEqual(outbox.filter { $0.entity == .itemCollections && $0.op == .upsert }.count, 3)
        XCTAssertEqual(outbox.filter { $0.entity == .itemCollections && $0.op == .delete }.count, 1)
        XCTAssertEqual(outbox.filter { $0.entity == .items }.count, 2 * 3)
    }

    // MARK: - Copy and Quick Look

    func testCopyAndQuickLookHandOutTheNamedOriginal() async throws {
        let fixture = try makeFixture()
        await seed.library.reload()
        let host = GridHost(seed: seed)
        defer { host.close() }
        host.display()
        let collection = try XCTUnwrap(host.collection)
        let coordinator = try XCTUnwrap(host.coordinator)
        let image = fixture.ids[.image]!

        // Edit > Copy is on only when a selected item has an original.
        host.browser.selection.click(fixture.ids[.note]!, .replace, order: host.browser.visibleIDs)
        host.display()
        XCTAssertFalse(collection.validateUserInterfaceItem(MenuItem(action: #selector(LibraryCollectionView.copy(_:)))))
        host.browser.selection.click(image, .replace, order: host.browser.visibleIDs)
        host.display()
        XCTAssertTrue(collection.validateUserInterfaceItem(MenuItem(action: #selector(LibraryCollectionView.copy(_:)))))

        // Copy writes the original under its name, with the image bytes.
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("InspectorFlowTests-\(UUID().uuidString)"))
        defer { pasteboard.releaseGlobally() }
        let transfers = OriginalTransfers.shared(for: seed.library)
        let copied = await transfers.copy([try snapshot(image), try snapshot(fixture.ids[.note]!)], to: pasteboard)
        XCTAssertEqual(copied, 1)
        XCTAssertEqual(transfers.notice?.isError, false)
        let item = try XCTUnwrap(pasteboard.pasteboardItems?.first)
        XCTAssertEqual(pasteboard.pasteboardItems?.count, 1)
        let url = try XCTUnwrap(item.string(forType: .fileURL).flatMap(URL.init(string:)))
        XCTAssertEqual(url.lastPathComponent, "My image.png")
        XCTAssertEqual(try Data(contentsOf: url), fixture.originalBytes)
        XCTAssertEqual(item.data(forType: NSPasteboard.PasteboardType("public.png")), fixture.originalBytes)

        // Space shows the same named file, not the blob and never the thumbnail.
        let previews = coordinator.previewItems
        XCTAssertEqual(previews.map(\.lastPathComponent), ["My image.png"])
        XCTAssertEqual(try Data(contentsOf: try XCTUnwrap(previews.first)), fixture.originalBytes)

        // The context menu offers Copy Original for the selection.
        let menu = try XCTUnwrap(coordinator.gridMenu(at: nil))
        XCTAssertTrue(menu.items.contains { $0.title == "Copy Original" && $0.isEnabled })
    }

    func testFileNames() {
        func asset(_ mime: String, role: AssetRole = .original, acquisition: Acquisition = .pageLocal) -> Asset {
            Asset(
                id: EntityID(), createdAt: Date(), updatedAt: Date(), itemId: EntityID(), role: role,
                acquisition: acquisition, mime: mime, bytes: 1, sha256: "x", bucket: role.bucket, storagePath: "x",
                state: .uploaded)
        }
        XCTAssertEqual(OriginalFile.fileName(title: "Lamp: hall/left", itemType: .image, asset: asset("image/jpeg")), "Lamp- hall-left.jpeg")
        XCTAssertEqual(OriginalFile.fileName(title: "Plan.pdf", itemType: .file, asset: asset("application/pdf")), "Plan.pdf")
        XCTAssertEqual(OriginalFile.fileName(title: "Plan", itemType: .file, asset: asset("application/pdf")), "Plan.pdf")
        XCTAssertEqual(
            OriginalFile.fileName(title: "Lamp", itemType: .image, asset: asset("image/png", role: .screenshot)),
            "Lamp (Screenshot).png")
        XCTAssertEqual(OriginalFile.fileName(title: "Snip", itemType: .snip, asset: asset("image/png", role: .screenshot)), "Snip.png")
        XCTAssertEqual(OriginalFile.fileName(title: "...", itemType: .image, asset: asset("image/png")), "Untitled.png")
    }

    // MARK: - Sync

    /// A batch edit on this Mac reaches another device for every item.
    func testBatchEditSyncsToAnotherDevice() async throws {
        let harness = try MacHarness()
        defer { harness.cleanUp() }
        let user = try await harness.stack.createUser()
        let peer = try await PeerDevice.signIn(harness.stack, user: user, name: "Studio Firefox")
        var ids: [EntityID] = []
        for name in ["Lamp", "Chair", "Rug"] {
            let id = EntityID()
            try await peer.engine.write(.items, id: id, fields: ["type": .string("bookmark"), "title": .string(name)])
            ids.append(id)
        }
        try await peer.pushRows()
        let app = await harness.signedInApp(user)
        let library = try XCTUnwrap(app.library)
        try await waitUntil("the peer's items") { Set(library.items.map(\.id)).isSuperset(of: ids) }
        let collection = try await library.engine.createCollection(name: "Apartment")
        await library.reload()

        let editor = BatchEditor(library: library, items: library.items.filter { ids.contains($0.id) })
        await editor.addTag("Walnut")
        await editor.addCollection(collection)
        await editor.setFavorite(true)
        await editor.setArchived(true)
        let pushed = try await library.engine.sync()
        XCTAssertEqual(pushed, .completed)
        let outbox = try await library.engine.outbox()
        XCTAssertTrue(outbox.isEmpty, "every op was pushed")

        try await peer.pushRows()
        for id in ids {
            let item = try await peer.engine.row(.items, id: id)
            XCTAssertEqual(item?["favorite"], .bool(true))
            XCTAssertEqual(item?["archived"], .bool(true))
        }
        // `rows` leaves out null columns.
        let tags = try await peer.engine.rows(.itemTags).filter { ($0["deleted_at"] ?? .null) == .null }
        XCTAssertEqual(Set(tags.compactMap { $0["item_id"]?.stringValue }), Set(ids.map(\.string)))
        let members = try await peer.engine.rows(.itemCollections).filter {
            ($0["deleted_at"] ?? .null) == .null && $0["collection_id"]?.stringValue == collection.string
        }
        XCTAssertEqual(Set(members.compactMap { $0["item_id"]?.stringValue }), Set(ids.map(\.string)))

        await peer.close()
        await app.shutDown()
    }
}

/// Counts commits that touch `outbox`.
final class OutboxCommits: @unchecked Sendable {
    private let lock = NSLock()
    private var count = 0
    private var cancellable: AnyDatabaseCancellable?

    init(pool: DatabasePool) {
        let observation = DatabaseRegionObservation(tracking: Table("outbox"))
        cancellable = observation.start(in: pool, onError: { _ in }, onChange: { [weak self] _ in
            guard let self else { return }
            self.lock.withLock { self.count += 1 }
        })
    }

    /// The commits since the last call.
    func take() -> Int {
        lock.withLock {
            defer { count = 0 }
            return count
        }
    }

    func stop() {
        cancellable?.cancel()
    }
}

/// A menu item for `validateUserInterfaceItem`.
private final class MenuItem: NSObject, NSValidatedUserInterfaceItem {
    let action: Selector?
    let tag = 0

    init(action: Selector) {
        self.action = action
    }
}
