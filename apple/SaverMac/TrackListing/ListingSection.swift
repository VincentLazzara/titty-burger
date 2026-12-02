import SaverCore
import SwiftUI

/// The listing values of an item in the detail view (WP-3.10, until the WP-3.6 detail lands): each
/// field or "Unknown", when the values were read, and on failure "Could not read listing" with
/// Retry and Open in Window. Nothing shows for an item that is not a listing.
struct ListingSection: View {
    let engine: SyncEngine
    @State private var model: ListingSummaryModel

    init(itemID: EntityID, engine: SyncEngine) {
        self.engine = engine
        _model = State(initialValue: ListingSummaryModel(itemID: itemID, engine: engine))
    }

    var body: some View {
        Group {
            if let summary = model.summary {
                VStack(alignment: .leading, spacing: 8) {
                    Text(TrackListingText.sectionTitle)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    state(summary)
                    if summary.hasValues { ListingFields(summary: summary) }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("listing.section")
            }
        }
        .onAppear { model.start() }
        .onDisappear { model.stop() }
    }

    @ViewBuilder private func state(_ summary: ListingSummary) -> some View {
        switch summary.fill {
        case .pending, .reading:
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(TrackListingText.reading)
            }
            .accessibilityIdentifier("listing.reading")
        case let .failed(failure):
            VStack(alignment: .leading, spacing: 6) {
                Label(TrackListingText.couldNotRead, systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.orange)
                    .accessibilityIdentifier("listing.failed")
                Text(TrackListingText.reason(failure))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack {
                    Button(TrackListingText.retry) {
                        Task { await TrackListingService.shared.filler(for: engine)?.retry(model.itemID) }
                    }
                    .accessibilityIdentifier("listing.retry")
                    if let url = summary.url {
                        Button(TrackListingText.openInWindow) {
                            guard let filler = TrackListingService.shared.filler(for: engine) else { return }
                            ListingWebWindow.open(url: url, itemID: model.itemID, filler: filler)
                        }
                        .accessibilityIdentifier("listing.openInWindow")
                    }
                }
            }
        case .done, .none:
            if let readAt = summary.readAt {
                Text(TrackListingText.readAt(readAt))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .help(readAt.formatted(date: .abbreviated, time: .standard))
                    .accessibilityIdentifier("listing.readAt")
            } else if !summary.hasValues {
                Text(TrackListingText.notReadHere)
                    .font(.callout)
                    .foregroundStyle(.secondary)
            }
        }
    }
}

/// One row per field. A missing value is "Unknown"; an override says "Edited by you".
struct ListingFields: View {
    let summary: ListingSummary

    var body: some View {
        Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 4) {
            ForEach(TrackListingText.rows(summary), id: \.label) { row in
                GridRow {
                    Text(row.label)
                        .foregroundStyle(.secondary)
                    VStack(alignment: .leading, spacing: 1) {
                        Text(row.value ?? TrackListingText.unknown)
                            .foregroundStyle(row.value == nil ? .secondary : .primary)
                            .textSelection(.enabled)
                        if let note = row.note {
                            Text(note)
                                .font(.caption)
                                .foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityIdentifier("listing.value.\(row.id)")
                }
            }
        }
        .font(.callout)
        if summary.coverFailed {
            Text(TrackListingText.coverFailed)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }
}
