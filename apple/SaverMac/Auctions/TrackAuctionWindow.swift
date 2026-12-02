import SaverCore
import SwiftUI

/// File > Track Auction… (Option-Command-L): one catalog address. Track saves the auction to the
/// tracker at once; the lots are read after, on this Mac (WP-6.3).
struct TrackAuctionWindow: View {
    static let windowID = "track-auction"

    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var saving = false
    @State private var failed = false
    @FocusState private var focused: Bool

    private var url: URL? { TrackListingInput.urls(in: text).first }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(AuctionsText.windowIntro)
                .fixedSize(horizontal: false, vertical: true)
            TextField(AuctionsText.urlLabel, text: $text, prompt: Text(verbatim: "https://"))
                .textFieldStyle(.roundedBorder)
                .focused($focused)
                .onSubmit { Task { await track() } }
                .accessibilityIdentifier("trackAuction.url")
            if let message {
                Text(message)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("trackAuction.message")
            }
            HStack {
                Spacer()
                Button(AuctionsText.cancel) { close() }
                    .keyboardShortcut(.cancelAction)
                Button(AuctionsText.track) { Task { await track() } }
                    .keyboardShortcut(.defaultAction)
                    .disabled(url == nil || model.library == nil || saving)
                    .accessibilityIdentifier("trackAuction.track")
            }
        }
        .padding(20)
        .frame(width: 480)
        .onAppear { focused = true }
    }

    private var message: String? {
        if model.library == nil { return AuctionsText.signIn }
        if CatalogRefreshService.shared.unavailable { return AuctionsText.unavailable }
        if failed { return AuctionsText.notACatalog }
        return nil
    }

    private func track() async {
        guard let engine = model.library?.engine, let url, !saving else { return }
        saving = true
        defer { saving = false }
        if await CatalogRefreshService.shared.track(url, engine: engine) {
            close()
        } else {
            failed = true
        }
    }

    private func close() {
        text = ""
        failed = false
        dismiss()
    }
}

/// File > Track Auction….
struct TrackAuctionCommands: Commands {
    @Environment(\.openWindow) private var openWindow

    var body: some Commands {
        CommandGroup(after: .newItem) {
            Button(AuctionsText.menuTitle) {
                openWindow(id: TrackAuctionWindow.windowID)
            }
            .keyboardShortcut("l", modifiers: [.command, .option])
        }
    }
}
