import AppKit
import GRDB
import SaverCore
import SwiftUI
import XCTest

@testable import SaverMac

/// WP-2.9: the Needs attention list, the clock notice and the Storage screen lay out with data. With
/// `SAVER_SNAPSHOT_DIR` set the test writes a PNG of each, for a look at the layout.
@MainActor
final class StatusViewsTests: XCTestCase {
    func testAttentionListNoticeAndStorageScreenLayOut() async throws {
        let rig = try StatusRig()
        defer { Task { await rig.close() } }
        let seed = rig.seed
        let engine = rig.engine
        let table = try rig.item("Walnut side table")
        let article = try rig.item("A long read about walnut", type: .article)
        let broken = try rig.item("Broken image", type: .image)
        try await engine.write(.items, id: table, fields: ["title": .string("Walnut side table, oak top")])
        for op in try await engine.outbox() {
            try rig.pause(
                op, as: "target_deleted",
                detail: ["status": .string("target_deleted"), "deleted_at": .string("2026-10-02T17:00:00.412Z")])
        }
        try rig.write { db in
            let now = seed.clock.now
            try db.execute(
                sql: "INSERT INTO reading_content (id, created_at, updated_at, seq, state, error) VALUES (?, ?, ?, 1, 'failed', 'The saved page has no article text.')",
                arguments: [article, now, now])
            let asset = try seed.insertAsset(db, item: broken, role: .original, width: 1, height: 1, sha: nil)
            try db.execute(sql: "UPDATE assets SET state = 'failed' WHERE id = ?", arguments: [asset])
            let collection = try seed.insertCollection(db, name: "Apartment", sortKey: "a")
            try seed.insertMembership(db, item: table, collection: collection)
            let sha = String(repeating: "b", count: 64)
            try Data(count: 3_000_000).write(to: rig.store.blobURL(sha256: sha))
            let original = try seed.insertAsset(db, item: table, role: .original, width: 1, height: 1, sha: sha)
            try LocalAssetCacheEntry(assetId: original, path: "blobs/\(sha)", bytes: 3_000_000).save(db)
        }
        let model = AttentionModel(engine: engine)
        await model.reload()
        XCTAssertEqual(model.count, 3)

        await seed.library.reload()
        let app = AppModel(environment: nil)
        let browser = LibraryBrowser(library: seed.library, defaults: UserDefaults(suiteName: "StatusViews-\(UUID().uuidString)")!)
        let context = LibraryContext(app: app, library: seed.library, browser: browser)
        render(AttentionListView(model: model, context: context), "attention-list", height: 480)
        render(ClockSkewBanner(skew: try XCTUnwrap(ClockSkew(3600))), "clock-banner")
        render(SessionExpiredBanner().environment(app), "session-banner")

        let storage = StorageModel(engine: engine)
        await storage.reload()
        XCTAssertEqual(storage.collections.map(\.name), ["Apartment"])
        let local = LocalSettingsStore(container: StoreContainer(rootURL: rig.root))
        let settings = SettingsModel(engine: engine, local: local)
        await settings.reload()
        render(Form { StorageSections(storage: storage, settings: settings) }.formStyle(.grouped), "storage-screen")
        settings.stop()
        storage.stop()
    }

    private func render(_ view: some View, _ name: String, height: CGFloat? = nil) {
        let host = NSHostingView(rootView: view.frame(width: 580).background(Color(nsColor: .windowBackgroundColor)))
        let size = host.fittingSize
        XCTAssertGreaterThan(size.height, 20, name)
        host.frame = NSRect(origin: .zero, size: NSSize(width: 580, height: height ?? max(size.height, 60)))
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        guard let directory = ProcessInfo.processInfo.environment["SAVER_SNAPSHOT_DIR"],
            let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds)
        else { return }
        host.cacheDisplay(in: host.bounds, to: bitmap)
        try? FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
        try? bitmap.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: "\(directory)/\(name).png"))
    }
}
