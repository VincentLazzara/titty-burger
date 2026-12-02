import AppKit
import Foundation
import Observation
import SaverCore

/// A line under the shelf's header: what the last action did, or what it could not do.
struct ShelfNotice: Equatable, Sendable {
    var text: String
    var isWarning: Bool
}

/// Downloads before Copy all or Export: `done` of `total` originals are here.
struct ShelfProgress: Equatable, Sendable {
    var done: Int
    var total: Int
}

/// An item that left out of an action, and why.
struct ShelfSkip: Equatable, Sendable {
    let id: EntityID
    let title: String
    let reason: ShelfSkipReason
}

/// What a shelf action did, in shelf order.
struct ShelfOutcome: Equatable, Sendable {
    /// Items written to the pasteboard, to the folder, or added from an import.
    var delivered: [EntityID] = []
    /// The files written by an export, in order.
    var files: [URL] = []
    var skipped: [ShelfSkip] = []
    /// Another action was running; nothing happened.
    var ignored = false
}

/// This Mac's shelf for one account (DEC-04): an ordered, persistent list of library items for
/// reuse in other apps. The order is the one the user chose; every number the UI shows, every
/// pasteboard item and every exported file name follows it. The list is in memory and saved to
/// the `shelf` table after each change.
@MainActor
@Observable
final class ShelfModel {
    struct Entry: Identifiable, Equatable {
        /// 1-based place in the shelf.
        let position: Int
        let snapshot: ItemSnapshot
        var id: EntityID { snapshot.id }
    }

    let engine: SyncEngine
    private(set) var order: [EntityID] = []
    private(set) var loaded = false
    private(set) var notice: ShelfNotice?
    private(set) var progress: ShelfProgress?
    private(set) var busy = false
    /// Whether the strip shows under the grid. A setting of this Mac.
    var isShown: Bool {
        didSet { defaults.set(isShown, forKey: Keys.shown) }
    }

    @ObservationIgnored private weak var library: LibraryModel?
    @ObservationIgnored private let store: ShelfStore
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var persistTail: Task<Void, Never>?

    enum Keys {
        static let shown = "shelf.shown"
    }

    init(library: LibraryModel, defaults: UserDefaults = .standard) {
        self.library = library
        engine = library.engine
        store = ShelfStore(store: library.engine.store)
        self.defaults = defaults
        isShown = defaults.bool(forKey: Keys.shown)
    }

    /// Reads the saved shelf. Call once after `init`.
    func load() async {
        do {
            let ids = try await store.load()
            // Items added while the read ran stay behind the saved ones.
            order = ids + order.filter { !ids.contains($0) }
            loaded = true
        } catch {
            SaverLog.failure(.store, "shelf_load_failed", error)
            loaded = true
            notice = ShelfNotice(
                text: String(localized: "Saver could not read the shelf.", table: "Shelf"), isWarning: true)
        }
    }

    /// Waits until every change is saved.
    func flush() async {
        await persistTail?.value
    }

    // MARK: - Entries

    /// The shelf items the library holds, in order. Items in Trash stay (marked) so the numbers
    /// do not change; purged items are gone.
    var entries: [Entry] {
        guard let library, !order.isEmpty else { return [] }
        let wanted = Set(order)
        var found: [EntityID: ItemSnapshot] = [:]
        for snapshot in library.contents.items where wanted.contains(snapshot.id) { found[snapshot.id] = snapshot }
        return order.compactMap { found[$0] }.enumerated().map { Entry(position: $0.offset + 1, snapshot: $0.element) }
    }

    func contains(_ id: EntityID) -> Bool { order.contains(id) }

    // MARK: - Changes

    /// Appends the items that are not on the shelf, at `index` of the shelf when given. An item
    /// that is on the shelf keeps its place. Returns how many items were added.
    @discardableResult
    func add(_ ids: [EntityID], at index: Int? = nil) -> Int {
        var added: [EntityID] = []
        for id in ids where !order.contains(id) && !added.contains(id) { added.append(id) }
        guard !added.isEmpty else { return 0 }
        let visible = entries.map(\.id)
        if let index, visible.indices.contains(index) || index == visible.count {
            let rest = order.filter { !visible.contains($0) }
            order = Array(visible[..<index]) + added + Array(visible[index...]) + rest
        } else {
            order += added
        }
        isShown = true
        commit()
        prefetch(added)
        return added.count
    }

    func remove(_ id: EntityID) {
        guard order.contains(id) else { return }
        order.removeAll { $0 == id }
        commit()
    }

    func clear() {
        guard !order.isEmpty else { return }
        order = []
        commit()
    }

    /// Puts the item at `index` of the list without it (a drop position).
    func move(_ id: EntityID, toIndex index: Int) {
        var visible = entries.map(\.id)
        guard let from = visible.firstIndex(of: id) else { return }
        visible.remove(at: from)
        visible.insert(id, at: min(max(index, 0), visible.count))
        let rest = order.filter { !visible.contains($0) }
        guard visible + rest != order else { return }
        order = visible + rest
        commit()
    }

    func dismissNotice() {
        notice = nil
    }

    func post(_ text: String, warning: Bool = false) {
        notice = ShelfNotice(text: text, isWarning: warning)
    }

    private func commit() {
        let snapshot = order
        let previous = persistTail
        let store = store
        persistTail = Task { [weak self] in
            await previous?.value
            do {
                try await store.replace(snapshot)
            } catch {
                SaverLog.failure(.store, "shelf_save_failed", error)
                self?.post(String(localized: "Saver could not save the shelf order.", table: "Shelf"), warning: true)
            }
        }
    }

    /// Asks for the originals that are on the server and not here, so the shelf's actions have
    /// the files when the user needs them.
    private func prefetch(_ ids: [EntityID]) {
        let wanted = Set(ids)
        let assets = entries.filter { wanted.contains($0.id) }.compactMap { entry -> EntityID? in
            guard let primary = entry.snapshot.primary, entry.snapshot.primaryFile == nil, primary.state == .uploaded
            else { return nil }
            return primary.id
        }
        guard !assets.isEmpty else { return }
        let engine = engine
        Task {
            for asset in assets { try? await engine.requestDownload(assetID: asset) }
        }
    }

    // MARK: - Actions

    /// Runs one action at a time; a second request while one runs is ignored.
    func perform(_ action: () async -> ShelfOutcome) async -> ShelfOutcome {
        guard !busy else { return ShelfOutcome(ignored: true) }
        busy = true
        defer {
            busy = false
            progress = nil
        }
        return await action()
    }

    func setProgress(_ progress: ShelfProgress?) {
        self.progress = progress
    }
}
