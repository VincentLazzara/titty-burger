import AppKit
import Observation
import SaverCore

/// Connects the panel to the Quick capture and Quick note shortcuts and menu items (WP-2.21),
/// and writes the open draft when the app quits.
enum QuickCaptureFeature {
    @MainActor
    static func install(model: AppModel) {
        let controller = QuickCaptureController { model.library?.engine }
        QuickCaptureController.live = controller
        HotkeyCenter.live.commands.setHandler(.quickCapture) { controller.open(.capture) }
        HotkeyCenter.live.commands.setHandler(.quickNote) { controller.open(.note) }
        controller.watch(model)
        NotificationCenter.default.addObserver(
            forName: NSApplication.willTerminateNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { QuickCaptureController.live?.flushBeforeExit() }
        }
    }
}

/// The quick-capture panel (CAP-11, CAP-05): one at a time, above the app in front. Quick capture
/// reads the clipboard once, when the panel opens; Quick note does not read it. The draft is in
/// the database before the user can type. Unfinished drafts of the open account show again, one
/// after the other, when its library opens.
@MainActor
final class QuickCaptureController {
    static var live: QuickCaptureController?

    private(set) var session: QuickCaptureSession?
    private(set) var panel: QuickCapturePanel?
    private let engine: @MainActor () -> SyncEngine?
    private let clipboard: QuickCaptureClipboard
    private var accountID: EntityID?
    private var waiting: [QuickCaptureDraft] = []
    private var previousApp: NSRunningApplication?
    private var task: Task<Void, Never>?

    init(engine: @escaping @MainActor () -> SyncEngine?, clipboard: QuickCaptureClipboard = .general) {
        self.engine = engine
        self.clipboard = clipboard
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

    /// Waits for the work that `open` or `accountChanged` started (tests).
    func settle() async {
        while let current = task {
            await current.value
            if task == current { break }
        }
    }

    // MARK: - Open

    /// The shortcut or the menu item. With a panel open, it comes to the front and nothing is read.
    func open(_ mode: QuickCaptureDraft.Mode) {
        if let panel {
            panel.bringToFront()
            return
        }
        guard let engine = engine() else {
            showMessage(
                String(localized: "Sign in to use quick capture", table: "QuickCapture"),
                String(localized: "Quick captures are saved to your library. Open Saver, sign in, then try again.", table: "QuickCapture"))
            return
        }
        rememberFrontApp()
        let access = mode == .capture ? clipboard.access() : .allowed
        let session = QuickCaptureSession(mode: mode, state: .reading(access))
        show(session)
        SaverLog.log(.info, .capture, "quick_capture_opened", ["mode": .string(mode.rawValue)])
        // The one read. When macOS may ask first, the panel is on screen before the question.
        var readNow: QuickClipboardContent? = mode == .note ? .notRead : nil
        if readNow == nil, access == .allowed || access == .denied { readNow = clipboard.read() }
        let read = clipboard.read
        task = Task { [readNow] in
            var content = readNow
            if content == nil {
                try? await Task.sleep(for: .milliseconds(80))
                content = read()
            }
            let drafts = QuickCaptureDrafts(engine: engine)
            do {
                let draft = try await drafts.create(mode: mode, content: content ?? .notRead)
                guard self.session === session else { return }  // The account closed; the draft stays.
                if session.cancelRequested {
                    try? await drafts.discard(draft)
                    finish()
                    return
                }
                await edit(draft, in: session, drafts: drafts)
            } catch {
                SaverLog.failure(.capture, "quick_capture_draft_create_failed", error)
                guard self.session === session else { return }
                close()
                showMessage(
                    String(localized: "Saver could not open quick capture", table: "QuickCapture"),
                    String(localized: "Nothing was saved. Try again.", table: "QuickCapture"))
            }
        }
    }

    private func show(_ session: QuickCaptureSession) {
        session.onCancel = { [weak self] in self?.cancel() }
        let panel = QuickCapturePanel(title: session.title, content: QuickCaptureRootView(session: session))
        panel.onEscape = { [weak self] in self?.cancel() }
        self.session = session
        self.panel = panel
        panel.present()
    }

    private func edit(_ draft: QuickCaptureDraft, in session: QuickCaptureSession, drafts: QuickCaptureDrafts) async {
        let collections = (try? await drafts.engine.collectionDestinations().collections) ?? []
        guard self.session === session else { return }
        let model = QuickCaptureModel(draft: draft, drafts: drafts, collections: collections)
        session.state = .editing(model)
        panel?.fit()
        watchOutcome(model, session: session)
    }

    /// Save or Cancel closes the panel.
    private func watchOutcome(_ model: QuickCaptureModel, session: QuickCaptureSession) {
        withObservationTracking {
            _ = model.outcome
        } onChange: { [weak self] in
            Task { @MainActor in
                guard let self, self.session === session else { return }
                if model.outcome != nil { self.finish() } else { self.watchOutcome(model, session: session) }
            }
        }
    }

    // MARK: - Close

    /// Escape or Cancel.
    func cancel() {
        guard let session else { return }
        guard let model = session.model else {
            session.cancelRequested = true
            return
        }
        Task { await model.cancel() }
    }

    private func finish() {
        close()
        showNextWaiting()
    }

    /// Closes the panel and gives the focus back to the app that was in front.
    private func close() {
        panel?.onEscape = nil
        panel?.close()
        panel = nil
        session = nil
        if let previous = previousApp, !previous.isTerminated, NSApp.isActive { previous.activate() }
        previousApp = nil
    }

    private func rememberFrontApp() {
        let front = NSWorkspace.shared.frontmostApplication
        previousApp = front?.processIdentifier == ProcessInfo.processInfo.processIdentifier ? nil : front
    }

    /// Writes the open draft now: the app is quitting.
    func flushBeforeExit() {
        session?.model?.flushNow()
    }

    // MARK: - Unfinished drafts

    /// Closes the panel of an account that closed (its draft stays) and shows the unfinished
    /// drafts of the account that opened.
    func accountChanged() {
        let engine = engine()
        guard engine?.userID != accountID else { return }
        accountID = engine?.userID
        waiting = []
        if session != nil {
            session?.model?.flushNow()
            close()
        }
        guard let engine else { return }
        task = Task {
            do {
                let drafts = try await QuickCaptureDrafts(engine: engine).pending()
                guard accountID == engine.userID else { return }
                waiting = drafts
                showNextWaiting()
            } catch {
                SaverLog.failure(.capture, "quick_capture_drafts_read_failed", error)
            }
        }
    }

    private func showNextWaiting() {
        guard session == nil, !waiting.isEmpty, let engine = engine(), engine.userID == accountID else { return }
        let draft = waiting.removeFirst()
        let drafts = QuickCaptureDrafts(engine: engine)
        task = Task {
            let collections = (try? await engine.collectionDestinations().collections) ?? []
            // A panel opened meanwhile: this draft waits for it.
            guard session == nil, accountID == engine.userID else {
                if accountID == engine.userID { waiting.insert(draft, at: 0) }
                return
            }
            SaverLog.log(.info, .capture, "quick_capture_draft_reopened", ["draft": .string(draft.id.string)])
            rememberFrontApp()
            let model = QuickCaptureModel(draft: draft, drafts: drafts, collections: collections)
            let session = QuickCaptureSession(mode: draft.mode, state: .editing(model))
            show(session)
            watchOutcome(model, session: session)
        }
    }

    // MARK: - Messages

    private func showMessage(_ title: String, _ text: String) {
        NSApp.activate()
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.addButton(withTitle: String(localized: "OK", table: "QuickCapture"))
        alert.runModal()
    }
}
