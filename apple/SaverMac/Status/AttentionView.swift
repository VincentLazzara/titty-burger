import AppKit
import SaverCore
import SwiftUI
import UniformTypeIdentifiers

/// "Needs attention: N" in the toolbar. A click opens the list. Hidden when nothing needs it.
struct AttentionToolbarButton: View {
    let context: LibraryContext
    @State private var model: AttentionModel?
    @State private var presented = false

    var body: some View {
        // A stack, not a Group: a Group with no content is no view, so its task never ran and
        // the button never appeared.
        HStack(spacing: 0) {
            if let model, model.count > 0 || presented {
                Button {
                    presented = true
                } label: {
                    Label(String(localized: .status("Needs attention: \(model.count)")), systemImage: "exclamationmark.circle")
                        .labelStyle(.titleAndIcon)
                        .foregroundStyle(.orange)
                }
                .accessibilityIdentifier("toolbar.attention")
                .sheet(isPresented: $presented) {
                    AttentionListView(model: model, context: context)
                }
            }
        }
        .task(id: context.engine.userID) {
            let model = AttentionModel(engine: context.engine)
            self.model = model
            await model.start()
        }
    }
}

/// The list: what happened, what the server said, and the actions that fit.
struct AttentionListView: View {
    let model: AttentionModel
    let context: LibraryContext
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(.status("Needs attention")).font(.title2.bold())
                Spacer()
                Button(String(localized: .status("Done"))) { dismiss() }
                    .keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("attention.done")
            }
            .padding(16)
            Divider()
            if model.rows.isEmpty {
                ContentUnavailableView(
                    String(localized: .status("Nothing needs attention.")), systemImage: "checkmark.circle")
                    .accessibilityIdentifier("attention.empty")
            } else {
                List(model.rows) { row in
                    AttentionRowView(row: row, model: model, context: context, close: { dismiss() })
                }
                .accessibilityIdentifier("attention.list")
            }
            if let message = model.failureMessage {
                Text(message).foregroundStyle(.red).padding(12).accessibilityIdentifier("attention.error")
            }
        }
        .frame(minWidth: 520, minHeight: 360)
    }
}

private struct AttentionRowView: View {
    let row: AttentionRow
    let model: AttentionModel
    let context: LibraryContext
    let close: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(row.title).font(.headline).lineLimit(1)
            Text(row.message).accessibilityIdentifier("attention.message")
            if let detail = row.detail {
                Text(detail).font(.callout).foregroundStyle(.secondary).textSelection(.enabled)
            }
            if row.retrying {
                Text(.status("Retrying…")).foregroundStyle(.secondary).accessibilityIdentifier("attention.retrying")
            }
            HStack {
                ForEach(row.actions, id: \.self) { action in
                    Button(label(action), role: action == .discard || action == .moveToTrash ? .destructive : nil) {
                        Task { await perform(action) }
                    }
                    .accessibilityIdentifier("attention.\(action.rawValue)")
                }
            }
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("attention.row.\(row.id)")
    }

    private func label(_ action: AttentionRow.Action) -> String {
        switch action {
        case .retry: String(localized: .status("Retry"))
        case .discard: String(localized: .status("Discard"))
        case .keepAsNew: String(localized: .status("Keep as new item"))
        case .dismiss: String(localized: .status("Dismiss"))
        case .showItem: String(localized: .status("Show item"))
        case .moveToTrash: String(localized: .status("Move to Trash"))
        case .exportDiagnostics: String(localized: .status("Export diagnostics"))
        }
    }

    @MainActor private func perform(_ action: AttentionRow.Action) async {
        switch action {
        case .retry: await model.retry(row)
        case .discard: await model.discard(row)
        case .keepAsNew:
            if let created = await model.keepAsNewItem(row) { show(created) }
        case .dismiss: await model.dismiss(row)
        case .showItem:
            if let item = row.itemID { show(item) }
        case .moveToTrash: await model.moveToTrash(row)
        case .exportDiagnostics: await export()
        }
    }

    /// Opens an item in the library window that the list belongs to.
    @MainActor private func show(_ id: EntityID) {
        close()
        let browser = context.browser
        browser.destination = browser.item(id)?.inTrash == true ? .trash : .all
        browser.open(id)
    }

    @MainActor private func export() async {
        do {
            let data = try await model.diagnostics()
            let panel = NSSavePanel()
            panel.allowedContentTypes = [.json]
            panel.nameFieldStringValue = DiagnosticsFile.name()
            guard panel.runModal() == .OK, let url = panel.url else { return }
            try data.write(to: url, options: .atomic)
        } catch {
            SaverLog.failure(.diagnostics, "export_failed", error)
            model.reportExportFailure()
        }
    }
}

enum DiagnosticsFile {
    static func name(now: Date = Date()) -> String {
        "saver-diagnostics-\(Int(now.timeIntervalSince1970)).json"
    }
}
