import SaverCore
import SwiftUI

/// WP-4.4 in the library window (READ-03): Return or double-click on a saved video opens its text
/// version, grouped into paragraphs with timestamps that link to the moment in the source.
struct TranscriptFeature: LibraryFeature {
    func openedView(_ item: ItemSnapshot, context: LibraryContext) -> AnyView? {
        guard item.item.type == .video else { return nil }
        return AnyView(
            TranscriptView(
                model: TranscriptModel(
                    itemID: item.id, sourceURL: item.item.sourceUrl.flatMap(URL.init(string:)), engine: context.engine),
                title: item.title, sync: item.status.syncText, close: { context.browser.closeOpened() }
            )
            .id(item.id))
    }
}
