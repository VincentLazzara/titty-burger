import AppKit
import SaverCore
import SwiftUI

/// The pinned strip (WP-9.6, LIB-12): P or the context menu pins or unpins the selected items;
/// the strip above the grid of All and Inbox shows the pins in their synced order, a drag within
/// it reorders them, and cards dragged from the grid onto it are pinned where they land. Pinned items stay in the grid too. Order and pins sync (`items.pin_key`,
/// WP-9.1).
struct PinsFeature: LibraryFeature {
    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        guard context.browser.destination != .trash else { return [] }
        let selected = context.selectedItems
        let engine = context.engine
        let unpin = PinRules.unpins(selected)
        return [
            LibraryCommand(
                id: "pins.toggle", title: unpin ? PinStrings.unpin : PinStrings.pin,
                systemImage: unpin ? "pin.slash" : "pin", shortcut: LibraryShortcut("p")
            ) { items in
                let ids = items.map(\.id)
                Task {
                    do {
                        if PinRules.unpins(items) {
                            try await engine.unpin(itemIDs: ids)
                        } else {
                            try await engine.pin(itemIDs: ids)
                        }
                    } catch {
                        SaverLog.failure(.store, "pin_failed", error)
                        NSSound.beep()
                    }
                }
            }
        ]
    }
}

/// What P does, and where the strip shows. Pure, for tests.
enum PinRules {
    /// P unpins when every selected item is pinned; otherwise it pins the ones that are not.
    static func unpins(_ items: [ItemSnapshot]) -> Bool {
        !items.isEmpty && items.allSatisfy { $0.item.pinKey != nil }
    }

    /// The strip shows on All and Inbox when there are pins and no search narrows the grid.
    static func showsStrip(destination: LibraryScope, searching: Bool, pins: Int) -> Bool {
        pins > 0 && !searching && (destination == .all || destination == .inbox)
    }

    /// The index a dragged pin lands at in the strip without it, from the tile it was dropped on.
    static func dropIndex(moving id: EntityID, onto target: EntityID, in order: [EntityID]) -> Int? {
        // In the strip without the moved pin, the target's old index is just after the target when
        // the pin came from its left and the target itself when it came from its right: either way
        // the pin takes the target's place.
        guard id != target, order.contains(id), let index = order.firstIndex(of: target) else { return nil }
        return index
    }

    /// What a drop of `ids` on the strip does: the ones not pinned yet are pinned (last, in their
    /// order), then each dropped item moves to `target`'s place. Without a target, on the strip
    /// itself, nothing moves. `order` is the pin order afterwards.
    struct Drop: Equatable {
        var pin: [EntityID] = []
        var moves: [Move] = []
        var order: [EntityID] = []

        struct Move: Equatable {
            let id: EntityID
            let index: Int
        }
    }

    static func drop(_ ids: [EntityID], onto target: EntityID?, pins: [EntityID]) -> Drop {
        var drop = Drop()
        var dropped: [EntityID] = []
        for id in ids where !dropped.contains(id) { dropped.append(id) }
        drop.pin = dropped.filter { !pins.contains($0) }
        drop.order = pins + drop.pin
        guard let target else { return drop }
        for id in dropped {
            guard let index = dropIndex(moving: id, onto: target, in: drop.order) else { continue }
            drop.order.removeAll { $0 == id }
            drop.order.insert(id, at: index)
            drop.moves.append(Drop.Move(id: id, index: index))
        }
        return drop
    }
}

/// The strip: small tiles in pin order. A click opens the item; a drag onto another tile moves it
/// there; a card from the grid dropped on a tile is pinned in its place, or last on the strip itself.
struct PinnedStrip: View {
    let context: LibraryContext
    let pins: [ItemSnapshot]
    @State private var targeted = false

    static let tile: CGFloat = 76

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label(PinStrings.title, systemImage: "pin")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ForEach(pins) { pin in
                        PinTile(snapshot: pin, selected: context.browser.selection.ids.contains(pin.id))
                            .onTapGesture { context.browser.open(pin.id) }
                            .onDrag {
                                ItemDrag.provider(pin.id)
                            } preview: {
                                PinTile(snapshot: pin, selected: false).opacity(0.8)
                            }
                            .onDrop(of: [ItemDrag.type], isTargeted: nil) { providers in
                                drop(providers, onto: pin.id)
                            }
                            .contextMenu {
                                Button(PinStrings.unpin) { unpin(pin.id) }
                                    .accessibilityIdentifier("pins.unpin.\(pin.id)")
                            }
                    }
                }
                .padding(.vertical, 2)
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 8)
        .contentShape(Rectangle())
        .onDrop(of: [ItemDrag.type], isTargeted: $targeted) { providers in
            drop(providers, onto: nil)
        }
        .background {
            if targeted {
                RoundedRectangle(cornerRadius: 10).fill(Color.accentColor.opacity(0.08))
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("pins.strip")
    }

    /// Pins what is new and moves it to the tile it landed on (`PinRules.drop`).
    private func drop(_ providers: [NSItemProvider], onto target: EntityID?) -> Bool {
        let pins = pins.map(\.id)
        let engine = context.engine
        Task {
            let plan = PinRules.drop(await ItemDrag.ids(providers), onto: target, pins: pins)
            do {
                if !plan.pin.isEmpty { try await engine.pin(itemIDs: plan.pin) }
                for move in plan.moves { try await engine.movePin(move.id, toIndex: move.index) }
            } catch {
                SaverLog.failure(.store, "pin_drop_failed", error)
                NSSound.beep()
            }
        }
        return true
    }

    private func unpin(_ id: EntityID) {
        let engine = context.engine
        Task { try? await engine.unpin(itemIDs: [id]) }
    }
}

/// One pinned item: its thumbnail, or its type on paper, with its title as help.
private struct PinTile: View {
    let snapshot: ItemSnapshot
    let selected: Bool
    @State private var image: CGImage?

    var body: some View {
        ZStack {
            if let image {
                Image(decorative: image, scale: 1)
                    .resizable()
                    .aspectRatio(contentMode: .fill)
            } else if case let .text(card) = snapshot.cardStyle, case let .plain(text) = card {
                Text(text)
                    .font(.system(size: 9, design: .serif))
                    .padding(6)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            } else {
                Image(systemName: LibraryScope.symbol(for: snapshot.item.type))
                    .font(.title2)
                    .foregroundStyle(.secondary)
            }
        }
        .frame(width: PinnedStrip.tile, height: PinnedStrip.tile)
        .background(CardChrome.surface(snapshot.cardStyle))
        .cardChrome(selected: selected, hovered: false)
        .help(snapshot.title)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(snapshot.title)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("pins.tile.\(snapshot.id)")
        .task(id: snapshot.cardFile) {
            guard let file = snapshot.cardFile else {
                image = nil
                return
            }
            let pixels = ThumbnailCache.pixels(for: PinnedStrip.tile, scale: NSScreen.main?.backingScaleFactor ?? 2)
            if let cached = ThumbnailCache.shared.image(for: file, pixels: pixels) {
                image = cached
                return
            }
            image = await withCheckedContinuation { continuation in
                ThumbnailCache.shared.load(file, pixels: pixels) { continuation.resume(returning: $0) }
            }
        }
    }
}

/// Pin strings (table `Pins`).
enum PinStrings {
    static var title: String { String(localized: "Pinned", table: "Pins") }
    static var pin: String { String(localized: "Pin", table: "Pins") }
    static var unpin: String { String(localized: "Unpin", table: "Pins") }
}
