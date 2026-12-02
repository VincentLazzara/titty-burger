import AppKit
import SaverCore
import SwiftUI

/// File > Export… (SYS-05, WP-2.10): the selection, the shown collection or the whole library go
/// to a folder the user picks, one folder per item plus `index.md` (`LibraryExporter`). Progress
/// and the report show in a strip under the grid; Cancel stops the export and removes its folder.
struct ExportFeature: LibraryFeature {
    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        [
            LibraryCommand(
                id: "export.items", title: String(localized: "Export…", table: "Export"),
                systemImage: "square.and.arrow.up.on.square",
                isEnabled: { _ in !ExportActivity.shared.isRunning },
                perform: { items in Self.choose(.items(items.map(\.id)), context: context) }),
        ]
    }

    func sidebarCommands(_ destination: LibraryScope, context: LibraryContext) -> [LibraryCommand] {
        guard case let .collection(id) = destination else { return [] }
        return [
            LibraryCommand(
                id: "export.collection", title: String(localized: "Export Collection…", table: "Export"),
                systemImage: "square.and.arrow.up.on.square", needsSelection: false,
                isEnabled: { _ in !ExportActivity.shared.isRunning },
                perform: { _ in Self.choose(.collection(id), context: context) }),
        ]
    }

    func accessory(_ context: LibraryContext) -> AnyView? { AnyView(ExportStatusStrip()) }

    /// What File > Export… exports: the selected items, else the shown collection, else the library.
    @MainActor
    static func target(for context: LibraryContext) -> ExportTarget {
        let selected = context.selectedItems
        if !selected.isEmpty { return .items(selected.map(\.id)) }
        if case let .collection(id) = context.browser.destination { return .collection(id) }
        return .library
    }

    /// Asks for the folder and the options, then starts the export.
    @MainActor
    static func choose(_ target: ExportTarget, context: LibraryContext) {
        guard !ExportActivity.shared.isRunning else { return }
        Task { @MainActor in
            guard let choice = await ExportPanel.choose() else { return }
            ExportActivity.shared.start(target, engine: context.engine, into: choice.folder, options: choice.options)
        }
    }
}

/// File > Export… (Shift-Command-E) and File > Export Library… for the frontmost library window.
struct ExportCommands: Commands {
    @FocusedValue(\.libraryContext) private var context

    var body: some Commands {
        CommandGroup(after: .importExport) {
            Button(String(localized: "Export…", table: "Export")) {
                if let context { ExportFeature.choose(ExportFeature.target(for: context), context: context) }
            }
            .keyboardShortcut("e", modifiers: [.command, .shift])
            .disabled(context == nil)
            Button(String(localized: "Export Library…", table: "Export")) {
                if let context { ExportFeature.choose(.library, context: context) }
            }
            .disabled(context == nil)
        }
    }
}

/// The folder panel, with the "Include polished images" option as its accessory.
@MainActor
enum ExportPanel {
    struct Choice {
        var folder: URL
        var options: ExportOptions
    }

    static func choose() async -> Choice? {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.prompt = String(localized: "Export", table: "Export")
        panel.message = String(
            localized: "Choose a folder. Saver makes a new folder in it with one folder per item and an index.",
            table: "Export")
        let polished = NSButton(
            checkboxWithTitle: String(localized: "Include polished images", table: "Export"), target: nil, action: nil)
        polished.state = .off
        let accessory = NSView(frame: NSRect(x: 0, y: 0, width: 320, height: 32))
        polished.frame = NSRect(x: 16, y: 6, width: 288, height: 20)
        accessory.addSubview(polished)
        panel.accessoryView = accessory
        panel.isAccessoryViewDisclosed = true
        guard await panel.begin() == .OK, let folder = panel.url else { return nil }
        return Choice(folder: folder, options: ExportOptions(includePolished: polished.state == .on))
    }
}

/// The running or finished export, for the strip. One export runs at a time.
@MainActor
@Observable
final class ExportActivity {
    static let shared = ExportActivity()

    enum Outcome: Equatable {
        case finished(ExportReport)
        case cancelled
        case nothingToExport
        case failed(String)
    }

    private(set) var progress: ExportProgress?
    private(set) var outcome: Outcome?
    private var task: Task<Void, Never>?

    var isRunning: Bool { task != nil }
    var isVisible: Bool { isRunning || outcome != nil }

    func start(
        _ target: ExportTarget, engine: SyncEngine, into folder: URL, options: ExportOptions,
        exporter: LibraryExporter? = nil
    ) {
        guard task == nil else { return }
        outcome = nil
        progress = ExportProgress(itemsTotal: 0, itemsDone: 0)
        let exporter = exporter ?? LibraryExporter(engine: engine)
        // The activity is a singleton: the task holds it until the export ends.
        task = Task {
            let result: Outcome
            do {
                let report = try await exporter.export(target, into: folder, options: options) { step in
                    Task { @MainActor in self.progress = step }
                }
                result = .finished(report)
            } catch is CancellationError {
                result = .cancelled
            } catch ExportError.nothingToExport {
                result = .nothingToExport
            } catch {
                result = .failed(error.localizedDescription)
            }
            task = nil
            progress = nil
            outcome = result
        }
    }

    func cancel() {
        task?.cancel()
    }

    func dismiss() {
        guard !isRunning else { return }
        outcome = nil
    }

    /// Waits until the export ends (tests).
    func wait() async {
        await task?.value
    }
}
