import SaverCore
import SwiftUI

/// The note of a saved item, editable in place (LIB-09). Typing autosaves into revisions
/// (`NoteEditor`). With a conflict, every version shows with Keep and Combine instead of the
/// editor.
struct NoteSection: View {
    enum Style { case inspector, document }

    @State private var editor: NoteEditor
    /// The versions in the Combine sheet. The sheet belongs here, so it stays open (with the text
    /// typed so far) when the conflict is resolved on another device meanwhile.
    @State private var combining: [LabeledNoteVersion]?
    private let style: Style

    init(itemID: EntityID, engine: SyncEngine, style: Style = .inspector) {
        _editor = State(initialValue: NoteEditor(itemID: itemID, engine: engine))
        self.style = style
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if style == .inspector {
                Text(String(localized: "Note", table: "Notes"))
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if editor.isConflicted {
                NoteConflictView(editor: editor) { combining = $0 }
            } else if editor.loaded {
                NoteEditorPane(
                    text: editor.text, onChange: { editor.edit($0) },
                    identifier: style == .inspector ? "detail.noteEditor" : "note.editor"
                )
                .frame(minHeight: style == .inspector ? 160 : 240, idealHeight: style == .inspector ? 200 : nil)
                .frame(maxHeight: style == .inspector ? 320 : .infinity)
                if editor.saveFailed {
                    Label(
                        String(
                            localized: "Saver could not save your last change. The text stays here, and Saver tries again when you type.",
                            table: "Notes"),
                        systemImage: "exclamationmark.triangle"
                    )
                    .font(.caption)
                    .foregroundStyle(.orange)
                    .accessibilityIdentifier("note.saveFailed")
                }
            }
        }
        .sheet(item: Binding(get: { combining.map(CombineRequest.init) }, set: { combining = $0?.versions })) {
            NoteCombineView(versions: $0.versions, editor: editor)
        }
        .task { await editor.start() }
        .onDisappear {
            let editor = editor
            Task { await editor.close() }
        }
    }
}

/// One leaf of a conflicted note with its letter and where it was written.
struct LabeledNoteVersion: Identifiable, Equatable {
    let version: NoteVersion
    let letter: String
    let device: String

    var id: EntityID { version.id }
    var title: String { String(localized: "Version \(letter) · \(device)", table: "Notes") }

    static func label(_ versions: [NoteVersion], thisDevice: EntityID) -> [LabeledNoteVersion] {
        versions.enumerated().map { index, version in
            let letter = index < 26 ? String(UnicodeScalar(UInt8(65 + index))) : "\(index + 1)"
            let device =
                version.deviceID == thisDevice
                ? String(localized: "This Mac", table: "Notes")
                : version.deviceName ?? String(localized: "Another device", table: "Notes")
            return LabeledNoteVersion(version: version, letter: letter, device: device)
        }
    }
}

/// TEST-18: both versions survive with a clear way to choose or combine them. The banner names
/// every version; Keep makes it the note, Combine opens the versions side by side with an editor
/// for the result. Nothing is merged automatically.
struct NoteConflictView: View {
    let editor: NoteEditor
    let onCombine: ([LabeledNoteVersion]) -> Void
    @State private var failed = false

    private var versions: [LabeledNoteVersion] {
        LabeledNoteVersion.label(editor.versions, thisDevice: editor.engine.deviceID)
    }

    var body: some View {
        let versions = versions
        VStack(alignment: .leading, spacing: 10) {
            VStack(alignment: .leading, spacing: 8) {
                Label {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(String(localized: "This note was changed on more than one device", table: "Notes"))
                            .font(.headline)
                        Text(
                            String(
                                localized: "Saver keeps every version until you choose. Keep one, or combine them into one note.",
                                table: "Notes")
                        )
                        .font(.callout)
                        .foregroundStyle(.secondary)
                    }
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                }
                HStack {
                    ForEach(Array(versions.enumerated()), id: \.element.id) { index, version in
                        Button(String(localized: "Keep \(version.letter)", table: "Notes")) {
                            keep(version, shown: versions)
                        }
                        .help(version.title)
                        .accessibilityIdentifier("note.keep.\(index)")
                    }
                    Button(String(localized: "Combine…", table: "Notes")) {
                        onCombine(versions)
                    }
                    .accessibilityIdentifier("note.combine")
                }
                if failed {
                    Text(String(localized: "Saver could not save your choice. Every version is still kept. Try again.", table: "Notes"))
                        .font(.caption)
                        .foregroundStyle(.orange)
                }
            }
            .padding(10)
            .background(.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("note.conflict")

            ForEach(Array(versions.enumerated()), id: \.element.id) { index, version in
                VStack(alignment: .leading, spacing: 4) {
                    Text(version.title)
                        .font(.caption.bold())
                        .foregroundStyle(.secondary)
                    Text(version.version.body)
                        .textSelection(.enabled)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(8)
                        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 6))
                        .accessibilityIdentifier("note.version.\(index)")
                }
            }
        }
    }

    private func keep(_ version: LabeledNoteVersion, shown: [LabeledNoteVersion]) {
        Task {
            do {
                try await editor.keep(version.id, shown: shown.map(\.id))
                failed = false
            } catch {
                failed = true
                SaverLog.failure(.store, "note_keep_failed", error)
            }
        }
    }
}

private struct CombineRequest: Identifiable {
    let versions: [LabeledNoteVersion]
    var id: [EntityID] { versions.map(\.id) }
}

/// Every version side by side, read-only, next to an editor for the combined note. The editor
/// starts with the text of version A; nothing is merged for the user. Save writes one revision
/// that resolves exactly the versions shown here.
struct NoteCombineView: View {
    let versions: [LabeledNoteVersion]
    let editor: NoteEditor
    @State private var result: String
    @State private var saving = false
    @State private var failed = false
    @Environment(\.dismiss) private var dismiss

    init(versions: [LabeledNoteVersion], editor: NoteEditor) {
        self.versions = versions
        self.editor = editor
        _result = State(initialValue: versions.first?.version.body ?? "")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(String(localized: "Combine versions", table: "Notes"))
                .font(.title3.bold())
            Text(String(localized: "Write the note you want to keep. You can copy text from each version.", table: "Notes"))
                .foregroundStyle(.secondary)
            HStack(alignment: .top, spacing: 12) {
                ForEach(Array(versions.enumerated()), id: \.element.id) { index, version in
                    VStack(alignment: .leading, spacing: 4) {
                        Text(version.title)
                            .font(.caption.bold())
                            .foregroundStyle(.secondary)
                        NoteTextView(text: version.version.body, identifier: "note.combine.version.\(index)", editable: false)
                            .background(.quaternary.opacity(0.4), in: RoundedRectangle(cornerRadius: 6))
                    }
                    .frame(minWidth: 200, maxWidth: .infinity)
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(String(localized: "Combined note", table: "Notes"))
                        .font(.caption.bold())
                        .foregroundStyle(.secondary)
                    NoteEditorPane(text: result, onChange: { result = $0 }, identifier: "note.combine.editor")
                }
                .frame(minWidth: 260, maxWidth: .infinity)
            }
            .frame(maxHeight: .infinity)
            if failed {
                Text(String(localized: "Saver could not save the combined note. Every version is still kept. Try again.", table: "Notes"))
                    .font(.caption)
                    .foregroundStyle(.orange)
            }
            HStack {
                Spacer()
                Button(String(localized: "Cancel", table: "Notes")) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("note.combine.cancel")
                Button(String(localized: "Save Combined Note", table: "Notes")) { save() }
                    .keyboardShortcut(.return, modifiers: .command)
                    .disabled(saving)
                    .accessibilityIdentifier("note.combine.save")
            }
        }
        .padding(16)
        .frame(minWidth: 760, idealWidth: 900, minHeight: 440, idealHeight: 520)
    }

    private func save() {
        saving = true
        Task {
            do {
                try await editor.combine(result, shown: versions.map(\.id))
                dismiss()
            } catch {
                failed = true
                saving = false
                SaverLog.failure(.store, "note_combine_failed", error)
            }
        }
    }
}
