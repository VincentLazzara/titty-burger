import AppKit
import SaverCore
import SwiftUI

/// The tiles of the shelf, in order, in a horizontal `NSCollectionView`: reorder by drag, drops
/// from other apps (imports), drops from the library grid, Paste, remove. Like the library grid,
/// the collection view owns the input and the cells are SwiftUI.
struct ShelfTiles: NSViewRepresentable {
    let model: ShelfModel
    let context: LibraryContext
    let entries: [ShelfModel.Entry]

    func makeCoordinator() -> ShelfTilesCoordinator { ShelfTilesCoordinator() }

    func makeNSView(context: Context) -> NSScrollView {
        let coordinator = context.coordinator
        let layout = NSCollectionViewFlowLayout()
        layout.scrollDirection = .horizontal
        layout.itemSize = ShelfTilesCoordinator.tileSize
        layout.minimumInteritemSpacing = 8
        layout.minimumLineSpacing = 8
        layout.sectionInset = NSEdgeInsets(top: 4, left: 12, bottom: 4, right: 12)
        let collection = ShelfCollectionView()
        collection.collectionViewLayout = layout
        collection.register(ShelfTileItem.self, forItemWithIdentifier: ShelfTileItem.identifier)
        collection.dataSource = coordinator
        collection.delegate = coordinator
        collection.input = coordinator
        collection.isSelectable = false
        collection.backgroundColors = [.clear]
        collection.registerForDraggedTypes([ShelfTilesCoordinator.itemType, .fileURL, .png, .tiff])
        collection.setAccessibilityIdentifier("shelf.tiles")
        let scroll = NSScrollView()
        scroll.documentView = collection
        scroll.hasHorizontalScroller = true
        scroll.hasVerticalScroller = false
        scroll.drawsBackground = false
        coordinator.collection = collection
        coordinator.update(self)
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.update(self)
    }
}

/// What the shelf's collection view asks of its coordinator.
@MainActor
protocol ShelfTilesInput: AnyObject {
    func tileClick(at index: Int?, removeHit: Bool)
    func tileBeginDrag(at index: Int, event: NSEvent, in view: NSCollectionView) -> Bool
    func tileMenu(at index: Int?) -> NSMenu?
    func canPaste() -> Bool
    func paste()
}

final class ShelfCollectionView: NSCollectionView, NSUserInterfaceValidations {
    weak var input: (any ShelfTilesInput)?
    private var mouseDownEvent: NSEvent?
    private var dragging = false
    private var removing: Int?

    override var acceptsFirstResponder: Bool { true }

    static let removeSize: CGFloat = 26

    /// The tile under `point`, and whether the point is on its remove button.
    func hit(_ point: NSPoint) -> (index: Int, remove: Bool)? {
        for path in indexPathsForVisibleItems() {
            guard let frame = layoutAttributesForItem(at: path)?.frame, frame.contains(point) else { continue }
            let remove = NSRect(
                x: frame.maxX - Self.removeSize, y: frame.minY, width: Self.removeSize, height: Self.removeSize)
            return (path.item, remove.contains(point))
        }
        return nil
    }

    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        let hit = hit(convert(event.locationInWindow, from: nil))
        removing = hit?.remove == true ? hit?.index : nil
        mouseDownEvent = removing == nil && hit != nil ? event : nil
        dragging = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let down = mouseDownEvent, !dragging else { return }
        let start = down.locationInWindow
        guard hypot(event.locationInWindow.x - start.x, event.locationInWindow.y - start.y) > 4,
            let hit = hit(convert(start, from: nil))
        else { return }
        dragging = input?.tileBeginDrag(at: hit.index, event: down, in: self) ?? false
    }

    override func mouseUp(with event: NSEvent) {
        defer {
            mouseDownEvent = nil
            removing = nil
            dragging = false
        }
        guard !dragging else { return }
        let hit = hit(convert(event.locationInWindow, from: nil))
        input?.tileClick(at: hit?.index, removeHit: hit?.remove == true && hit?.index == removing)
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        input?.tileMenu(at: hit(convert(event.locationInWindow, from: nil))?.index)
    }

    @objc func paste(_ sender: Any?) {
        input?.paste()
    }

    func validateUserInterfaceItem(_ item: any NSValidatedUserInterfaceItem) -> Bool {
        if item.action == #selector(paste(_:)) { return input?.canPaste() ?? false }
        return item.action.map(responds(to:)) ?? false
    }
}

/// One tile: a SwiftUI view in a hosting view that lets clicks through to the collection view.
final class ShelfTileItem: NSCollectionViewItem {
    static let identifier = NSUserInterfaceItemIdentifier("ShelfTileItem")
    private var hosting: NSHostingView<ShelfTileContent>?
    private(set) var content: ShelfTileContent?

    override func loadView() {
        view = ShelfPassthroughView()
    }

    func configure(_ content: ShelfTileContent) {
        self.content = content
        if let hosting {
            hosting.rootView = content
        } else {
            let hosting = NSHostingView(rootView: content)
            hosting.sizingOptions = []
            hosting.frame = view.bounds
            hosting.autoresizingMask = [.width, .height]
            view.addSubview(hosting)
            self.hosting = hosting
        }
    }
}

private final class ShelfPassthroughView: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

@MainActor
final class ShelfTilesCoordinator: NSObject, NSCollectionViewDataSource, NSCollectionViewDelegate, NSDraggingSource,
    ShelfTilesInput
{
    static let tileSize = NSSize(width: 112, height: 104)
    /// The shelf item id of a tile that is being reordered.
    static let itemType = NSPasteboard.PasteboardType("com.saver.shelf-item")

    weak var collection: ShelfCollectionView?
    private var parent: ShelfTiles?
    private var entries: [ShelfModel.Entry] = []

    private var model: ShelfModel? { parent?.model }

    func update(_ view: ShelfTiles) {
        let changed = entries != view.entries
        parent = view
        entries = view.entries
        if changed { collection?.reloadData() }
    }

    // MARK: Cells

    func numberOfSections(in collectionView: NSCollectionView) -> Int { 1 }

    func collectionView(_ collectionView: NSCollectionView, numberOfItemsInSection section: Int) -> Int {
        entries.count
    }

    func collectionView(_ collectionView: NSCollectionView, itemForRepresentedObjectAt indexPath: IndexPath)
        -> NSCollectionViewItem
    {
        let cell = collectionView.makeItem(withIdentifier: ShelfTileItem.identifier, for: indexPath)
        if let cell = cell as? ShelfTileItem { configure(cell, at: indexPath.item) }
        return cell
    }

    private func configure(_ cell: ShelfTileItem, at position: Int) {
        guard entries.indices.contains(position) else { return }
        let entry = entries[position]
        let scale = collection?.window?.backingScaleFactor ?? 2
        let pixels = ThumbnailCache.pixels(for: Self.tileSize.width, scale: scale)
        let file = entry.snapshot.thumbnailFile ?? entry.snapshot.primaryFile
        let image = file.flatMap { ThumbnailCache.shared.image(for: $0, pixels: pixels) }
        cell.configure(ShelfTileContent(entry: entry, image: image))
        if image == nil, let file {
            let id = entry.id
            ThumbnailCache.shared.load(file, pixels: pixels) { [weak self] image in
                guard image != nil, let self, let position = self.entries.firstIndex(where: { $0.id == id }),
                    let cell = self.collection?.item(at: IndexPath(item: position, section: 0)) as? ShelfTileItem
                else { return }
                self.configure(cell, at: position)
            }
        }
    }

    // MARK: Input

    func tileClick(at index: Int?, removeHit: Bool) {
        guard removeHit, let index, entries.indices.contains(index) else { return }
        model?.remove(entries[index].id)
    }

    func tileMenu(at index: Int?) -> NSMenu? {
        guard let index, entries.indices.contains(index) else { return nil }
        let id = entries[index].id
        let menu = NSMenu()
        menu.addItem(
            MenuAction(String(localized: "Remove from Shelf", table: "Shelf"), image: "minus.circle") { [weak self] in
                self?.model?.remove(id)
            })
        return menu
    }

    func canPaste() -> Bool {
        ShelfImporter.canImport(from: .general)
    }

    /// Edit > Paste while the shelf has focus: the only place the shelf reads the pasteboard.
    func paste() {
        guard let model else { return }
        let inputs = ShelfImporter.inputs(from: .general)
        Task { await model.importInputs(inputs) }
    }

    func tileBeginDrag(at index: Int, event: NSEvent, in view: NSCollectionView) -> Bool {
        guard entries.indices.contains(index), let frame = (view as? ShelfCollectionView)?.layoutAttributesForItem(
            at: IndexPath(item: index, section: 0))?.frame
        else { return false }
        let item = NSPasteboardItem()
        item.setString(entries[index].id.string, forType: Self.itemType)
        let drag = NSDraggingItem(pasteboardWriter: item)
        let snapshot = entries[index].snapshot
        drag.setDraggingFrame(frame, contents: (snapshot.thumbnailFile ?? snapshot.primaryFile).flatMap { NSImage(contentsOf: $0) })
        view.beginDraggingSession(with: [drag], event: event, source: self)
        return true
    }

    nonisolated func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext)
        -> NSDragOperation
    {
        context == .withinApplication ? .move : []
    }

    // MARK: Drops

    private enum DropSource {
        case shelf, grid, other
    }

    private func source(of info: any NSDraggingInfo) -> DropSource {
        if let source = info.draggingSource {
            if source as? ShelfTilesCoordinator === self { return .shelf }
            if source is LibraryGridView.Coordinator { return .grid }
        }
        return .other
    }

    func collectionView(
        _ collectionView: NSCollectionView, validateDrop info: any NSDraggingInfo,
        proposedIndexPath: AutoreleasingUnsafeMutablePointer<NSIndexPath>,
        dropOperation: UnsafeMutablePointer<NSCollectionView.DropOperation>
    ) -> NSDragOperation {
        dropOperation.pointee = .before
        switch source(of: info) {
        case .shelf: return .move
        case .grid: return parent?.context.browser.selectedItems.isEmpty == false ? .copy : []
        case .other: return ShelfImporter.canImport(from: info.draggingPasteboard) ? .copy : []
        }
    }

    func collectionView(
        _ collectionView: NSCollectionView, acceptDrop info: any NSDraggingInfo, indexPath: IndexPath,
        dropOperation: NSCollectionView.DropOperation
    ) -> Bool {
        guard let model, let context = parent?.context else { return false }
        let index = min(indexPath.item, entries.count)
        switch source(of: info) {
        case .shelf:
            guard let text = info.draggingPasteboard.string(forType: Self.itemType), let id = EntityID(text),
                let from = entries.firstIndex(where: { $0.id == id })
            else { return false }
            model.move(id, toIndex: from < index ? index - 1 : index)
            return true
        case .grid:
            // The grid's selection is what the drag carried.
            return model.add(context.browser.selectedItems.map(\.id), at: index) > 0
        case .other:
            let inputs = ShelfImporter.inputs(from: info.draggingPasteboard)
            guard !inputs.isEmpty else { return false }
            Task { await model.importInputs(inputs, at: index) }
            return true
        }
    }
}

// MARK: - Tile content

/// A tile: the image (or the item's type), its number, its title, one state line and the
/// remove mark. The collection view handles the remove click.
struct ShelfTileContent: View {
    let entry: ShelfModel.Entry
    let image: CGImage?
    private var snapshot: ItemSnapshot { entry.snapshot }

    var body: some View {
        VStack(spacing: 3) {
            ZStack {
                RoundedRectangle(cornerRadius: 6).fill(.quaternary.opacity(0.5))
                if let image {
                    Image(decorative: image, scale: 1)
                        .resizable()
                        .interpolation(.medium)
                        .aspectRatio(contentMode: .fit)
                } else {
                    Image(systemName: LibraryScope.symbol(for: snapshot.item.type))
                        .font(.title2)
                        .foregroundStyle(.secondary)
                }
            }
            .frame(height: 70)
            .clipShape(RoundedRectangle(cornerRadius: 6))
            .overlay(alignment: .topLeading) {
                Text("\(entry.position)")
                    .font(.caption2.weight(.bold).monospacedDigit())
                    .foregroundStyle(.white)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 1)
                    .background(Color.accentColor, in: Capsule())
                    .padding(4)
                    .accessibilityIdentifier("shelf.number-\(snapshot.id)")
            }
            .overlay(alignment: .topTrailing) {
                Image(systemName: "xmark.circle.fill")
                    .symbolRenderingMode(.palette)
                    .foregroundStyle(.white, .black.opacity(0.55))
                    .padding(4)
            }
            Text(snapshot.title)
                .font(.caption.weight(.medium))
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(caption)
                .font(.caption2)
                .foregroundStyle(snapshot.inTrash ? Color.orange : Color.secondary)
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(4)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(
            String(localized: "Item \(entry.position): \(snapshot.title)", table: "Shelf"))
        .accessibilityValue(caption)
        .accessibilityIdentifier("shelf.item-\(snapshot.id)")
    }

    /// Where the original stands, or the type: a shelf item whose file is not here says so.
    var caption: String {
        if snapshot.inTrash { return String(localized: "In Trash", table: "Shelf") }
        if snapshot.primary != nil, snapshot.primaryFile == nil {
            return snapshot.status.isArriving
                ? String(localized: "Still arriving", table: "Shelf")
                : String(localized: "Not on this Mac yet", table: "Shelf")
        }
        return CardText.type(snapshot.item.type)
    }
}
