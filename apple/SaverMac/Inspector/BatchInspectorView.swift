import SaverCore
import SwiftUI

/// The inspector for several items (LIB-08): what is selected, then the common fields. Each
/// edit applies to every selected item in one transaction (`BatchEditor`), so it syncs together.
/// Originals are not downloaded for a multiple selection until the user copies or drags them.
struct BatchInspectorView: View {
    let items: [ItemSnapshot]
    let context: LibraryContext

    private var transfers: OriginalTransfers { .shared(for: context.library) }

    var body: some View {
        let editor = BatchEditor(library: context.library, items: items)
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(String(localized: "\(items.count) items selected", table: "Inspector"))
                        .font(.title3.bold())
                        .accessibilityIdentifier("inspector.multiple")
                    Text(Self.typeSummary(items))
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("inspector.types")
                }
                originals
                TransferNoticeView(transfers: transfers)
                TagsSection(editor: editor)
                CollectionsSection(editor: editor)
                FlagsSection(editor: editor)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityIdentifier("inspector.batch")
    }

    @ViewBuilder private var originals: some View {
        let files = items.compactMap(OriginalFile.init)
        let available = files.filter(\.isAvailable)
        if !files.isEmpty {
            InspectorSection(String(localized: "Originals", table: "Inspector")) {
                let notHere = available.filter { $0.localFile == nil }.count
                Text(Self.originalsSummary(total: files.count, available: available.count, notHere: notHere))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("inspector.originals")
                if let progress = Self.progress(transfers.downloading) {
                    ProgressView(value: progress)
                        .accessibilityIdentifier("inspector.progress")
                }
                Button {
                    Task { await transfers.copy(items) }
                } label: {
                    Label(String(localized: "Copy Originals", table: "Inspector"), systemImage: "doc.on.doc")
                }
                .disabled(available.isEmpty)
                .accessibilityIdentifier("inspector.copyOriginals")
            }
        }
    }

    /// The overall fraction of the transfers that report a size; nil when none runs.
    static func progress(_ downloading: [EntityID: Double]) -> Double? {
        guard !downloading.isEmpty else { return nil }
        let known = downloading.values.filter { $0 >= 0 }
        return known.isEmpty ? nil : known.reduce(0, +) / Double(downloading.count)
    }

    /// "Image: 2 · Quick note: 1", in the order of the first item of each type.
    static func typeSummary(_ items: [ItemSnapshot]) -> String {
        var order: [ItemType] = []
        var counts: [ItemType: Int] = [:]
        for item in items {
            if counts[item.item.type] == nil { order.append(item.item.type) }
            counts[item.item.type, default: 0] += 1
        }
        return order.map { String(localized: "\(CardText.type($0)): \(counts[$0] ?? 0)", table: "Inspector") }
            .joined(separator: " · ")
    }

    static func originalsSummary(total: Int, available: Int, notHere: Int) -> String {
        var parts = [String(localized: "\(total) original files.", table: "Inspector")]
        if notHere > 0 {
            parts.append(String(localized: "\(notHere) download from the server when you copy or drag them.", table: "Inspector"))
        }
        if available < total {
            parts.append(String(localized: "\(total - available) are still arriving from another device.", table: "Inspector"))
        }
        return parts.joined(separator: " ")
    }
}
