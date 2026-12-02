import AppKit
import SaverCore
import SwiftUI

/// The priority list (WP-7.3, SHOP-12): S, A, B and C columns of items and lots from every tracked
/// auction, with min and max bids. Drag to reorder or to change the tier. The assistant's changes
/// show as such; the user can set them back.
@MainActor
final class PlanFeature: LibraryFeature {
    func destinationView(_ destination: LibraryScope, context: LibraryContext) -> AnyView? {
        guard destination == .plan else { return nil }
        return AnyView(PlanBoardView(context: context).id(ObjectIdentifier(context.library)))
    }

    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        let engine = context.engine
        return PlanIDs.tiers.map { tier in
            LibraryCommand(
                id: "plan.add.\(tier)", title: PlanText.addTo(tier), systemImage: "list.number",
                isEnabled: { !$0.isEmpty },
                perform: { items in
                    Task {
                        for item in items {
                            try? await engine.setPlanTier(.item(item.id), tier: tier, index: Int.max, order: [])
                        }
                    }
                })
        } + [
            LibraryCommand(
                id: "research.start", title: ResearchText.research, systemImage: "sparkle.magnifyingglass",
                isEnabled: { $0.count == 1 && ResearchService.shared.available(for: engine) },
                perform: { items in
                    guard let id = items.first?.id else { return }
                    ResearchService.shared.start(.item(id), engine: engine)
                })
        ]
    }
}

/// The texts of the priority list (table `Plan`).
enum PlanText {
    static let title = String(localized: "Priority List", table: "Plan")
    static func addTo(_ tier: String) -> String { String(localized: "Add to Priority List: \(tier)", table: "Plan") }
    static let remove = String(localized: "Remove from Priority List", table: "Plan")
    static let empty = String(localized: "Nothing on the list", table: "Plan")
    static let emptyHint = String(
        localized: "Add lots from Auctions or items from the library, then drag them between tiers.", table: "Plan")
    static let minBid = String(localized: "Min", table: "Plan")
    static let maxBid = String(localized: "Max", table: "Plan")
    static let note = String(localized: "Note", table: "Plan")
    static let byAssistant = String(localized: "Set by the assistant", table: "Plan")
    static let library = String(localized: "Library", table: "Plan")
    static func tier(_ tier: String) -> String {
        switch tier {
        case "S": String(localized: "S: must have", table: "Plan")
        case "A": String(localized: "A: want", table: "Plan")
        case "B": String(localized: "B: maybe", table: "Plan")
        default: String(localized: "C: only if cheap", table: "Plan")
        }
    }
}

struct PlanBoardView: View {
    let context: LibraryContext
    @State private var model: PlanModel

    init(context: LibraryContext) {
        self.context = context
        _model = State(initialValue: PlanModel(engine: context.engine))
    }

    var body: some View {
        let empty = PlanIDs.tiers.allSatisfy { (model.tiers[$0] ?? []).isEmpty }
        Group {
            if empty {
                ContentUnavailableView {
                    Label(PlanText.empty, systemImage: "list.number")
                } description: {
                    Text(PlanText.emptyHint)
                }
            } else {
                ScrollView(.horizontal) {
                    HStack(alignment: .top, spacing: 12) {
                        ForEach(PlanIDs.tiers, id: \.self) { tier in column(tier) }
                    }
                    .padding(12)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onAppear { model.start() }
        .onDisappear { model.stop() }
        // A container element: on macOS 27 an identifier on a plain stack replaces its children's.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("plan.view")
    }

    private func column(_ tier: String) -> some View {
        let rows = model.tiers[tier] ?? []
        return VStack(alignment: .leading, spacing: 8) {
            Text(PlanText.tier(tier)).font(.headline)
            ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                PlanRowView(row: row, engine: context.engine)
                    .draggable(row.id.string)
                    .dropDestination(for: String.self) { ids, _ in
                        drop(ids, tier: tier, index: index)
                    }
            }
            Color.clear.frame(height: 60)
                .contentShape(Rectangle())
                .dropDestination(for: String.self) { ids, _ in drop(ids, tier: tier, index: rows.count) }
        }
        .frame(width: 280, alignment: .top)
        .padding(8)
        .background(RoundedRectangle(cornerRadius: 8).fill(.quaternary.opacity(0.4)))
        .accessibilityIdentifier("plan.tier.\(tier)")
    }

    private func drop(_ ids: [String], tier: String, index: Int) -> Bool {
        let all = model.tiers.values.flatMap { $0 }
        guard let raw = ids.first, let row = all.first(where: { $0.id.string == raw }) else { return false }
        let target: ResearchRunner.Target = row.entry.lotId.map { .lot($0) } ?? .item(row.entry.itemId!)
        Task { await model.move(target, to: tier, index: index) }
        return true
    }
}

struct PlanRowView: View {
    let row: PlanRow
    let engine: SyncEngine
    @State private var minBid = ""
    @State private var maxBid = ""

    private var target: ResearchRunner.Target { row.entry.lotId.map { .lot($0) } ?? .item(row.entry.itemId!) }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(row.title).font(.callout.weight(.medium)).lineLimit(2)
                Spacer()
                if row.setByAssistant {
                    Image(systemName: "sparkles").foregroundStyle(.purple).help(PlanText.byAssistant)
                }
                ResearchBadgeView(target: target, engine: engine)
            }
            Text(row.auction.map { [$0.house, $0.title].compactMap { $0 }.joined(separator: " · ") } ?? PlanText.library)
                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
            if let note = row.entry.note { Text(note).font(.caption).foregroundStyle(.secondary) }
            HStack {
                TextField(PlanText.minBid, text: $minBid).onSubmit(save)
                TextField(PlanText.maxBid, text: $maxBid).onSubmit(save)
            }
            .textFieldStyle(.roundedBorder)
            .font(.caption)
        }
        .padding(8)
        .background(RoundedRectangle(cornerRadius: 6).fill(.background))
        .contextMenu {
            Button(PlanText.remove) { Task { try? await engine.setPlanTier(target, tier: nil, index: 0, order: []) } }
        }
        .onAppear {
            minBid = row.entry.minBid.map { NSDecimalNumber(decimal: $0).stringValue } ?? ""
            maxBid = row.entry.maxBid.map { NSDecimalNumber(decimal: $0).stringValue } ?? ""
        }
        .accessibilityIdentifier("plan.row.\(row.id)")
    }

    private func save() {
        let min = Decimal(string: minBid.filter { "0123456789.".contains($0) })
        let max = Decimal(string: maxBid.filter { "0123456789.".contains($0) })
        Task {
            try? await engine.setPlanBids(
                target, min: min, max: max, currency: row.entry.currency ?? row.lot?.currency ?? "USD",
                note: row.entry.note)
        }
    }
}
