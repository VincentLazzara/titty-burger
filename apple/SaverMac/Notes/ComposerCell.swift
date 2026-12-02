import AppKit
import Observation
import SaverCore
import SwiftUI

/// The quick-note cell at the top of the grid (WP-9.7, LIB-12, CAP-05). Typing starts a local
/// draft at once (`NoteDrafts`, marked `DraftContext.libraryComposer` so the note windows leave it
/// alone); Command-Return saves it as one note item; Escape on an empty draft discards it; an
/// unfinished draft comes back when the account opens again. Command-Shift-F moves the draft to a
/// note window. Drafts never sync.
@MainActor
@Observable
final class ComposerModel {
    let engine: SyncEngine
    private(set) var text = ""
    private(set) var editor: NoteDraftEditor?
    private(set) var saving = false
    /// Save failed; the draft is kept.
    private(set) var failed = false
    /// Changes when N asks the cell to take the keyboard.
    var focusRequests = 0
    /// The grid shows the cell (All, Inbox and Quick notes, no search, grid mode).
    var shown = false

    @ObservationIgnored private var creating: Task<Void, Never>?
    @ObservationIgnored private var restoring: Task<Void, Never>?
    @ObservationIgnored private let writeDelay: Duration

    init(engine: SyncEngine, writeDelay: Duration = .milliseconds(400)) {
        self.engine = engine
        self.writeDelay = writeDelay
        restoring = Task { [weak self] in await self?.restore() }
    }

    private var drafts: NoteDrafts { NoteDrafts(engine: engine) }

    var canSave: Bool { !saving && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// Waits for the restore and for a draft that is being created (tests).
    func settle() async {
        await restoring?.value
        await creating?.value
    }

    /// The unfinished draft of the cell, after a relaunch. Text typed before it came back keeps
    /// the cell; the restored draft then waits under "Unfinished notes", so neither text is lost.
    private func restore() async {
        do {
            guard editor == nil, let draft = try await drafts.composerDraft() else { return }
            guard editor == nil, creating == nil, text.isEmpty else {
                try await drafts.release(draft.id)
                NoteDraftWindows.live?.keepUnfinished(draft.id)
                return
            }
            editor = NoteDraftEditor(draft: draft, drafts: drafts, writeDelay: writeDelay)
            text = draft.body ?? ""
        } catch {
            SaverLog.failure(.capture, "composer_restore_failed", error)
        }
    }

    /// A keystroke. The first one persists the draft before anything else happens to the text.
    func edit(_ newText: String) {
        guard newText != text else { return }
        text = newText
        failed = false
        if let editor {
            editor.edit(newText)
            return
        }
        guard creating == nil, !newText.isEmpty else { return }
        creating = Task { [weak self] in
            guard let self else { return }
            defer { self.creating = nil }
            // After the restore, so it cannot take this draft for the one it restores.
            await self.restoring?.value
            do {
                let draft = try await self.drafts.create(context: .libraryComposer, body: self.text)
                let editor = NoteDraftEditor(draft: draft, drafts: self.drafts, writeDelay: self.writeDelay)
                self.editor = editor
                editor.edit(self.text)
            } catch {
                SaverLog.failure(.capture, "composer_draft_create_failed", error)
                self.failed = true
            }
        }
    }

    /// Command-Return: the draft becomes one note item and the cell is empty again.
    @discardableResult
    func save() async -> Bool {
        await creating?.value
        guard canSave, let editor else { return false }
        saving = true
        defer { saving = false }
        guard await editor.save() else {
            failed = true
            return false
        }
        reset()
        return true
    }

    /// Escape: an empty draft goes; a draft with text stays (the cell only gives up the keyboard).
    func escape() async {
        await creating?.value
        guard text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        if let editor { await editor.cancel() }
        reset()
    }

    /// Command-Shift-F: the draft moves to a note window with its text; the cell is empty again.
    func openInWindow() async {
        await creating?.value
        guard let editor else { return }
        await editor.flush()
        do {
            try await drafts.release(editor.draftID)
        } catch {
            SaverLog.failure(.capture, "composer_release_failed", error)
            return
        }
        let id = editor.draftID
        reset()
        NoteDraftWindows.live?.open(draftID: id)
    }

    /// The app is quitting: write the text now.
    func flushNow() {
        editor?.flushNow()
    }

    private func reset() {
        editor = nil
        text = ""
        failed = false
    }

    // MARK: - One per account

    private static var models: [EntityID: ComposerModel] = [:]

    static func shared(for engine: SyncEngine) -> ComposerModel {
        if let model = models[engine.userID], model.engine === engine { return model }
        let model = ComposerModel(engine: engine)
        models[engine.userID] = model
        return model
    }

    static func flushAllBeforeExit() {
        for model in models.values { model.flushNow() }
    }
}

/// The cell in the grid: a paper card with the text field, a hint and the state of the draft.
struct ComposerCell: View {
    static let height: CGFloat = 156

    let model: ComposerModel

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            ZStack(alignment: .topLeading) {
                ComposerTextView(model: model)
                if model.text.isEmpty {
                    Text(String(localized: "Write a note…", table: "Notes"))
                        .font(.system(.body, design: .serif))
                        .foregroundStyle(.tertiary)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 8)
                        .allowsHitTesting(false)
                }
            }
            HStack(spacing: 6) {
                if model.failed {
                    Text(String(localized: "Not saved. Your draft is kept. Try again.", table: "Notes"))
                        .foregroundStyle(.orange)
                        .accessibilityIdentifier("composer.failed")
                } else if model.editor != nil {
                    Label(String(localized: "Draft on this Mac", table: "Notes"), systemImage: "internaldrive")
                        .accessibilityIdentifier("composer.draft")
                }
                Spacer(minLength: 4)
                Text(String(localized: "⌘↩ to save", table: "Notes"))
                    .foregroundStyle(.tertiary)
            }
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1)
            .padding(.horizontal, 10)
            .padding(.bottom, 6)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Color(nsColor: .textBackgroundColor))
        .cardChrome(selected: false, hovered: false)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("composer")
    }
}

/// The cell's text view: Markdown styling like the note editor, Command-Return, Escape and
/// Command-Shift-F handled by the view itself, so the grid's single-key shortcuts never see them.
private struct ComposerTextView: NSViewRepresentable {
    let model: ComposerModel

    func makeCoordinator() -> Coordinator { Coordinator(model: model) }

    func makeNSView(context: Context) -> NSScrollView {
        let textView = ComposerNSTextView(frame: .zero)
        textView.isRichText = false
        textView.importsGraphics = false
        textView.allowsUndo = true
        textView.isAutomaticQuoteSubstitutionEnabled = false
        textView.isAutomaticDashSubstitutionEnabled = false
        textView.isContinuousSpellCheckingEnabled = true
        textView.textContainerInset = NSSize(width: 6, height: 8)
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.textContainer?.widthTracksTextView = true
        textView.drawsBackground = false
        textView.typingAttributes = NoteStyler.base
        textView.string = model.text
        NoteStyler.restyle(textView)
        textView.delegate = context.coordinator
        textView.setAccessibilityIdentifier("composer.editor")
        textView.setAccessibilityLabel(String(localized: "Quick note", table: "Notes"))
        textView.onSave = { [weak model] in Task { await model?.save() } }
        textView.onEscape = { [weak model, weak textView] in
            Task { await model?.escape() }
            textView?.window?.makeFirstResponder(textView?.enclosingScrollView?.superview?.enclosingCollection)
        }
        textView.onFocusMode = { [weak model] in Task { await model?.openInWindow() } }
        let scroll = NSScrollView()
        scroll.documentView = textView
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.drawsBackground = false
        scroll.borderType = .noBorder
        context.coordinator.focusRequests = model.focusRequests
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let textView = scroll.documentView as? ComposerNSTextView else { return }
        if textView.string != model.text {
            textView.string = model.text
            NoteStyler.restyle(textView)
        }
        if context.coordinator.focusRequests != model.focusRequests {
            context.coordinator.focusRequests = model.focusRequests
            DispatchQueue.main.async { textView.window?.makeFirstResponder(textView) }
        }
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
        let model: ComposerModel
        var focusRequests = 0

        init(model: ComposerModel) {
            self.model = model
        }

        func textDidChange(_ notification: Notification) {
            guard let textView = notification.object as? NSTextView else { return }
            NoteStyler.restyle(textView)
            let text = textView.string
            MainActor.assumeIsolated { model.edit(text) }
        }
    }
}

private final class ComposerNSTextView: NSTextView {
    var onSave: (() -> Void)?
    var onEscape: (() -> Void)?
    var onFocusMode: (() -> Void)?

    override func keyDown(with event: NSEvent) {
        let modifiers = event.modifierFlags.intersection([.command, .option, .control, .shift])
        if modifiers == .command, [36, 76].contains(event.keyCode) {
            onSave?()
            return
        }
        super.keyDown(with: event)
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let modifiers = event.modifierFlags.intersection([.command, .option, .control, .shift])
        guard window?.firstResponder === self else { return super.performKeyEquivalent(with: event) }
        if modifiers == .command, [36, 76].contains(event.keyCode) {
            onSave?()
            return true
        }
        if modifiers == [.command, .shift], event.charactersIgnoringModifiers?.lowercased() == "f" {
            onFocusMode?()
            return true
        }
        return super.performKeyEquivalent(with: event)
    }

    override func cancelOperation(_ sender: Any?) {
        onEscape?()
    }
}

extension NSView {
    /// The collection view that holds this view, so Escape can give the keyboard back to the grid.
    fileprivate var enclosingCollection: NSCollectionView? {
        var view: NSView? = self
        while let current = view {
            if let collection = current as? NSCollectionView { return collection }
            view = current.superview
        }
        return nil
    }
}

/// The supplementary view that hosts the cell in the collection view (`LibraryCollectionLayout.composerKind`).
final class ComposerSupplementaryView: NSView, NSCollectionViewElement {
    static let identifier = NSUserInterfaceItemIdentifier("ComposerSupplementaryView")
    private var hosting: NSHostingView<ComposerCell>?

    func configure(_ model: ComposerModel) {
        if let hosting {
            if hosting.rootView.model !== model { hosting.rootView = ComposerCell(model: model) }
            return
        }
        let hosting = NSHostingView(rootView: ComposerCell(model: model))
        hosting.sizingOptions = []
        hosting.frame = bounds
        hosting.autoresizingMask = [.width, .height]
        addSubview(hosting)
        self.hosting = hosting
    }
}
