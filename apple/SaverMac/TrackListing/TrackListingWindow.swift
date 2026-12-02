import SaverCore
import SwiftUI

/// The Track Listing window (File menu and menu bar): one or more listing addresses. Track saves
/// each one as an item at once; the values are read after, on this Mac.
struct TrackListingWindow: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var saving = false
    @State private var failed = false
    @FocusState private var focused: Bool

    private var urls: [URL] { TrackListingInput.urls(in: text) }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(TrackListingText.windowIntro)
                .fixedSize(horizontal: false, vertical: true)
            TextField(TrackListingText.urlLabel, text: $text, prompt: Text(verbatim: "https://"), axis: .vertical)
                .lineLimit(1...8)
                .textFieldStyle(.roundedBorder)
                .focused($focused)
                .accessibilityIdentifier("trackListing.url")
            if let message {
                Text(message)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("trackListing.message")
            }
            HStack {
                Spacer()
                Button(TrackListingText.cancel) { close() }
                    .keyboardShortcut(.cancelAction)
                Button(urls.count > 1 ? TrackListingText.trackMany(urls.count) : TrackListingText.track) {
                    Task { await track() }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(urls.isEmpty || model.library == nil || saving)
                .accessibilityIdentifier("trackListing.track")
            }
        }
        .padding(20)
        .frame(width: 480)
        .onAppear { focused = true }
    }

    private var message: String? {
        if model.library == nil { return TrackListingText.signIn }
        if TrackListingService.shared.unavailable { return TrackListingText.unavailable }
        if failed { return TrackListingText.notSaved }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty && urls.isEmpty { return TrackListingText.notAnAddress }
        return nil
    }

    private func track() async {
        guard let engine = model.library?.engine, !urls.isEmpty else { return }
        saving = true
        defer { saving = false }
        if await TrackListingService.shared.track(urls, engine: engine) {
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
