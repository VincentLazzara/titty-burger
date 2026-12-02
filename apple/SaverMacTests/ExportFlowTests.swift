import Foundation
import GRDB
import SaverCore
import XCTest

@testable import SaverMac

/// WP-2.10 in the Mac app: File > Export… picks the selection, the shown collection or the
/// library, and the strip reports the folder and the files that are not in it. The format
/// itself is tested in SaverCore (`ExportTests`). No stack: an offline seed library.
@MainActor
final class ExportFlowTests: XCTestCase {
    private var seed: LibrarySeed!
    private var parent: URL!

    override func setUp() async throws {
        seed = try LibrarySeed()
        parent = FileManager.default.temporaryDirectory.appendingPathComponent("ExportFlow-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        ExportActivity.shared.dismiss()
        await seed.close()
        try? FileManager.default.removeItem(at: parent)
    }

    func testTargetIsTheSelectionThenTheShownCollectionThenTheLibrary() async throws {
        let collection = EntityID()
        try await seed.engine.write(.collections, id: collection, fields: ["name": .string("Lamps"), "sort_key": .string("a0")])
        let seeded = try seed.seed(count: 3)
        await seed.library.reload()
        let host = GridHost(seed: seed)
        defer { host.close() }
        host.display()
        let context = LibraryContext(app: host.app, library: seed.library, browser: host.browser)
        XCTAssertEqual(ExportFeature.target(for: context), .library)

        host.browser.destination = .collection(collection)
        XCTAssertEqual(ExportFeature.target(for: context), .collection(collection))

        host.browser.destination = .all
        host.browser.selection.click(seeded[0].id, .replace, order: host.browser.visibleIDs)
        host.browser.selection.click(seeded[2].id, .toggle, order: host.browser.visibleIDs)
        XCTAssertEqual(ExportFeature.target(for: context), .items(host.browser.selectedItems.map(\.id)))

        let commands = ExportFeature().commands(context).map(\.id)
        XCTAssertEqual(commands, ["export.items"])
        XCTAssertEqual(ExportFeature().sidebarCommands(.collection(collection), context: context).map(\.id), ["export.collection"])
        XCTAssertTrue(ExportFeature().sidebarCommands(.all, context: context).isEmpty)
    }

    func testExportWritesTheFolderAndTheStripReportsIt() async throws {
        let here = EntityID()
        try await seed.engine.write(.items, id: here, fields: ["type": .string("image"), "title": .string("Lamp")])
        try await seed.engine.attachAsset(
            itemID: here, assetID: EntityID(), role: .original, acquisition: .pageLocal, mime: "image/png",
            data: TestImage.png(width: 64, height: 48), fields: ["width": .number(64), "height": .number(48)])
        // An original that another device holds and never uploaded is listed, not substituted.
        let elsewhere = EntityID()
        try await seed.engine.write(.items, id: elsewhere, fields: ["type": .string("image"), "title": .string("On the phone")])
        let seed = seed!
        let peer = EntityID()
        try await seed.store.pool.write { db in
            let original = try seed.insertAsset(db, item: elsewhere, role: .original, width: 10, height: 10, sha: nil)
            try db.execute(
                sql: "UPDATE assets SET state = 'pending_upload', origin_device_id = ? WHERE id = ?", arguments: [peer, original])
        }
        await seed.library.reload()

        let activity = ExportActivity.shared
        activity.start(.items([here, elsewhere]), engine: seed.engine, into: parent, options: ExportOptions())
        XCTAssertTrue(activity.isRunning)
        XCTAssertTrue(activity.isVisible)
        await activity.wait()
        XCTAssertFalse(activity.isRunning)

        guard case let .finished(report) = activity.outcome else {
            return XCTFail("no report: \(String(describing: activity.outcome))")
        }
        XCTAssertEqual(report.items.count, 2)
        XCTAssertEqual(report.unavailable.map(\.itemID), [elsewhere])
        XCTAssertFalse(report.isComplete)
        XCTAssertTrue(FileManager.default.fileExists(atPath: report.folder.appendingPathComponent("index.md").path))
        let lampFolder = try XCTUnwrap(report.items.first { $0.itemID == here }?.folder)
        XCTAssertTrue(report.items.first { $0.itemID == here }?.files.contains { $0.hasSuffix(".png") } ?? false, "\(lampFolder)")
        XCTAssertTrue(ExportText.summary(activity).contains(report.folder.lastPathComponent))
        XCTAssertTrue(ExportText.summary(activity).contains("1 file is not in the export"))

        activity.dismiss()
        XCTAssertFalse(activity.isVisible)
    }

    func testCancelLeavesNoFolder() async throws {
        try seed.seed(count: 6)
        await seed.library.reload()
        let activity = ExportActivity.shared
        activity.start(.library, engine: seed.engine, into: parent, options: ExportOptions())
        activity.cancel()
        await activity.wait()
        XCTAssertEqual(activity.outcome, .cancelled)
        let left = try FileManager.default.contentsOfDirectory(atPath: parent.path)
        XCTAssertTrue(left.isEmpty, "\(left)")
    }
}
