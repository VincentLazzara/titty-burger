import AppKit
import SaverCore
import SwiftUI
import WebKit

/// WP-4.2 in the library window: Return or double-click on an article, or on a bookmark made
/// available for reading, opens the reader: the readable column with the item's note beside it.
struct ReaderFeature: LibraryFeature {
    var openedViewEditsNote: Bool { true }

    func openedView(_ item: ItemSnapshot, context: LibraryContext) -> AnyView? {
        let readable = item.item.type == .article || context.library.contents.readable.contains(item.id)
        guard readable, item.item.type != .video else { return nil }
        return AnyView(
            MacReaderView(item: item, engine: context.engine, app: context.app, close: { context.browser.closeOpened() })
                .id(item.id))
    }
}

/// The reader: state line, the article in a web view (page JavaScript off, images from the local
/// cache only) and the note in a column beside it (LIB-09).
struct MacReaderView: View {
    let item: ItemSnapshot
    let engine: SyncEngine
    let app: AppModel
    let close: () -> Void
    @State private var model: ReaderModel
    @State private var web = ReaderWebController(openExternal: { NSWorkspace.shared.open($0) })

    init(item: ItemSnapshot, engine: SyncEngine, app: AppModel, close: @escaping () -> Void) {
        self.item = item
        self.engine = engine
        self.app = app
        self.close = close
        _model = State(initialValue: ReaderModel(itemID: item.id, engine: engine))
    }

    var body: some View {
        HSplitView {
            VStack(spacing: 0) {
                header
                Divider()
                content
            }
            .frame(minWidth: 420, maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
            VStack(alignment: .leading, spacing: 8) {
                Text(String(localized: "Note", table: "Reader")).font(.headline)
                NoteSection(itemID: item.id, engine: engine, style: .document)
            }
            .padding(16)
            .frame(minWidth: 220, idealWidth: 300, maxWidth: 480, minHeight: 0, maxHeight: .infinity, alignment: .topLeading)
            .accessibilityIdentifier("reader.note")
        }
        .onAppear {
            model.start()
            model.reload(download: true)
        }
        .onDisappear { model.stop() }
        .onChange(of: app.online) { model.reload(download: true) }
        .onExitCommand(perform: close)
    }

    private var header: some View {
        HStack(spacing: 12) {
            if let label = model.label {
                Label(label.title, systemImage: label.systemImage)
                    .foregroundStyle(label.isReady ? .primary : .secondary)
                    .accessibilityIdentifier("reader.label")
                if case let .couldNotArchive(_, canRetry, retrying) = label, canRetry {
                    Button(String(localized: "Retry", table: "Reader")) { Task { await model.retry() } }
                        .disabled(retrying)
                        .help(
                            retrying
                                ? String(localized: "Saver tries again when it syncs.", table: "Reader")
                                : String(localized: "Make the offline copy again", table: "Reader"))
                        .accessibilityIdentifier("reader.retry")
                }
            }
            Spacer()
            if let raw = item.item.sourceUrl, let url = URL(string: raw) {
                Link(destination: url) {
                    Label(item.item.sourceDomain ?? raw, systemImage: "safari")
                }
                .lineLimit(1)
                .help(String(localized: "Open the source page in your browser", table: "Reader"))
                .accessibilityIdentifier("reader.source")
            }
        }
        .font(.callout)
        .padding(.horizontal, 16)
        .padding(.vertical, 10)
    }

    @ViewBuilder private var content: some View {
        if let article = model.article {
            ReaderWebColumn(
                controller: web, page: ReaderPage.html(article: article, title: item.title, style: .mac),
                images: article.images
            )
            .accessibilityIdentifier("reader.web")
        } else if let label = model.label {
            ContentUnavailableView {
                Label(label.title, systemImage: label.systemImage)
            } description: {
                Text(label.detail)
            }
            .accessibilityIdentifier("reader.unavailable")
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

/// The reader's web view in SwiftUI. The controller keeps the page that is shown, so an update
/// with the same page does not load again.
struct ReaderWebColumn: NSViewRepresentable {
    let controller: ReaderWebController
    let page: String
    let images: [EntityID: ReaderImage]

    func makeNSView(context: Context) -> WKWebView { controller.webView }

    func updateNSView(_ view: WKWebView, context: Context) {
        controller.show(page, images: images)
    }
}

extension ReaderLabel {
    var title: String {
        switch self {
        case .linkSaved: String(localized: "Link saved", table: "Reader")
        case .preparing: String(localized: "Preparing offline copy", table: "Reader")
        case .availableOffline: String(localized: "Available offline", table: "Reader")
        case .couldNotArchive: String(localized: "Could not archive", table: "Reader")
        case .needsConnection: String(localized: "Needs a connection", table: "Reader")
        case .downloading: String(localized: "Downloading…", table: "Reader")
        }
    }

    var systemImage: String {
        switch self {
        case .linkSaved: "link"
        case .preparing: "hourglass"
        case .availableOffline: "checkmark.circle"
        case .couldNotArchive: "exclamationmark.triangle"
        case .needsConnection: "wifi.slash"
        case .downloading: "arrow.down.circle"
        }
    }

    /// The explanation when the article cannot show.
    var detail: String {
        switch self {
        case .linkSaved:
            String(localized: "Saver has the link. The offline copy has not started yet.", table: "Reader")
        case .preparing:
            String(localized: "Saver is making an offline copy of this page. The article shows here when it is ready.", table: "Reader")
        case .availableOffline:
            ""
        case let .couldNotArchive(reason, _, retrying):
            retrying
                ? String(localized: "Saver tries again when it syncs.", table: "Reader")
                : reason ?? String(localized: "Saver could not make an offline copy of this page.", table: "Reader")
        case .needsConnection:
            String(localized: "This article is not on this Mac yet. Connect to the internet to download it.", table: "Reader")
        case .downloading:
            String(localized: "The article is downloading to this Mac.", table: "Reader")
        }
    }
}
