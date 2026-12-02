import AppKit
import SaverCore
import SwiftUI

/// WP-3.3 in the library window: "Refresh Now" for the selected auction items, and a strip that
/// offers a window for each item whose last check met a bot check (`05`).
struct RefreshFeature: LibraryFeature {
    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        [
            LibraryCommand(
                id: "refresh.now", title: RefreshText.refreshNow, systemImage: "arrow.clockwise",
                isEnabled: { items in items.contains { $0.item.type == .auction } },
                perform: { items in
                    guard let runner = RefreshService.shared.runner(for: context.engine) else { return }
                    let ids = items.filter { $0.item.type == .auction }.map(\.id)
                    Task { for id in ids { await runner.refreshNow(id) } }
                })
        ]
    }

    func accessory(_ context: LibraryContext) -> AnyView? { AnyView(RefreshStrip(engine: context.engine)) }
}

/// Under the grid: the item being checked, and "Open in Window" for each bot check.
struct RefreshStrip: View {
    let engine: SyncEngine
    private let service = RefreshService.shared

    var body: some View {
        VStack(spacing: 0) {
            Color.clear.frame(height: 0)
            if let runner = service.runner, runner.engine.userID == engine.userID {
                if runner.reading != nil {
                    HStack(spacing: 10) {
                        ProgressView().controlSize(.small)
                        Text(RefreshText.checking)
                        Spacer()
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(.bar)
                    .accessibilityIdentifier("refresh.checking")
                }
                ForEach(runner.challenges.sorted { $0.key.string < $1.key.string }, id: \.key) { itemID, url in
                    HStack(spacing: 10) {
                        Image(systemName: "exclamationmark.shield")
                            .foregroundStyle(.orange)
                        Text(RefreshText.challenge(host: url.host() ?? url.absoluteString))
                            .lineLimit(2)
                        Spacer()
                        Button(RefreshText.openInWindow) {
                            RefreshWebWindow.open(url: url, itemID: itemID, runner: runner)
                        }
                        .accessibilityIdentifier("refresh.openInWindow")
                    }
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(.bar)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("refresh.challenge")
                }
            }
        }
    }
}
