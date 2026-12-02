import SaverCore
import SwiftUI

/// The main window when an account is open: sidebar, then the search bar, the pinned strip and
/// the grid (or a feature's view), with the opened item over them, then the optional inspector
/// (LIB-05 Rev 07, "Mac: sidebar → visual library → optional right inspector"). Features plug in
/// through `LibraryFeature`.
struct LibraryWindowView: View {
    @Environment(AppModel.self) private var app
    let library: LibraryModel
    @State private var browser: LibraryBrowser

    init(library: LibraryModel, browser: LibraryBrowser? = nil) {
        self.library = library
        _browser = State(initialValue: browser ?? LibraryBrowser(library: library))
    }

    private var features: [any LibraryFeature] { LibraryFeatures.all }

    /// Column widths. Each column's minimum and maximum are these constants, never the size of
    /// its content: a split view column whose minimum changes during a layout pass makes AppKit
    /// throw from `updateConstraintsIfNeeded`.
    enum Column {
        static let sidebar = (min: 170.0, ideal: 210.0, max: 300.0)
        static let inspector = (min: 300.0, ideal: 380.0, max: 640.0)
        /// The grid beside the inspector.
        static let content = 250.0
    }

    var body: some View {
        let context = LibraryContext(app: app, library: library, browser: browser)
        NavigationSplitView {
            LibrarySidebar(context: context)
                .columnFrame(minWidth: Column.sidebar.min)
                .navigationSplitViewColumnWidth(
                    min: Column.sidebar.min, ideal: Column.sidebar.ideal, max: Column.sidebar.max)
        } detail: {
            VStack(spacing: 0) {
                StatusBanners(app: app, library: library)  // WP-2.9
                detail(context)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .libraryImportTarget(context)  // WP-2.8
                ForEach(Array(features.enumerated()), id: \.offset) { _, feature in
                    if let accessory = feature.accessory(context) { accessory }
                }
            }
            .columnFrame(minWidth: Column.content)
            .navigationTitle(title)
            .inspector(isPresented: inspectorPresented) {
                ZStack { inspector(context) }
                    .columnFrame(minWidth: Column.inspector.min)
                    .inspectorColumnWidth(
                        min: Column.inspector.min, ideal: Column.inspector.ideal, max: Column.inspector.max)
            }
            // The inspector's split view sits in the detail column; pin that column too.
            .columnFrame(minWidth: Column.content + Column.inspector.min)
            .toolbar { toolbar(context) }
        }
        .focusedSceneValue(\.libraryContext, context)
    }

    private var title: String {
        switch browser.destination {
        case let .collection(id):
            library.contents.collections.first { $0.id == id }?.name ?? browser.destination.title
        case let .tag(norm):
            library.contents.tags.first { $0.norm == norm }?.display ?? browser.destination.title
        default:
            browser.destination.title
        }
    }

    private var inspectorPresented: Binding<Bool> {
        Binding(get: { browser.inspectorPresented && browser.opened == nil }, set: { if !$0 { browser.showsInspector = false } })
    }

    // MARK: - Detail

    @ViewBuilder private func detail(_ context: LibraryContext) -> some View {
        if let view = features.lazy.compactMap({ $0.destinationView(browser.destination, context: context) })
            .first
        {
            ZStack { view }
                .overlay { overlay(context) }
        } else {
            // WP-9.3: the search bar and the pinned strip above the grid; the opened item over it.
            let search = LibrarySearchModels.model(for: context)
            let pins = browser.pinnedItems
            VStack(spacing: 0) {
                SearchBar(model: search, context: context)
                    .frame(maxWidth: SearchBar.maxWidth)
                    .padding(.horizontal, 20)
                    .padding(.top, 14)
                    .padding(.bottom, 6)
                if PinRules.showsStrip(destination: browser.destination, searching: search.active, pins: pins.count) {
                    PinnedStrip(context: context, pins: pins)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                grid(context, searching: search.active)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .overlay { overlay(context) }
        }
    }

    /// The quick-note cell leads the grid of All, Inbox and Quick notes when nothing narrows it.
    private func showsComposer(searching: Bool) -> Bool {
        guard !searching, browser.mode == .grid else { return false }
        switch browser.destination {
        case .all, .inbox, .category(.quickNotes): return true
        default: return false
        }
    }

    @ViewBuilder private func grid(_ context: LibraryContext, searching: Bool) -> some View {
        let composer = showsComposer(searching: searching)
        if library.loaded && library.contents.items.isEmpty && !composer {
            ContentUnavailableView(
                "No items yet", systemImage: "photo.on.rectangle",
                description: Text("Items you save on any device appear here."))
        } else if library.loaded && browser.visibleItems.isEmpty && !composer {
            ContentUnavailableView {
                Label(title, systemImage: browser.destination.systemImage)
            } description: {
                Text(browser.narrowing == nil ? emptyText : String(localized: "No matches", table: "Library"))
            }
            .accessibilityIdentifier("library.empty")
        } else {
            LibraryGridView(context: context, showsComposer: composer)
                .id(library.engine.userID)
        }
    }

    @ViewBuilder private func overlay(_ context: LibraryContext) -> some View {
        if let id = browser.opened {
            if let item = browser.item(id) {
                ItemOverlay(item: item, context: context)
                    .transition(.opacity)
            } else {
                ItemDetailView(itemID: id, engine: library.engine)
                    .id(id)
                    .background(.background)
                    .onExitCommand { browser.closeOpened() }
            }
        }
    }

    private var emptyText: String {
        switch browser.destination {
        case .inbox: String(localized: "Items that are in no collection and not archived appear here.", table: "Library")
        case .trash: String(localized: "Trash is empty.", table: "Library")
        default: String(localized: "Nothing here yet.", table: "Library")
        }
    }

    // MARK: - Inspector

    @ViewBuilder private func inspector(_ context: LibraryContext) -> some View {
        let selected = browser.selectedItems
        if let view = features.lazy.compactMap({ $0.inspector(context) }).first {
            view
        } else if selected.count == 1, let item = selected.first {
            ItemDetailView(itemID: item.id, engine: library.engine)
                .id(item.id)
        } else if !selected.isEmpty {
            ContentUnavailableView(
                String(localized: "\(selected.count) items selected", table: "Library"),
                systemImage: "square.stack")
            .accessibilityIdentifier("inspector.multiple")
        }
    }

    // MARK: - Toolbar

    @ToolbarContentBuilder private func toolbar(_ context: LibraryContext) -> some ToolbarContent {
        ToolbarItem(placement: .navigation) {
            if browser.opened != nil {
                Button {
                    browser.closeOpened()
                } label: {
                    Label(String(localized: "Back", table: "Library"), systemImage: "chevron.backward")
                }
                .keyboardShortcut("[", modifiers: .command)
                .accessibilityIdentifier("toolbar.back")
            }
        }
        ToolbarItemGroup(placement: .primaryAction) {
            LayoutControls(browser: browser)
            if let downloads = library.downloads {
                ProgressView(value: fraction(downloads))
                    .frame(width: 80)
                    .help(Text("Downloading \(downloads.remaining) files"))
            }
            AccountMenu()
            Button {
                browser.showsInspector.toggle()
            } label: {
                Label(String(localized: "Inspector", table: "Library"), systemImage: "sidebar.trailing")
            }
            .help(String(localized: "Show or hide the inspector", table: "Library"))
            .keyboardShortcut("i", modifiers: [.command, .option])
            .accessibilityIdentifier("toolbar.inspector")
        }
        ToolbarItemGroup(placement: .primaryAction) {
            ForEach(features.flatMap { $0.toolbarItems(context) }) { $0.content }
        }
    }

    private func fraction(_ progress: DownloadProgress) -> Double? {
        progress.bytesExpected > 0 ? min(1, Double(progress.bytesReceived) / Double(progress.bytesExpected)) : nil
    }
}

/// Grid or list, and the thumbnail size in grid mode (LIB-05).
private struct LayoutControls: View {
    @Bindable var browser: LibraryBrowser

    var body: some View {
        if browser.mode == .grid {
            // WP-9.4: five densities, from many small cards to a few large ones.
            Slider(
                value: Binding(
                    get: { Double(CardDensity.step(nearest: browser.thumbnailSize)) },
                    set: { browser.thumbnailSize = CardDensity.width(Int($0.rounded())) }),
                in: 0...Double(CardDensity.widths.count - 1), step: 1
            )
            .frame(width: 110)
            .help(String(localized: "Thumbnail size", table: "Library"))
            .accessibilityLabel(String(localized: "Thumbnail size", table: "Library"))
            .accessibilityIdentifier("toolbar.thumbnailSize")
        }
        Picker(String(localized: "Layout", table: "Library"), selection: $browser.mode) {
            Label(String(localized: "Grid", table: "Library"), systemImage: "square.grid.2x2")
                .tag(GridLayout.Mode.grid)
            Label(String(localized: "List", table: "Library"), systemImage: "list.bullet")
                .tag(GridLayout.Mode.list)
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .help(String(localized: "Grid or list", table: "Library"))
        .accessibilityIdentifier("toolbar.layout")
    }
}

extension View {
    /// A split view column's root: a fixed minimum size, whatever the content asks for.
    fileprivate func columnFrame(minWidth: Double) -> some View {
        frame(minWidth: minWidth, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
    }
}
