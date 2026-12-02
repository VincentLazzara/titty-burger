import SaverCore
import SwiftUI

/// The research label next to an item or lot (SHOP-11): Good, Pass, Rare, Buy, Wait…; a spinner
/// while a report runs; click shows the breakdown.
struct ResearchBadgeView: View {
    let target: ResearchRunner.Target
    let engine: SyncEngine
    @State private var showing = false

    private var service: ResearchService { ResearchService.shared }

    var body: some View {
        let badge = service.badge(target.id, engine: engine)
        // A stack, not a Group: a Group with no content is no view, so its task never ran.
        HStack(spacing: 0) {
            if service.running[target.id] != nil || badge?.state == .running {
                ProgressView().controlSize(.mini)
            } else if let badge {
                Button {
                    showing = true
                } label: {
                    Text(text(badge))
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .foregroundStyle(.white)
                        .background(Capsule().fill(color(badge)))
                }
                .buttonStyle(.plain)
                .help(ResearchText.opinion)
                .popover(isPresented: $showing) {
                    ReportView(reportID: badge.reportID, target: target, engine: engine)
                }
            }
        }
        .task(id: engine.userID) { _ = service.badges(for: engine) }
        .accessibilityIdentifier("research.badge.\(target.id)")
    }

    private func text(_ badge: ResearchBadge) -> String {
        switch badge.state {
        case let .done(label): ResearchText.label(label)
        case .failed: ResearchText.failedShort
        case .running: ResearchText.researching
        }
    }

    private func color(_ badge: ResearchBadge) -> Color {
        guard case let .done(label) = badge.state else { return .gray }
        switch label {
        case "rare", "good", "buy", "worth_it": return .green
        case "fair", "wait", "elsewhere", "generic_fine": return .orange
        default: return .red
        }
    }
}

/// The breakdown of one report: label, summary, every score with its reason, value range,
/// suggested bid, the report, sources and cost; Research Again with a kind and depth.
struct ReportView: View {
    let reportID: EntityID
    let target: ResearchRunner.Target
    let engine: SyncEngine
    @State private var report: ResearchReport?
    @State private var kind = "used"

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 10) {
                if let report {
                    HStack {
                        Text(ResearchText.label(report.label ?? "")).font(.title2.bold())
                        Spacer()
                        Text(report.effort == "deep" ? ResearchText.deepResearch : ResearchText.quickCheck)
                            .foregroundStyle(.secondary)
                    }
                    Text(ResearchText.opinion).font(.caption).foregroundStyle(.secondary)
                    if report.status == "failed" {
                        Text(ResearchText.failed(report.error ?? "")).foregroundStyle(.orange)
                    }
                    if let summary = report.summary { Text(summary).font(.body) }
                    scores(report)
                    values(report)
                    if let body = report.bodyMd,
                        let text = try? AttributedString(markdown: body, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
                    {
                        Text(text).textSelection(.enabled)
                    }
                    sources(report)
                    if let cost = report.costUsd {
                        Text(ResearchText.cost("$\(NSDecimalNumber(decimal: cost).stringValue)", model: report.model ?? ""))
                            .font(.caption).foregroundStyle(.tertiary)
                    }
                    Divider()
                    HStack {
                        Picker(ResearchText.kind, selection: $kind) {
                            Text(ResearchText.usedKind).tag("used")
                            Text(ResearchText.newKind).tag("new")
                            Text(ResearchText.essentialKind).tag("essential")
                        }
                        .frame(maxWidth: 220)
                        Button(ResearchText.quickCheck) {
                            ResearchService.shared.start(target, kind: kind, effort: "quick", engine: engine)
                        }
                        Button(ResearchText.deepResearch) {
                            ResearchService.shared.start(target, kind: kind, effort: "deep", engine: engine)
                        }
                    }
                    .disabled(!ResearchService.shared.available(for: engine))
                }
            }
            .padding(16)
        }
        .frame(width: 440, height: 520)
        .task {
            report = try? await engine.store.pool.read { db in try ResearchReport.fetchOne(db, key: reportID) }
            kind = report?.kind ?? kind
        }
        .accessibilityIdentifier("research.report")
    }

    @ViewBuilder private func scores(_ report: ResearchReport) -> some View {
        if case let .array(items)? = report.scores {
            VStack(alignment: .leading, spacing: 6) {
                Text(ResearchText.scores).font(.caption).foregroundStyle(.secondary)
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    if case let .object(score) = item {
                        HStack(alignment: .firstTextBaseline) {
                            Text(ResearchText.score(score["key"]?.stringValue ?? "")).frame(width: 150, alignment: .leading)
                            Text(dots(score["score"])).monospaced()
                            Text(score["reason"]?.stringValue ?? "").foregroundStyle(.secondary)
                        }
                        .font(.callout)
                    }
                }
            }
        }
    }

    private func dots(_ value: JSONValue?) -> String {
        guard case let .number(n)? = value else { return "" }
        let level = max(0, min(5, Int(n)))
        return String(repeating: "●", count: level) + String(repeating: "○", count: 5 - level)
    }

    @ViewBuilder private func values(_ report: ResearchReport) -> some View {
        let money = { (amount: Decimal) in
            ListingFormat.money(CardListing.Money(amount: amount, currency: report.currency))
        }
        if let low = report.estValueLow, let high = report.estValueHigh {
            LabeledContent(ResearchText.value, value: ResearchText.range(money(low), money(high)))
        }
        if let bid = report.suggestedMaxBid, bid > 0 {
            LabeledContent(ResearchText.maxBid, value: money(bid))
        }
    }

    @ViewBuilder private func sources(_ report: ResearchReport) -> some View {
        if case let .array(items)? = report.sources, !items.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                Text(ResearchText.sources).font(.caption).foregroundStyle(.secondary)
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    if case let .object(source) = item, let raw = source["url"]?.stringValue, let url = URL(string: raw) {
                        Link(source["title"]?.stringValue ?? raw, destination: url).font(.caption)
                    }
                }
            }
        }
    }
}

/// "Research" for an item or lot without a report yet, and its progress.
struct ResearchButton: View {
    let target: ResearchRunner.Target
    let engine: SyncEngine

    var body: some View {
        let service = ResearchService.shared
        HStack(spacing: 6) {
            if let phase = service.running[target.id] {
                ProgressView().controlSize(.small)
                Text(phase).foregroundStyle(.secondary)
            } else {
                Button(service.badge(target.id, engine: engine) == nil ? ResearchText.research : ResearchText.researchAgain) {
                    service.start(target, engine: engine)
                }
                .disabled(!service.available(for: engine))
                .help(service.available(for: engine) ? ResearchText.opinion : ResearchText.signIn)
                ResearchBadgeView(target: target, engine: engine)
            }
            if let error = service.lastError[target.id] {
                Text(ResearchText.failed(error)).font(.caption).foregroundStyle(.orange)
            }
        }
        .accessibilityElement(children: .contain)  // its children keep their own identifiers
        .accessibilityIdentifier("research.button")
    }
}

/// The item's budget (SHOP-12): research matches its effort to it.
struct BudgetRow: View {
    let item: Item
    let engine: SyncEngine
    @State private var text = ""

    var body: some View {
        HStack {
            Text(ResearchText.budget).foregroundStyle(.secondary)
            TextField(ResearchText.budget, text: $text)
                .textFieldStyle(.roundedBorder)
                .frame(maxWidth: 120)
                .onSubmit {
                    let amount = Decimal(string: text.filter { "0123456789.".contains($0) })
                    Task { try? await engine.setBudget(itemID: item.id, amount: amount, currency: item.budgetCurrency ?? "USD") }
                }
                .accessibilityIdentifier("record.budget")
            Text(ResearchText.budgetHint).font(.caption).foregroundStyle(.secondary)
        }
        .font(.callout)
        .onAppear { text = item.budget.map { NSDecimalNumber(decimal: $0).stringValue } ?? "" }
    }
}

/// The label on a library card: the open account's labels, without an engine of its own (grid
/// cells get only their item).
struct ResearchCardBadge: View {
    let itemID: EntityID

    var body: some View {
        if let badges = ResearchService.shared.badges, badges.badge(for: itemID) != nil {
            ResearchBadgeView(target: .item(itemID), engine: badges.engine)
        }
    }
}
