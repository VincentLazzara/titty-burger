import Foundation
import SaverCore

/// The grid's selection, by item id, so layout and filter changes keep it (LIB-05). Only the
/// selected items the view shows count (`visible`); a click or key starts from those, so hidden
/// items drop out then. Purged items leave it (`prune`).
struct GridSelection: Equatable, Sendable {
    /// A plain click, Command-click (add or remove), Shift-click (range from the anchor).
    enum Click: Sendable {
        case replace, toggle, extend
    }

    private(set) var ids: Set<EntityID> = []
    /// Where a Shift range starts.
    private(set) var anchor: EntityID?
    /// The item that keyboard moves start from.
    private(set) var focus: EntityID?

    init(ids: Set<EntityID> = [], focus: EntityID? = nil) {
        self.ids = ids
        self.focus = focus ?? ids.first
        anchor = self.focus
    }

    /// The selected items that `order` (the visible items) contains, in that order.
    func visible(in order: [EntityID]) -> [EntityID] {
        ids.isEmpty ? [] : order.filter(ids.contains)
    }

    /// The focus if it is visible, else the first visible selected item.
    func visibleFocus(in order: [EntityID]) -> EntityID? {
        if let focus, ids.contains(focus), order.contains(focus) { return focus }
        return visible(in: order).first
    }

    mutating func click(_ id: EntityID, _ kind: Click, order: [EntityID]) {
        let shown = Set(visible(in: order))
        switch kind {
        case .replace:
            ids = [id]
            anchor = id
        case .toggle:
            ids = shown.symmetricDifference([id])
            anchor = id
        case .extend:
            let start = anchor.flatMap { shown.contains($0) ? $0 : nil } ?? id
            ids = Set(range(from: start, to: id, in: order))
            anchor = start
        }
        focus = id
    }

    /// Arrow keys: select the neighbor of the focus on screen; with Shift, extend the range to it.
    /// With nothing visible selected, the first visible item is selected.
    mutating func move(_ direction: GridLayout.Direction, layout: GridLayout, order: [EntityID], extending: Bool) {
        guard !order.isEmpty else { return }
        guard let current = visibleFocus(in: order), let index = order.firstIndex(of: current) else {
            click(order[0], .replace, order: order)
            return
        }
        guard let next = layout.neighbor(of: index, direction), order.indices.contains(next) else { return }
        click(order[next], extending ? .extend : .replace, order: order)
    }

    mutating func selectAll(_ order: [EntityID]) {
        ids = Set(order)
        anchor = order.first
        focus = order.first
    }

    mutating func clear() {
        ids = []
        anchor = nil
        focus = nil
    }

    /// Forgets items that are no longer in the library at all.
    mutating func prune(existing: Set<EntityID>) {
        ids.formIntersection(existing)
        if let focus, !existing.contains(focus) { self.focus = nil }
        if let anchor, !existing.contains(anchor) { self.anchor = nil }
    }

    private func range(from start: EntityID, to end: EntityID, in order: [EntityID]) -> [EntityID] {
        guard let first = order.firstIndex(of: start), let last = order.firstIndex(of: end) else { return [end] }
        return Array(order[min(first, last)...max(first, last)])
    }
}
