import AppKit
import Foundation
import GRDB
import SaverCore
import SwiftUI
import XCTest

@testable import SaverMac

/// WP-2.3 (SYS-05, TEST-19): the `TrashUITests` steps through the models, where XCUITest cannot
/// run (no Automation Mode). Delete, days left, Restore, "Delete now", purged items leave Trash,
/// and a restore that reaches the server after a purge shows "Permanently deleted on <date>".
@MainActor
final class TrashFlowTests: XCTestCase {
    private var feature: OrganizeFeature { LibraryFeatures.all.lazy.compactMap { $0 as? OrganizeFeature }.first! }

    // MARK: - On this Mac (no stack)

    func testDaysLeftRestoreAndDeleteNowOnThisMac() async throws {
        let seed = try LibrarySeed()
        defer { Task { await seed.close() } }
        let now = Date()
        let fresh = EntityID()
        let old = EntityID()
        let due = EntityID()
        try await seed.store.pool.write { db in
            for (id, title, age) in [(fresh, "Fresh", 0.0), (old, "Old", 29.5), (due, "Due", 30.2)] {
                try seed.insertItem(db, id: id, type: .note, title: title, deleted: true)
                try db.execute(
                    sql: "UPDATE items SET deleted_at = ? WHERE id = ?",
                    arguments: [StoreDate.text(now.addingTimeInterval(-age * 86_400)), id])
            }
        }
        await seed.library.reload()
        let host = GridHost(seed: seed)
        defer { host.close() }
        host.browser.destination = .trash
        let trashed = host.browser.visibleItems
        XCTAssertEqual(trashed.map(\.id), [fresh, old, due], "most recently deleted first")
        XCTAssertEqual(trashed.map { TrashModel.daysLeft($0.item, now: now) }, [30, 1, 0])
        XCTAssertEqual(TrashView.daysText(30), "30 days left")
        XCTAssertEqual(TrashView.daysText(1), "1 day left")
        XCTAssertEqual(TrashView.daysText(0), "Less than a day left")

        // The Trash view replaces the grid for this entry and lays out with the items.
        let context = LibraryContext(app: host.app, library: seed.library, browser: host.browser)
        let view = try XCTUnwrap(
            LibraryFeatures.all.lazy.compactMap { $0.destinationView(.trash, context: context) }.first)
        XCTAssertNil(TrashFeature().destinationView(.all, context: context))
        let hosting = NSHostingView(rootView: view.frame(width: 900, height: 500))
        hosting.frame = CGRect(x: 0, y: 0, width: 900, height: 500)
        hosting.layoutSubtreeIfNeeded()
        XCTAssertGreaterThan(hosting.fittingSize.width, 0)

        // Restore: the `restore` op; the item returns to the library.
        let trash = TrashModel(library: seed.library)
        try await trash.restore(trashed.filter { $0.id == fresh })
        await seed.library.reload()
        try await libraryEventually("restored") { host.browser.visibleItems.map(\.id) == [old, due] }
        XCTAssertTrue(LibraryScope.all.filter(seed.library.contents).contains { $0.id == fresh })

        // Delete now: the `purge` op; the item leaves Trash and the selection at once.
        host.browser.selection = GridSelection(ids: [old])
        try await trash.deleteNow(host.browser.selectedItems)
        await seed.library.reload()
        try await libraryEventually("purged") { host.browser.visibleItems.map(\.id) == [due] }
        XCTAssertFalse(seed.library.contents.items.contains { $0.id == old })
        XCTAssertTrue(host.browser.selection.ids.isEmpty)
        let ops = try await seed.store.pool.read { db in try OutboxEntry.order(Column("position")).fetchAll(db) }
        XCTAssertEqual(ops.map(\.op), [.restore, .purge])
    }

    func testPurgedNoticeTextAndDate() throws {
        let item = EntityID()
        let detail: JSONMap = ["status": .string("purged"), "purged_at": .string("2026-10-04T08:15:00.123Z")]
        let notice = try XCTUnwrap(PurgedNotice.make(kind: "purged", itemID: item, detail: detail, titles: [item: "Lamp"]))
        XCTAssertNil(PurgedNotice.make(kind: "invalid", itemID: item, detail: detail, titles: [:]), "other kinds: WP-2.9")
        XCTAssertEqual(notice.title, "Lamp")
        let date = try XCTUnwrap(notice.purgedAt)
        XCTAssertEqual(date.timeIntervalSince1970, 1_791_101_700.123, accuracy: 0.001)
        XCTAssertEqual(PurgedNotice.date("2026-10-04T08:15:00Z")?.timeIntervalSince1970, 1_791_101_700)
        let shown = date.formatted(date: .abbreviated, time: .omitted)
        XCTAssertEqual(notice.message, "Permanently deleted on \(shown); it can't be restored.")
        let twice = PurgedNotice.unique([notice, PurgedNotice(itemID: item, title: nil, purgedAt: nil)])
        XCTAssertEqual(twice, [notice], "one notice per item")
    }

    // MARK: - Two devices (local stack)

    func testDeleteRestoreDeleteNowAndPurgedRestoreAcrossDevices() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        // No trigger loop on either engine: each sync below runs when the test says, so the restore
        // reaches the server before this Mac pulls the purge.
        let mac = try await PeerDevice.signIn(stack, user: user, name: "Trash Mac")
        let other = try await PeerDevice.signIn(stack, user: user, name: "Studio Firefox")
        let library = LibraryModel(engine: mac.engine, remote: mac.auth.account(for: mac.engine.userID))
        defer {
            Task {
                await library.stop()
                await mac.close()
                await other.close()
            }
        }
        let lamp = EntityID()
        let chair = EntityID()
        for (id, title) in [(lamp, "Lamp"), (chair, "Chair")] {
            try await other.engine.write(.items, id: id, fields: ["type": .string("note"), "title": .string(title)])
        }
        try await other.pushRows()
        try await sync(mac)
        await library.reload()
        let browser = LibraryBrowser(library: library, defaults: UserDefaults(suiteName: "Trash-\(UUID())")!)
        let context = LibraryContext(app: AppModel(environment: nil), library: library, browser: browser)
        XCTAssertEqual(Set(browser.visibleItems.map(\.id)), [lamp, chair])

        // Delete (the grid's Delete key): Trash here; after sync, deleted on the other device too.
        try await delete(lamp, browser: browser, context: context, library: library)
        try await sync(mac)
        try await sync(other)
        var row = try await state(of: lamp, on: other)
        XCTAssertNotNil(row.deleted, "the delete reached the other device")
        XCTAssertNil(row.purged)

        let trash = TrashModel(library: library)
        let inTrash = try XCTUnwrap(LibraryScope.trash.filter(library.contents).first { $0.id == lamp })
        XCTAssertEqual(TrashModel.daysLeft(inTrash.item), 30)

        // Restore: back in the library here and on the other device.
        try await trash.restore([inTrash])
        await library.reload()
        XCTAssertTrue(LibraryScope.all.filter(library.contents).contains { $0.id == lamp })
        try await sync(mac)
        try await sync(other)
        row = try await state(of: lamp, on: other)
        XCTAssertNil(row.deleted, "an explicit restore brings it back everywhere")

        // Delete now: gone here at once, purged on the server and the other device.
        try await delete(lamp, browser: browser, context: context, library: library)
        let again = try XCTUnwrap(LibraryScope.trash.filter(library.contents).first { $0.id == lamp })
        try await trash.deleteNow([again])
        await library.reload()
        XCTAssertFalse(library.contents.items.contains { $0.id == lamp }, "a purged item disappears")
        try await sync(mac)
        try await sync(other)
        row = try await state(of: lamp, on: other)
        XCTAssertNotNil(row.purged, "the other device holds only the tombstone")

        // A restore that comes too late: the other device purges the chair before this Mac pulls.
        try await delete(chair, browser: browser, context: context, library: library)
        try await sync(mac)
        try await sync(other)
        try await other.engine.purge(itemID: chair)
        try await sync(other)
        let chairOnOther = try await state(of: chair, on: other)
        let purgedAt = try XCTUnwrap(chairOnOther.purged)

        let stale = try XCTUnwrap(LibraryScope.trash.filter(library.contents).first { $0.id == chair })
        try await trash.restore([stale])
        await library.reload()
        XCTAssertTrue(LibraryScope.all.filter(library.contents).contains { $0.id == chair }, "restored here first")
        try await sync(mac)
        await library.reload()
        XCTAssertFalse(library.contents.items.contains { $0.id == chair }, "the `purged` answer removes it")
        await trash.reloadNotices()
        XCTAssertEqual(trash.notices.map(\.itemID), [chair])
        let notice = try XCTUnwrap(trash.notices.first)
        XCTAssertEqual(notice.title, "Chair")
        XCTAssertEqual(notice.purgedAt?.timeIntervalSince1970 ?? 0, purgedAt.timeIntervalSince1970, accuracy: 1)
        let day = purgedAt.formatted(date: .abbreviated, time: .omitted)
        XCTAssertEqual(notice.message, "Permanently deleted on \(day); it can't be restored.")
        XCTAssertGreaterThanOrEqual(library.attentionCount, 1, "also listed under Needs attention")

        await trash.dismissNotices()
        XCTAssertTrue(trash.notices.isEmpty)
        await library.reload()
        XCTAssertFalse(library.contents.items.contains { $0.id == chair }, "dismissing never brings it back")
    }

    // MARK: - Helpers

    /// The Delete key's command on the selected item, as the grid runs it.
    private func delete(
        _ id: EntityID, browser: LibraryBrowser, context: LibraryContext, library: LibraryModel
    ) async throws {
        browser.destination = .all
        browser.selection = GridSelection(ids: [id])
        let command = try XCTUnwrap(feature.commands(context).first { $0.id == "organize.trash" })
        XCTAssertEqual(command.shortcut, LibraryShortcut(.delete))
        command.perform(context.selectedItems)
        await feature.running?.value
        await library.reload()
        XCTAssertTrue(LibraryScope.trash.filter(library.contents).contains { $0.id == id })
        XCTAssertFalse(LibraryScope.all.filter(library.contents).contains { $0.id == id })
    }

    private func sync(_ device: PeerDevice) async throws {
        let outcome = try await device.engine.sync()
        XCTAssertEqual(outcome, .completed)
    }

    private func state(of id: EntityID, on device: PeerDevice) async throws -> (deleted: Date?, purged: Date?) {
        try await device.engine.store.pool.read { db in
            let row = try Row.fetchOne(db, sql: "SELECT deleted_at, purged_at FROM items WHERE id = ?", arguments: [id])
            let deleted: DatabaseValue = row?["deleted_at"] ?? .null
            let purged: DatabaseValue = row?["purged_at"] ?? .null
            return (StoreDate.date(deleted), StoreDate.date(purged))
        }
    }
}
