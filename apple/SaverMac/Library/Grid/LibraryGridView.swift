import AppKit
@preconcurrency import QuickLookUI
import SaverCore
import SwiftUI

/// The library grid or list: an `NSCollectionView` over `GridLayout` (ADR-0009). The browser
/// owns the items and the selection; this view shows them and reports input back.
struct LibraryGridView: NSViewRepresentable {
    let context: LibraryContext
    let items: [ItemSnapshot]
    let ids: [EntityID]
    let selection: GridSelection
    let mode: GridLayout.Mode
    let thumbnailSize: Double
    let revealToken: Int
    /// The quick-note cell leads the first column (WP-9.7).
    let showsComposer: Bool

    init(context: LibraryContext, showsComposer: Bool = false) {
        let browser = context.browser
        self.context = context
        items = browser.visibleItems
        ids = browser.visibleIDs
        selection = browser.selection
        mode = browser.mode
        thumbnailSize = browser.thumbnailSize
        revealToken = browser.revealToken
        self.showsComposer = showsComposer && browser.mode == .grid
    }

    /// The app's spacing (WP-9.4); `GridLayout.Metrics()` keeps the defaults the layout tests use.
    static func metrics(thumbnailSize: Double) -> GridLayout.Metrics {
        var metrics = GridLayout.Metrics()
        metrics.thumbnailSize = thumbnailSize
        metrics.spacing = 18
        metrics.inset = 20
        return metrics
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> NSScrollView {
        let coordinator = context.coordinator
        let collection = LibraryCollectionView()
        collection.collectionViewLayout = coordinator.layout
        collection.register(LibraryCardItem.self, forItemWithIdentifier: LibraryCardItem.identifier)
        collection.register(
            ComposerSupplementaryView.self, forSupplementaryViewOfKind: LibraryCollectionLayout.composerKind,
            withIdentifier: ComposerSupplementaryView.identifier)
        collection.dataSource = coordinator
        collection.delegate = coordinator
        collection.input = coordinator
        collection.isSelectable = false
        collection.backgroundColors = [.clear]
        collection.wantsLayer = true
        let scroll = NSScrollView()
        scroll.documentView = collection
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        scroll.automaticallyAdjustsContentInsets = true
        coordinator.collection = collection
        // After the layout pass that resized the cards (reconfiguring inside it is not allowed).
        coordinator.layout.onResize = { [weak coordinator] in
            DispatchQueue.main.async { coordinator?.refreshVisible() }
        }
        coordinator.update(self)
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        context.coordinator.update(self)
    }

    @MainActor
    final class Coordinator: NSObject, NSCollectionViewDataSource, NSCollectionViewDelegate, LibraryGridInput,
        NSDraggingSource, QLPreviewPanelDataSource, QLPreviewPanelDelegate
    {
        let layout = LibraryCollectionLayout()
        weak var collection: LibraryCollectionView?
        private(set) var parent: LibraryGridView?
        private(set) var items: [ItemSnapshot] = []
        private var index: [EntityID: Int] = [:]
        private var hovered: EntityID?
        private var revealToken: Int?
        private var previewURLs: [URL] = []
        private var aspects: [Double] = []
        private var captions: [CGFloat] = []

        private var browser: LibraryBrowser? { parent?.context.browser }
        private var features: [any LibraryFeature] { LibraryFeatures.all }

        func update(_ view: LibraryGridView) {
            let old = parent
            parent = view
            guard let collection else { return }
            let idsChanged = old?.ids != view.ids
            let itemsChanged = idsChanged || old?.items != view.items
            if itemsChanged {
                items = view.items
                if idsChanged { index = Dictionary(uniqueKeysWithValues: view.ids.enumerated().map { ($1, $0) }) }
                // Once per change of the items, not on every update (10,000 items, TEST-11).
                aspects = items.map(\.gridAspect)
                captions = items.map(CardStyle.captionHeight)
            }
            let metrics = LibraryGridView.metrics(thumbnailSize: view.thumbnailSize)
            let modeChanged = old?.mode != view.mode
            ComposerModel.shared(for: view.context.engine).shown = view.showsComposer
            let framesChanged = layout.configure(
                aspects: aspects, captions: view.mode == .grid ? captions : nil,
                leading: view.showsComposer ? ComposerCell.height : nil, mode: view.mode, metrics: metrics)
            collection.setAccessibilityIdentifier(view.mode == .grid ? "library.grid" : "library.list")
            let registered = Set(features.flatMap(\.dropTypes))
            if Set(collection.registeredDraggedTypes) != registered {
                collection.registerForDraggedTypes(Array(registered))
            }
            if idsChanged || modeChanged || old?.showsComposer != view.showsComposer {
                collection.reloadData()
            } else if framesChanged || old?.items != view.items || old?.selection != view.selection {
                refreshVisible()
            }
            if old?.selection != view.selection { reloadPreview() }
            if revealToken != view.revealToken {
                revealToken = view.revealToken
                // After the layout pass, so the frames match the new width, mode or filter.
                DispatchQueue.main.async { [weak self] in self?.revealFocus() }
            }
        }

        // MARK: Cells

        func numberOfSections(in collectionView: NSCollectionView) -> Int { 1 }

        func collectionView(_ collectionView: NSCollectionView, numberOfItemsInSection section: Int) -> Int {
            items.count
        }

        func collectionView(_ collectionView: NSCollectionView, itemForRepresentedObjectAt indexPath: IndexPath)
            -> NSCollectionViewItem
        {
            let cell = collectionView.makeItem(withIdentifier: LibraryCardItem.identifier, for: indexPath)
            if let cell = cell as? LibraryCardItem { configure(cell, at: indexPath.item) }
            return cell
        }

        func collectionView(
            _ collectionView: NSCollectionView, viewForSupplementaryElementOfKind kind: NSCollectionView.SupplementaryElementKind,
            at indexPath: IndexPath
        ) -> NSView {
            let view = collectionView.makeSupplementaryView(
                ofKind: kind, withIdentifier: ComposerSupplementaryView.identifier, for: indexPath)
            if let composer = view as? ComposerSupplementaryView, let parent {
                composer.configure(ComposerModel.shared(for: parent.context.engine))
            }
            return view
        }

        private func configure(_ cell: LibraryCardItem, at position: Int) {
            guard items.indices.contains(position), let parent else { return }
            let snapshot = items[position]
            let grid = layout.current()
            let imageHeight = grid.frames.indices.contains(position) ? grid.imageFrame(position).height : 0
            let points = parent.mode == .grid ? grid.columnWidth : 40
            let scale = collection?.window?.backingScaleFactor ?? 2
            let pixels = ThumbnailCache.pixels(for: points, scale: scale)
            let file = snapshot.cardFile
            let image = file.flatMap { ThumbnailCache.shared.image(for: $0, pixels: pixels) }
            cell.configure(
                CardModel(
                    snapshot: snapshot, mode: parent.mode, image: image,
                    selected: parent.selection.ids.contains(snapshot.id), hovered: hovered == snapshot.id,
                    imageHeight: imageHeight))
            if image == nil, let file {
                let id = snapshot.id
                ThumbnailCache.shared.load(file, pixels: pixels) { [weak self] image in
                    guard image != nil, let self, let position = self.index[id] else { return }
                    self.refresh(position)
                }
            }
        }

        private func refresh(_ position: Int) {
            guard let cell = collection?.item(at: IndexPath(item: position, section: 0)) as? LibraryCardItem else {
                return
            }
            configure(cell, at: position)
        }

        fileprivate func refreshVisible() {
            for path in collection?.indexPathsForVisibleItems() ?? [] { refresh(path.item) }
        }

        private func revealFocus() {
            guard let collection, let browser, let id = browser.selection.visibleFocus(in: browser.visibleIDs),
                let position = index[id]
            else { return }
            reveal(position, in: collection)
        }

        private func reveal(_ position: Int, in collection: NSCollectionView) {
            let grid = layout.current()
            guard grid.frames.indices.contains(position) else { return }
            collection.scrollToVisible(grid.frames[position].insetBy(dx: 0, dy: -grid.metrics.spacing))
        }

        // MARK: Input

        func gridClick(at position: Int?, kind: GridSelection.Click, count: Int) {
            guard let browser else { return }
            guard let position, items.indices.contains(position) else {
                if kind == .replace { browser.selection.clear() }
                return
            }
            let id = items[position].id
            if count >= 2 {
                browser.open(id)
            } else {
                browser.selection.click(id, kind, order: browser.visibleIDs)
            }
        }

        func gridKey(_ event: NSEvent) -> Bool {
            guard let browser, let context = parent?.context else { return false }
            let selected = browser.selectedItems
            for command in features.flatMap({ $0.commands(context) }) {
                guard let shortcut = command.shortcut, shortcut.matches(event) else { continue }
                // A disabled command leaves the key to the next one and to the built-in keys (Space).
                guard !command.needsSelection || !selected.isEmpty, command.isEnabled(selected) else { continue }
                command.perform(selected)
                return true
            }
            let flags = event.modifierFlags.intersection([.command, .option, .control])
            guard flags.isEmpty else { return false }
            // WP-9.5: with an item open in the overlay, Left and Right page through the grid's
            // items in order and Escape closes it.
            if browser.opened != nil {
                switch event.keyCode {
                case 123: if !browser.openAdjacent(-1) { NSSound.beep() }
                case 124: if !browser.openAdjacent(1) { NSSound.beep() }
                case 53: browser.closeOpened()
                case 49: togglePreview()
                case 125, 126, 36, 76: break
                default: return false
                }
                return true
            }
            let extending = event.modifierFlags.contains(.shift)
            switch event.keyCode {
            case 123: move(.left, extending)
            case 124: move(.right, extending)
            case 125: move(.down, extending)
            case 126: move(.up, extending)
            case 49: togglePreview()
            case 36, 76:
                guard let id = browser.selection.visibleFocus(in: browser.visibleIDs) else { return false }
                browser.open(id)
            case 53: browser.selection.clear()
            default: return false
            }
            return true
        }

        private func move(_ direction: GridLayout.Direction, _ extending: Bool) {
            guard let browser, let collection else { return }
            browser.selection.move(direction, layout: layout.current(), order: browser.visibleIDs, extending: extending)
            if let id = browser.selection.focus, let position = index[id] { reveal(position, in: collection) }
        }

        func gridSelectAll() {
            guard let browser else { return }
            browser.selection.selectAll(browser.visibleIDs)
        }

        func gridHover(_ position: Int?) {
            let id = position.flatMap { items.indices.contains($0) ? items[$0].id : nil }
            guard id != hovered else { return }
            let previous = hovered.flatMap { index[$0] }
            hovered = id
            for position in [previous, position].compactMap({ $0 }) { refresh(position) }
        }

        func gridMenu(at position: Int?) -> NSMenu? {
            guard let browser, let context = parent?.context else { return nil }
            if let position, items.indices.contains(position), !browser.selection.ids.contains(items[position].id) {
                browser.selection.click(items[position].id, .replace, order: browser.visibleIDs)
            }
            let selected = browser.selectedItems
            let menu = NSMenu()
            if let focus = browser.selection.visibleFocus(in: browser.visibleIDs), position != nil {
                menu.addItem(MenuAction(String(localized: "Open", table: "Library")) { browser.open(focus) })
                menu.addItem(MenuAction(String(localized: "Quick Look", table: "Library")) { [weak self] in
                    self?.togglePreview()
                })
            }
            let commands = features.flatMap { $0.commands(context) }
            if !commands.isEmpty, !menu.items.isEmpty { menu.addItem(.separator()) }
            for command in commands {
                let item = MenuAction(command.title, image: command.systemImage) { command.perform(selected) }
                item.isEnabled = (!command.needsSelection || !selected.isEmpty) && command.isEnabled(selected)
                menu.addItem(item)
            }
            menu.autoenablesItems = false
            return menu.items.isEmpty ? nil : menu
        }

        // MARK: Drag and drop, Copy, Paste

        func gridBeginDrag(from event: NSEvent, in view: NSCollectionView) -> Bool {
            guard let browser, let context = parent?.context else { return false }
            let grid = layout.current()
            var drags: [NSDraggingItem] = []
            for snapshot in browser.selectedItems {
                guard let position = index[snapshot.id] else { continue }
                // Every card carries its id for the pinned strip (WP-9.6); one without an original
                // drags within Saver only.
                let writer =
                    features.lazy.compactMap({ $0.dragWriter(snapshot, context: context) }).first
                    ?? ItemDrag.pasteboardItem(snapshot.id)
                let drag = NSDraggingItem(pasteboardWriter: writer)
                drag.setDraggingFrame(grid.frames[position], contents: nil)
                drags.append(drag)
            }
            guard !drags.isEmpty else { return false }
            view.beginDraggingSession(with: drags, event: event, source: self)
            return true
        }

        nonisolated func draggingSession(
            _ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext
        ) -> NSDragOperation {
            .copy
        }

        func collectionView(
            _ collectionView: NSCollectionView, validateDrop info: any NSDraggingInfo,
            proposedIndexPath: AutoreleasingUnsafeMutablePointer<NSIndexPath>,
            dropOperation: UnsafeMutablePointer<NSCollectionView.DropOperation>
        ) -> NSDragOperation {
            // A drag that started in this grid is not an import.
            guard info.draggingSource as? Coordinator !== self else { return [] }
            let types = Set(info.draggingPasteboard.types ?? [])
            // Nor is a pin tile or a card from another window.
            guard !types.contains(ItemDrag.pasteboardType) else { return [] }
            return features.contains { !types.isDisjoint(with: $0.dropTypes) } ? .copy : []
        }

        func collectionView(
            _ collectionView: NSCollectionView, acceptDrop info: any NSDraggingInfo, indexPath: IndexPath,
            dropOperation: NSCollectionView.DropOperation
        ) -> Bool {
            guard let context = parent?.context else { return false }
            return features.contains { $0.drop(info.draggingPasteboard, context: context) }
        }

        func gridCanPaste() -> Bool {
            guard let context = parent?.context else { return false }
            return features.contains { $0.canPaste(.general, context: context) }
        }

        func gridPaste() {
            guard let context = parent?.context else { return }
            _ = features.contains { $0.paste(.general, context: context) }
        }

        func gridCanCopy() -> Bool {
            guard let browser, let context = parent?.context, !browser.selectedItems.isEmpty else { return false }
            return features.contains { $0.canCopy(browser.selectedItems, context: context) }
        }

        func gridCopy() {
            guard let browser, let context = parent?.context else { return }
            let selected = browser.selectedItems
            guard !selected.isEmpty else { return }
            _ = features.contains { $0.canCopy(selected, context: context) && $0.copy(selected, to: .general, context: context) }
        }

        // MARK: Quick Look

        /// Space: Quick Look for the selected items that have a file here (the feature's file
        /// first, else the original). Items without a file are left out; with none, a beep.
        func togglePreview() {
            guard let panel = QLPreviewPanel.shared() else { return }
            if QLPreviewPanel.sharedPreviewPanelExists(), panel.isVisible {
                panel.orderOut(nil)
                return
            }
            previewURLs = currentPreviewURLs()
            guard !previewURLs.isEmpty else {
                NSSound.beep()
                return
            }
            panel.makeKeyAndOrderFront(nil)
        }

        /// The files Space would show now.
        var previewItems: [URL] { currentPreviewURLs() }

        private func currentPreviewURLs() -> [URL] {
            guard let browser, let context = parent?.context else { return [] }
            return browser.selectedItems.compactMap { snapshot in
                features.lazy.compactMap { $0.previewURL(snapshot, context: context) }.first ?? snapshot.primaryFile
            }
        }

        private func reloadPreview() {
            guard QLPreviewPanel.sharedPreviewPanelExists(), let panel = QLPreviewPanel.shared(), panel.isVisible
            else { return }
            previewURLs = currentPreviewURLs()
            panel.reloadData()
        }

        func gridPreview(_ panel: QLPreviewPanel, begin: Bool) {
            panel.dataSource = begin ? self : nil
            panel.delegate = begin ? self : nil
        }

        nonisolated func numberOfPreviewItems(in panel: QLPreviewPanel!) -> Int {
            MainActor.assumeIsolated { previewURLs.count }
        }

        nonisolated func previewPanel(_ panel: QLPreviewPanel!, previewItemAt index: Int) -> (any QLPreviewItem)! {
            let url = MainActor.assumeIsolated { previewURLs.indices.contains(index) ? previewURLs[index] : nil }
            return url.map { $0 as NSURL }
        }

        /// Arrow keys in the panel move the grid's selection; the panel follows.
        nonisolated func previewPanel(_ panel: QLPreviewPanel!, handle event: NSEvent!) -> Bool {
            guard let event, event.type == .keyDown, [123, 124, 125, 126].contains(event.keyCode) else { return false }
            nonisolated(unsafe) let key = event
            return MainActor.assumeIsolated {
                _ = gridKey(key)
                return true
            }
        }
    }
}

/// A menu item that runs a closure.
@MainActor
final class MenuAction: NSMenuItem {
    private let run: @MainActor () -> Void

    init(_ title: String, image: String? = nil, run: @escaping @MainActor () -> Void) {
        self.run = run
        super.init(title: title, action: #selector(fire), keyEquivalent: "")
        target = self
        if let image { self.image = NSImage(systemSymbolName: image, accessibilityDescription: nil) }
    }

    required init(coder: NSCoder) { fatalError("init(coder:) is not used") }

    @objc private func fire() {
        run()
    }
}
