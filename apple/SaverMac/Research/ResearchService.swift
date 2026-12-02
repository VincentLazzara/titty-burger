import Observation
import SaverCore

/// Research on this Mac (WP-7.3): the labels of the open account for every card, and the runs that
/// are streaming now with their last status.
@MainActor
@Observable
final class ResearchService {
    static let shared = ResearchService()

    private(set) var badges: ResearchBadges?
    /// Targets with a run in progress here, with the phase to show.
    private(set) var running: [EntityID: String] = [:]
    private(set) var lastError: [EntityID: String] = [:]
    @ObservationIgnored private var runner: ResearchRunner?

    func badges(for engine: SyncEngine) -> ResearchBadges {
        if let badges, badges.engine.userID == engine.userID { return badges }
        badges?.stop()
        let made = ResearchBadges(engine: engine)
        made.start()
        badges = made
        runner = engine.assistantClient.map { ResearchRunner(engine: engine, client: $0) }
        running = [:]
        return made
    }

    /// The label of `target`; nil until `badges(for:)` ran for the account (views call it in `.task`).
    func badge(_ target: EntityID, engine: SyncEngine) -> ResearchBadge? {
        guard let badges, badges.engine.userID == engine.userID else { return nil }
        return badges.badge(for: target)
    }

    func available(for engine: SyncEngine) -> Bool { engine.assistantClient != nil }

    func start(_ target: ResearchRunner.Target, kind: String? = nil, effort: String? = nil, engine: SyncEngine) {
        _ = badges(for: engine)
        guard let runner, running[target.id] == nil else { return }
        running[target.id] = ResearchText.researching
        lastError[target.id] = nil
        Task {
            do {
                try await runner.start(target, kind: kind, effort: effort) { status in
                    let phase = status["phase"]?.stringValue
                    Task { @MainActor in
                        ResearchService.shared.running[target.id] =
                            phase == "searching" ? ResearchText.searching : ResearchText.writing
                    }
                }
            } catch {
                lastError[target.id] =
                    (error as? AssistantError) == .budgetExhausted ? "budget_exhausted" : "failed"
            }
            running[target.id] = nil
        }
    }
}
