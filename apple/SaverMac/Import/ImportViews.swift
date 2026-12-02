import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// Progress and result of an import, under the grid. Saved items are real: the text says
/// "Saved" only for items whose bytes and rows are committed to this Mac.
struct ImportStatusStrip: View {
    private let activity = ImportActivity.shared

    var body: some View {
        if activity.isVisible {
            HStack(alignment: .top, spacing: 10) {
                if activity.isRunning {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: activity.failures.isEmpty ? "checkmark.circle" : "exclamationmark.triangle")
                        .foregroundStyle(activity.failures.isEmpty ? Color.secondary : Color.orange)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(ImportText.summary(activity))
                        .accessibilityIdentifier("import.status")
                    ForEach(Array(activity.failures.prefix(3).enumerated()), id: \.offset) { _, failure in
                        Text(verbatim: "\(failure.name): \(ImportText.reason(failure.reason))")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    if activity.failures.count > 3 {
                        Text(ImportText.more(activity.failures.count - 3))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    if activity.notPlaced > 0 {
                        Text(ImportText.notPlaced(activity.notPlaced))
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer()
                if !activity.isRunning {
                    Button(String(localized: "Dismiss", table: "Import")) { activity.dismiss() }
                        .buttonStyle(.link)
                        .accessibilityIdentifier("import.dismiss")
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(.bar)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("import.strip")
        }
    }
}

/// The texts of the strip (Simplified Technical English).
enum ImportText {
    @MainActor static func summary(_ activity: ImportActivity) -> String {
        if activity.isRunning {
            return String(localized: "Saving \(min(activity.done + 1, activity.total)) of \(activity.total)…", table: "Import")
        }
        if activity.failures.isEmpty {
            return activity.saved == 1
                ? String(localized: "Saved 1 item to your library.", table: "Import")
                : String(localized: "Saved \(activity.saved) items to your library.", table: "Import")
        }
        if activity.saved == 0 {
            return String(localized: "Nothing was saved. These could not be imported:", table: "Import")
        }
        return String(localized: "Saved \(activity.saved) of \(activity.total). These were not saved:", table: "Import")
    }

    static func reason(_ reason: ImportFailure.Reason) -> String {
        switch reason {
        case .folder: String(localized: "It is a folder. Import the files in it.", table: "Import")
        case .unreadable:
            String(localized: "Saver cannot read it. Check that it is still there and that you can open it.", table: "Import")
        case .notAnImage: String(localized: "It is not an image that Saver can read.", table: "Import")
        case .notSaved: String(localized: "Saver could not save it. Nothing was saved. Try again.", table: "Import")
        }
    }

    static func more(_ count: Int) -> String {
        String(localized: "And \(count) more.", table: "Import")
    }

    static func notPlaced(_ count: Int) -> String {
        count == 1
            ? String(localized: "1 saved item is in the Inbox. Saver could not add it to the collection.", table: "Import")
            : String(localized: "\(count) saved items are in the Inbox. Saver could not add them to the collection.", table: "Import")
    }
}

extension View {
    /// Makes the whole detail area a drop target and, while the library or the filter shows no
    /// items, a paste target. With items on screen the grid takes drops and Paste itself.
    func libraryImportTarget(_ context: LibraryContext) -> some View {
        modifier(ImportTarget(context: context))
    }
}

/// A drop of files, links, text or images imports them; a card or a pin from Saver itself is not
/// an import (WP-9.6, `ItemDrag`).
private struct ImportDrop: DropDelegate {
    let context: LibraryContext
    @Binding var targeted: Bool

    func validateDrop(info: DropInfo) -> Bool { !info.hasItemsConforming(to: [ItemDrag.type]) }

    func dropEntered(info: DropInfo) { targeted = validateDrop(info: info) }

    func dropExited(info: DropInfo) { targeted = false }

    func performDrop(info: DropInfo) -> Bool {
        targeted = false
        guard validateDrop(info: info) else { return false }
        // The drag pasteboard holds the dragged items for as long as the drop runs.
        // No promised files here: the grid's own handler is the one that receives them.
        return ImportFeature.start(from: NSPasteboard(name: .drag), context: context)
    }
}

private struct ImportTarget: ViewModifier {
    let context: LibraryContext
    @State private var targeted = false

    private var showsEmptyState: Bool {
        context.library.loaded && context.browser.opened == nil
            && (context.library.contents.items.isEmpty || context.browser.visibleItems.isEmpty)
    }

    func body(content: Content) -> some View {
        content
            .onDrop(of: [.fileURL, .url, .plainText, .image, .data], delegate: ImportDrop(context: context, targeted: $targeted))
            .focusable(showsEmptyState)
            .focusEffectDisabled()
            .onPasteCommand(of: [.fileURL, .url, .plainText, .image]) { _ in
                ImportFeature.start(from: .general, context: context)
            }
            .overlay {
                if targeted {
                    RoundedRectangle(cornerRadius: 10)
                        .strokeBorder(Color.accentColor, lineWidth: 3)
                        .padding(6)
                        .allowsHitTesting(false)
                }
            }
    }
}
