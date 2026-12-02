import Foundation
import Observation
import SaverCore

/// Trash actions of one account (SYS-05, TEST-19): Restore (`restore` op), "Delete now" (`purge`
/// op) and the notices for restores answered `purged` (`02` Acknowledgements).
@MainActor
@Observable
final class TrashModel {
    let library: LibraryModel
    private(set) var notices: [PurgedNotice] = []

    /// Titles of items restored in this run, so a notice can name a purged item. Memory only.
    private static var restoredTitles: [EntityID: String] = [:]

    init(library: LibraryModel) {
        self.library = library
    }

    private var engine: SyncEngine { library.engine }

    static var days: Int { LibraryQuery.trashDays }

    /// Whole days left before the nightly sweep purges the item, at least 0.
    static func daysLeft(_ item: Item, now: Date = Date()) -> Int {
        guard let deleted = item.deletedAt else { return days }
        return LibraryQuery.trashDaysLeft(deletedAt: deleted, now: now)
    }

    func restore(_ items: [ItemSnapshot]) async throws {
        guard !items.isEmpty else { return }
        for item in items { Self.restoredTitles[item.id] = item.title }
        try await engine.restoreFromTrash(itemIDs: items.map(\.id))
    }

    func deleteNow(_ items: [ItemSnapshot]) async throws {
        for item in items { try await engine.purge(itemID: item.id) }
    }

    func reloadNotices() async {
        do {
            notices = PurgedNotice.from(try await engine.attention(), titles: Self.restoredTitles)
        } catch {
            SaverLog.failure(.store, "trash_notices_failed", error)
        }
    }

    /// Clears the notices; the items stay deleted.
    func dismissNotices() async {
        do {
            try await engine.discard(kind: AckStatus.purged.rawValue)
        } catch {
            SaverLog.failure(.store, "trash_dismiss_failed", error)
        }
        await reloadNotices()
    }
}

/// A restore that came too late: the item was purged before the restore reached the server.
struct PurgedNotice: Identifiable, Equatable {
    let itemID: EntityID
    let title: String?
    let purgedAt: Date?

    var id: EntityID { itemID }

    /// The `02` text: "Permanently deleted on <date>; it can't be restored."
    var message: String {
        let date = (purgedAt ?? Date()).formatted(date: .abbreviated, time: .omitted)
        return String(localized: "Permanently deleted on \(date); it can't be restored.", table: "Trash")
    }

    /// One notice per item, oldest first, from the Needs attention entries of kind `purged`.
    static func from(_ entries: [AttentionEntry], titles: [EntityID: String]) -> [PurgedNotice] {
        unique(entries.compactMap { make(kind: $0.kind, itemID: $0.entityID, detail: $0.detail, titles: titles) })
    }

    /// The notice for one entry; nil for other kinds.
    static func make(kind: String, itemID: EntityID?, detail: JSONMap?, titles: [EntityID: String]) -> PurgedNotice? {
        guard kind == AckStatus.purged.rawValue, let itemID else { return nil }
        let date = detail?["purged_at"]?.stringValue.flatMap(Self.date)
        return PurgedNotice(itemID: itemID, title: titles[itemID], purgedAt: date)
    }

    static func unique(_ notices: [PurgedNotice]) -> [PurgedNotice] {
        var seen = Set<EntityID>()
        return notices.filter { seen.insert($0.itemID).inserted }
    }

    /// ISO 8601 with or without fractional seconds, as the server sends it.
    static func date(_ text: String) -> Date? {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = formatter.date(from: text) { return date }
        formatter.formatOptions = [.withInternetDateTime]
        return formatter.date(from: text)
    }
}
