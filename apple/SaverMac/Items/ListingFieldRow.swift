import SaverCore
import SwiftUI

/// One listing value with inline edit (WP-3.6, `05`): the value or "Unknown"; "Edited by you"
/// for a correction, with "Use site value" when the site value differs. Return saves, Escape
/// cancels.
struct ListingFieldRow: View {
    let field: ListingField
    let isAuction: Bool
    let currency: String?
    let editable: Bool
    var note: String?
    let model: ListingRecordModel

    @State private var editing = false
    @State private var text = ""
    @State private var date = Date()
    @State private var choice = ""
    @State private var invalid = false
    @FocusState private var focused: Bool

    var body: some View {
        GridRow(alignment: .firstTextBaseline) {
            Text(ItemsText.label(field.key, isAuction: isAuction))
                .foregroundStyle(.secondary)
                .gridColumnAlignment(.trailing)
            VStack(alignment: .leading, spacing: 3) {
                if editing { editor } else { shown }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("field.\(field.id)")
    }

    @ViewBuilder private var shown: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            if let value = ItemsText.value(field.value, key: field.key, currency: currency) {
                Text(value)
                    .textSelection(.enabled)
                    .accessibilityIdentifier("field.\(field.id).value")
            } else {
                Text(ItemsText.unknown)
                    .foregroundStyle(.secondary)
                    .italic()
                    .accessibilityIdentifier("field.\(field.id).unknown")
            }
            if editable {
                Button(ItemsText.edit, systemImage: "pencil") { begin() }
                    .labelStyle(.iconOnly)
                    .buttonStyle(.borderless)
                    .help(ItemsText.edit)
                    .accessibilityIdentifier("field.\(field.id).edit")
            }
        }
        if field.isEdited || note != nil {
            HStack(spacing: 8) {
                if field.isEdited {
                    Text(ItemsText.editedByYou)
                        .accessibilityIdentifier("field.\(field.id).edited")
                }
                if let note { Text(note) }
                if field.offersSiteValue, editable {
                    let site = ItemsText.value(field.site, key: field.key, currency: currency) ?? ""
                    Button(ItemsText.useSiteValue(site)) { Task { await model.useSiteValue(field.key) } }
                        .buttonStyle(.link)
                        .accessibilityIdentifier("field.\(field.id).useSite")
                }
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private var editor: some View {
        HStack(spacing: 6) {
            switch field.key.format {
            case .date:
                DatePicker("", selection: $date, displayedComponents: [.date, .hourAndMinute])
                    .labelsHidden()
            case .choice:
                Picker("", selection: $choice) {
                    ForEach(field.key.choices, id: \.self) { Text(ItemsText.choice($0)).tag($0) }
                }
                .labelsHidden()
                .fixedSize()
            default:
                TextField(ItemsText.label(field.key, isAuction: isAuction), text: $text)
                    .textFieldStyle(.roundedBorder)
                    .frame(maxWidth: 260)
                    .focused($focused)
                    .onSubmit(commit)
                    .accessibilityIdentifier("field.\(field.id).input")
            }
            Button(ItemsText.save, action: commit)
                .keyboardShortcut(.defaultAction)
                .accessibilityIdentifier("field.\(field.id).save")
            Button(ItemsText.cancel) { editing = false }
                .keyboardShortcut(.cancelAction)
        }
        if invalid {
            Text(ItemsText.invalidNumber).font(.caption).foregroundStyle(.orange)
        }
    }

    private func begin() {
        text = field.key.editableText(field.value)
        if case let .date(value)? = field.value { date = value } else { date = Date() }
        if case let .text(value)? = field.value, field.key.format == .choice { choice = value } else {
            choice = field.key.choices.first ?? ""
        }
        invalid = false
        editing = true
        focused = true
    }

    private func commit() {
        let value: ListingField.Value?
        switch field.key.format {
        case .date: value = .date(date)
        case .choice: value = .text(choice)
        default:
            switch field.key.parse(text) {
            case let .value(parsed): value = parsed
            case .invalid:
                invalid = true
                return
            }
        }
        editing = false
        guard value != field.value else { return }
        Task { await model.set(value, for: field.key) }
    }
}
