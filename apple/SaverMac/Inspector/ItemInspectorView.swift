import AppKit
@preconcurrency import QuickLookUI
import SaverCore
import SwiftUI

/// The inspector for one item (LIB-08): content, source, note, tags, collections, type and
/// dimensions, dates, sync and content state and the acquisition label, with the edits of
/// `BatchEditor` for this item. The original downloads when the item is selected, as in the
/// detail view (`ItemDetailModel`); `detail.*` identifiers are the ones the M1 UI tests read.
struct ItemInspectorView: View {
    let snapshot: ItemSnapshot
    let context: LibraryContext
    /// False in the item overlay (WP-9.5), whose media pane already shows the content.
    var showsContent = true
    var noteMode = NoteMode.readOnly
    @State private var detail: ItemDetailModel
    @State private var previewFile: URL?
    /// False when the caller passed its model: the caller starts and stops it.
    private let ownsDetail: Bool

    /// How the note shows.
    enum NoteMode {
        /// Read-only with "Open to Edit", which opens the item (the inspector).
        case readOnly
        /// The note editor (the overlay).
        case editable
        /// Not at all (the overlay, when the opened view edits the note itself).
        case hidden
    }

    /// `detail`: the overlay's model of the same item, so the item is read and its original
    /// requested once.
    init(
        snapshot: ItemSnapshot, context: LibraryContext, showsContent: Bool = true, noteMode: NoteMode = .readOnly,
        detail: ItemDetailModel? = nil
    ) {
        self.snapshot = snapshot
        self.context = context
        self.showsContent = showsContent
        self.noteMode = noteMode
        ownsDetail = detail == nil
        _detail = State(initialValue: detail ?? ItemDetailModel(itemID: snapshot.id, engine: context.engine))
    }

    private var transfers: OriginalTransfers { .shared(for: context.library) }
    private var item: Item { snapshot.item }
    private var fields: [InspectorField] { InspectorField.fields(for: snapshot) }
    private var original: OriginalFile? { OriginalFile(snapshot) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if showsContent { content }
                header
                status
                if let original { originalActions(original) }
                TransferNoticeView(transfers: transfers)
                details
                if fields.contains(.source) { source }
                ListingSection(itemID: item.id, engine: context.engine)  // WP-3.10
                if fields.contains(.note), noteMode != .hidden { note }
                let editor = BatchEditor(library: context.library, items: [snapshot])
                TagsSection(editor: editor)
                CollectionsSection(editor: editor)
                FlagsSection(editor: editor)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .task {
            if ownsDetail { await detail.start() }
        }
        .onDisappear { if ownsDetail { detail.stop() } }
        .task(id: snapshot.primaryFile) {
            guard item.type == .file, let original, original.localFile != nil else {
                previewFile = nil
                return
            }
            previewFile = try? await transfers.namedCopy(of: original)
        }
        .accessibilityIdentifier("inspector.single")
    }

    // MARK: - Content

    @ViewBuilder private var content: some View {
        if fields.contains(.image) {
            media
        } else if fields.contains(.filePreview) {
            filePreview
        } else if fields.contains(.text) {
            Text(item.bodyMd.flatMap { $0.isEmpty ? nil : $0 } ?? String(localized: "No text", table: "Inspector"))
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(10)
                .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 8))
                .accessibilityIdentifier(InspectorField.text.identifier)
        } else if fields.contains(.link), let raw = item.sourceUrl {
            VStack(alignment: .leading, spacing: 2) {
                if let url = URL(string: raw) {
                    Link(item.sourceTitle ?? url.host() ?? raw, destination: url)
                        .accessibilityIdentifier("detail.source")
                }
                Text(raw)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .lineLimit(2)
                    .accessibilityIdentifier(InspectorField.link.identifier)
            }
        }
    }

    /// The original when it is here; else the thumbnail, dimmed, under the download progress
    /// or the arriving text. The thumbnail is never presented as the original.
    private var media: some View {
        ZStack {
            if let file = snapshot.primaryFile {
                FileImage(url: file)
                    .accessibilityIdentifier("detail.image")
            } else {
                if let thumbnail = snapshot.thumbnailFile {
                    FileImage(url: thumbnail)
                        .opacity(0.5)
                }
                pending
            }
        }
        .frame(maxWidth: .infinity, minHeight: 160, maxHeight: 360)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(InspectorField.image.identifier)
    }

    @ViewBuilder private var pending: some View {
        if let progress = progress {
            ProgressView(value: progress) {
                Text(String(localized: "Downloading original…", table: "Inspector"))
            }
            .frame(maxWidth: 220)
            .padding(12)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8))
            .accessibilityIdentifier("detail.progress")
        } else if let text = snapshot.status.contentText() {
            VStack(spacing: 6) {
                Image(systemName: snapshot.status.isArriving ? "hourglass" : "icloud.and.arrow.down")
                    .font(.title)
                Text(text)
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier(snapshot.status.isArriving ? "detail.arriving" : "detail.content")
            }
            .padding(12)
            .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8))
        }
    }

    /// Download progress of the original, from the selection's download or from a transfer.
    private var progress: Double? {
        if let id = snapshot.primary?.id, let value = transfers.downloading[id] { return value < 0 ? nil : value }
        return detail.progress
    }

    @ViewBuilder private var filePreview: some View {
        Group {
            if let previewFile {
                QuickLookFileView(url: previewFile)
                    .frame(height: 280)
                    .clipShape(RoundedRectangle(cornerRadius: 8))
            } else {
                VStack(spacing: 8) {
                    Image(nsImage: NSWorkspace.shared.icon(for: original?.contentType ?? .data))
                        .resizable()
                        .frame(width: 64, height: 64)
                    pending
                }
                .frame(maxWidth: .infinity, minHeight: 140)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(InspectorField.filePreview.identifier)
    }

    // MARK: - Header and status

    private var header: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(snapshot.title)
                .font(.title3.bold())
                .textSelection(.enabled)
                .accessibilityIdentifier(InspectorField.title.identifier)
            HStack(spacing: 6) {
                Text(CardText.type(item.type))
                    .accessibilityIdentifier(InspectorField.kind.identifier)
                if fields.contains(.acquisition), let asset = snapshot.primary {
                    Text(verbatim: "·")
                    Text(InspectorText.acquisition(asset))
                        .fontWeight(.semibold)
                        .accessibilityIdentifier(InspectorField.acquisition.identifier)
                }
            }
            .font(.callout)
            .foregroundStyle(.secondary)
        }
    }

    private var status: some View {
        VStack(alignment: .leading, spacing: 2) {
            Label(snapshot.status.syncText, systemImage: Self.syncSymbol(snapshot.status.sync))
                .accessibilityIdentifier("detail.sync")
            // With the media block on screen, a missing original's text shows there instead.
            let inMedia = (fields.contains(.image) || fields.contains(.filePreview)) && snapshot.primaryFile == nil
            if !inMedia, let text = snapshot.status.contentText() {
                Text(text)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("detail.content")
            }
        }
        .font(.callout)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(InspectorField.sync.identifier)
    }

    private func originalActions(_ original: OriginalFile) -> some View {
        HStack {
            Button {
                Task { await transfers.copy([snapshot]) }
            } label: {
                Label(String(localized: "Copy Original", table: "Inspector"), systemImage: "doc.on.doc")
            }
            .disabled(!original.isAvailable)
            .accessibilityIdentifier("inspector.copyOriginal")
            if !original.isAvailable {
                Text(String(localized: "Available when the upload finishes.", table: "Inspector"))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    // MARK: - Details

    private var details: some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 10, verticalSpacing: 4) {
            if let asset = snapshot.primary {
                if fields.contains(.acquisition), let provenance = InspectorText.provenance(asset) {
                    row(String(localized: "Origin", table: "Inspector"), provenance, .acquisition, suffix: ".origin")
                }
                if fields.contains(.dimensions), let dimensions = InspectorText.dimensions(asset) {
                    row(String(localized: "Dimensions", table: "Inspector"), dimensions, .dimensions)
                }
                row(String(localized: "Format", table: "Inspector"), InspectorText.format(asset), .format)
                row(String(localized: "Size", table: "Inspector"), InspectorText.size(asset), .size)
            }
            row(String(localized: "Saved", table: "Inspector"), InspectorText.date(item.createdAt), .saved)
            row(String(localized: "Modified", table: "Inspector"), InspectorText.date(item.updatedAt), .modified)
            if let deleted = item.deletedAt {
                row(String(localized: "Moved to Trash", table: "Inspector"), InspectorText.date(deleted), .trashed)
            }
            row(String(localized: "Saved from", table: "Inspector"), InspectorText.capturedBy(item.capturedBy), .capturedBy)
        }
        .font(.callout)
    }

    private func row(_ label: String, _ value: String, _ field: InspectorField, suffix: String = "") -> some View {
        GridRow {
            Text(label)
                .foregroundStyle(.secondary)
                .gridColumnAlignment(.trailing)
            Text(value)
                .textSelection(.enabled)
                .accessibilityIdentifier(field.identifier + suffix)
        }
    }

    // MARK: - Source and note

    @ViewBuilder private var source: some View {
        if let raw = item.sourceUrl {
            InspectorSection(String(localized: "Source", table: "Inspector")) {
                if let url = URL(string: raw) {
                    Link(item.sourceTitle ?? item.sourceDomain ?? url.host() ?? raw, destination: url)
                        .accessibilityIdentifier("detail.source")
                }
                Text(raw)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .lineLimit(2)
                if fields.contains(.imageSource), let image = snapshot.primary?.sourceImageUrl {
                    Text(String(localized: "Image address: \(image)", table: "Inspector"))
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .textSelection(.enabled)
                        .lineLimit(2)
                        .accessibilityIdentifier(InspectorField.imageSource.identifier)
                }
            }
            .accessibilityIdentifier(InspectorField.source.identifier)
        }
    }

    @ViewBuilder private var note: some View {
        if noteMode == .editable {
            NoteSection(itemID: item.id, engine: context.engine)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(InspectorField.note.identifier)
        } else {
            readOnlyNote
        }
    }

    private var readOnlyNote: some View {
        InspectorSection(String(localized: "Note", table: "Inspector")) {
            if let body = item.bodyMd, !body.isEmpty {
                Text(body)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("detail.note")
            } else {
                Text(String(localized: "No note", table: "Inspector"))
                    .foregroundStyle(.tertiary)
            }
            Button(String(localized: "Open to Edit", table: "Inspector")) {
                context.browser.open(snapshot.id)
            }
            .buttonStyle(.link)
            .accessibilityIdentifier("inspector.editNote")
        }
        .accessibilityIdentifier(InspectorField.note.identifier)
    }

    static func syncSymbol(_ sync: StatusDerivation.Sync) -> String {
        switch sync {
        case .needsAttention: "exclamationmark.circle"
        case .waiting: "pause.circle"
        case .syncing: "arrow.triangle.2.circlepath"
        case .savedHere: "internaldrive"
        case .synced: "checkmark.icloud"
        }
    }
}

/// Quick Look of a file in the inspector (files and PDFs, LIB-09).
struct QuickLookFileView: NSViewRepresentable {
    let url: URL

    func makeNSView(context: Context) -> QLPreviewView {
        let view = QLPreviewView(frame: .zero, style: .compact) ?? QLPreviewView()
        // `dismantleNSView` closes the view. Closed with its window as well, a later dismantle
        // closed it twice, and QuickLook aborts the app on that.
        view.shouldCloseWithWindow = false
        view.autostarts = true
        view.previewItem = url as NSURL
        return view
    }

    func updateNSView(_ view: QLPreviewView, context: Context) {
        if (view.previewItem as? NSURL) as URL? != url { view.previewItem = url as NSURL }
    }

    static func dismantleNSView(_ view: QLPreviewView, coordinator: ()) {
        view.close()
    }
}
