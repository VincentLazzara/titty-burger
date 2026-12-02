import Foundation
import GRDB
import SaverCore

/// Calls `onChange` on the main actor after each commit that touches one of `tables`.
final class StoreRegionObserver: @unchecked Sendable {
    private let tables: [String]
    private let lock = NSLock()
    private var cancellable: AnyDatabaseCancellable?

    init(tables: [String]) {
        self.tables = tables
    }

    func start(in pool: DatabasePool, onChange: @escaping @MainActor @Sendable () -> Void) {
        let observation = DatabaseRegionObservation(tracking: tables.map { Table($0) })
        let cancellable = observation.start(
            in: pool, onError: { error in SaverLog.failure(.store, "observation_failed", error) },
            onChange: { _ in Task { @MainActor in onChange() } })
        lock.withLock { self.cancellable = cancellable }
    }

    func stop() {
        let cancellable = lock.withLock {
            defer { self.cancellable = nil }
            return self.cancellable
        }
        cancellable?.cancel()
    }
}
