import Foundation
import GRDB

/// Runs `ReminderScheduler.reschedule` for one account when it opens and after each change that can
/// move a notification: a pull (`sync_state.last_server_time`), a reminder, item, auction or
/// settings row. Changes within `delay` run once; runs never overlap. The apps make one per open
/// account; a wake push or a background refresh calls `rescheduleNow` itself.
@MainActor
public final class ReminderAutoScheduling {
    public let engine: SyncEngine
    private let scheduler: ReminderScheduler
    private let permission: @Sendable () async -> NotificationPermission
    private let delay: Duration
    private var cancellable: AnyDatabaseCancellable?
    private var pending: Task<Void, Never>?
    private var running: Task<Void, Never>?
    private var again = false

    public init(
        engine: SyncEngine, scheduler: ReminderScheduler,
        permission: @escaping @Sendable () async -> NotificationPermission, delay: Duration = .seconds(1)
    ) {
        self.engine = engine
        self.scheduler = scheduler
        self.permission = permission
        self.delay = delay
    }

    public func start() {
        guard cancellable == nil else { return }
        let regions: [any DatabaseRegionConvertible] = [
            Table("reminders"), Table("items"), Table("auction_details"), Table("user_settings"),
            Table("sync_state").select(Column("last_server_time")),
        ]
        cancellable = DatabaseRegionObservation(tracking: regions).start(
            in: engine.store.pool, onError: { error in SaverLog.failure(.reminders, "schedule_observation_failed", error) },
            onChange: { [weak self] _ in Task { @MainActor in self?.changed() } })
        changed()
    }

    public func stop() {
        cancellable?.cancel()
        cancellable = nil
        pending?.cancel()
        pending = nil
    }

    /// Reschedules now and returns when it is done (a run in progress finishes first).
    public func rescheduleNow() async {
        pending?.cancel()
        pending = nil
        await run()
    }

    private func changed() {
        pending?.cancel()
        let delay = delay
        pending = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            await self?.run()
        }
    }

    private func run() async {
        if let running {
            again = true
            await running.value
            return
        }
        let task = Task { [engine, scheduler, permission] in
            do {
                try await scheduler.reschedule(engine, permission: await permission())
            } catch {
                SaverLog.failure(.reminders, "reschedule_failed", error)
            }
        }
        running = task
        await task.value
        running = nil
        if again {
            again = false
            await run()
        }
    }
}
