import AppKit
import SaverCore
import SwiftUI

/// WP-3.10 in the library window: Paste and a drop of a listing URL or a `.webloc` file track the
/// listing; "Track Listing…" opens the URL window; a strip under the grid shows the reads. It comes
/// before Import in `LibraryFeatures.all` and gives Import every URL that is not a listing.
struct TrackListingFeature: LibraryFeature {
    static let windowID = "track-listing"

    var dropTypes: [NSPasteboard.PasteboardType] { [.URL, .fileURL, .string] }

    func canPaste(_ pasteboard: NSPasteboard, context: LibraryContext) -> Bool {
        TrackListingInput.mayHoldLinks(pasteboard)
    }

    func paste(_ pasteboard: NSPasteboard, context: LibraryContext) -> Bool {
        Self.start(from: pasteboard, context: context)
    }

    func drop(_ pasteboard: NSPasteboard, context: LibraryContext) -> Bool {
        Self.start(from: pasteboard, context: context)
    }

    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        [
            LibraryCommand(
                id: "trackListing.open", title: TrackListingText.menuTitle, systemImage: "tag", needsSelection: false,
                perform: { _ in TrackListingWindowOpener.open() })
        ]
    }

    func accessory(_ context: LibraryContext) -> AnyView? { AnyView(TrackListingStrip()) }

    /// False when the pasteboard holds no address that this feature reads; Import then runs.
    @MainActor
    static func start(from pasteboard: NSPasteboard, context: LibraryContext) -> Bool {
        let candidates = TrackListingInput.read(pasteboard)
        guard !candidates.isEmpty else { return false }
        Task { await TrackListingService.shared.route(candidates, context: context) }
        return true
    }
}

/// Opens the Track Listing window from AppKit code (library commands); SwiftUI menus use
/// `openWindow` directly.
@MainActor
enum TrackListingWindowOpener {
    static var action: OpenWindowAction?

    static func open() {
        action?(id: TrackListingFeature.windowID)
        NSApp.activate()
    }
}

/// File > Track Listing… (Shift-Command-L).
struct TrackListingCommands: Commands {
    @Environment(\.openWindow) private var openWindow

    var body: some Commands {
        CommandGroup(after: .newItem) {
            Button(TrackListingText.menuTitle) {
                openWindow(id: TrackListingFeature.windowID)
            }
            .keyboardShortcut("l", modifiers: [.command, .shift])
        }
    }
}

/// "Track Listing…" in the menu bar menu.
struct TrackListingMenuButton: View {
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        Button(TrackListingText.menuTitle) {
            openWindow(id: TrackListingFeature.windowID)
            NSApp.activate()
        }
    }
}

/// Under the grid while listings are read: how many are left. Results show in each item.
struct TrackListingStrip: View {
    private let service = TrackListingService.shared
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        VStack(spacing: 0) {
            // A view that always exists, so onAppear runs while no read is shown.
            Color.clear.frame(height: 0)
            if let filler = service.filler, filler.current != nil || !filler.queue.isEmpty {
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text(TrackListingText.reading(filler.queue.count + (filler.current == nil ? 0 : 1)))
                        .accessibilityIdentifier("trackListing.status")
                    Spacer()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(.bar)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("trackListing.strip")
            }
        }
        .onAppear { TrackListingWindowOpener.action = openWindow }
    }
}
