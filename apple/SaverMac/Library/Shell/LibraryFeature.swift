import AppKit
import SaverCore
import SwiftUI

/// What a later work package adds to the library window. Implement only the hooks you need
/// (each has a default that adds nothing), then add one line to `LibraryFeatures.all`. The hooks
/// and their users are listed in `apple/SaverMac/README.md` ("Extension points").
@MainActor
protocol LibraryFeature {
    func commands(_ context: LibraryContext) -> [LibraryCommand]
    func destinationView(_ destination: LibraryScope, context: LibraryContext) -> AnyView?
    func inspector(_ context: LibraryContext) -> AnyView?
    func openedView(_ item: ItemSnapshot, context: LibraryContext) -> AnyView?
    /// True when this feature's opened view has the item's note editor, so the overlay leaves
    /// the note out of its details column.
    var openedViewEditsNote: Bool { get }
    func toolbarItems(_ context: LibraryContext) -> [LibraryToolbarItem]
    func accessory(_ context: LibraryContext) -> AnyView?
    func sidebarCommands(_ destination: LibraryScope, context: LibraryContext) -> [LibraryCommand]
    func sidebarFooter(_ context: LibraryContext) -> AnyView?
    func dragWriter(_ item: ItemSnapshot, context: LibraryContext) -> (any NSPasteboardWriting)?
    var dropTypes: [NSPasteboard.PasteboardType] { get }
    func drop(_ pasteboard: NSPasteboard, context: LibraryContext) -> Bool
    func canPaste(_ pasteboard: NSPasteboard, context: LibraryContext) -> Bool
    func paste(_ pasteboard: NSPasteboard, context: LibraryContext) -> Bool
    func canCopy(_ items: [ItemSnapshot], context: LibraryContext) -> Bool
    func copy(_ items: [ItemSnapshot], to pasteboard: NSPasteboard, context: LibraryContext) -> Bool
    func previewURL(_ item: ItemSnapshot, context: LibraryContext) -> URL?
}

extension LibraryFeature {
    func commands(_ context: LibraryContext) -> [LibraryCommand] { [] }
    func destinationView(_ destination: LibraryScope, context: LibraryContext) -> AnyView? { nil }
    func inspector(_ context: LibraryContext) -> AnyView? { nil }
    func openedView(_ item: ItemSnapshot, context: LibraryContext) -> AnyView? { nil }
    var openedViewEditsNote: Bool { false }
    func toolbarItems(_ context: LibraryContext) -> [LibraryToolbarItem] { [] }
    func accessory(_ context: LibraryContext) -> AnyView? { nil }
    func sidebarCommands(_ destination: LibraryScope, context: LibraryContext) -> [LibraryCommand] { [] }
    func sidebarFooter(_ context: LibraryContext) -> AnyView? { nil }
    func dragWriter(_ item: ItemSnapshot, context: LibraryContext) -> (any NSPasteboardWriting)? { nil }
    var dropTypes: [NSPasteboard.PasteboardType] { [] }
    func drop(_ pasteboard: NSPasteboard, context: LibraryContext) -> Bool { false }
    func canPaste(_ pasteboard: NSPasteboard, context: LibraryContext) -> Bool { false }
    func paste(_ pasteboard: NSPasteboard, context: LibraryContext) -> Bool { false }
    func canCopy(_ items: [ItemSnapshot], context: LibraryContext) -> Bool { false }
    func copy(_ items: [ItemSnapshot], to pasteboard: NSPasteboard, context: LibraryContext) -> Bool { false }
    func previewURL(_ item: ItemSnapshot, context: LibraryContext) -> URL? { nil }
}

/// What a feature can read and change: the account's library, this window's browser state and
/// the app (accounts, session). Also published as the focused value `\.libraryContext`, so
/// menu bar commands (`CommandGroup`) can act on the frontmost window's selection.
@MainActor
struct LibraryContext {
    let app: AppModel
    let library: LibraryModel
    let browser: LibraryBrowser

    var engine: SyncEngine { library.engine }
    /// The selected items the view shows, in view order.
    var selectedItems: [ItemSnapshot] { browser.selectedItems }
}

/// One action on the selected items: a context menu entry and, while the grid has focus, a key.
@MainActor
struct LibraryCommand: Identifiable {
    let id: String
    let title: String
    var systemImage: String?
    /// A key the grid handles while it has focus, for example `.init("f")` or `.init(.delete)`.
    var shortcut: LibraryShortcut?
    var destructive = false
    /// False for commands that work without a selection (Paste, New Collection).
    var needsSelection = true
    var isEnabled: ([ItemSnapshot]) -> Bool = { _ in true }
    let perform: ([ItemSnapshot]) -> Void
}

/// A key without Command, Option or Control (the grid's single-key shortcuts), or with them.
struct LibraryShortcut: Equatable, Sendable {
    enum Key: Equatable, Sendable {
        case character(Character)
        case delete
    }

    let key: Key
    var modifiers: NSEvent.ModifierFlags = []

    init(_ character: Character, modifiers: NSEvent.ModifierFlags = []) {
        key = .character(Character(character.lowercased()))
        self.modifiers = modifiers
    }

    init(_ key: Key, modifiers: NSEvent.ModifierFlags = []) {
        self.key = key
        self.modifiers = modifiers
    }

    static let relevant: NSEvent.ModifierFlags = [.command, .option, .control, .shift]

    func matches(_ event: NSEvent) -> Bool {
        guard event.modifierFlags.intersection(Self.relevant) == modifiers.intersection(Self.relevant) else {
            return false
        }
        switch key {
        case .delete:
            return [NSDeleteCharacter, NSBackspaceCharacter, NSDeleteFunctionKey].contains {
                event.charactersIgnoringModifiers?.unicodeScalars.first?.value == UInt32($0)
            }
        case let .character(character):
            return event.charactersIgnoringModifiers?.lowercased() == String(character)
        }
    }
}

/// A toolbar item from a feature, after the built-in items.
struct LibraryToolbarItem: Identifiable {
    let id: String
    let content: AnyView
}

/// The features that plug into the library window. Each later WP appends one line here.
enum LibraryFeatures {
    @MainActor static let all: [any LibraryFeature] = [
        OrganizeFeature(),  // WP-2.3
        TrashFeature(),  // WP-2.3
        TrackListingFeature(),  // WP-3.10: before Import, which gets the URLs that are not listings
        ImportFeature(),  // WP-2.8
        StatusFeature(),  // WP-2.9
        OfflineFeature(),  // WP-2.9
        ShelfFeature(),  // WP-2.12
        CollectionsFeature(),  // WP-2.4
        InspectorFeature(),  // WP-2.2
        TagsFeature(),  // WP-2.6
        SearchFeature(),  // WP-2.7
        NotesFeature(),  // WP-2.5
        TranscriptFeature(),  // WP-4.4
        RefreshFeature(),  // WP-3.3
        ItemsFeature(),  // WP-3.6
        ReaderFeature(),  // WP-4.2
        RemindersFeature(),  // WP-3.4
        ExportFeature(),  // WP-2.10
        AuctionsFeature(),  // WP-6.5
        PlanFeature(),  // WP-7.3: the priority list, Research and Add to Priority List
        PinsFeature(),  // WP-9.6
    ]
}

extension FocusedValues {
    /// The frontmost library window's context, for menu bar commands.
    @Entry var libraryContext: LibraryContext?
}
