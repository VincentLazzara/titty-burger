import AppKit
import Observation
import SaverCore
import SwiftUI

/// New notes in their own small windows, next to the library (CAP-05). Each window edits one
/// draft of the open account. Save makes the note, Cancel discards it. Closing the window keeps
/// the draft: the sidebar offers it again, and every unfinished draft reopens when the account's
/// library opens (also after a restart).
@MainActor
@Observable
final class NoteDraftWindows {
    static var live: NoteDraftWindows?

    /// Drafts of the open account whose window was closed without Save or Cancel.
    private(set) var closedDrafts: [EntityID] = []
    /// An account is open, so New Note can start a draft.
    private(set) var available = false
    @ObservationIgnored private let engine: @MainActor () -> SyncEngine?
    @ObservationIgnored private var accountID: EntityID?
    @ObservationIgnored private(set) var windows: [EntityID: NoteDraftWindow] = [:]
    @ObservationIgnored private var loading: Task<Void, Never>?

    init(engine: @escaping @MainActor () -> SyncEngine?) {
        self.engine = engine
    }

    /// Follows the open account of `model`.
    func watch(_ model: AppModel) {
        withObservationTracking {
            _ = model.library
        } onChange: { [weak self, weak model] in
            Task { @MainActor in
                guard let self, let model else { return }
                self.accountChanged()
                self.watch(model)
            }
        }
        accountChanged()
    }

    /// Closes the windows of an account that closed (their drafts stay) and opens the
    /// unfinished drafts of the account that opened.
    func accountChanged() {
        let engine = engine()
        guard engine?.userID != accountID else { return }
        accountID = engine?.userID
        available = engine != nil
        closedDrafts = []
        for window in windows.values { window.detach() }
        windows = [:]
        guard let engine else { return }
        loading = Task {
            do {
                let drafts = try await NoteDrafts(engine: engine).pending()
                guard accountID == engine.userID else { return }
                // The grid's quick-note cell restores its own draft (WP-9.7).
                for draft in drafts where windows[draft.id] == nil && draft.context?.isLibraryComposer != true {
                    SaverLog.log(.info, .capture, "note_draft_reopened", ["draft": .string(draft.id.string)])
                    open(draft, engine: engine)
                }
            } catch {
                SaverLog.failure(.capture, "note_drafts_read_failed", error)
            }
        }
    }

    /// Waits for the drafts read that `accountChanged()` started (tests).
    func settle() async {
        await loading?.value
    }

    /// New Note: the draft is in the database before the window shows.
    func newNote() {
        guard let engine = engine() else { return }
        Task {
            do {
                let draft = try await NoteDrafts(engine: engine).create()
                guard accountID == engine.userID else { return }
                open(draft, engine: engine)
            } catch {
                SaverLog.failure(.capture, "note_draft_create_failed", error)
                let alert = NSAlert()
                alert.messageText = String(localized: "Saver could not start a new note", table: "Notes")
                alert.informativeText = String(localized: "Nothing was saved. Try again.", table: "Notes")
                alert.runModal()
            }
        }
    }

    /// Opens the windows of drafts that were closed.
    func reopenClosed() {
        guard let engine = engine() else { return }
        let ids = closedDrafts
        closedDrafts = []
        Task {
            let drafts = NoteDrafts(engine: engine)
            for id in ids where windows[id] == nil {
                if let draft = try? await drafts.draft(id) { open(draft, engine: engine) }
            }
        }
    }

    /// Opens a window for a draft that already exists, such as the quick-note cell's (WP-9.7).
    func open(draftID: EntityID) {
        guard let engine = engine(), windows[draftID] == nil else {
            windows[draftID]?.window.makeKeyAndOrderFront(nil)
            return
        }
        Task {
            guard let draft = try? await NoteDrafts(engine: engine).draft(draftID), accountID == engine.userID else {
                return
            }
            open(draft, engine: engine)
        }
    }

    /// Writes the text of every open draft now: the app is quitting.
    func flushAllBeforeExit() {
        for window in windows.values { window.editor.flushNow() }
    }

    private func open(_ draft: Draft, engine: SyncEngine) {
        let editor = NoteDraftEditor(draft: draft, drafts: NoteDrafts(engine: engine))
        let window = NoteDraftWindow(editor: editor) { [weak self] id, outcome in
            self?.finished(id, outcome: outcome)
        }
        windows[draft.id] = window
        closedDrafts.removeAll { $0 == draft.id }
        window.present(offset: windows.count - 1)
    }

    /// Offers a draft under "Unfinished notes" without opening its window now (the quick-note
    /// cell's restored draft, when the user was already typing a new one).
    func keepUnfinished(_ id: EntityID) {
        if windows[id] == nil, !closedDrafts.contains(id) { closedDrafts.append(id) }
    }

    private func finished(_ id: EntityID, outcome: NoteDraftEditor.Outcome?) {
        windows[id] = nil
        if outcome == nil, !closedDrafts.contains(id) { closedDrafts.append(id) }
    }
}

/// One draft's window. It reports Save, Cancel, or a close that keeps the draft (`nil`).
@MainActor
final class NoteDraftWindow: NSObject, NSWindowDelegate {
    let editor: NoteDraftEditor
    let window: NSWindow
    private let finished: @MainActor (EntityID, NoteDraftEditor.Outcome?) -> Void
    private var detached = false

    init(editor: NoteDraftEditor, finished: @escaping @MainActor (EntityID, NoteDraftEditor.Outcome?) -> Void) {
        self.editor = editor
        self.finished = finished
        window = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: 460, height: 340),
            styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        super.init()
        window.title = String(localized: "New Note", table: "Notes")
        window.isReleasedWhenClosed = false
        window.minSize = CGSize(width: 360, height: 240)
        window.delegate = self
        window.setAccessibilityIdentifier("noteDraft.window")
        window.contentViewController = NSHostingController(rootView: NoteDraftView(editor: editor))
        watchOutcome()
    }

    /// Save or Cancel closes the window.
    private func watchOutcome() {
        withObservationTracking {
            _ = editor.outcome
        } onChange: { [weak self] in
            Task { @MainActor in
                guard let self else { return }
                if self.editor.outcome != nil { self.window.close() } else { self.watchOutcome() }
            }
        }
    }

    func present(offset: Int) {
        window.center()
        let step = CGFloat(offset % 8) * 24
        window.setFrameOrigin(CGPoint(x: window.frame.minX + step, y: window.frame.minY - step))
        window.makeKeyAndOrderFront(nil)
    }

    /// The account closed: the window goes, the draft stays.
    func detach() {
        detached = true
        editor.flushNow()
        window.close()
    }

    func windowWillClose(_ notification: Notification) {
        guard !detached else { return }
        // Written before the window goes: a quit or "Unfinished notes" right after reads it.
        if editor.outcome == nil { editor.flushNow() }
        finished(editor.draftID, editor.outcome)
    }
}

/// The draft editor with Save and Cancel.
struct NoteDraftView: View {
    let editor: NoteDraftEditor

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            NoteEditorPane(text: editor.text, onChange: { editor.edit($0) }, identifier: "noteDraft.editor")
            if editor.failed {
                Text(String(localized: "Saver could not save the note. Your draft is kept. Try again.", table: "Notes"))
                    .font(.caption)
                    .foregroundStyle(.orange)
                    .accessibilityIdentifier("noteDraft.failed")
            }
            HStack {
                Text(String(localized: "Draft on this Mac until you save it", table: "Notes"))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                Spacer()
                Button(String(localized: "Cancel", table: "Notes")) {
                    Task { await editor.cancel() }
                }
                .help(String(localized: "Discard this note", table: "Notes"))
                .accessibilityIdentifier("noteDraft.cancel")
                Button(String(localized: "Save", table: "Notes")) {
                    Task { await editor.save() }
                }
                .keyboardShortcut("s", modifiers: .command)
                .disabled(!editor.canSave)
                .accessibilityIdentifier("noteDraft.save")
            }
        }
        .padding(12)
        .frame(minWidth: 360, minHeight: 220)
    }
}
