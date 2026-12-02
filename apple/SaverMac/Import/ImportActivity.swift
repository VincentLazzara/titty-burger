import Observation

/// What the import strip shows: progress while inputs are saved, then the result until the user
/// dismisses it. A new import after a finished one replaces the old result.
@MainActor
@Observable
final class ImportActivity {
    static let shared = ImportActivity()

    private(set) var total = 0
    private(set) var done = 0
    private(set) var saved = 0
    private(set) var failures: [ImportFailure] = []
    private(set) var notPlaced = 0

    var isVisible: Bool { total > 0 }
    var isRunning: Bool { done < total }

    func begin(_ count: Int) {
        guard count > 0 else { return }
        if !isRunning { reset() }
        total += count
    }

    func record(_ step: ImportService.Step) {
        done += 1
        switch step {
        case let .saved(_, placed):
            saved += 1
            if !placed { notPlaced += 1 }
        case let .failed(failure):
            failures.append(failure)
        }
    }

    func dismiss() {
        if !isRunning { reset() }
    }

    private func reset() {
        total = 0
        done = 0
        saved = 0
        failures = []
        notPlaced = 0
    }
}
