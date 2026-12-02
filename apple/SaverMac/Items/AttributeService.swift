import Observation
import SaverCore

/// Suggested attributes on this Mac (WP-6.4): one `AttributeTagger` per account. New lots of a
/// catalog read are suggested as each page is written; items and lots on request.
@MainActor
@Observable
final class AttributeService {
    static let shared = AttributeService()
    private var tagger: AttributeTagger?
    @ObservationIgnored private var userID: EntityID?

    /// Suggests attributes for the new lots of each catalog page.
    static func install() {
        CatalogRefreshService.shared.onLotsCommitted = { engine, _, lots in
            await shared.suggest(lots: lots, engine: engine, force: false)
        }
    }

    func unavailable(for engine: SyncEngine) -> Bool { engine.assistantClient == nil }

    private func tagger(for engine: SyncEngine) -> AttributeTagger? {
        if let tagger, userID == engine.userID { return tagger }
        guard let client = engine.assistantClient else { return nil }
        tagger = AttributeTagger(engine: engine, client: client)
        userID = engine.userID
        return tagger
    }

    func suggest(lots: [EntityID], engine: SyncEngine, force: Bool) async {
        guard let tagger = tagger(for: engine) else { return }
        await tagger.tagLots(lots, force: force)
    }

    /// Nil when it worked; else the text to show.
    func suggest(item: EntityID, engine: SyncEngine) async -> String? {
        guard let tagger = tagger(for: engine) else { return AttributeText.signIn }
        do {
            try await tagger.tagItem(item)
            return nil
        } catch AssistantError.budgetExhausted {
            return AttributeText.budgetExhausted
        } catch {
            return AttributeText.failed
        }
    }
}
