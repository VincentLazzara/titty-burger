import Charts
import SaverCore
import SwiftUI

/// The price section of the record (WP-3.7, DEC-08): this app's observations as a small chart
/// labeled "Observed by this app since <date>" with gaps left empty, Keepa's chart when online
/// (labeled external), and "No price history available" when no external chart shows.
struct PriceHistoryView: View {
    let page: ObservationsPage
    let online: Bool
    @State private var keepaFailed = false

    var body: some View {
        let external = page.external(online: online)
        VStack(alignment: .leading, spacing: 8) {
            Text(ObservationsText.priceHistory).font(.caption).foregroundStyle(.secondary)
            if case let .chart(since) = page.history.coverage {
                PriceChart(history: page.history)
                    .frame(maxWidth: 520, minHeight: 140, maxHeight: 160)
                    .accessibilityIdentifier("observations.chart")
                Text(ObservationsText.observedSince(since))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("observations.label")
            }
            switch external {
            case let .keepa(url):
                KeepaPanel(url: url, failed: $keepaFailed)
            case .needsConnection:
                VStack(alignment: .leading, spacing: 4) {
                    Text(ObservationsText.external).font(.callout.weight(.semibold))
                    Label(ObservationsText.needsConnection, systemImage: "wifi.slash")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("observations.external.offline")
            case .unavailable:
                EmptyView()
            }
            if external.explainsMissing || keepaFailed {
                Text(ObservationsText.noHistory(page.history))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("observations.noHistory")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("observations")
        .onChange(of: page.keepaChart) { keepaFailed = false }
    }
}

/// Keepa's chart image, loaded on this device (`05`: external history, labeled).
private struct KeepaPanel: View {
    let url: URL
    @Binding var failed: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(ObservationsText.external).font(.callout.weight(.semibold))
            AsyncImage(url: url) { phase in
                switch phase {
                case let .success(image):
                    image.resizable().scaledToFit().frame(maxWidth: 500)
                        .accessibilityLabel(ObservationsText.external)
                case .failure:
                    Text(ObservationsText.keepaFailed)
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .onAppear { failed = true }
                default:
                    ProgressView().controlSize(.small).frame(height: 40)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("observations.external")
    }
}

/// Points marked refresh (circle) or visit (diamond); a line joins only the points of one run.
struct PriceChart: View {
    let history: PriceHistory

    var body: some View {
        Chart {
            ForEach(history.points) { point in
                LineMark(
                    x: .value(ObservationsText.date, point.date), y: .value(ObservationsText.price, point.value),
                    series: .value("run", point.run)
                )
                .foregroundStyle(Color.accentColor)
                PointMark(x: .value(ObservationsText.date, point.date), y: .value(ObservationsText.price, point.value))
                    .symbol(by: .value(ObservationsText.observation, ObservationsText.kind(point.kind)))
                    .foregroundStyle(Color.accentColor)
                    .accessibilityLabel(ObservationsText.point(point, currency: history.currency))
            }
        }
        .chartSymbolScale(domain: [ObservationsText.refresh, ObservationsText.visit], range: [.circle, .diamond])
        .chartYScale(domain: .automatic(includesZero: false))
        .chartYAxis {
            AxisMarks { value in
                AxisGridLine()
                AxisValueLabel {
                    if let amount = value.as(Double.self) {
                        Text(ListingFormat.money(CardListing.Money(amount: Decimal(amount), currency: history.currency)))
                    }
                }
            }
        }
    }
}
