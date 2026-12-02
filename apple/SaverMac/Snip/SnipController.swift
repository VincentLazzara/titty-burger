import AppKit
import Observation
import SaverCore
import SwiftUI

/// Connects the region snip to the Snip shortcut and menu item (WP-2.21).
enum SnipFeature {
    @MainActor
    static func install(model: AppModel) {
        let controller = SnipController(model: model)
        SnipController.live = controller
        HotkeyCenter.live.commands.setHandler(.snip) { controller.start() }
        controller.watchLibrary()
    }
}

/// The region snip while another app is in front: permission, crosshair and drag, capture,
/// preview as a draft, Save or Cancel. One snip at a time. Unfinished drafts of the open account
/// show again when its library opens.
@MainActor
final class SnipController {
    static var live: SnipController?

    private enum Phase { case idle, permission, selecting, capturing, preview }

    private let model: AppModel
    private let capturer: any SnipCapturer
    private let access: ScreenRecordingAccess
    private var phase = Phase.idle
    private var overlay: SnipOverlay?
    private var panel: SnipPanel?
    private var frontApp: NSRunningApplication?
    private var accountID: EntityID?
    private var waiting: [SnipDraft] = []

    init(model: AppModel, capturer: any SnipCapturer = ScreenCaptureKitCapturer(), access: ScreenRecordingAccess = .live) {
        self.model = model
        self.capturer = capturer
        self.access = access
    }

    /// The Snip shortcut or menu item.
    func start() {
        switch phase {
        case .idle: break
        case .permission, .preview:
            panel?.orderFrontRegardless()
            panel?.makeKey()
            return
        case .selecting, .capturing: return
        }
        guard model.library != nil else {
            showMessage(
                String(localized: "Sign in to save a snip", table: "Snip"),
                String(localized: "Snips are saved to your library. Open Saver, sign in, then try again.", table: "Snip"))
            return
        }
        let front = NSWorkspace.shared.frontmostApplication
        frontApp = front?.processIdentifier == ProcessInfo.processInfo.processIdentifier ? nil : front
        SaverLog.log(.info, .capture, "snip_started")
        switch access.step() {
        case .granted: select()
        case let step: showPermission(step, stillOff: false)
        }
    }

    // MARK: - Permission

    private func showPermission(_ step: ScreenRecordingAccess.Step, stillOff: Bool) {
        closePanel()
        phase = .permission
        SaverLog.log(.info, .capture, "snip_permission_shown", ["step": .string(step == .explain ? "explain" : "denied")])
        let view = SnipPermissionView(
            step: step, stillOff: stillOff,
            onContinue: { [weak self] in self?.continueToSystemPrompt() },
            onOpenSettings: { NSWorkspace.shared.open(MacPermission.screenRecording.settingsURL) },
            onRetry: { [weak self] in self?.retryPermission() },
            onRelaunch: { Self.relaunch() },
            onCancel: { [weak self] in self?.endPermission() })
        let panel = SnipPanel(title: String(localized: "Snip", table: "Snip"), content: view)
        self.panel = panel
        panel.present(on: nil)
    }

    private func continueToSystemPrompt() {
        closePanel()
        phase = .idle
        if access.ask() {
            phase = .permission
            select()
        } else {
            showPermission(.denied, stillOff: false)
        }
    }

    private func retryPermission() {
        if access.isGranted() {
            closePanel()
            select()
        } else {
            showPermission(.denied, stillOff: true)
        }
    }

    private func endPermission() {
        closePanel()
        phase = .idle
        SaverLog.log(.info, .capture, "snip_cancelled", ["at": .string("permission")])
        showNextWaiting()
    }

    /// macOS may apply a new Screen Recording permission only to a new process.
    private static func relaunch() {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/bin/sh")
        task.arguments = ["-c", "sleep 1; /usr/bin/open \"$0\"", Bundle.main.bundlePath]
        try? task.run()
        NSApp.terminate(nil)
    }

    // MARK: - Selection and capture

    private func select() {
        phase = .selecting
        let overlay = SnipOverlay()
        overlay.onFinish = { [weak self] region in self?.selected(region) }
        self.overlay = overlay
        overlay.show()
    }

    private func selected(_ region: SnipRegion?) {
        guard let region, let engine = model.library?.engine else {
            closeOverlay()
            phase = .idle
            SaverLog.log(.info, .capture, "snip_cancelled", ["at": .string("selection")])
            showNextWaiting()
            return
        }
        phase = .capturing
        let source = SnipSourceReader.current(for: region.selection, frontApp: frontApp)
        let drafts = SnipDrafts(engine: engine)
        let overlays = overlay?.windowIDs ?? []
        let capturer = capturer
        Task {
            do {
                let draft = try await SnipFlow.makeDraft(
                    region, overlays: overlays, source: source, capturer: capturer, drafts: drafts,
                    hideOverlays: { [weak self] in
                        self?.overlay?.hide()
                        try? await Task.sleep(for: .milliseconds(100))
                    })
                closeOverlay()
                showPreview(draft, drafts: drafts, on: region.displayID)
            } catch SnipCaptureError.permissionDenied {
                closeOverlay()
                showPermission(.denied, stillOff: false)
            } catch {
                closeOverlay()
                phase = .idle
                SaverLog.failure(.capture, "snip_capture_failed", error)
                showMessage(
                    String(localized: "Saver could not capture the area", table: "Snip"),
                    String(localized: "Nothing was saved. Try again.", table: "Snip"))
            }
        }
    }

    private func closeOverlay() {
        overlay?.close()
        overlay = nil
    }

    // MARK: - Preview

    private func showPreview(_ draft: SnipDraft, drafts: SnipDrafts, on displayID: CGDirectDisplayID?) {
        closePanel()
        phase = .preview
        Task { [weak self] in
            let collections = (try? await drafts.collections()) ?? []
            guard let self else { return }
            // The account may have closed meanwhile; its draft stays.
            guard phase == .preview, panel == nil else { return }
            let preview = SnipPreviewModel(draft: draft, drafts: drafts, collections: collections) { [weak self] _ in
                self?.previewFinished()
            }
            let panel = SnipPanel(title: String(localized: "Snip", table: "Snip"), content: SnipPreviewView(model: preview))
            self.panel = panel
            panel.present(on: displayID)
        }
    }

    private func previewFinished() {
        closePanel()
        phase = .idle
        showNextWaiting()
    }

    private func closePanel() {
        panel?.close()
        panel = nil
    }

    // MARK: - Unfinished drafts

    /// Shows the unfinished drafts of each account that opens; closes the preview of an account
    /// that closes (its draft stays).
    func watchLibrary() {
        withObservationTracking {
            _ = model.library
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.libraryChanged()
                self?.watchLibrary()
            }
        }
        libraryChanged()
    }

    private func libraryChanged() {
        let engine = model.library?.engine
        guard engine?.userID != accountID else { return }
        accountID = engine?.userID
        waiting = []
        if phase == .preview || phase == .permission {
            closePanel()
            phase = .idle
        }
        guard let engine else { return }
        Task {
            do {
                let drafts = try await SnipDrafts(engine: engine).pending()
                guard accountID == engine.userID else { return }
                waiting = drafts
                showNextWaiting()
            } catch {
                SaverLog.failure(.capture, "snip_drafts_read_failed", error)
            }
        }
    }

    private func showNextWaiting() {
        guard phase == .idle, !waiting.isEmpty, let engine = model.library?.engine, engine.userID == accountID else {
            return
        }
        let draft = waiting.removeFirst()
        SaverLog.log(.info, .capture, "snip_draft_reopened", ["draft": .string(draft.id.string)])
        showPreview(draft, drafts: SnipDrafts(engine: engine), on: nil)
    }

    // MARK: - Messages

    private func showMessage(_ title: String, _ text: String) {
        NSApp.activate()
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = text
        alert.addButton(withTitle: String(localized: "OK", table: "Snip"))
        alert.runModal()
    }
}
