import Carbon.HIToolbox
import Foundation
import Observation
import SaverCore

/// Why a shortcut cannot be used. Shown next to the shortcut in the Shortcuts window.
enum ShortcutProblem: Equatable, Sendable {
    case needsModifier
    case usedBySaver(CaptureAction)
    case usedByMacOS
    case usedByOtherApp
    case failed(OSStatus)

    var logName: String {
        switch self {
        case .needsModifier: "needs_modifier"
        case .usedBySaver: "used_by_saver"
        case .usedByMacOS: "used_by_macos"
        case .usedByOtherApp: "used_by_other_app"
        case .failed: "failed"
        }
    }

    var message: String {
        switch self {
        case .needsModifier:
            String(
                localized: "Use at least one of Command, Option or Control. You can use F1 to F20 without them.",
                table: "Hotkeys")
        case let .usedBySaver(action):
            String(localized: "Saver already uses this shortcut for \(action.title).", table: "Hotkeys")
        case .usedByMacOS:
            String(
                localized:
                    "macOS uses this shortcut. Choose another one, or turn it off in System Settings > Keyboard > Keyboard Shortcuts.",
                table: "Hotkeys")
        case .usedByOtherApp:
            String(localized: "Another app uses this shortcut. Choose another one.", table: "Hotkeys")
        case let .failed(status):
            String(localized: "Saver cannot use this shortcut (error \(Int(status))). Choose another one.", table: "Hotkeys")
        }
    }
}

/// The global shortcuts of this Mac: registration at launch, remapping, the conflict checks
/// and "Test shortcut". A press runs the action's capture through `commands`.
@MainActor
@Observable
final class HotkeyCenter {
    enum State: Equatable {
        /// The user turned the shortcut off.
        case off
        case active(Shortcut)
        case unavailable(Shortcut, ShortcutProblem)
    }

    enum TestState: Equatable {
        case idle
        case waiting(CaptureAction)
        case received(CaptureAction)
        case notReceived(CaptureAction)
    }

    private(set) var states: [CaptureAction: State] = [:]
    private(set) var test: TestState = .idle
    private(set) var suspended = false
    let commands: CaptureCommands

    private let store: ShortcutStore
    private let hotkeys = CarbonHotkeys()
    private let isSystemShortcut: (Shortcut) -> Bool
    private let testTimeout: Duration
    private var ids: [CaptureAction: UInt32] = [:]
    private var testTask: Task<Void, Never>?

    init(
        store: ShortcutStore = ShortcutStore(), commands: CaptureCommands = CaptureCommands(),
        isSystemShortcut: @escaping (Shortcut) -> Bool = SystemShortcuts.contains,
        testTimeout: Duration = .seconds(10)
    ) {
        self.store = store
        self.commands = commands
        self.isSystemShortcut = isSystemShortcut
        self.testTimeout = testTimeout
        hotkeys.onPress = { [weak self] id in self?.pressed(id) }
    }

    /// The app's center, created and registered when the menu bar item appears at launch.
    /// Hosted unit tests run inside the app, so it registers nothing then.
    static let live: HotkeyCenter = {
        let center = HotkeyCenter()
        if !AppEnvironment.isHostingUnitTests { center.registerAll() }
        return center
    }()

    func state(of action: CaptureAction) -> State { states[action] ?? .off }

    func isDefault(_ action: CaptureAction) -> Bool { store.isDefault(action) }

    /// The shortcut a menu shows for the action, when the shortcut works.
    func menuShortcut(for action: CaptureAction) -> Shortcut? {
        if case let .active(shortcut) = state(of: action) { return shortcut }
        return nil
    }

    var hasUnavailable: Bool {
        states.values.contains { if case .unavailable = $0 { true } else { false } }
    }

    // MARK: - Registration

    /// Registers the stored shortcuts again, for example after recording.
    func registerAll() {
        unregisterAll()
        suspended = false
        for action in CaptureAction.allCases {
            states[action] = register(action, store.shortcut(for: action))
        }
    }

    /// Saves `shortcut` for `action` if it can be used. On a problem nothing changes.
    @discardableResult
    func remap(_ action: CaptureAction, to shortcut: Shortcut) -> ShortcutProblem? {
        let problem = apply(action, shortcut)
        if problem == nil { store.set(shortcut, for: action) }
        log(action, problem)
        return problem
    }

    @discardableResult
    func resetToDefault(_ action: CaptureAction) -> ShortcutProblem? {
        let problem = apply(action, action.defaultShortcut)
        if problem == nil { store.reset(action) }
        log(action, problem)
        return problem
    }

    func turnOff(_ action: CaptureAction) {
        endTest()
        if let id = ids.removeValue(forKey: action) { hotkeys.unregister(id) }
        store.set(nil, for: action)
        states[action] = .off
    }

    /// While the recorder listens, the shortcuts are released so their keys reach it.
    func suspend() {
        endTest()
        unregisterAll()
        suspended = true
    }

    func resume() {
        guard suspended else { return }
        registerAll()
    }

    /// Releases every shortcut and the event handler.
    func invalidate() {
        endTest()
        unregisterAll()
        hotkeys.onPress = nil
    }

    private func apply(_ action: CaptureAction, _ shortcut: Shortcut) -> ShortcutProblem? {
        resume()
        endTest()
        guard shortcut.hasRequiredModifier else { return .needsModifier }
        if let other = CaptureAction.allCases.first(where: { $0 != action && store.shortcut(for: $0) == shortcut }) {
            return .usedBySaver(other)
        }
        if isSystemShortcut(shortcut) { return .usedByMacOS }
        if state(of: action) == .active(shortcut) { return nil }
        // The new registration comes first, so a failure leaves the old one in place.
        switch hotkeys.register(shortcut) {
        case let .success(id):
            if let old = ids[action] { hotkeys.unregister(old) }
            ids[action] = id
            states[action] = .active(shortcut)
            return nil
        case .failure(.taken):
            return .usedByOtherApp
        case let .failure(.failed(status)):
            return .failed(status)
        }
    }

    private func register(_ action: CaptureAction, _ shortcut: Shortcut?) -> State {
        guard let shortcut else { return .off }
        // Registration succeeds for a macOS shortcut, but macOS keeps the key.
        if isSystemShortcut(shortcut) { return .unavailable(shortcut, .usedByMacOS) }
        switch hotkeys.register(shortcut) {
        case let .success(id):
            ids[action] = id
            return .active(shortcut)
        case .failure(.taken):
            return .unavailable(shortcut, .usedByOtherApp)
        case let .failure(.failed(status)):
            return .unavailable(shortcut, .failed(status))
        }
    }

    private func unregisterAll() {
        ids.values.forEach(hotkeys.unregister)
        ids.removeAll()
    }

    private func log(_ action: CaptureAction, _ problem: ShortcutProblem?) {
        SaverLog.log(
            .info, .capture, problem == nil ? "hotkey_remapped" : "hotkey_rejected",
            ["action": .string(action.rawValue), "problem": .string(problem?.logName ?? "none")])
    }

    // MARK: - Presses and "Test shortcut"

    /// Waits for the next press of the action's shortcut; that press does not run the capture.
    func beginTest(_ action: CaptureAction) {
        guard case .active = state(of: action) else { return }
        testTask?.cancel()
        test = .waiting(action)
        let timeout = testTimeout
        testTask = Task { [weak self] in
            try? await Task.sleep(for: timeout)
            guard !Task.isCancelled, let self, self.test == .waiting(action) else { return }
            self.test = .notReceived(action)
        }
    }

    func endTest() {
        testTask?.cancel()
        testTask = nil
        test = .idle
    }

    func eventID(for action: CaptureAction) -> EventHotKeyID? {
        ids[action].map(hotkeys.eventID)
    }

    private func pressed(_ id: UInt32) {
        guard let action = ids.first(where: { $0.value == id })?.key else { return }
        if case let .waiting(testing) = test {
            if testing == action {
                testTask?.cancel()
                test = .received(action)
            }
            return
        }
        SaverLog.log(.info, .capture, "hotkey_pressed", ["action": .string(action.rawValue)])
        commands.perform(action)
    }
}
