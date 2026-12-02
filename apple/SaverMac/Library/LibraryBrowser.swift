import Foundation
import Observation
import SaverCore

/// One library window's state: the sidebar choice, the visible items, the selection, the layout
/// and the opened item. Recomputes the visible items when the library reloads.
@MainActor
@Observable
final class LibraryBrowser {
    let library: LibraryModel

    var destination: LibraryScope = .all {
        didSet {
            guard destination != oldValue else { return }
            opened = nil
            refresh(reveal: true)
        }
    }
    /// Search (WP-2.7) narrows the destination's items to these ids; nil shows them all.
    var narrowing: Set<EntityID>? {
        didSet { if narrowing != oldValue { refresh(reveal: true) } }
    }
    var mode: GridLayout.Mode {
        didSet {
            defaults.set(mode.rawValue, forKey: Keys.mode)
            revealToken += 1
        }
    }
    var thumbnailSize: Double {
        didSet { defaults.set(thumbnailSize, forKey: Keys.thumbnailSize) }
    }
    var selection = GridSelection()
    /// WP-9.3: hidden in a new window; the overlay shows an opened item's details (Command-Option-I).
    var showsInspector = false
    /// The item that Return or a double-click opened in the overlay over the grid (WP-9.5).
    var opened: EntityID?

    private(set) var visibleItems: [ItemSnapshot] = []
    private(set) var visibleIDs: [EntityID] = []
    private(set) var counts: [LibraryScope: Int] = [:]
    /// Changes when the grid should scroll the focused item into view (filter or layout change).
    private(set) var revealToken = 0

    private let defaults: UserDefaults

    enum Keys {
        static let mode = "library.mode"
        static let thumbnailSize = "library.thumbnailSize"
    }

    init(library: LibraryModel, defaults: UserDefaults = .standard) {
        self.library = library
        self.defaults = defaults
        mode = defaults.string(forKey: Keys.mode).flatMap(GridLayout.Mode.init) ?? .grid
        let size = defaults.double(forKey: Keys.thumbnailSize)
        thumbnailSize = CardDensity.width(CardDensity.step(nearest: size > 0 ? size : CardDensity.defaultWidth))
        refresh(reveal: false)
        observeLibrary()
    }

    /// The selected items the view shows, in view order. Actions and the inspector use these.
    var selectedItems: [ItemSnapshot] {
        let ids = selection.ids
        return ids.isEmpty ? [] : visibleItems.filter { ids.contains($0.id) }
    }

    var inspectorPresented: Bool { showsInspector && !selection.visible(in: visibleIDs).isEmpty }

    func item(_ id: EntityID) -> ItemSnapshot? {
        library.contents.items.first { $0.id == id }
    }

    /// Opens an item in place of the grid (Return, double-click).
    func open(_ id: EntityID) {
        selection.click(id, .replace, order: visibleIDs)
        opened = id
    }

    func closeOpened() {
        opened = nil
        revealToken += 1
    }

    /// The overlay's Left and Right arrows: the previous or next visible item. False at the ends, or
    /// when the opened item is not in the grid (a pin of another view).
    @discardableResult
    func openAdjacent(_ step: Int) -> Bool {
        guard let opened, let index = visibleIDs.firstIndex(of: opened), visibleIDs.indices.contains(index + step)
        else { return false }
        open(visibleIDs[index + step])
        return true
    }

    /// Live pinned items in strip order (WP-9.6): `pin_key` bytewise, ties by id, as on every device.
    var pinnedItems: [ItemSnapshot] {
        library.contents.items
            .filter { !$0.inTrash && $0.item.pinKey != nil }
            .sorted { lhs, rhs in
                let left = Array(lhs.item.pinKey!.utf8)
                let right = Array(rhs.item.pinKey!.utf8)
                return left != right ? left.lexicographicallyPrecedes(right) : lhs.id.string < rhs.id.string
            }
    }

    func refresh(reveal: Bool) {
        let contents = library.contents
        if case let .collection(id) = destination, !contents.collections.contains(where: { $0.id == id }) {
            destination = .all
            return
        }
        if case let .tag(norm) = destination, !contents.tags.contains(where: { $0.norm == norm }) {
            destination = .all
            return
        }
        var items = destination.filter(contents)
        if let narrowing { items = items.filter { narrowing.contains($0.id) } }
        visibleItems = items
        visibleIDs = items.map(\.id)
        counts = LibraryScope.counts(contents)
        if !selection.ids.isEmpty { selection.prune(existing: Set(contents.items.map(\.id))) }
        if reveal { revealToken += 1 }
    }

    private func observeLibrary() {
        withObservationTracking {
            _ = library.contents
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.refresh(reveal: false)
                self?.observeLibrary()
            }
        }
    }
}
