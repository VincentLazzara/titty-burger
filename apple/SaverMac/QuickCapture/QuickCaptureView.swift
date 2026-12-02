import AppKit
import SaverCore
import SwiftUI

/// What the panel shows: the clipboard read, then the draft.
@MainActor
@Observable
final class QuickCaptureSession {
    enum State {
        case reading(QuickCaptureClipboard.Access)
        case editing(QuickCaptureModel)
    }

    let mode: QuickCaptureDraft.Mode
    var state: State
    /// Escape or Cancel while the clipboard is read: the draft goes as soon as it exists.
    var cancelRequested = false
    @ObservationIgnored var onCancel: () -> Void = {}

    init(mode: QuickCaptureDraft.Mode, state: State) {
        self.mode = mode
        self.state = state
    }

    var model: QuickCaptureModel? {
        if case let .editing(model) = state { model } else { nil }
    }

    var title: String {
        switch mode {
        case .capture: String(localized: "Quick capture", table: "QuickCapture")
        case .note: String(localized: "Quick note", table: "QuickCapture")
        }
    }
}

struct QuickCaptureRootView: View {
    let session: QuickCaptureSession

    var body: some View {
        switch session.state {
        case let .reading(access):
            QuickCaptureReadingView(mode: session.mode, access: access, onCancel: session.onCancel)
        case let .editing(model):
            QuickCaptureView(model: model, onCancel: session.onCancel)
        }
    }
}

/// While the clipboard is read (Quick capture only) and the draft is written. macOS may ask
/// before Saver can read.
struct QuickCaptureReadingView: View {
    let mode: QuickCaptureDraft.Mode
    let access: QuickCaptureClipboard.Access
    let onCancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                if mode == .capture { Text("Reading the clipboard…", tableName: "QuickCapture") }
            }
            if mode == .capture, access == .mayAsk || access == .asks {
                Text(
                    "Saver reads the clipboard only now, when you open quick capture. If macOS asks, allow Saver to paste.",
                    tableName: "QuickCapture"
                )
                .fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Spacer()
                Button(role: .cancel, action: onCancel) { Text("Cancel", tableName: "QuickCapture") }
            }
        }
        .padding(16)
        .frame(width: 500)
    }
}

/// The draft: the clipboard with "Save clipboard", the note, tags and collection; Save and Cancel.
struct QuickCaptureView: View {
    @Bindable var model: QuickCaptureModel
    let onCancel: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if model.draft.mode == .capture {
                QuickCaptureClipboardSection(model: model)
                Divider()
            }
            NoteEditorPane(
                text: model.draft.note, onChange: { model.draft.note = $0 }, identifier: "quickCapture.note"
            )
            .frame(height: model.draft.mode == .note ? 200 : 130)
            Form {
                TextField(text: $model.draft.tags, prompt: Text("Separate tags with commas", tableName: "QuickCapture")) {
                    Text("Tags", tableName: "QuickCapture")
                }
                .accessibilityIdentifier("quickCapture.tags")
                Picker(selection: $model.draft.collectionID) {
                    Text("No collection (Inbox)", tableName: "QuickCapture").tag(EntityID?.none)
                    ForEach(model.collections) { collection in
                        Text(verbatim: collection.parentID == nil ? collection.name : "    \(collection.name)")
                            .tag(EntityID?.some(collection.id))
                    }
                } label: {
                    Text("Collection", tableName: "QuickCapture")
                }
                .accessibilityIdentifier("quickCapture.collection")
            }
            if let error = model.errorMessage {
                Text(error)
                    .font(.callout)
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("quickCapture.error")
            }
            HStack {
                Text("Draft on this Mac until you save it", tableName: "QuickCapture")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
                Button(role: .cancel, action: onCancel) { Text("Cancel", tableName: "QuickCapture") }
                    .help(Text("Discard this capture (Escape)", tableName: "QuickCapture"))
                    .accessibilityIdentifier("quickCapture.cancel")
                Button {
                    Task { await model.save() }
                } label: {
                    Text("Save", tableName: "QuickCapture")
                }
                .keyboardShortcut(.return, modifiers: .command)
                .help(Text("Save (Command-Return)", tableName: "QuickCapture"))
                .disabled(!model.canSave)
                .accessibilityIdentifier("quickCapture.save")
            }
        }
        .padding(16)
        .frame(width: 500)
    }
}

/// What the clipboard held when the panel opened, or why there is nothing.
struct QuickCaptureClipboardSection: View {
    @Bindable var model: QuickCaptureModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            switch model.draft.clipboard {
            case .read:
                if !model.draft.clips.isEmpty {
                    Toggle(isOn: $model.draft.saveClipboard) {
                        Text("Save clipboard", tableName: "QuickCapture").font(.headline)
                    }
                    .toggleStyle(.checkbox)
                    .accessibilityIdentifier("quickCapture.saveClipboard")
                    clips.opacity(model.draft.saveClipboard ? 1 : 0.45)
                }
                if !model.draft.skipped.isEmpty {
                    Text("Not included (folders, and files Saver cannot read): \(model.draft.skipped.joined(separator: ", "))", tableName: "QuickCapture")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            case .empty:
                Text("There is nothing on the clipboard that Saver can save. You can still write a note.", tableName: "QuickCapture")
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("quickCapture.empty")
            case .denied:
                Text("macOS did not let Saver read the clipboard. Nothing from the clipboard is saved.", tableName: "QuickCapture")
                    .accessibilityIdentifier("quickCapture.denied")
                Text(
                    "To allow it, open System Settings, choose Privacy & Security, choose Paste from Other Apps, and choose Allow for Saver. Then open quick capture again.",
                    tableName: "QuickCapture"
                )
                .font(.callout)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                Button {
                    NSWorkspace.shared.open(QuickCaptureClipboard.settingsURL)
                } label: {
                    Text("Open System Settings", tableName: "QuickCapture")
                }
            case .notRead:
                EmptyView()
            }
        }
    }

    private var clips: some View {
        let shown = model.draft.clips.prefix(4)
        return VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(shown)) { clip in row(clip) }
            if model.draft.clips.count > shown.count {
                Text("and \(model.draft.clips.count - shown.count) more", tableName: "QuickCapture")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
        }
    }

    @ViewBuilder
    private func row(_ clip: QuickClip) -> some View {
        switch clip.kind {
        case .image:
            VStack(alignment: .leading, spacing: 4) {
                if let image = model.image(clip) {
                    Image(nsImage: image)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(maxWidth: 468, maxHeight: 140, alignment: .leading)
                        .accessibilityLabel(Text("Copied image", tableName: "QuickCapture"))
                }
                Label { Text("Image", tableName: "QuickCapture") } icon: { Image(systemName: "photo") }
                    .font(.caption)
            }
        case .file:
            Label {
                Text(verbatim: clip.name ?? "").lineLimit(1).truncationMode(.middle)
            } icon: {
                Image(systemName: "doc")
            }
        case .link:
            VStack(alignment: .leading, spacing: 2) {
                Label {
                    Text(verbatim: clip.title ?? clip.url ?? "").lineLimit(1)
                } icon: {
                    Image(systemName: "link")
                }
                if clip.title != nil, let url = clip.url {
                    Text(verbatim: url).font(.caption).foregroundStyle(.secondary).lineLimit(1).truncationMode(.middle)
                }
            }
        case .text:
            Label {
                Text(verbatim: clip.text ?? "").lineLimit(4)
            } icon: {
                Image(systemName: "text.alignleft")
            }
        }
    }
}
