import Foundation
import Observation

/// A new note in an editor: a draft until Save (CAP-05, `02` drafts). Typing is written to the
/// draft shortly after it stops, so the draft reopens after a restart. Save turns the draft into
/// one `note` item; Cancel discards it and nothing is saved.
@MainActor
@Observable
public final class NoteDraftEditor {
    public enum Outcome: Equatable, Sendable { case saved, cancelled }

    public let draftID: EntityID
    public let drafts: NoteDrafts
    public private(set) var text: String
    public private(set) var saving = false
    /// Save or Cancel failed; the draft is kept.
    public private(set) var failed = false
    public private(set) var outcome: Outcome?

    /// Save needs text: a blank note is not saved.
    public var canSave: Bool { !saving && outcome == nil && !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    @ObservationIgnored private let writeDelay: Duration
    @ObservationIgnored private let itemFields: JSONMap
    @ObservationIgnored private var writeTask: Task<Void, Never>?
    @ObservationIgnored private var writtenText: String

    public init(draft: Draft, drafts: NoteDrafts, itemFields: JSONMap = [:], writeDelay: Duration = .milliseconds(400)) {
        draftID = draft.id
        self.drafts = drafts
        self.itemFields = itemFields
        self.writeDelay = writeDelay
        text = draft.body ?? ""
        writtenText = draft.body ?? ""
    }

    public var hasUnsavedText: Bool { text != writtenText && outcome == nil }

    public func edit(_ newText: String) {
        guard newText != text, outcome == nil else { return }
        text = newText
        writeTask?.cancel()
        writeTask = Task { [weak self, writeDelay] in
            try? await Task.sleep(for: writeDelay)
            guard !Task.isCancelled else { return }
            await self?.flush()
        }
    }

    /// Writes the text to the draft now.
    public func flush() async {
        guard hasUnsavedText else { return }
        let body = text
        do {
            try await drafts.update(draftID, body: body)
            writtenText = body
        } catch {
            SaverLog.failure(.capture, "note_draft_update_failed", error)
        }
    }

    /// The same write, blocking: the app is quitting.
    public func flushNow() {
        guard hasUnsavedText else { return }
        do {
            try drafts.updateNow(draftID, body: text)
            writtenText = text
        } catch {
            SaverLog.failure(.capture, "note_draft_update_failed", error)
        }
    }

    @discardableResult
    public func save() async -> Bool {
        guard canSave else { return false }
        writeTask?.cancel()
        saving = true
        defer { saving = false }
        do {
            try await drafts.save(draftID, body: text, itemFields: itemFields)
            failed = false
            outcome = .saved
            return true
        } catch {
            failed = true
            SaverLog.failure(.capture, "note_draft_save_failed", error)
            return false
        }
    }

    public func cancel() async {
        guard outcome == nil else { return }
        writeTask?.cancel()
        do {
            try await drafts.discard(draftID)
            outcome = .cancelled
        } catch {
            failed = true
            SaverLog.failure(.capture, "note_draft_discard_failed", error)
        }
    }
}
