import Foundation
import GRDB

/// What started a sync (`02` §4 pull triggers). Ordinary sync never uses silent pushes.
public enum SyncTrigger: Sendable, Equatable {
    case launch, foreground, timer, online, localChange
    /// A Realtime broadcast on `user:<uid>`; ignored when `seq` is not above the cursor.
    case broadcast(seq: Int64)
    /// A reminder wake push.
    case wakePush
    case retry
    /// The Realtime listener subscribed again after a gap (signed out, offline, channel closed):
    /// broadcasts sent in the gap were lost, so it syncs once.
    case resubscribed
}

extension SyncEngine {
    /// The running trigger loop: one consumer of `wake`, a timer and the Realtime listener.
    final class Triggers: Sendable {
        let wake: AsyncStream<SyncTrigger>.Continuation
        let tasks: [Task<Void, Never>]

        init(wake: AsyncStream<SyncTrigger>.Continuation, tasks: [Task<Void, Never>]) {
            self.wake = wake
            self.tasks = tasks
        }
    }

    /// Starts syncing on its own: now, on every trigger, every `interval` (the Mac timer; on iOS
    /// `BGAppRefreshTask` calls `trigger(.timer)`), and on Realtime broadcasts while started.
    /// A failed run retries with exponential backoff up to `maxBackoff`. A Realtime subscription
    /// that fails is tried again after `resubscribeDelay`. Call `stop()` before closing the store
    /// or switching accounts.
    public func start(
        interval: Duration = .seconds(300), maxBackoff: Duration = .seconds(300),
        resubscribeDelay: Duration = .seconds(30)
    ) {
        guard triggers == nil else { return }
        let (stream, wake) = AsyncStream<SyncTrigger>.makeStream(bufferingPolicy: .bufferingNewest(1))
        let loop = Task { [weak self] in
            var failures = 0
            for await reason in stream {
                guard let self, !Task.isCancelled else { return }
                let outcome = await self.runTriggered(reason)
                if case .networkError = outcome {
                    failures += 1
                    let delay = min(Double(1 << min(failures, 10)), maxBackoff.seconds)
                    Task {
                        try? await Task.sleep(for: .seconds(delay * Double.random(in: 0.8...1.2)))
                        wake.yield(.retry)
                    }
                } else {
                    failures = 0
                }
            }
        }
        let timer = Task {
            while !Task.isCancelled {
                try? await Task.sleep(for: interval)
                wake.yield(.timer)
            }
        }
        let realtime = Task { [weak self] in
            // The listener resubscribes after the channel closes (sign-in, token refresh, network).
            // The launch sync covers the time before the first subscription; after a failed one
            // or a closed channel, a sync catches up on the broadcasts nobody heard.
            var gap = false
            while !Task.isCancelled {
                guard let self, let feed = try? await self.transport.subscribeToChanges() else {
                    gap = true
                    try? await Task.sleep(for: resubscribeDelay)
                    continue
                }
                if gap { wake.yield(.resubscribed) }
                gap = true
                await withTaskCancellationHandler {
                    for await seq in feed.seqs { wake.yield(.broadcast(seq: seq)) }
                } onCancel: {
                    Task { await feed.cancel() }
                }
                try? await Task.sleep(for: .seconds(5))
            }
        }
        triggers = Triggers(wake: wake, tasks: [loop, timer, realtime])
        wake.yield(.launch)
    }

    /// Stops the triggers and waits for a running network operation to end, so the caller can
    /// close the store.
    public func stop() async {
        if let triggers {
            triggers.wake.finish()
            for task in triggers.tasks { task.cancel() }
            self.triggers = nil
        }
        await acquire()
        release()
    }

    /// App launch or foreground: sync now.
    public func foreground() { trigger(.foreground) }

    /// Starts a sync soon when the trigger loop runs; does nothing otherwise.
    public func trigger(_ reason: SyncTrigger) {
        triggers?.wake.yield(reason)
    }

    func runTriggered(_ reason: SyncTrigger) async -> SyncOutcome {
        // stop() may run between the loop's check and this call; its cancel is visible here.
        guard !Task.isCancelled else { return .completed }
        do {
            let synced: SyncOutcome
            // The stream keeps only the newest trigger, so a broadcast can replace a `.localChange`
            // that arrived during the previous run: with ops waiting, a broadcast pushes too.
            if case let .broadcast(seq) = reason, try !hasPushableOps() {
                guard seq > (try syncState().cursor) else { return .completed }
                synced = try await pull()
            } else {
                synced = try await sync()
            }
            // Then the blobs: queued uploads, the download queue, eviction.
            guard synced == .completed else { return synced }
            let uploaded = try await upload()
            guard uploaded == .completed else { return uploaded }
            return try await processDownloads()
        } catch {
            return .networkError("\(error)")
        }
    }

    /// Outbox ops a push would send (paused ops wait for the user).
    private func hasPushableOps() throws -> Bool {
        try dbRead { db in try OutboxEntry.filter(Column("paused") == nil).fetchCount(db) > 0 }
    }
}

extension Duration {
    var seconds: Double {
        let (seconds, attoseconds) = components
        return Double(seconds) + Double(attoseconds) / 1e18
    }
}
