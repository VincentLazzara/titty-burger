import AppKit
@preconcurrency import QuickLookUI
import SaverCore
import SwiftUI

/// The collection view layout: frames from `GridLayout` for the current width. Only the cards
/// in the visible rect get attributes, so 10,000 items cost no more than 50 (WP-2.1 budget).
final class LibraryCollectionLayout: NSCollectionViewLayout {
    /// The kind of the quick-note cell (WP-9.7), a supplementary view at `GridLayout.leadingFrame`.
    static let composerKind = "saver.composer"

    private(set) var grid = GridLayout(aspects: [], width: 0, mode: .grid)
    private var aspects: [Double] = []
    private var captions: [CGFloat] = []
    private var leading: CGFloat?
    private var mode = GridLayout.Mode.grid
    private var metrics = GridLayout.Metrics()
    private var width: CGFloat = -1
    private var dirty = true
    /// Called after a new width changed the frames (a window resize), so the cards' image boxes
    /// can follow; changes made through `configure` return true instead.
    var onResize: (() -> Void)?

    /// Returns true when the frames change.
    @discardableResult
    func configure(
        aspects: [Double], captions: [CGFloat]? = nil, leading: CGFloat? = nil, mode: GridLayout.Mode,
        metrics: GridLayout.Metrics
    ) -> Bool {
        let captions = captions ?? Array(repeating: metrics.captionHeight, count: aspects.count)
        guard aspects != self.aspects || captions != self.captions || leading != self.leading || mode != self.mode
            || metrics != self.metrics
        else { return false }
        self.aspects = aspects
        self.captions = captions
        self.leading = leading
        self.mode = mode
        self.metrics = metrics
        dirty = true
        invalidateLayout()
        return true
    }

    /// The layout for the current width, computed now if it is out of date.
    func current() -> GridLayout {
        prepare()
        return grid
    }

    private var availableWidth: CGFloat {
        collectionView?.enclosingScrollView?.contentView.bounds.width ?? collectionView?.bounds.width ?? 0
    }

    override func prepare() {
        super.prepare()
        let width = availableWidth
        guard dirty || width != self.width else { return }
        let resized = !dirty
        grid = GridLayout(aspects: aspects, captions: captions, leading: leading, width: width, mode: mode, metrics: metrics)
        self.width = width
        dirty = false
        if resized { onResize?() }
    }

    override var collectionViewContentSize: NSSize { grid.contentSize }

    override func layoutAttributesForElements(in rect: NSRect) -> [NSCollectionViewLayoutAttributes] {
        var result = grid.indices(in: rect).map(attributes)
        if let composer = grid.leadingFrame, composer.intersects(rect) { result.append(composerAttributes(composer)) }
        return result
    }

    override func layoutAttributesForSupplementaryView(
        ofKind elementKind: NSCollectionView.SupplementaryElementKind, at indexPath: IndexPath
    ) -> NSCollectionViewLayoutAttributes? {
        guard elementKind == Self.composerKind, let composer = grid.leadingFrame else { return nil }
        return composerAttributes(composer)
    }

    private func composerAttributes(_ frame: CGRect) -> NSCollectionViewLayoutAttributes {
        let attributes = NSCollectionViewLayoutAttributes(
            forSupplementaryViewOfKind: Self.composerKind, with: IndexPath(item: 0, section: 0))
        attributes.frame = frame
        return attributes
    }

    override func layoutAttributesForItem(at indexPath: IndexPath) -> NSCollectionViewLayoutAttributes? {
        grid.frames.indices.contains(indexPath.item) ? attributes(indexPath.item) : nil
    }

    override func shouldInvalidateLayout(forBoundsChange newBounds: NSRect) -> Bool {
        newBounds.width != width
    }

    private func attributes(_ index: Int) -> NSCollectionViewLayoutAttributes {
        let attributes = NSCollectionViewLayoutAttributes(forItemWith: IndexPath(item: index, section: 0))
        attributes.frame = grid.frames[index]
        return attributes
    }
}

/// One cell: a SwiftUI `CardCell` in a hosting view. Clicks pass through to the collection view,
/// which owns selection, so the card has no gestures of its own.
final class LibraryCardItem: NSCollectionViewItem {
    static let identifier = NSUserInterfaceItemIdentifier("LibraryCardItem")
    private var hosting: NSHostingView<CardCell>?
    private(set) var model: CardModel?

    override func loadView() {
        view = PassthroughView()
    }

    func configure(_ model: CardModel) {
        self.model = model
        if let hosting {
            hosting.rootView = CardCell(model: model)
        } else {
            let hosting = NSHostingView(rootView: CardCell(model: model))
            hosting.sizingOptions = []
            hosting.frame = view.bounds
            hosting.autoresizingMask = [.width, .height]
            view.addSubview(hosting)
            self.hosting = hosting
        }
    }
}

private final class PassthroughView: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

/// What the collection view asks of its controller (`LibraryGridView.Coordinator`).
@MainActor
protocol LibraryGridInput: AnyObject {
    func gridClick(at index: Int?, kind: GridSelection.Click, count: Int)
    func gridKey(_ event: NSEvent) -> Bool
    func gridSelectAll()
    func gridHover(_ index: Int?)
    func gridMenu(at index: Int?) -> NSMenu?
    func gridBeginDrag(from event: NSEvent, in view: NSCollectionView) -> Bool
    func gridCanPaste() -> Bool
    func gridPaste()
    func gridCanCopy() -> Bool
    func gridCopy()
    func gridPreview(_ panel: QLPreviewPanel, begin: Bool)
}

/// The grid's collection view: clicks, keys, hover, context menu, drag out, Copy, Paste and Quick Look
/// go to `input`; selection lives in `LibraryBrowser`, not in `NSCollectionView`.
final class LibraryCollectionView: NSCollectionView, NSUserInterfaceValidations {
    weak var input: (any LibraryGridInput)?
    private var mouseDownEvent: NSEvent?
    private var dragging = false
    private var tracking: NSTrackingArea?
    private var focusedOnce = false

    var libraryLayout: LibraryCollectionLayout? { collectionViewLayout as? LibraryCollectionLayout }

    override var acceptsFirstResponder: Bool { true }

    // A collection view with no items reports no accessibility children, so VoiceOver (and UI
    // tests) would not reach the quick-note cell of an empty library (WP-9.7). With items the
    // cell is already among them.
    override func accessibilityChildren() -> [Any]? {
        let children = super.accessibilityChildren() ?? []
        guard numberOfSections > 0, numberOfItems(inSection: 0) == 0 else { return children }
        return visibleSupplementaryViews(ofKind: LibraryCollectionLayout.composerKind).flatMap(\.subviews) + children
    }

    /// The card under `point` (collection view coordinates).
    func index(at point: NSPoint) -> Int? {
        guard let grid = libraryLayout?.current() else { return nil }
        let probe = NSRect(x: point.x, y: point.y, width: 1, height: 1)
        return grid.indices(in: probe).first { grid.frames[$0].contains(point) }
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let window, !focusedOnce else { return }
        focusedOnce = true
        // The grid takes the keyboard when the window opens, unless something else has it.
        DispatchQueue.main.async { [weak self] in
            guard let self, window.firstResponder === window || window.firstResponder == nil else { return }
            window.makeFirstResponder(self)
        }
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(
            rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect],
            owner: self)
        addTrackingArea(area)
        tracking = area
    }

    // MARK: - Mouse

    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        let point = convert(event.locationInWindow, from: nil)
        let flags = event.modifierFlags
        let kind: GridSelection.Click =
            flags.contains(.shift) ? .extend : flags.contains(.command) ? .toggle : .replace
        input?.gridClick(at: index(at: point), kind: kind, count: event.clickCount)
        mouseDownEvent = event
        dragging = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let down = mouseDownEvent, !dragging else { return }
        let start = down.locationInWindow
        let now = event.locationInWindow
        guard hypot(now.x - start.x, now.y - start.y) > 4 else { return }
        dragging = input?.gridBeginDrag(from: down, in: self) ?? false
    }

    override func mouseUp(with event: NSEvent) {
        mouseDownEvent = nil
        dragging = false
    }

    override func mouseMoved(with event: NSEvent) {
        input?.gridHover(index(at: convert(event.locationInWindow, from: nil)))
    }

    override func mouseExited(with event: NSEvent) {
        input?.gridHover(nil)
    }

    override func scrollWheel(with event: NSEvent) {
        super.scrollWheel(with: event)
        guard let window else { return }
        let point = convert(window.mouseLocationOutsideOfEventStream, from: nil)
        input?.gridHover(visibleRect.contains(point) ? index(at: point) : nil)
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        input?.gridMenu(at: index(at: convert(event.locationInWindow, from: nil)))
    }

    // MARK: - Keys and menu actions

    override func keyDown(with event: NSEvent) {
        if input?.gridKey(event) == true { return }
        super.keyDown(with: event)
    }

    override func selectAll(_ sender: Any?) {
        input?.gridSelectAll()
    }

    @objc func paste(_ sender: Any?) {
        input?.gridPaste()
    }

    @objc func copy(_ sender: Any?) {
        input?.gridCopy()
    }

    func validateUserInterfaceItem(_ item: any NSValidatedUserInterfaceItem) -> Bool {
        if item.action == #selector(paste(_:)) { return input?.gridCanPaste() ?? false }
        if item.action == #selector(copy(_:)) { return input?.gridCanCopy() ?? false }
        return item.action.map(responds(to:)) ?? false
    }

    // MARK: - Quick Look

    override func acceptsPreviewPanelControl(_ panel: QLPreviewPanel!) -> Bool { true }

    override func beginPreviewPanelControl(_ panel: QLPreviewPanel!) {
        MainActor.assumeIsolated { if let panel { input?.gridPreview(panel, begin: true) } }
    }

    override func endPreviewPanelControl(_ panel: QLPreviewPanel!) {
        MainActor.assumeIsolated { if let panel { input?.gridPreview(panel, begin: false) } }
    }
}
