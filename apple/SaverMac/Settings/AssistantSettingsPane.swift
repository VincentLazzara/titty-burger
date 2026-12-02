import SaverCore
import SwiftUI

/// Settings > Assistant (WP-7.3): what the household tells the assistant, the monthly cap and this
/// month's spend, and past purchases (paste CSV) that calibrate research.
struct AssistantSettingsPane: View {
    @Environment(AppModel.self) private var model
    @State private var profile = ""
    @State private var budget = ""
    @State private var spend: Decimal = 0
    @State private var purchases: [PastPurchase] = []
    @State private var csv = ""
    @State private var imported: Int?

    var body: some View {
        if let engine = model.library?.engine {
            Form {
                Section(AssistantText.about) {
                    TextEditor(text: $profile)
                        .frame(height: 90)
                        .accessibilityIdentifier("assistant.profile")
                    Text(AssistantText.aboutHint).font(.caption).foregroundStyle(.secondary)
                }
                Section(AssistantText.budget) {
                    TextField(AssistantText.monthlyCap, text: $budget)
                        .accessibilityIdentifier("assistant.budget")
                    Text(AssistantText.spent("$\(NSDecimalNumber(decimal: spend).stringValue)"))
                        .foregroundStyle(.secondary)
                    Button(AssistantText.save) {
                        Task {
                            try? await engine.setAssistantProfile(
                                profile: profile, monthlyBudget: Decimal(string: budget.filter { "0123456789.".contains($0) }))
                        }
                    }
                }
                Section(AssistantText.pastPurchases) {
                    ForEach(purchases) { purchase in
                        HStack {
                            Text(purchase.title)
                            Spacer()
                            Text(AssistantText.verdict(purchase.verdict)).foregroundStyle(.secondary)
                        }
                    }
                    TextEditor(text: $csv)
                        .font(.caption.monospaced())
                        .frame(height: 70)
                        .accessibilityIdentifier("assistant.csv")
                    Text(AssistantText.csvHint).font(.caption).foregroundStyle(.secondary)
                    HStack {
                        Button(AssistantText.add) {
                            let rows = PastPurchaseImport.parse(csv)
                            Task {
                                imported = try? await engine.addPastPurchases(rows)
                                csv = ""
                                await reload(engine)
                            }
                        }
                        .disabled(csv.isEmpty)
                        if let imported { Text(AssistantText.added(imported)).foregroundStyle(.secondary) }
                    }
                }
            }
            .formStyle(.grouped)
            .task { await reload(engine) }
        } else {
            Text(AssistantText.signIn).foregroundStyle(.secondary)
        }
    }

    private func reload(_ engine: SyncEngine) async {
        let row = try? await engine.store.pool.read { db in try AssistantProfile.fetchOne(db, key: engine.userID) }
        profile = row?.profileMd ?? profile
        budget = NSDecimalNumber(decimal: row?.monthlyBudgetUsd ?? 20).stringValue
        spend = (try? await engine.assistantSpendThisMonth()) ?? 0
        purchases = (try? await engine.store.pool.read { db in
            try PastPurchase.filter(sql: "deleted_at IS NULL").order(sql: "bought_at DESC").fetchAll(db)
        }) ?? []
    }
}

/// The texts of Settings > Assistant (table `Assistant`).
enum AssistantText {
    static let tab = String(localized: "Assistant", table: "Assistant")
    static let about = String(localized: "About us", table: "Assistant")
    static let aboutHint = String(
        localized: "What you value, your rooms, finishes you like. Research and chat use it. Its answers are opinions.",
        table: "Assistant")
    static let budget = String(localized: "Monthly budget", table: "Assistant")
    static let monthlyCap = String(localized: "Most the assistant may spend each month (USD)", table: "Assistant")
    static func spent(_ amount: String) -> String { String(localized: "Spent this month: \(amount)", table: "Assistant") }
    static let save = String(localized: "Save", table: "Assistant")
    static let pastPurchases = String(localized: "Past purchases", table: "Assistant")
    static let csvHint = String(
        localized: "Paste CSV with a header row: title, category, house, price, date, verdict (glad, regret or neutral), note.",
        table: "Assistant")
    static let add = String(localized: "Add", table: "Assistant")
    static func added(_ count: Int) -> String { String(localized: "\(count) added", table: "Assistant") }
    static let signIn = String(localized: "Sign in to use the assistant.", table: "Assistant")
    static func verdict(_ verdict: String) -> String {
        switch verdict {
        case "glad": String(localized: "Glad", table: "Assistant")
        case "regret": String(localized: "Regret", table: "Assistant")
        default: String(localized: "Neutral", table: "Assistant")
        }
    }
}
