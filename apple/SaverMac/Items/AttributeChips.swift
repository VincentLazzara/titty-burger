import SaverCore
import SwiftUI

/// Suggested attributes (LIB-10) as small chips: the effective value (the user's override, else
/// the suggestion). A sparkle marks a suggestion; a person icon marks the user's value.
struct AttributeChipRow: View {
    let attributes: EffectiveAttributes
    var junk = false
    var wish = false

    var body: some View {
        if !attributes.isSuggested && attributes.overrides.isEmpty {
            Text(AttributeText.notCategorized).font(.caption2).foregroundStyle(.tertiary)
        } else {
            HStack(spacing: 4) {
                if let category = attributes.text(AttributeKey.category) {
                    chip(category, key: AttributeKey.category)
                }
                if let room = attributes.text(AttributeKey.room), !["unknown", "any"].contains(room) {
                    chip(AttributeText.room(room), key: AttributeKey.room)
                }
                if junk { chip(AttributeText.junk, key: AttributeKey.junk, tint: .orange) }
                if wish { chip(AttributeText.wishMatch, key: AttributeKey.wishSuggested, tint: .pink) }
            }
            .lineLimit(1)
        }
    }

    private func chip(_ text: String, key: String, tint: Color = .secondary) -> some View {
        HStack(spacing: 2) {
            Image(systemName: attributes.isOverride(key) ? "person.fill" : "sparkles").imageScale(.small)
            Text(text)
        }
        .font(.caption2)
        .padding(.horizontal, 5)
        .padding(.vertical, 2)
        .foregroundStyle(tint)
        .background(Capsule().fill(.quaternary))
        .help(attributes.isOverride(key) ? AttributeText.yourValue : AttributeText.suggested)
    }
}

/// The attributes section of an item record: every suggested value with "Suggested" or "Edited
/// by you", an editor per key, and "Suggest Attributes" (WP-6.4).
struct ItemAttributesSection: View {
    let itemID: EntityID
    let engine: SyncEngine
    @State private var row: ItemAttributes?
    @State private var working = false
    @State private var failure: String?

    private var attributes: EffectiveAttributes {
        EffectiveAttributes(suggested: row?.attributes, overrides: row?.userOverrides)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(AttributeText.title).font(.caption).foregroundStyle(.secondary)
                Spacer()
                if working { ProgressView().controlSize(.small) }
                Button(attributes.isSuggested ? AttributeText.suggestAgain : AttributeText.suggest) {
                    Task { await suggest() }
                }
                .disabled(working || AttributeService.shared.unavailable(for: engine))
                .accessibilityIdentifier("record.suggestAttributes")
            }
            Text(AttributeText.disclaimer).font(.caption2).foregroundStyle(.tertiary)
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 12, verticalSpacing: 6) {
                ForEach([AttributeKey.category, AttributeKey.room], id: \.self) { key in
                    GridRow {
                        Text(AttributeText.name(key)).foregroundStyle(.secondary)
                        AttributeField(key: key, attributes: attributes) { value in
                            Task {
                                try? await engine.write(
                                    .itemAttributes, id: itemID, fields: ["user_overrides": .object([key: value])])
                                await reload()
                            }
                        }
                    }
                }
                ForEach([AttributeKey.style, AttributeKey.finish, AttributeKey.color], id: \.self) { key in
                    GridRow {
                        Text(AttributeText.name(key)).foregroundStyle(.secondary)
                        Text(attributes.list(key).joined(separator: ", ").nilIfEmpty ?? "—")
                    }
                }
                if let weight = attributes.value(AttributeKey.visualWeight), case let .number(level) = weight {
                    GridRow {
                        Text(AttributeText.name(AttributeKey.visualWeight)).foregroundStyle(.secondary)
                        Text(AttributeText.visualWeight(Int(level)))
                    }
                }
            }
            .font(.callout)
            if let failure { Text(failure).font(.caption).foregroundStyle(.orange) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("record.attributes")
        .task { await reload() }
    }

    private func reload() async {
        row = try? await engine.store.pool.read { db in try ItemAttributes.fetchOne(db, key: itemID) }
    }

    private func suggest() async {
        working = true
        defer { working = false }
        failure = await AttributeService.shared.suggest(item: itemID, engine: engine)
        await reload()
    }
}

/// One editable attribute: the effective value; editing writes the user's override, and "Use
/// Suggestion" removes it.
struct AttributeField: View {
    let key: String
    let attributes: EffectiveAttributes
    let set: (JSONValue) -> Void
    @State private var text = ""

    var body: some View {
        HStack(spacing: 6) {
            TextField(AttributeText.name(key), text: $text)
                .textFieldStyle(.roundedBorder)
                .frame(maxWidth: 220)
                .onSubmit {
                    let value = text.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                    set(value.isEmpty ? .null : .string(value))
                }
            Image(systemName: attributes.isOverride(key) ? "person.fill" : "sparkles")
                .foregroundStyle(.secondary)
                .help(attributes.isOverride(key) ? AttributeText.yourValue : AttributeText.suggested)
            if attributes.isOverride(key) {
                Button(AttributeText.useSuggestion) { set(.null) }.buttonStyle(.link)
            }
        }
        .onAppear { text = attributes.text(key) ?? "" }
        .onChange(of: attributes) { text = attributes.text(key) ?? "" }
    }
}

extension String {
    fileprivate var nilIfEmpty: String? { isEmpty ? nil : self }
}

/// The texts of suggested attributes (table `Attributes`).
enum AttributeText {
    static let title = String(localized: "Suggested attributes", table: "Attributes")
    static let disclaimer = String(
        localized: "Suggestions from the assistant. They never change your tags or the listing values.",
        table: "Attributes")
    static let suggest = String(localized: "Suggest Attributes", table: "Attributes")
    static let suggestAgain = String(localized: "Suggest Again", table: "Attributes")
    static let suggested = String(localized: "Suggested", table: "Attributes")
    static let yourValue = String(localized: "Edited by you", table: "Attributes")
    static let useSuggestion = String(localized: "Use Suggestion", table: "Attributes")
    static let notCategorized = String(localized: "Not categorized", table: "Attributes")
    static let junk = String(localized: "Junk", table: "Attributes")
    static let wishMatch = String(localized: "Wish list", table: "Attributes")
    static let budgetExhausted = String(
        localized: "The assistant's monthly budget is used up. Change it in Settings.", table: "Attributes")
    static let failed = String(localized: "The assistant could not suggest attributes. Try again.", table: "Attributes")
    static let signIn = String(localized: "Sign in to use the assistant.", table: "Attributes")
    static func room(_ room: String) -> String { room.capitalized }
    static func visualWeight(_ level: Int) -> String {
        String(localized: "\(level) of 5", table: "Attributes")
    }

    static func name(_ key: String) -> String {
        switch key {
        case AttributeKey.category: String(localized: "Category", table: "Attributes")
        case AttributeKey.room: String(localized: "Room", table: "Attributes")
        case AttributeKey.style: String(localized: "Style", table: "Attributes")
        case AttributeKey.finish: String(localized: "Finish", table: "Attributes")
        case AttributeKey.color: String(localized: "Color", table: "Attributes")
        case AttributeKey.visualWeight: String(localized: "Visual weight", table: "Attributes")
        default: key
        }
    }
}
