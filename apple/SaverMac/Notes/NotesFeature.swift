import AppKit
import SaverCore
import SwiftUI

/// WP-2.5 in the library window: New Note (File menu, toolbar, grid menu) opens a draft window;
/// Return or double-click on a note opens it in the editor; the sidebar offers drafts whose
/// window was closed. Notes of other items are edited in the item detail (`NoteSection`).
struct NotesFeature: LibraryFeature {
    /// Starts the draft windows for the open account, and writes pending note text when the app
    /// quits.
    @MainActor
    static func install(model: AppModel) {
        let windows = NoteDraftWindows { model.library?.engine }
        NoteDraftWindows.live = windows
        windows.watch(model)
        NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated {
                NoteDraftWindows.live?.flushAllBeforeExit()
                NoteEditor.flushAllBeforeExit()
                ComposerModel.flushAllBeforeExit()
            }
        }
    }

    /// N: the grid's quick-note cell takes the keyboard when it shows (WP-9.7), else a note window opens.
    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        let composer = ComposerModel.shared(for: context.engine)
        return [
            LibraryCommand(
                id: "notes.new", title: String(localized: "New Note", table: "Notes"), systemImage: "square.and.pencil",
                shortcut: LibraryShortcut("n"), needsSelection: false,
                perform: { _ in
                    if composer.shown {
                        composer.focusRequests += 1
                    } else {
                        NoteDraftWindows.live?.newNote()
                    }
                })
        ]
    }

    func toolbarItems(_ context: LibraryContext) -> [LibraryToolbarItem] {
        [
            LibraryToolbarItem(
                id: "notes.new",
                content: AnyView(
                    Button {
                        NoteDraftWindows.live?.newNote()
                    } label: {
                        Label(String(localized: "New Note", table: "Notes"), systemImage: "square.and.pencil")
                    }
                    .help(String(localized: "Write a new note", table: "Notes"))
                    .accessibilityIdentifier("toolbar.newNote")))
        ]
    }

    /// A note's opened view is its text.
    var openedViewEditsNote: Bool { true }

    func openedView(_ item: ItemSnapshot, context: LibraryContext) -> AnyView? {
        guard item.item.type == .note else { return nil }
        return AnyView(NoteDocumentView(item: item, engine: context.engine).id(item.id))
    }

    func sidebarFooter(_ context: LibraryContext) -> AnyView? {
        guard let windows = NoteDraftWindows.live, !windows.closedDrafts.isEmpty else { return nil }
        return AnyView(UnfinishedNotesButton(windows: windows))
    }
}

/// File > New Note (Command-N).
struct NewNoteCommand: View {
    var body: some View {
        Button(String(localized: "New Note", table: "Notes")) {
            NoteDraftWindows.live?.newNote()
        }
        .keyboardShortcut("n", modifiers: .command)
        .disabled(!(NoteDraftWindows.live?.available ?? false))
    }
}

/// A note opened from the grid: its sync state, source and the editor.
struct NoteDocumentView: View {
    let item: ItemSnapshot
    let engine: SyncEngine

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Label(item.status.syncText, systemImage: "doc.text")
                    .accessibilityIdentifier("note.sync")
                if let raw = item.item.sourceUrl, let url = URL(string: raw) {
                    Link(item.item.sourceTitle ?? item.item.sourceDomain ?? raw, destination: url)
                        .lineLimit(1)
                        .accessibilityIdentifier("note.source")
                }
            }
            .font(.callout)
            .foregroundStyle(.secondary)
            NoteSection(itemID: item.id, engine: engine, style: .document)
        }
        .padding(16)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// "Unfinished notes": drafts whose window was closed without Save or Cancel.
private struct UnfinishedNotesButton: View {
    let windows: NoteDraftWindows

    var body: some View {
        Button {
            windows.reopenClosed()
        } label: {
            Label(
                String(localized: "Unfinished notes: \(windows.closedDrafts.count)", table: "Notes"),
                systemImage: "square.and.pencil")
        }
        .buttonStyle(.borderless)
        .help(String(localized: "Open the notes you have not saved or cancelled", table: "Notes"))
        .accessibilityIdentifier("notes.unfinished")
    }
}
