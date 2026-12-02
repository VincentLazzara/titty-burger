import AppKit
import Observation
import SaverCore

/// The Mac refresh runner of the open account (WP-3.3, `05`): it checks the due auction items every
/// minute while the app runs, from the library window or the menu bar, with Firefox open or closed.
@MainActor
@Observable
final class RefreshService {
    static let shared = RefreshService()
    static let period: TimeInterval = 60

    private(set) var runner: RefreshRunner?
    @ObservationIgnored private var engine: () -> SyncEngine? = { nil }
    @ObservationIgnored private var timer: Timer?

    /// Watches the account of `model`, starts the timer and runs when the app becomes active.
    static func install(model: AppModel) {
        let service = shared
        service.engine = { [weak model] in model?.library?.engine }
        service.watch(model)
        service.timer = Timer.scheduledTimer(withTimeInterval: period, repeats: true) { _ in
            MainActor.assumeIsolated { _ = Task { await shared.runner?.runDue() } }
        }
        NotificationCenter.default.addObserver(
            forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { _ = Task { await shared.runner?.runDue() } }
        }
    }

    private func watch(_ model: AppModel) {
        withObservationTracking {
            _ = model.library
        } onChange: { [weak self, weak model] in
            Task { @MainActor in
                guard let self, let model else { return }
                self.accountChanged()
                self.watch(model)
            }
        }
        accountChanged()
    }

    private func accountChanged() {
        let engine = engine()
        guard engine?.userID != runner?.engine.userID else { return }
        runner = engine.flatMap(Self.makeRunner)
        if let runner { Task { await runner.runDue() } }
    }

    /// The runner of `engine`, made when needed; nil without the adapter bundle or a remote account.
    func runner(for engine: SyncEngine) -> RefreshRunner? {
        if let runner, runner.engine.userID == engine.userID { return runner }
        runner = Self.makeRunner(engine)
        return runner
    }

    private static func makeRunner(_ engine: SyncEngine) -> RefreshRunner? {
        guard let claimer = engine.refreshClaimer else { return nil }
        do {
            return RefreshRunner(engine: engine, bridge: try AdapterBridge(bundle: .main), claimer: claimer)
        } catch {
            SaverLog.failure(.capture, "adapter_bundle_missing", error)
            return nil
        }
    }
}
