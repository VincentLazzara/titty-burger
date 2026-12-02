import AppKit
import SaverCore
import SwiftUI

/// The notices above the library: an expired session (TEST-24) and a wrong clock (`02` §6).
struct StatusBanners: View {
    let app: AppModel
    let library: LibraryModel
    @State private var skew: ClockSkew?

    var body: some View {
        VStack(spacing: 0) {
            if app.session == .expired { SessionExpiredBanner() }
            if let skew { ClockSkewBanner(skew: skew) }
        }
        .task(id: library.engine.userID) { await watch() }
    }

    /// The skew of the last push, re-read when the store's sync state changes.
    private func watch() async {
        let engine = library.engine
        let observer = StoreRegionObserver(tables: ["sync_state"])
        let (changes, signal) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
        observer.start(in: engine.store.pool) { signal.yield() }
        defer { observer.stop() }
        signal.yield()
        for await _ in changes {
            guard !Task.isCancelled else { return }
            skew = ClockSkew(try? await engine.clockSkewSeconds())
        }
    }
}

/// The clock difference that the server reported on the last push; nil when there is none.
struct ClockSkew: Equatable, Sendable {
    /// Whole minutes, at least 5: the server reports a difference above 300 s.
    let minutes: Int

    init?(_ seconds: Int?) {
        guard let seconds, seconds != 0 else { return nil }
        minutes = max(1, Int((Double(abs(seconds)) / 60).rounded()))
    }

    var message: String {
        String(localized: .status("This Mac's clock is off by \(minutes) minutes."))
    }

    var explanation: String {
        String(localized: .status("Saver keeps working. Until you correct the clock, older edits from other devices can replace new edits from this Mac."))
    }
}

struct ClockSkewBanner: View {
    let skew: ClockSkew

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "clock.badge.exclamationmark")
            VStack(alignment: .leading, spacing: 2) {
                Text(skew.message).bold()
                Text(skew.explanation)
            }
            Spacer()
            Button(String(localized: .status("Open Date & Time Settings"))) {
                if let url = URL(string: "x-apple.systempreferences:com.apple.Date-Time-Settings.extension") {
                    NSWorkspace.shared.open(url)
                }
            }
        }
        .padding(12)
        .background(.yellow.opacity(0.25))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("banner.clockSkew")
    }
}
