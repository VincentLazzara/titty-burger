import AppKit
import SaverCore
import SwiftUI

/// The opened item over the dimmed grid (WP-9.5, LIB-05 Rev 07, LIB-08): its media on the left
/// (a feature's opened view — reader, record, transcript, note — when one applies), its details
/// and actions on the right. Left and Right move to the previous and next item of the grid
/// (`LibraryBrowser.openAdjacent`), Escape or a click on the dimmed grid closes it. The surface
/// takes a tint from the item's `dominant_color`.
struct ItemOverlay: View {
    let item: ItemSnapshot
    let context: LibraryContext

    static let detailsWidth: CGFloat = 360

    private var browser: LibraryBrowser { context.browser }

    var body: some View {
        ZStack {
            Color.black.opacity(0.32)
                .contentShape(Rectangle())
                .onTapGesture { browser.closeOpened() }
                .accessibilityLabel(OverlayStrings.close)
                .accessibilityAddTraits(.isButton)
                .accessibilityIdentifier("overlay.dim")
            OverlayPanel(item: item, context: context)
                .id(item.id)
                .background(OverlayTint.surface(item.item.dominantColor))
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(.primary.opacity(0.08))
                }
                .shadow(color: .black.opacity(0.25), radius: 30, y: 10)
                .padding(.horizontal, 44)
                .padding(.vertical, 24)
                .overlay(alignment: .leading) { pager(-1, "chevron.left", OverlayStrings.previous, "overlay.previous") }
                .overlay(alignment: .trailing) { pager(1, "chevron.right", OverlayStrings.next, "overlay.next") }
        }
        .onExitCommand { browser.closeOpened() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("overlay")
    }

    private func pager(_ step: Int, _ symbol: String, _ title: String, _ identifier: String) -> some View {
        let enabled = OverlayPaging.canMove(step, from: item.id, in: browser.visibleIDs)
        return Button {
            browser.openAdjacent(step)
        } label: {
            Image(systemName: symbol)
                .font(.title2.weight(.semibold))
                .frame(width: 30, height: 44)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.white.opacity(enabled ? 0.9 : 0.3))
        .disabled(!enabled)
        .padding(.horizontal, 6)
        .help(title)
        .accessibilityLabel(title)
        .accessibilityIdentifier(identifier)
    }
}

/// Paging rules, pure for tests.
enum OverlayPaging {
    static func canMove(_ step: Int, from id: EntityID, in order: [EntityID]) -> Bool {
        guard let index = order.firstIndex(of: id) else { return false }
        return order.indices.contains(index + step)
    }
}

/// The surface color: the window background with a little of the item's own color.
enum OverlayTint {
    static let amount = 0.10

    static func tint(_ hex: String?) -> Color? {
        hex.flatMap(Color.init(hex:))
    }

    static func surface(_ hex: String?) -> some View {
        ZStack {
            Color(nsColor: .windowBackgroundColor)
            if let tint = tint(hex) { tint.opacity(amount) }
        }
    }
}

/// The media and the details of one item. One `ItemDetailModel` serves both, so paging reads
/// the item and requests its original once.
private struct OverlayPanel: View {
    let item: ItemSnapshot
    let context: LibraryContext
    @State private var detail: ItemDetailModel

    init(item: ItemSnapshot, context: LibraryContext) {
        self.item = item
        self.context = context
        _detail = State(initialValue: ItemDetailModel(itemID: item.id, engine: context.engine))
    }

    var body: some View {
        let opened = LibraryFeatures.all.lazy.compactMap { feature in
            feature.openedView(item, context: context).map { (view: $0, editsNote: feature.openedViewEditsNote) }
        }.first
        HStack(spacing: 0) {
            Group {
                if let opened {
                    opened.view
                } else {
                    OverlayMedia(fallback: item, model: detail)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            Divider()
            OverlayDetails(
                item: item, context: context, detail: detail, noteMode: opened?.editsNote == true ? .hidden : .editable
            )
            .frame(width: ItemOverlay.detailsWidth)
            .frame(maxHeight: .infinity)
        }
        .task { await detail.start() }
        .onDisappear { detail.stop() }
    }
}

/// The media of an item no feature opens: the original image (downloaded on open, with
/// progress), the text of a note or idea, or the link with its site.
private struct OverlayMedia: View {
    let fallback: ItemSnapshot
    let model: ItemDetailModel

    var body: some View {
        let snapshot = model.snapshot ?? fallback
        Group {
            switch snapshot.cardStyle {
            case let .text(card):
                ScrollView {
                    TextCardView(card: card, snapshot: snapshot)
                        .font(.title3)
                        .frame(maxWidth: 640, alignment: .leading)
                        .padding(40)
                }
            case .media, .catalog:
                image(snapshot)
            case .link:
                if snapshot.primary != nil || snapshot.thumbnail != nil {
                    image(snapshot)
                } else {
                    link(snapshot)
                }
            }
        }
    }

    @ViewBuilder private func image(_ snapshot: ItemSnapshot) -> some View {
        ZStack {
            if let file = snapshot.primaryFile {
                FileImage(url: file)
                    .accessibilityIdentifier("detail.image")  // the identifier of the detail view it replaces
            } else {
                if let thumbnail = snapshot.thumbnailFile {
                    FileImage(url: thumbnail).opacity(0.5)
                }
                VStack(spacing: 8) {
                    if let progress = model.progress {
                        ProgressView(value: progress) { Text(OverlayStrings.downloading) }
                            .frame(maxWidth: 260)
                    } else if let text = snapshot.status.contentText() {
                        Image(systemName: snapshot.status.isArriving ? "hourglass" : "icloud.and.arrow.down")
                            .font(.largeTitle)
                        Text(text)
                            .multilineTextAlignment(.center)
                            .accessibilityIdentifier(snapshot.status.isArriving ? "detail.arriving" : "overlay.content")
                    }
                }
                .padding(16)
                .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8))
            }
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func link(_ snapshot: ItemSnapshot) -> some View {
        VStack(spacing: 14) {
            Image(systemName: LibraryScope.symbol(for: snapshot.item.type))
                .font(.system(size: 56))
                .symbolRenderingMode(.hierarchical)
                .foregroundStyle(.secondary)
            Text(snapshot.title)
                .font(.system(.title, design: .serif))
                .multilineTextAlignment(.center)
            if let raw = snapshot.item.sourceUrl, let url = URL(string: raw) {
                Link(destination: url) {
                    Label(CardText.source(snapshot.item) ?? raw, systemImage: "arrow.up.right.square")
                }
                .accessibilityIdentifier("overlay.source")
            }
        }
        .padding(40)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// The details column: actions, when it was saved, then the inspector's sections without its
/// content pane (source, note, tags, collections, flags, state).
private struct OverlayDetails: View {
    let item: ItemSnapshot
    let context: LibraryContext
    let detail: ItemDetailModel
    let noteMode: ItemInspectorView.NoteMode

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            OverlayActions(item: item, context: context)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
            Text(OverlayStrings.saved(item.item.createdAt))
                .font(.caption)
                .foregroundStyle(.secondary)
                .help(item.item.createdAt.formatted(date: .complete, time: .shortened))
                .padding(.horizontal, 16)
                .accessibilityIdentifier("overlay.saved")
            ItemInspectorView(snapshot: item, context: context, showsContent: false, noteMode: noteMode, detail: detail)
        }
        .background(.background.opacity(0.6))
    }
}

private struct OverlayActions: View {
    let item: ItemSnapshot
    let context: LibraryContext

    var body: some View {
        let pinned = item.item.pinKey != nil
        HStack(spacing: 4) {
            action(
                item.item.favorite ? OverlayStrings.unfavorite : OverlayStrings.favorite,
                item.item.favorite ? "star.fill" : "star", "overlay.favorite"
            ) {
                try await OrganizeActions(engine: context.engine).toggleFavorite([item])
            }
            action(pinned ? PinStrings.unpin : PinStrings.pin, pinned ? "pin.slash" : "pin", "overlay.pin") {
                if pinned {
                    try await context.engine.unpin(itemIDs: [item.id])
                } else {
                    try await context.engine.pin(itemIDs: [item.id])
                }
            }
            if let raw = item.item.sourceUrl, let url = URL(string: raw) {
                Button {
                    NSWorkspace.shared.open(url)
                } label: {
                    Image(systemName: "safari")
                }
                .help(OverlayStrings.openSource)
                .accessibilityLabel(OverlayStrings.openSource)
                .accessibilityIdentifier("overlay.openSource")
            }
            action(OverlayStrings.trash, "trash", "overlay.trash") {
                try await OrganizeActions(engine: context.engine).moveToTrash([item])
                context.browser.closeOpened()
            }
            Spacer()
            Button {
                context.browser.closeOpened()
            } label: {
                Image(systemName: "xmark")
            }
            .keyboardShortcut(.cancelAction)
            .help(OverlayStrings.close)
            .accessibilityLabel(OverlayStrings.close)
            .accessibilityIdentifier("overlay.close")
        }
        .buttonStyle(.borderless)
        .font(.title3)
    }

    private func action(
        _ title: String, _ symbol: String, _ identifier: String, _ run: @escaping @MainActor () async throws -> Void
    ) -> some View {
        Button {
            Task {
                do {
                    try await run()
                } catch {
                    SaverLog.failure(.store, "overlay_action_failed", error)
                    NSSound.beep()
                }
            }
        } label: {
            Image(systemName: symbol)
        }
        .help(title)
        .accessibilityLabel(title)
        .accessibilityIdentifier(identifier)
    }
}

/// Overlay strings (table `Library`).
enum OverlayStrings {
    static var close: String { String(localized: "Close", table: "Library") }
    static var previous: String { String(localized: "Previous item", table: "Library") }
    static var next: String { String(localized: "Next item", table: "Library") }
    static var downloading: String { String(localized: "Downloading original…", table: "Library") }
    static var favorite: String { String(localized: "Add to Favorites", table: "Library") }
    static var unfavorite: String { String(localized: "Remove from Favorites", table: "Library") }
    static var openSource: String { String(localized: "Open the source page", table: "Library") }
    static var trash: String { String(localized: "Move to Trash", table: "Library") }

    static func saved(_ date: Date, now: Date = Date()) -> String {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .full
        return String(localized: "Saved \(formatter.localizedString(for: date, relativeTo: now))", table: "Library")
    }
}
