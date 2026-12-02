import Foundation
import Observation
import SaverCore

/// The saved searches of one account on this Mac (WP-9.2, LIB-07 Rev 07), in
/// `local-settings.json`. They never sync: another Mac keeps its own.
@MainActor
@Observable
final class SavedSearches {
    let userID: EntityID
    private(set) var searches: [SavedSearch] = []
    @ObservationIgnored private let store: LocalSettingsStore?

    init(store: LocalSettingsStore?, userID: EntityID) {
        self.store = store
        self.userID = userID
        searches = store?.load().savedSearches?[userID.string] ?? []
    }

    /// Saves the chips under `name`; a blank name takes the chips' text. Nil when there are no chips.
    @discardableResult
    func save(name: String, chips: [SearchChip]) -> SavedSearch? {
        let texts = chips.map(\.text).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        guard !texts.isEmpty else { return nil }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let search = SavedSearch(name: trimmed.isEmpty ? texts.joined(separator: " · ") : trimmed, chips: texts)
        write { $0.append(search) }
        return search
    }

    func rename(_ id: UUID, to name: String) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        write { list in
            if let index = list.firstIndex(where: { $0.id == id }) { list[index].name = trimmed }
        }
    }

    func delete(_ id: UUID) {
        write { $0.removeAll { $0.id == id } }
    }

    /// The chips of a saved search, new ones each time so the bar can tell them apart.
    func chips(of search: SavedSearch) -> [SearchChip] {
        search.chips.map { SearchChip($0) }
    }

    private func write(_ change: (inout [SavedSearch]) -> Void) {
        var list = searches
        change(&list)
        searches = list
        let key = userID.string
        store?.update { settings in
            var all = settings.savedSearches ?? [:]
            all[key] = list.isEmpty ? nil : list
            settings.savedSearches = all.isEmpty ? nil : all
        }
    }

    // MARK: - One per account

    private static var lists: [EntityID: SavedSearches] = [:]

    static func shared(for context: LibraryContext) -> SavedSearches {
        let userID = context.engine.userID
        if let list = lists[userID] { return list }
        let list = SavedSearches(store: context.app.localSettings, userID: userID)
        lists[userID] = list
        return list
    }
}
