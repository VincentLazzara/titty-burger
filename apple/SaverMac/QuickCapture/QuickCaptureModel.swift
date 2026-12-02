import AppKit
import Observation
import SaverCore

/// The open draft of the panel. Edits are written to the draft shortly after typing stops, so
/// the draft reopens after a restart. Save makes the items; Cancel discards the draft.
@MainActor
@Observable
final class QuickCaptureModel {
    enum Outcome: Equatable { case saved([EntityID]), cancelled }

    var draft: QuickCaptureDraft {
        didSet { if draft != oldValue { edited() } }
    }
    let collections: [PickerCollection]
    private(set) var saving = false
    private(set) var errorMessage: String?
    private(set) var outcome: Outcome?

    @ObservationIgnored let drafts: QuickCaptureDrafts
    @ObservationIgnored private let writeDelay: Duration
    @ObservationIgnored private var writeTask: Task<Void, Never>?
    @ObservationIgnored private var written: QuickCaptureDraft
    @ObservationIgnored private var images: [EntityID: NSImage] = [:]

    init(
        draft: QuickCaptureDraft, drafts: QuickCaptureDrafts, collections: [PickerCollection],
        writeDelay: Duration = .milliseconds(400)
    ) {
        self.draft = draft
        self.drafts = drafts
        self.collections = collections
        self.writeDelay = writeDelay
        written = draft
    }

    var canSave: Bool { !saving && outcome == nil && draft.canSave }

    func image(_ clip: QuickClip) -> NSImage? {
        if let image = images[clip.itemID] { return image }
        guard clip.kind == .image, let url = drafts.fileURL(clip, of: draft.id) else { return nil }
        let image = NSImage(contentsOf: url)
        images[clip.itemID] = image
        return image
    }

    private func edited() {
        guard outcome == nil else { return }
        writeTask?.cancel()
        writeTask = Task { [weak self, writeDelay] in
            try? await Task.sleep(for: writeDelay)
            guard !Task.isCancelled else { return }
            await self?.flush()
        }
    }

    /// Writes the draft now.
    func flush() async {
        guard outcome == nil, draft != written else { return }
        let current = draft
        do {
            try await drafts.update(current)
            written = current
        } catch {
            SaverLog.failure(.capture, "quick_capture_draft_update_failed", error)
        }
    }

    /// The same write, blocking: the app is quitting or the account closes.
    func flushNow() {
        guard outcome == nil, draft != written else { return }
        do {
            try drafts.updateNow(draft)
            written = draft
        } catch {
            SaverLog.failure(.capture, "quick_capture_draft_update_failed", error)
        }
    }

    @discardableResult
    func save() async -> Bool {
        guard canSave else { return false }
        writeTask?.cancel()
        saving = true
        errorMessage = nil
        defer { saving = false }
        do {
            let ids = try await drafts.save(draft)
            written = draft
            outcome = .saved(ids)
            return true
        } catch {
            SaverLog.failure(.capture, "quick_capture_save_failed", error)
            let name = (error as? QuickCaptureSaveError)?.name
            errorMessage =
                name.map {
                    String(localized: "Saver could not save \($0). Your draft is kept. Try again, or turn off Save clipboard.", table: "QuickCapture")
                } ?? String(localized: "Saver could not save. Your draft is kept. Try again.", table: "QuickCapture")
            return false
        }
    }

    func cancel() async {
        guard outcome == nil, !saving else { return }
        writeTask?.cancel()
        do {
            try await drafts.discard(draft)
            outcome = .cancelled
        } catch {
            SaverLog.failure(.capture, "quick_capture_discard_failed", error)
            errorMessage = String(localized: "Saver could not discard the draft. Try again.", table: "QuickCapture")
        }
    }
}
