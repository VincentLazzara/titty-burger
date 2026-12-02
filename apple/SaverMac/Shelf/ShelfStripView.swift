import AppKit
import SaverCore
import SwiftUI

/// The strip under the grid: a header with the shelf's actions and its note, then the tiles in
/// order. Every tile shows its number, so the order is the one Copy all, Drag all and Export use.
struct ShelfStripView: View {
    let model: ShelfModel
    let context: LibraryContext

    static let tilesHeight: CGFloat = 112

    var body: some View {
        let entries = model.entries
        VStack(spacing: 0) {
            Divider()
            header(count: entries.count)
            if let progress = model.progress { progressRow(progress) }
            if let notice = model.notice { noticeRow(notice) }
            ShelfTiles(model: model, context: context, entries: entries)
                .frame(height: Self.tilesHeight)
                .overlay { if entries.isEmpty { emptyHint } }
        }
        .background(.bar)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("shelf.strip")
    }

    private func header(count: Int) -> some View {
        HStack(spacing: 10) {
            Text("Shelf", tableName: "Shelf")
                .font(.headline)
            Text("\(count) items", tableName: "Shelf")
                .foregroundStyle(.secondary)
                .accessibilityIdentifier("shelf.count")
            Text("Some apps paste only the first item.", tableName: "Shelf")
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
                .accessibilityIdentifier("shelf.note")
            Spacer(minLength: 8)
            Button {
                Task { await model.copyAll() }
            } label: {
                Text("Copy all", tableName: "Shelf")
            }
            .help(String(localized: "Copy every item to the pasteboard, in shelf order", table: "Shelf"))
            .accessibilityIdentifier("shelf.copyAll")
            .disabled(count == 0 || model.busy)
            ShelfDragAllHandle(model: model, count: count)
                .frame(width: 92, height: 24)
            Button {
                Task { await exportToFolder() }
            } label: {
                Text("Export…", tableName: "Shelf")
            }
            .help(String(localized: "Copy the files to a folder, numbered in shelf order", table: "Shelf"))
            .accessibilityIdentifier("shelf.export")
            .disabled(count == 0 || model.busy)
            Button {
                model.clear()
            } label: {
                Text("Clear", tableName: "Shelf")
            }
            .help(String(localized: "Remove every item from the shelf. The items stay in your library.", table: "Shelf"))
            .accessibilityIdentifier("shelf.clear")
            .disabled(count == 0 || model.busy)
            Button {
                model.isShown = false
            } label: {
                Image(systemName: "xmark")
            }
            .buttonStyle(.borderless)
            .help(String(localized: "Hide the shelf", table: "Shelf"))
            .accessibilityLabel(String(localized: "Hide the shelf", table: "Shelf"))
            .accessibilityIdentifier("shelf.hide")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
    }

    private var emptyHint: some View {
        VStack(spacing: 2) {
            Text("The shelf is empty.", tableName: "Shelf")
                .font(.callout.weight(.medium))
            Text("Choose Add to Shelf in the library, or drop or paste files and images here.", tableName: "Shelf")
                .font(.caption)
        }
        .foregroundStyle(.secondary)
        .allowsHitTesting(false)
        .accessibilityIdentifier("shelf.empty")
    }

    private func progressRow(_ progress: ShelfProgress) -> some View {
        HStack(spacing: 8) {
            ProgressView(value: Double(progress.done), total: Double(max(progress.total, 1)))
                .frame(width: 140)
            Text("Downloading \(progress.done) of \(progress.total) originals…", tableName: "Shelf")
                .font(.caption)
                .foregroundStyle(.secondary)
            Spacer()
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 4)
        .accessibilityIdentifier("shelf.progress")
    }

    private func noticeRow(_ notice: ShelfNotice) -> some View {
        HStack(spacing: 8) {
            Image(systemName: notice.isWarning ? "exclamationmark.circle" : "checkmark.circle")
            Text(notice.text)
                .lineLimit(2)
            Spacer()
            Button {
                model.dismissNotice()
            } label: {
                Image(systemName: "xmark.circle.fill")
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(String(localized: "Dismiss", table: "Shelf"))
        }
        .font(.caption)
        .foregroundStyle(notice.isWarning ? Color.orange : Color.secondary)
        .padding(.horizontal, 12)
        .padding(.bottom, 4)
        .accessibilityElement(children: .contain)  // its children keep their own identifiers
        .accessibilityIdentifier("shelf.notice")
    }

    @MainActor private func exportToFolder() async {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.prompt = String(localized: "Export", table: "Shelf")
        panel.message = String(
            localized: "Choose a folder. Saver copies the files into it as 01, 02, … in shelf order.", table: "Shelf")
        guard await panel.begin() == .OK, let folder = panel.url else { return }
        let outcome = await model.export(to: folder)
        if !outcome.files.isEmpty { NSWorkspace.shared.activateFileViewerSelecting(outcome.files) }
    }
}

// MARK: - Drag all

/// The "Drag all" control: dragging it starts one dragging session with every shelf item. A
/// plain click explains how it works.
struct ShelfDragAllHandle: NSViewRepresentable {
    let model: ShelfModel
    let count: Int

    func makeNSView(context: Context) -> ShelfDragAllView {
        ShelfDragAllView()
    }

    func updateNSView(_ view: ShelfDragAllView, context: Context) {
        view.model = model
        view.count = count
    }
}

final class ShelfDragAllView: NSView, NSDraggingSource {
    var model: ShelfModel?
    var count = 0 {
        didSet {
            alphaValue = count == 0 ? 0.4 : 1
            setAccessibilityEnabled(count > 0)
        }
    }
    private var down: NSEvent?
    private var retained: [AnyObject] = []
    private let label = NSTextField(labelWithString: String(localized: "Drag all", table: "Shelf"))
    private let icon = NSImageView(image: NSImage(systemSymbolName: "square.stack.3d.up", accessibilityDescription: nil) ?? NSImage())

    override init(frame: NSRect) {
        super.init(frame: frame)
        wantsLayer = true
        layer?.cornerRadius = 6
        layer?.borderWidth = 1
        layer?.borderColor = NSColor.separatorColor.cgColor
        label.font = .systemFont(ofSize: 12)
        for view in [icon, label] {
            view.translatesAutoresizingMaskIntoConstraints = false
            addSubview(view)
        }
        NSLayoutConstraint.activate([
            icon.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 8),
            icon.centerYAnchor.constraint(equalTo: centerYAnchor),
            label.leadingAnchor.constraint(equalTo: icon.trailingAnchor, constant: 5),
            label.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(String(localized: "Drag all", table: "Shelf"))
        setAccessibilityIdentifier("shelf.dragAll")
        toolTip = String(localized: "Drag this into another app to drag every item, in shelf order", table: "Shelf")
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func hitTest(_ point: NSPoint) -> NSView? { bounds.contains(convert(point, from: superview)) ? self : nil }

    override func mouseDown(with event: NSEvent) {
        down = event
    }

    override func mouseUp(with event: NSEvent) {
        defer { down = nil }
        guard down != nil, count > 0 else { return }
        model?.post(String(localized: "To use Drag all, drag this button into another app.", table: "Shelf"))
    }

    override func mouseDragged(with event: NSEvent) {
        guard let start = down, let model, count > 0 else { return }
        guard hypot(event.locationInWindow.x - start.locationInWindow.x, event.locationInWindow.y - start.locationInWindow.y) > 3
        else { return }
        down = nil
        let drag = model.dragWriters()
        guard !drag.writers.isEmpty else { return }
        retained = drag.retained
        let tiles = model.entries
        let origin = convert(start.locationInWindow, from: nil)
        let items = drag.writers.enumerated().map { index, writer -> NSDraggingItem in
            let item = NSDraggingItem(pasteboardWriter: writer)
            // A short fan of the first few tiles; the rest sit under the last one.
            let step = CGFloat(min(index, 4)) * 6
            let frame = NSRect(x: origin.x - 24 + step, y: origin.y - 24 - step, width: 48, height: 48)
            let file = tiles.indices.contains(index) ? tiles[index].snapshot.thumbnailFile : nil
            item.setDraggingFrame(frame, contents: file.flatMap { NSImage(contentsOf: $0) })
            return item
        }
        beginDraggingSession(with: items, event: start, source: self)
    }

    func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext)
        -> NSDragOperation
    {
        context == .outsideApplication ? .copy : []
    }

    func draggingSession(_ session: NSDraggingSession, endedAt screenPoint: NSPoint, operation: NSDragOperation) {
        retained = []
    }
}
