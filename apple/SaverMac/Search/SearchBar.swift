import AppKit
import SaverCore
import SwiftUI

/// The search bar above the grid (WP-9.3, LIB-07 Rev 07). Return turns the typed text into a chip,
/// Backspace in an empty field removes the last chip, Escape clears everything, Command-F focuses
/// it. Chips narrow together; recognized ones (type, date, `#tag`, `site:`, color, `-word`) say
/// what they matched. The filter popover and "Save Search" sit at its end; while it has focus, a
/// row of suggestions shows under it.
struct SearchBar: View {
    @Bindable var model: LibrarySearchModel
    let context: LibraryContext
    @State private var focused = false
    @State private var showsSuggestions = false
    @State private var naming = false
    @State private var name = ""

    static let maxWidth: CGFloat = 720

    var body: some View {
        VStack(spacing: 8) {
            HStack(spacing: 8) {
                Image(systemName: "magnifyingglass")
                    .foregroundStyle(.secondary)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(model.chips.chips) { chip in
                            ChipView(chip: chip, now: model.now()) { model.removeChip(chip.id) }
                        }
                        ChipTextField(
                            text: Binding(get: { model.chips.typing }, set: { model.chips.typing = $0 }),
                            focusRequests: model.focusRequests,
                            placeholder: model.chips.chips.isEmpty ? SearchStrings.barPlaceholder : "",
                            onCommit: { model.commitTyping() },
                            onBackspaceWhenEmpty: { model.removeLastChip() },
                            onEscape: { model.clear() },
                            onFocus: { focus in
                                focused = focus
                                if focus {
                                    showsSuggestions = true
                                } else {
                                    // Late, so a click on a suggestion lands before the row goes.
                                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                                        if !focused { showsSuggestions = false }
                                    }
                                }
                            }
                        )
                        .frame(minWidth: 160)
                    }
                }
                if !model.chips.chips.isEmpty {
                    Button {
                        name = ""
                        naming = true
                    } label: {
                        Image(systemName: "bookmark")
                    }
                    .buttonStyle(.borderless)
                    .help(SearchStrings.saveSearch)
                    .accessibilityLabel(SearchStrings.saveSearch)
                    .accessibilityIdentifier("search.save")
                }
                if model.active {
                    Button {
                        model.clear()
                    } label: {
                        Image(systemName: "xmark.circle.fill")
                    }
                    .buttonStyle(.borderless)
                    .foregroundStyle(.secondary)
                    .help(SearchStrings.clear)
                    .accessibilityLabel(SearchStrings.clear)
                    .accessibilityIdentifier("search.clearBar")
                }
                FilterButton(model: model, context: context)
            }
            .padding(.horizontal, 12)
            .frame(height: 40)
            .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(focused ? Color.accentColor.opacity(0.6) : Color.primary.opacity(0.1))
            }
            .shadow(color: .black.opacity(focused ? 0.1 : 0.04), radius: focused ? 8 : 3, y: 1)
            .frame(maxWidth: Self.maxWidth)
            .background {
                Button(SearchStrings.findTitle) { model.focusRequests += 1 }
                    .keyboardShortcut("f", modifiers: .command)
                    .opacity(0)
                    .accessibilityHidden(true)
            }
            if showsSuggestions {
                SearchSuggestionsRow(model: model, context: context)
                    .frame(maxWidth: Self.maxWidth)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.horizontal, 20)
        .padding(.top, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("search.searchBar")
        .alert(SearchStrings.saveSearchTitle, isPresented: $naming) {
            TextField(SearchStrings.searchName, text: $name)
                .accessibilityIdentifier("search.saveName")
            Button(SearchStrings.save) {
                SavedSearches.shared(for: context).save(name: name, chips: model.chips.chips)
            }
            .keyboardShortcut(.defaultAction)
            Button(SearchStrings.cancel, role: .cancel) {}
        } message: {
            Text(SearchStrings.saveSearchMessage)
        }
    }
}

/// One chip: what it was recognized as, its text, and a button that removes it.
private struct ChipView: View {
    let chip: SearchChip
    let now: Date
    let remove: () -> Void

    var body: some View {
        let meaning = chip.meaning(now: now)
        HStack(spacing: 4) {
            if case let .color(color) = meaning {
                Circle()
                    .fill(Color(hex: color.swatch) ?? .gray)
                    .frame(width: 10, height: 10)
            } else if let label = SearchStrings.kindLabel(meaning.kind) {
                Text(label)
                    .font(.caption2.weight(.semibold))
                    .textCase(.uppercase)
                    .foregroundStyle(ChipStyle.tint(meaning.kind))
            }
            Text(chip.text)
                .lineLimit(1)
                .strikethrough(meaning.kind == .exclude)
            Button(action: remove) {
                Image(systemName: "xmark")
                    .font(.caption2.weight(.bold))
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(SearchStrings.removeChip(chip.text))
            .accessibilityIdentifier("search.chip.remove.\(chip.text)")
        }
        .font(.callout)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(ChipStyle.tint(meaning.kind).opacity(0.14), in: Capsule())
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("search.chip.\(chip.text)")
    }
}

/// The color of each chip kind.
enum ChipStyle {
    static func tint(_ kind: SearchChipMeaning.Kind) -> Color {
        switch kind {
        case .text: .secondary
        case .exclude: .red
        case .type: .blue
        case .tag: .green
        case .site: .orange
        case .color: .pink
        case .date: .purple
        }
    }
}

/// Under the bar while it has focus. With nothing typed: the most used types, the saved searches
/// and collections. While typing: what the text will become, and tags and collections that start
/// with it.
private struct SearchSuggestionsRow: View {
    let model: LibrarySearchModel
    let context: LibraryContext

    var body: some View {
        let suggestions = SearchSuggestions.make(
            typing: model.chips.typing, counts: context.browser.counts, tags: context.library.contents.tags,
            collections: context.library.contents.collections,
            saved: SavedSearches.shared(for: context).searches, now: model.now())
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(suggestions) { suggestion in
                    Button {
                        perform(suggestion)
                    } label: {
                        Label(suggestion.title, systemImage: suggestion.symbol)
                            .lineLimit(1)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .accessibilityIdentifier("search.suggestion.\(suggestion.id)")
                }
            }
        }
        .accessibilityIdentifier("search.suggestions")
    }

    private func perform(_ suggestion: SearchSuggestion) {
        switch suggestion.action {
        case let .chip(text):
            model.addChip(text)
        case let .saved(search):
            model.apply(SavedSearches.shared(for: context).chips(of: search))
        case let .collection(id):
            context.browser.destination = .collection(id)
            model.chips.typing = ""
        }
        model.focusRequests += 1
    }
}

/// One suggestion under the bar.
struct SearchSuggestion: Identifiable, Equatable {
    enum Action: Equatable {
        case chip(String)
        case saved(SavedSearch)
        case collection(EntityID)
    }

    let id: String
    let title: String
    let symbol: String
    let action: Action
}

/// Which suggestions show (pure, for tests).
enum SearchSuggestions {
    static let limit = 8

    static func make(
        typing: String, counts: [LibraryScope: Int], tags: [TagEntry], collections: [CollectionEntry],
        saved: [SavedSearch], now: Date, calendar: Calendar = .current
    ) -> [SearchSuggestion] {
        let typed = typing.trimmingCharacters(in: .whitespaces)
        var result: [SearchSuggestion] = []
        if typed.isEmpty {
            let count: (LibraryCategory) -> Int = { counts[.category($0)] ?? 0 }
            let types: [LibraryCategory] = LibraryCategory.allCases
                .filter { count($0) > 0 }
                .sorted { lhs, rhs in
                    count(lhs) != count(rhs) ? count(lhs) > count(rhs) : lhs.rawValue < rhs.rawValue
                }
            for category in types.prefix(4) {
                let scope = LibraryScope.category(category)
                result.append(
                    SearchSuggestion(
                        id: "type.\(category.rawValue)", title: scope.title, symbol: scope.systemImage,
                        action: .chip(SearchChipParser.typeWord(for: category))))
            }
            for search in saved {
                result.append(
                    SearchSuggestion(id: "saved.\(search.id)", title: search.name, symbol: "bookmark", action: .saved(search)))
            }
            for collection in collections.prefix(3) {
                result.append(
                    SearchSuggestion(
                        id: "collection.\(collection.id)", title: collection.name, symbol: "folder",
                        action: .collection(collection.id)))
            }
            return Array(result.prefix(limit))
        }
        let meaning = SearchChipParser.parse(typed, now: now, calendar: calendar)
        if meaning.kind != .text, let label = SearchStrings.kindLabel(meaning.kind) {
            result.append(
                SearchSuggestion(id: "parsed", title: "\(label): \(typed)", symbol: "return", action: .chip(typed)))
        }
        let lower = typed.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "#"))
        for tag in tags where tag.display.lowercased().hasPrefix(lower) || tag.norm.hasPrefix(lower) {
            result.append(SearchSuggestion(id: "tag.\(tag.norm)", title: "#\(tag.display)", symbol: "number", action: .chip("#\(tag.display)")))
            if result.count >= 5 { break }
        }
        for collection in collections where collection.name.lowercased().hasPrefix(lower) {
            result.append(
                SearchSuggestion(
                    id: "collection.\(collection.id)", title: collection.name, symbol: "folder",
                    action: .collection(collection.id)))
        }
        for search in saved where search.name.lowercased().hasPrefix(lower) {
            result.append(
                SearchSuggestion(id: "saved.\(search.id)", title: search.name, symbol: "bookmark", action: .saved(search)))
        }
        return Array(result.prefix(limit))
    }
}

/// The filter popover (type, collection, date, color), now at the end of the bar.
struct FilterButton: View {
    @Bindable var model: LibrarySearchModel
    let context: LibraryContext
    @State private var shown = false

    var body: some View {
        Button {
            shown.toggle()
        } label: {
            Image(
                systemName: model.criteria.hasFilters
                    ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
        }
        .buttonStyle(.borderless)
        .help(SearchStrings.filtersHelp)
        .accessibilityLabel(SearchStrings.filters)
        .accessibilityIdentifier("search.filters")
        .popover(isPresented: $shown, arrowEdge: .bottom) {
            FilterPanel(model: model, collections: context.library.contents.collections)
        }
    }
}

/// The bar's text field: Return, Backspace in an empty field and Escape go to the bar; the field
/// reports focus so the suggestions row can follow it.
private struct ChipTextField: NSViewRepresentable {
    @Binding var text: String
    let focusRequests: Int
    let placeholder: String
    let onCommit: () -> Void
    let onBackspaceWhenEmpty: () -> Void
    let onEscape: () -> Void
    let onFocus: (Bool) -> Void

    func makeNSView(context: Context) -> NSTextField {
        let field = FocusReportingTextField()
        field.isBordered = false
        field.drawsBackground = false
        field.focusRingType = .none
        field.font = .systemFont(ofSize: NSFont.systemFontSize + 2)
        field.placeholderString = placeholder
        field.delegate = context.coordinator
        field.onFocus = { focused in context.coordinator.parent.onFocus(focused) }
        field.cell?.usesSingleLineMode = true
        field.cell?.lineBreakMode = .byTruncatingTail
        field.setAccessibilityIdentifier("search.field")
        field.setAccessibilityLabel(SearchStrings.fieldLabel)
        context.coordinator.focusRequests = focusRequests
        return field
    }

    func updateNSView(_ field: NSTextField, context: Context) {
        context.coordinator.parent = self
        if field.stringValue != text { field.stringValue = text }
        if field.placeholderString != placeholder { field.placeholderString = placeholder }
        if context.coordinator.focusRequests != focusRequests {
            context.coordinator.focusRequests = focusRequests
            DispatchQueue.main.async { field.window?.makeFirstResponder(field) }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, NSTextFieldDelegate {
        var parent: ChipTextField
        var focusRequests = 0

        init(_ parent: ChipTextField) {
            self.parent = parent
        }

        func controlTextDidChange(_ notification: Notification) {
            guard let field = notification.object as? NSTextField else { return }
            if parent.text != field.stringValue { parent.text = field.stringValue }
        }

        func controlTextDidEndEditing(_ notification: Notification) {
            parent.onFocus(false)
        }

        func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
            switch selector {
            case #selector(NSResponder.insertNewline(_:)):
                parent.onCommit()
                return true
            case #selector(NSResponder.deleteBackward(_:)) where textView.string.isEmpty:
                parent.onBackspaceWhenEmpty()
                return true
            case #selector(NSResponder.cancelOperation(_:)):
                parent.onEscape()
                return true
            default:
                return false
            }
        }
    }
}

/// An `NSTextField` that says when it takes the keyboard (the field editor starts on becoming first
/// responder; the delegate only hears when editing ends).
private final class FocusReportingTextField: NSTextField {
    var onFocus: ((Bool) -> Void)?

    override func becomeFirstResponder() -> Bool {
        let became = super.becomeFirstResponder()
        if became { onFocus?(true) }
        return became
    }
}

// MARK: - Chip entry

extension LibrarySearchModel {
    /// Return: the typed text becomes a chip.
    func commitTyping() {
        let typed = chips.typing.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty else { return }
        chips = ChipSearch(chips: chips.chips + [SearchChip(typed)], typing: "")
    }

    /// A suggestion: the text becomes a chip and what was typed goes.
    func addChip(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        chips = ChipSearch(chips: chips.chips + [SearchChip(trimmed)], typing: "")
    }

    /// Backspace in an empty field.
    func removeLastChip() {
        guard !chips.chips.isEmpty else { return }
        chips = ChipSearch(chips: Array(chips.chips.dropLast()), typing: chips.typing)
    }

    func removeChip(_ id: UUID) {
        chips = ChipSearch(chips: chips.chips.filter { $0.id != id }, typing: chips.typing)
    }

    /// A saved search replaces the chips.
    func apply(_ saved: [SearchChip]) {
        chips = ChipSearch(chips: saved, typing: "")
    }
}
