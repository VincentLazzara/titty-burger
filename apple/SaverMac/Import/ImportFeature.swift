import AppKit
import SaverCore
import SwiftUI

/// Paste, drag and the open panel put files, images, links and text into the library (CAP-11).
/// Each input becomes one item that syncs like any other. Nothing reads the clipboard until the
/// user pastes, and the library keeps no clipboard history.
struct ImportFeature: LibraryFeature {
    var dropTypes: [NSPasteboard.PasteboardType] { ImportPasteboard.droppableTypes }

    func canPaste(_ pasteboard: NSPasteboard, context: LibraryContext) -> Bool {
        ImportPasteboard.canImport(pasteboard)
    }

    func paste(_ pasteboard: NSPasteboard, context: LibraryContext) -> Bool {
        Self.start(from: pasteboard, context: context)
    }

    /// Called by the grid inside its drop handler, so promised files can be received.
    func drop(_ pasteboard: NSPasteboard, context: LibraryContext) -> Bool {
        Self.start(from: pasteboard, context: context, drop: true)
    }

    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        [
            LibraryCommand(
                id: "import.paste", title: String(localized: "Paste", table: "Import"), systemImage: "doc.on.clipboard",
                needsSelection: false, isEnabled: { _ in ImportPasteboard.canImport(.general) },
                perform: { _ in _ = Self.start(from: .general, context: context) }),
            LibraryCommand(
                id: "import.files", title: String(localized: "Import Files…", table: "Import"),
                systemImage: "square.and.arrow.down", needsSelection: false,
                perform: { _ in Self.chooseFiles(context: context) }),
        ]
    }

    func toolbarItems(_ context: LibraryContext) -> [LibraryToolbarItem] {
        [
            LibraryToolbarItem(
                id: "import",
                content: AnyView(
                    Button {
                        Self.chooseFiles(context: context)
                    } label: {
                        Label(String(localized: "Import", table: "Import"), systemImage: "square.and.arrow.down")
                    }
                    .help(String(localized: "Import files into your library", table: "Import"))
                    .accessibilityIdentifier("toolbar.import")))
        ]
    }

    func accessory(_ context: LibraryContext) -> AnyView? { AnyView(ImportStatusStrip()) }

    // MARK: - Starting an import

    /// Reads `pasteboard` now (a paste or a drop is the user's command) and saves what it holds
    /// in the background. False when it holds nothing that Import reads. `drop` is true only
    /// inside a drop handler that AppKit runs from `performDragOperation:`.
    @MainActor
    @discardableResult
    static func start(from pasteboard: NSPasteboard, context: LibraryContext, drop: Bool = false) -> Bool {
        let read = ImportPasteboard.read(pasteboard, drop: drop)
        guard !read.isEmpty else { return false }
        run(read, context: context)
        return true
    }

    @MainActor
    static func chooseFiles(context: LibraryContext) {
        let urls = ImportPanel.chooseFiles()
        guard !urls.isEmpty else { return }
        var read = ImportRead()
        read.inputs = urls.map { .file($0) }
        run(read, context: context)
    }

    @MainActor
    static func run(_ read: ImportRead, context: LibraryContext) {
        let activity = ImportActivity.shared
        activity.begin(read.inputs.count + read.promised.count)
        let service = ImportService(engine: context.engine)
        let shown: EntityID? = if case let .collection(id) = context.browser.destination { id } else { nil }
        Task { @MainActor in
            let destination = await service.destination(preferred: shown)
            for input in read.inputs {
                activity.record(await service.commit(input, destination: destination))
            }
            for promised in read.promised {
                switch await promised.file() {
                case let .success(url):
                    activity.record(await service.commit(.file(url), destination: destination))
                case .failure:
                    let name = String(localized: "Dropped file", table: "Import")
                    activity.record(.failed(ImportFailure(name: name, reason: .unreadable)))
                }
            }
            if let directory = read.promiseDirectory { try? FileManager.default.removeItem(at: directory) }
        }
    }
}

/// The open panel for Import. It chooses files only; a folder is not imported.
@MainActor
enum ImportPanel {
    static func chooseFiles() -> [URL] {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        panel.message = String(localized: "Choose the files to import. Saver keeps a copy of each file.", table: "Import")
        panel.prompt = String(localized: "Import", table: "Import")
        return panel.runModal() == .OK ? panel.urls : []
    }
}

/// File > Import Files… for the frontmost library window.
struct ImportCommands: Commands {
    @FocusedValue(\.libraryContext) private var context

    var body: some Commands {
        CommandGroup(after: .newItem) {
            Button(String(localized: "Import Files…", table: "Import")) {
                if let context { ImportFeature.chooseFiles(context: context) }
            }
            .keyboardShortcut("i", modifiers: [.command, .shift])
            .disabled(context == nil)
        }
    }
}
