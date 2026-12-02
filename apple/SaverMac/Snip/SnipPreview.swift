import AppKit
import SaverCore
import SwiftUI

/// A floating panel above every app that takes typing without activating Saver.
final class SnipPanel: NSPanel {
    init(title: String, content: some View) {
        super.init(
            contentRect: CGRect(x: 0, y: 0, width: 480, height: 300), styleMask: [.titled, .nonactivatingPanel],
            backing: .buffered, defer: false)
        self.title = title
        level = .floating
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        let hosting = NSHostingController(rootView: content)
        hosting.sizingOptions = [.preferredContentSize]
        contentViewController = hosting
        setContentSize(hosting.view.fittingSize)
    }

    override var canBecomeKey: Bool { true }

    /// Shows the panel in the middle of the display, or of the main display.
    func present(on displayID: CGDirectDisplayID?) {
        let screen =
            NSScreen.screens.first { SnipOverlay.display(of: $0)?.id == displayID } ?? NSScreen.main
            ?? NSScreen.screens.first
        if let area = screen?.visibleFrame {
            setFrameOrigin(CGPoint(x: area.midX - frame.width / 2, y: area.midY - frame.height / 2))
        }
        orderFrontRegardless()
        makeKey()
    }
}

/// The open draft of the preview. Edits are written to the draft shortly after typing stops.
@MainActor
@Observable
final class SnipPreviewModel {
    var draft: SnipDraft
    let image: NSImage?
    let collections: [SnipCollectionChoice]
    private(set) var saving = false
    private(set) var errorMessage: String?

    private let drafts: SnipDrafts
    private let finish: @MainActor (_ saved: Bool) -> Void
    private var autosave: Task<Void, Never>?

    init(
        draft: SnipDraft, drafts: SnipDrafts, collections: [SnipCollectionChoice],
        finish: @escaping @MainActor (_ saved: Bool) -> Void
    ) {
        self.draft = draft
        self.drafts = drafts
        self.collections = collections
        self.finish = finish
        image = NSImage(contentsOf: drafts.imageURL(draft))
    }

    func edited() {
        autosave?.cancel()
        let drafts = drafts
        let draft = draft
        autosave = Task {
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            do {
                try await drafts.update(draft)
            } catch {
                SaverLog.failure(.capture, "snip_draft_update_failed", error)
            }
        }
    }

    func save() async {
        guard !saving else { return }
        autosave?.cancel()
        saving = true
        errorMessage = nil
        do {
            try await drafts.save(draft)
            SaverLog.log(.info, .capture, "snip_saved", ["item": .string(draft.id.string)])
            finish(true)
        } catch {
            SaverLog.failure(.capture, "snip_save_failed", error)
            errorMessage = String(localized: "Saver could not save the snip. Your draft is kept. Try again.", table: "Snip")
            saving = false
        }
    }

    func cancel() async {
        autosave?.cancel()
        do {
            try await drafts.discard(draft)
        } catch {
            // The draft stays and opens again next time.
            SaverLog.failure(.capture, "snip_discard_failed", error)
        }
        finish(false)
    }
}

/// Snip preview: the image, labeled as a screenshot, its source, then caption, collection and tags.
struct SnipPreviewView: View {
    @Bindable var model: SnipPreviewModel

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let image = model.image {
                Image(nsImage: image)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
                    .frame(maxWidth: 488, maxHeight: 300)
                    .frame(maxWidth: .infinity)
                    .overlay(Rectangle().stroke(.separator))
                    .accessibilityLabel(Text("Screenshot of the selected area", tableName: "Snip"))
            }
            HStack(spacing: 8) {
                Label {
                    Text("Screenshot", tableName: "Snip")
                } icon: {
                    Image(systemName: "camera.viewfinder")
                }
                .font(.caption.weight(.semibold))
                Text("\(model.draft.width) × \(model.draft.height) pixels", tableName: "Snip")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }
            if let source = model.draft.source.title {
                Text("From \(source)", tableName: "Snip")
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
            Form {
                TextField(
                    text: $model.draft.caption, prompt: Text("Add a caption or note", tableName: "Snip"), axis: .vertical
                ) {
                    Text("Caption", tableName: "Snip")
                }
                .lineLimit(2...6)
                Picker(selection: $model.draft.collectionID) {
                    Text("No collection (Inbox)", tableName: "Snip").tag(EntityID?.none)
                    ForEach(model.collections) { choice in
                        Text(verbatim: choice.isSubcollection ? "    \(choice.name)" : choice.name).tag(EntityID?.some(choice.id))
                    }
                } label: {
                    Text("Collection", tableName: "Snip")
                }
                TextField(text: $model.draft.tags, prompt: Text("Separate tags with commas", tableName: "Snip")) {
                    Text("Tags", tableName: "Snip")
                }
            }
            if let error = model.errorMessage {
                Text(error)
                    .font(.callout)
                    .foregroundStyle(.red)
            }
            HStack {
                Spacer()
                Button(role: .cancel) {
                    Task { await model.cancel() }
                } label: {
                    Text("Cancel", tableName: "Snip")
                }
                .keyboardShortcut(.cancelAction)
                Button {
                    Task { await model.save() }
                } label: {
                    Text("Save", tableName: "Snip")
                }
                .keyboardShortcut(.defaultAction)
                .disabled(model.saving)
            }
        }
        .padding(16)
        .frame(width: 520)
        .onChange(of: model.draft) { model.edited() }
    }
}

/// Screen Recording: why Saver asks (first use), or what did not happen and how to retry.
struct SnipPermissionView: View {
    let step: ScreenRecordingAccess.Step
    let stillOff: Bool
    let onContinue: () -> Void
    let onOpenSettings: () -> Void
    let onRetry: () -> Void
    let onRelaunch: () -> Void
    let onCancel: () -> Void

    private let permission = MacPermission.screenRecording

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label {
                Text(permission.title)
            } icon: {
                Image(systemName: permission.systemImage)
            }
            .font(.headline)
            if step == .explain {
                Text(permission.reason)
                Text("Next, macOS asks you to allow screen recording for Saver.", tableName: "Snip")
            } else {
                Text(permission.deniedMessage)
                Text("If you turned it on and snips still do not work, quit and reopen Saver.", tableName: "Snip")
            }
            if ScreenRecordingAccess.asksPeriodically {
                Text(
                    "macOS asks again from time to time if Saver can still record your screen. Choose Allow to keep using region snip.",
                    tableName: "Snip"
                )
                .font(.callout)
                .foregroundStyle(.secondary)
            }
            if stillOff {
                Text("Screen recording is still off for Saver.", tableName: "Snip")
                    .foregroundStyle(.red)
            }
            HStack {
                if step != .explain {
                    Button(action: onRelaunch) { Text("Quit and Reopen Saver", tableName: "Snip") }
                }
                Spacer()
                Button(role: .cancel, action: onCancel) { Text("Cancel", tableName: "Snip") }
                    .keyboardShortcut(.cancelAction)
                if step == .explain {
                    Button(action: onContinue) { Text("Continue", tableName: "Snip") }
                        .keyboardShortcut(.defaultAction)
                } else {
                    Button(action: onOpenSettings) { Text("Open System Settings", tableName: "Snip") }
                    Button(action: onRetry) { Text("Try Again", tableName: "Snip") }
                        .keyboardShortcut(.defaultAction)
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(20)
        .frame(width: 460)
    }
}
