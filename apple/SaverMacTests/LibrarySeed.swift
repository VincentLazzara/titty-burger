import AppKit
import Foundation
import SwiftUI
import GRDB
import SaverCore

@testable import SaverMac

/// An account store with a library written straight into its tables (no outbox, no server), and
/// an offline engine over it. For grid tests that need many items fast (WP-2.1).
@MainActor
final class LibrarySeed {
    let root: URL
    let store: LocalStore
    let engine: SyncEngine
    let library: LibraryModel
    private(set) var thumbnails: [String] = []
    nonisolated let clock = SeedClock()

    init() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("LibrarySeed-\(UUID().uuidString)")
        let container = StoreContainer(rootURL: root)
        let userID = EntityID()
        store = try LocalStore.open(container: container, userID: userID)
        engine = try SyncEngine(store: store, transport: OfflineTransport(), platform: .mac, deviceName: "Seed Mac")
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
    }

    struct Seeded {
        var id: EntityID
        var type: ItemType
        var aspect: Double?
    }

    /// `count` items, newest last: images (most with a thumbnail file here), snips, notes, ideas,
    /// bookmarks, links, files, products and articles. Image proportions vary from 1:3 to 3:1.
    @discardableResult
    func seed(count: Int, thumbnailFiles: Int = 24) throws -> [Seeded] {
        try writeThumbnails(thumbnailFiles)
        let kinds: [ItemType] = [.image, .image, .image, .snip, .note, .text, .bookmark, .link, .file, .product, .article]
        let ratios: [Double] = [1, 4.0 / 3, 3.0 / 4, 16.0 / 9, 9.0 / 16, 3, 1.0 / 3, 3.0 / 2, 2.0 / 3]
        let thumbnails = thumbnails
        let seeded = try store.pool.write { db in
            var seeded: [Seeded] = []
            for index in 0..<count {
                let type = kinds[index % kinds.count]
                let id = EntityID()
                let ratio = ratios[index % ratios.count]
                let image = [.image, .snip, .product].contains(type)
                let thumb = image && index % 10 != 9 ? thumbnails[index % thumbnails.count] : nil
                try insertItem(db, id: id, type: type, title: "Item \(index)", body: type == .note ? "Note \(index)" : nil)
                if image {
                    let width = 1200
                    let height = Int((Double(width) / ratio).rounded())
                    let role: AssetRole = type == .snip ? .screenshot : .original
                    let original = try insertAsset(db, item: id, role: role, width: width, height: height, sha: nil)
                    if type == .product {
                        try db.execute(sql: "UPDATE items SET cover_asset_id = ? WHERE id = ?", arguments: [original, id])
                    }
                    let thumbHeight = Int((512 / ratio).rounded())
                    let thumbnail = try insertAsset(
                        db, item: id, role: .thumbnail, width: 512, height: thumbHeight, sha: thumb)
                    if let thumb {
                        try db.execute(
                            sql: "INSERT INTO local_asset_cache (asset_id, path, bytes, last_used_at) VALUES (?, ?, 1, ?)",
                            arguments: [thumbnail, "blobs/\(thumb)", self.clock.now])
                    }
                }
                seeded.append(Seeded(id: id, type: type, aspect: image ? ratio : nil))
            }
            return seeded
        }
        return seeded
    }

    // MARK: - Rows

    nonisolated func insertItem(
        _ db: Database, id: EntityID = EntityID(), type: ItemType, title: String?, body: String? = nil,
        favorite: Bool = false, archived: Bool = false, deleted: Bool = false, domain: String? = nil
    ) throws {
        let now = clock.next()
        try db.execute(
            sql: """
                INSERT INTO items (id, created_at, updated_at, deleted_at, seq, type, title, body_md, source_url,
                    source_domain, captured_by, favorite, archived)
                VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, 'mac', ?, ?)
                """,
            arguments: [
                id, now, now, deleted ? now : nil, type, title, body, domain.map { "https://\($0)/page" }, domain,
                favorite, archived,
            ])
    }

    @discardableResult
    nonisolated func insertAsset(
        _ db: Database, item: EntityID, role: AssetRole, width: Int, height: Int, sha: String?
    ) throws -> EntityID {
        let id = EntityID()
        let now = clock.now
        let sha = sha ?? String(repeating: "0", count: 32) + id.string.replacingOccurrences(of: "-", with: "").prefix(32)
        try db.execute(
            sql: """
                INSERT INTO assets (id, created_at, updated_at, seq, item_id, role, acquisition, mime, width, height,
                    bytes, sha256, bucket, storage_path, state)
                VALUES (?, ?, ?, 1, ?, ?, 'page_local', 'image/png', ?, ?, 1000, ?, ?, ?, 'uploaded')
                """,
            arguments: [id, now, now, item, role, width, height, sha, role.bucket, "u/\(sha)"])
        return id
    }

    nonisolated func insertCollection(_ db: Database, name: String, parent: EntityID? = nil, sortKey: String) throws -> EntityID {
        let id = EntityID()
        let now = clock.now
        try db.execute(
            sql: """
                INSERT INTO collections (id, created_at, updated_at, seq, name, parent_id, sort_key)
                VALUES (?, ?, ?, 1, ?, ?, ?)
                """,
            arguments: [id, now, now, name, parent, sortKey])
        return id
    }

    nonisolated func insertMembership(_ db: Database, item: EntityID, collection: EntityID, deleted: Bool = false) throws {
        let now = clock.now
        try db.execute(
            sql: """
                INSERT INTO item_collections (id, created_at, updated_at, deleted_at, seq, item_id, collection_id, added_at)
                VALUES (?, ?, ?, ?, 1, ?, ?, ?)
                """,
            arguments: [EntityID(), now, now, deleted ? now : nil, item, collection, now])
    }

    nonisolated func insertTag(_ db: Database, item: EntityID, tag: String) throws {
        let now = clock.next()
        try db.execute(
            sql: """
                INSERT INTO item_tags (id, created_at, updated_at, seq, item_id, tag, tag_norm, source, added_at)
                VALUES (?, ?, ?, 1, ?, ?, ?, 'user', ?)
                """,
            arguments: [EntityID(), now, now, item, tag, TagNormalization.normalize(tag), now])
    }

    nonisolated func insertReading(_ db: Database, item: EntityID) throws {
        let now = clock.now
        try db.execute(
            sql: "INSERT INTO reading_content (id, created_at, updated_at, seq, state) VALUES (?, ?, ?, 1, 'queued')",
            arguments: [item, now, now])
    }

    // MARK: - Files

    /// Real PNG thumbnails in the blob folder, in several proportions.
    private func writeThumbnails(_ count: Int) throws {
        guard thumbnails.isEmpty else { return }
        for index in 0..<count {
            let width = 512
            let height = [512, 384, 680, 288, 910, 170, 1536, 341][index % 8]
            let data = try TestImage.png(width: width, height: min(height, 1024))
            let sha = Self.hex(index)
            try data.write(to: store.blobURL(sha256: sha))
            thumbnails.append(sha)
        }
    }

    private static func hex(_ index: Int) -> String {
        String(format: "%064x", index + 1)
    }
}

/// Seed timestamps: one second apart, so creation order is display order.
final class SeedClock: @unchecked Sendable {
    private let lock = NSLock()
    private var date = Date(timeIntervalSince1970: 1_790_000_000)

    var now: String { lock.withLock { StoreDate.text(date) } }

    func next() -> String {
        lock.withLock {
            date.addTimeInterval(1)
            return StoreDate.text(date)
        }
    }
}

/// Polls `condition` on the main actor until it holds (library tests).
@MainActor
func libraryEventually(_ what: String, timeout: TimeInterval = 10, _ condition: () -> Bool) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if condition() { return }
        try await Task.sleep(for: .milliseconds(20))
    }
    throw TestStackError("timed out waiting for \(what)")
}

/// The grid in an offscreen window, built as the library window builds it.
@MainActor
final class GridHost {
    let window: NSWindow
    let browser: LibraryBrowser
    let app = AppModel(environment: nil)

    init(seed: LibrarySeed, size: CGSize = CGSize(width: 1200, height: 800), showsComposer: Bool = false) {
        let defaults = UserDefaults(suiteName: "GridHost-\(UUID().uuidString)")!
        browser = LibraryBrowser(library: seed.library, defaults: defaults)
        window = NSWindow(
            contentRect: CGRect(origin: .zero, size: size), styleMask: [.titled, .resizable], backing: .buffered,
            defer: false)
        window.isReleasedWhenClosed = false
        let context = LibraryContext(app: app, library: seed.library, browser: browser)
        window.contentView = NSHostingView(rootView: GridHostView(context: context, showsComposer: showsComposer))
    }

    /// Lays out and draws the window once, as a display cycle does.
    func display() {
        window.contentView?.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
    }

    var collection: LibraryCollectionView? {
        func find(_ view: NSView) -> LibraryCollectionView? {
            if let view = view as? LibraryCollectionView { return view }
            return view.subviews.lazy.compactMap(find).first
        }
        return window.contentView.flatMap(find)
    }

    var coordinator: LibraryGridView.Coordinator? {
        collection?.input as? LibraryGridView.Coordinator
    }

    /// The SwiftUI models of the cells on screen.
    var visibleCards: [CardModel] {
        (collection?.visibleItems() ?? []).compactMap { ($0 as? LibraryCardItem)?.model }
    }

    func close() {
        window.close()
    }
}

/// Re-reads the browser on each change, as `LibraryWindowView` does.
private struct GridHostView: View {
    let context: LibraryContext
    let showsComposer: Bool

    var body: some View {
        LibraryGridView(context: context, showsComposer: showsComposer)
    }
}
