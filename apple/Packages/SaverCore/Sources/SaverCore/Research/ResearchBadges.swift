import Foundation
import GRDB
import Observation

/// The label next to an item or lot everywhere it shows (SHOP-11): from the target's newest report.
public struct ResearchBadge: Equatable, Sendable {
    public enum State: Equatable, Sendable {
        case running
        case done(label: String)
        /// Failed, or running for more than `ResearchBadges.staleAfter`.
        case failed(reason: String)
    }

    public var reportID: EntityID
    public var kind: String
    public var state: State
}

/// The research labels of one account, read in one query and again when reports change, so every
/// card can show its label without a read of its own.
@MainActor
@Observable
public final class ResearchBadges {
    /// A report still running after this long did not finish (its device quit mid-stream).
    public static let staleAfter: TimeInterval = 600

    public let engine: SyncEngine
    public private(set) var byTarget: [EntityID: ResearchBadge] = [:]
    @ObservationIgnored private var cancellable: AnyDatabaseCancellable?
    @ObservationIgnored let now: @Sendable () -> Date

    public init(engine: SyncEngine, now: @Sendable @escaping () -> Date = { Date() }) {
        self.engine = engine
        self.now = now
    }

    public func badge(for target: EntityID) -> ResearchBadge? { byTarget[target] }

    public func start() {
        guard cancellable == nil else { return }
        cancellable = DatabaseRegionObservation(tracking: [Table("research_reports")]).start(
            in: engine.store.pool, onError: { error in SaverLog.failure(.store, "research_observation_failed", error) },
            onChange: { [weak self] _ in Task { @MainActor in await self?.reload() } })
        Task { await reload() }
    }

    public func stop() {
        cancellable?.cancel()
        cancellable = nil
    }

    public func reload() async {
        let reports = (try? await engine.store.pool.read { db in
            try ResearchReport.filter(Column("deleted_at") == nil).order(Column("created_at")).fetchAll(db)
        }) ?? []
        byTarget = Self.badges(reports, now: now())
    }

    /// The newest report of each target decides its badge.
    public static func badges(_ reports: [ResearchReport], now: Date) -> [EntityID: ResearchBadge] {
        var out: [EntityID: (Date, ResearchBadge)] = [:]
        for report in reports {
            guard let target = report.itemId ?? report.lotId else { continue }
            if let current = out[target], current.0 > report.createdAt { continue }
            let state: ResearchBadge.State =
                switch report.status {
                case "done": .done(label: report.label ?? "")
                case "failed": .failed(reason: report.error ?? "unavailable")
                default:
                    now.timeIntervalSince(report.createdAt) > staleAfter ? .failed(reason: "not_finished") : .running
                }
            out[target] = (report.createdAt, ResearchBadge(reportID: report.id, kind: report.kind, state: state))
        }
        return out.mapValues(\.1)
    }
}
