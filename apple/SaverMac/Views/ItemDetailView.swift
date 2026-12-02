import SaverCore
import SwiftUI

/// The original image (downloaded with progress), the source link, the note (`NoteSection`)
/// and the sync and content state.
struct ItemDetailView: View {
    @State private var model: ItemDetailModel

    init(itemID: EntityID, engine: SyncEngine) {
        _model = State(initialValue: ItemDetailModel(itemID: itemID, engine: engine))
    }

    var body: some View {
        ScrollView {
            if let snapshot = model.snapshot {
                VStack(alignment: .leading, spacing: 16) {
                    media(snapshot)
                    Text(snapshot.title)
                        .font(.title2.bold())
                        .accessibilityIdentifier("detail.title")
                    status(snapshot)
                    source(snapshot.item)
                    ListingSection(itemID: snapshot.id, engine: model.engine)  // WP-3.10
                    note(snapshot.item)
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
            } else if model.loaded {
                ContentUnavailableView("This item is no longer in the library", systemImage: "trash")
            }
        }
        .task {
            await model.start()
        }
        .onDisappear { model.stop() }
    }

    @ViewBuilder private func media(_ snapshot: ItemSnapshot) -> some View {
        if snapshot.primary == nil && snapshot.thumbnail == nil && !snapshot.status.isArriving {
            EmptyView()
        } else {
            ZStack {
                if let file = snapshot.primaryFile {
                    FileImage(url: file)
                        .accessibilityIdentifier("detail.image")
                } else {
                    if let thumbnail = snapshot.thumbnailFile {
                        FileImage(url: thumbnail)
                            .opacity(0.5)
                    }
                    pendingOverlay(snapshot)
                }
            }
            .frame(maxWidth: .infinity, minHeight: 200, maxHeight: 520)
            .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 10))
        }
    }

    @ViewBuilder private func pendingOverlay(_ snapshot: ItemSnapshot) -> some View {
        VStack(spacing: 8) {
            if let progress = model.progress {
                ProgressView(value: progress) {
                    Text("Downloading original…")
                }
                .frame(maxWidth: 260)
                .accessibilityIdentifier("detail.progress")
            } else if let text = snapshot.status.contentText() {
                Image(systemName: snapshot.status.isArriving ? "hourglass" : "icloud.and.arrow.down")
                    .font(.largeTitle)
                Text(text)
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier(snapshot.status.isArriving ? "detail.arriving" : "detail.content")
            }
        }
        .padding(16)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 8))
    }

    private func status(_ snapshot: ItemSnapshot) -> some View {
        HStack(spacing: 12) {
            Label(snapshot.status.syncText, systemImage: syncSymbol(snapshot.status.sync))
                .accessibilityIdentifier("detail.sync")
            if snapshot.primaryFile != nil || snapshot.primary == nil,
                let text = snapshot.status.contentText()
            {
                Text(text)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("detail.content")
            }
        }
        .font(.callout)
    }

    @ViewBuilder private func source(_ item: Item) -> some View {
        if let raw = item.sourceUrl, let url = URL(string: raw) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Source")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Link(item.sourceTitle ?? item.sourceDomain ?? url.host() ?? raw, destination: url)
                    .accessibilityIdentifier("detail.source")
                Text(raw)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .lineLimit(1)
            }
        }
    }

    /// The note editor with autosave and the conflict choices (WP-2.5).
    private func note(_ item: Item) -> some View {
        NoteSection(itemID: item.id, engine: model.engine)
    }

    private func syncSymbol(_ sync: StatusDerivation.Sync) -> String {
        switch sync {
        case .needsAttention: "exclamationmark.circle"
        case .waiting: "pause.circle"
        case .syncing: "arrow.triangle.2.circlepath"
        case .savedHere: "internaldrive"
        case .synced: "checkmark.icloud"
        }
    }
}
