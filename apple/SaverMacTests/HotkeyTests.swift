import AppKit
import Carbon.HIToolbox
import ServiceManagement
import XCTest

@testable import SaverMac

/// WP-2.21: global shortcuts through Carbon. Registration and presses; an exclusive conflict
/// reports its message; a macOS shortcut is detected (the real `CopySymbolicHotKeys` list);
/// remaps persist per Mac; "Test shortcut"; the recorder releases the shortcuts.
///
/// Tests use ⌃⌥⇧⌘ combinations that no other app is expected to hold, never the DEC-05
/// defaults, which a running Saver may hold. "Another app" is an exclusive Carbon registration
/// in this process: macOS answers it the same way as one in another process (checked on
/// macOS 27.0, 2026-10-05).
@MainActor
final class HotkeyTests: XCTestCase {
    private static let hyper = UInt32(cmdKey | shiftKey | optionKey | controlKey)
    private let hyperJ = Shortcut(keyCode: UInt32(kVK_ANSI_J), modifiers: hyper)
    private let hyperK = Shortcut(keyCode: UInt32(kVK_ANSI_K), modifiers: hyper)
    private let hyperL = Shortcut(keyCode: UInt32(kVK_ANSI_L), modifiers: hyper)
    private let hyperM = Shortcut(keyCode: UInt32(kVK_ANSI_M), modifiers: hyper)
    private let hyperU = Shortcut(keyCode: UInt32(kVK_ANSI_U), modifiers: hyper)

    private var suiteName: String!
    private var defaults: UserDefaults!
    private var store: ShortcutStore!
    private var centers: [HotkeyCenter] = []
    private var foreign: [EventHotKeyRef] = []

    override func setUp() async throws {
        suiteName = "HotkeyTests-\(UUID().uuidString)"
        defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        store = ShortcutStore(defaults: defaults)
        // Every test sets its own shortcuts, so no test registers a default.
        store.set(hyperJ, for: .snip)
        store.set(hyperK, for: .quickNote)
        store.set(nil, for: .quickCapture)
    }

    override func tearDown() async throws {
        centers.forEach { $0.invalidate() }
        centers.removeAll()
        foreign.forEach { _ = UnregisterEventHotKey($0) }
        foreign.removeAll()
        defaults.removePersistentDomain(forName: suiteName)
    }

    // MARK: - Registration

    func testRegistrationIsExclusiveAndAPressRunsTheCapture() throws {
        let center = makeCenter()
        var snips = 0
        center.commands.setHandler(.snip) { snips += 1 }
        center.registerAll()

        XCTAssertEqual(center.state(of: .snip), .active(hyperJ))
        XCTAssertEqual(center.state(of: .quickNote), .active(hyperK))
        XCTAssertEqual(center.state(of: .quickCapture), .off)
        XCTAssertFalse(center.hasUnavailable)
        XCTAssertEqual(center.menuShortcut(for: .snip), hyperJ)

        // Exclusive: nobody else can register the combination now.
        XCTAssertEqual(foreignRegistration(hyperJ), OSStatus(eventHotKeyExistsErr))

        try press(XCTUnwrap(center.eventID(for: .snip)))
        XCTAssertEqual(snips, 1)
        // An action without a handler (its feature is not built) does nothing.
        XCTAssertFalse(center.commands.isAvailable(.quickNote))
        try press(XCTUnwrap(center.eventID(for: .quickNote)))
        XCTAssertEqual(snips, 1)
    }

    func testDefaultsAreDEC05() {
        let controlShift = UInt32(controlKey | shiftKey)
        XCTAssertEqual(CaptureAction.snip.defaultShortcut, Shortcut(keyCode: UInt32(kVK_ANSI_4), modifiers: controlShift))
        XCTAssertEqual(
            CaptureAction.quickNote.defaultShortcut, Shortcut(keyCode: UInt32(kVK_ANSI_N), modifiers: controlShift))
        XCTAssertEqual(
            CaptureAction.quickCapture.defaultShortcut, Shortcut(keyCode: UInt32(kVK_ANSI_S), modifiers: controlShift))
        let fresh = ShortcutStore(defaults: UserDefaults(suiteName: "\(suiteName!)-fresh")!)
        defer { fresh.defaults.removePersistentDomain(forName: "\(suiteName!)-fresh") }
        for action in CaptureAction.allCases {
            XCTAssertEqual(fresh.shortcut(for: action), action.defaultShortcut)
            XCTAssertTrue(fresh.isDefault(action))
        }
        XCTAssertTrue(CaptureAction.snip.defaultShortcut.displayString.hasPrefix("⌃⇧"))
    }

    // MARK: - Conflicts

    func testExclusiveConflictReportsTheMessage() throws {
        XCTAssertEqual(foreignRegistration(hyperL), noErr)
        let center = makeCenter()
        var snips = 0
        center.commands.setHandler(.snip) { snips += 1 }
        center.registerAll()

        let problem = center.remap(.snip, to: hyperL)
        XCTAssertEqual(problem, .usedByOtherApp)
        XCTAssertEqual(problem?.message, "Another app uses this shortcut. Choose another one.")
        // Nothing changed: the old shortcut is still saved, registered and working.
        XCTAssertEqual(store.shortcut(for: .snip), hyperJ)
        XCTAssertEqual(center.state(of: .snip), .active(hyperJ))
        try press(XCTUnwrap(center.eventID(for: .snip)))
        XCTAssertEqual(snips, 1)

        // A saved shortcut that another app took is shown as not working, with the message.
        store.set(hyperL, for: .quickNote)
        center.registerAll()
        XCTAssertEqual(center.state(of: .quickNote), .unavailable(hyperL, .usedByOtherApp))
        XCTAssertTrue(center.hasUnavailable)
        XCTAssertNil(center.menuShortcut(for: .quickNote))
    }

    func testSystemShortcutIsDetected() throws {
        // The live list: macOS returns entries, and an enabled one is found.
        let entries = SystemShortcuts.entries()
        XCTAssertFalse(entries.isEmpty, "CopySymbolicHotKeys returned nothing")
        let system = try XCTUnwrap(
            SystemShortcuts.shortcuts(from: entries).sorted { ($0.keyCode, $0.modifiers) < ($1.keyCode, $1.modifiers) }
                .first { $0.hasRequiredModifier },
            "no enabled macOS shortcut with a modifier")
        XCTAssertTrue(SystemShortcuts.contains(system))

        let center = makeCenter(isSystemShortcut: SystemShortcuts.contains)
        center.registerAll()
        let problem = center.remap(.snip, to: system)
        XCTAssertEqual(problem, .usedByMacOS)
        XCTAssertTrue(problem?.message.contains("System Settings > Keyboard > Keyboard Shortcuts") == true)
        XCTAssertEqual(center.state(of: .snip), .active(hyperJ))
        XCTAssertEqual(store.shortcut(for: .snip), hyperJ)
    }

    func testSymbolicHotKeyEntriesAreReadLikeMacOSWritesThem() {
        let fnBit = 0x20000
        let entries: [[String: Any]] = [
            // ⌘⇧4 with the fn bit macOS adds to some entries.
            [
                kHISymbolicHotKeyCode as String: kVK_ANSI_4, kHISymbolicHotKeyModifiers as String: cmdKey | shiftKey | fnBit,
                kHISymbolicHotKeyEnabled as String: true,
            ],
            // Turned off in System Settings: free to use.
            [
                kHISymbolicHotKeyCode as String: kVK_ANSI_X, kHISymbolicHotKeyModifiers as String: controlKey | optionKey,
                kHISymbolicHotKeyEnabled as String: false,
            ],
            // A character entry without a key code.
            [
                kHISymbolicHotKeyCode as String: 0xFFFF, kHISymbolicHotKeyModifiers as String: cmdKey,
                kHISymbolicHotKeyEnabled as String: true,
            ],
        ]
        XCTAssertEqual(
            SystemShortcuts.shortcuts(from: entries),
            [Shortcut(keyCode: UInt32(kVK_ANSI_4), modifiers: UInt32(cmdKey | shiftKey))])
    }

    func testSavedMacOSShortcutIsNotRegistered() {
        let center = makeCenter(isSystemShortcut: { [hyperJ] in $0 == hyperJ })
        center.registerAll()
        XCTAssertEqual(center.state(of: .snip), .unavailable(hyperJ, .usedByMacOS))
        // Not held: an exclusive registration by someone else succeeds.
        XCTAssertEqual(foreignRegistration(hyperJ), noErr)
    }

    func testOwnShortcutsAndModifiersAreChecked() {
        let center = makeCenter()
        center.registerAll()
        let duplicate = center.remap(.quickNote, to: hyperJ)
        XCTAssertEqual(duplicate, .usedBySaver(.snip))
        XCTAssertEqual(duplicate?.message, "Saver already uses this shortcut for Snip.")
        XCTAssertEqual(
            center.remap(.snip, to: Shortcut(keyCode: UInt32(kVK_ANSI_J), modifiers: UInt32(shiftKey))), .needsModifier)
        XCTAssertEqual(store.shortcut(for: .snip), hyperJ)
        // A function key needs no modifier.
        XCTAssertTrue(Shortcut(keyCode: UInt32(kVK_F19), modifiers: 0).hasRequiredModifier)
    }

    // MARK: - Persistence

    func testRemapsPersist() throws {
        let first = makeCenter()
        first.registerAll()
        XCTAssertNil(first.remap(.snip, to: hyperM))
        XCTAssertNil(first.remap(.quickCapture, to: hyperU))
        first.turnOff(.quickNote)
        XCTAssertEqual(foreignRegistration(hyperJ), noErr, "the old shortcut is released")
        // The first center releases its shortcuts, as the app does when it quits.
        first.invalidate()

        let second = makeCenter()
        second.registerAll()
        XCTAssertEqual(second.state(of: .snip), .active(hyperM))
        XCTAssertEqual(second.state(of: .quickNote), .off)
        XCTAssertEqual(second.state(of: .quickCapture), .active(hyperU))
        XCTAssertFalse(second.isDefault(.snip))

        // Stored in this Mac's defaults, not in the synced settings.
        XCTAssertNotNil(defaults.data(forKey: ShortcutStore.key(.snip)))
        let decoded = try JSONDecoder().decode(
            [String: Shortcut?].self, from: XCTUnwrap(defaults.data(forKey: ShortcutStore.key(.snip))))
        XCTAssertEqual(decoded["shortcut"], .some(hyperM))
    }

    // MARK: - "Test shortcut" and the recorder

    func testTestShortcutReceivesThePressWithoutRunningTheCapture() async throws {
        let center = makeCenter(testTimeout: .milliseconds(200))
        var snips = 0
        center.commands.setHandler(.snip) { snips += 1 }
        center.registerAll()

        center.beginTest(.snip)
        XCTAssertEqual(center.test, .waiting(.snip))
        try press(XCTUnwrap(center.eventID(for: .snip)))
        XCTAssertEqual(center.test, .received(.snip))
        XCTAssertEqual(snips, 0)

        // No press: after the timeout the window says another app probably has it.
        center.beginTest(.quickNote)
        try await Task.sleep(for: .milliseconds(600))
        XCTAssertEqual(center.test, .notReceived(.quickNote))

        // A shortcut that is off cannot be tested.
        center.endTest()
        center.beginTest(.quickCapture)
        XCTAssertEqual(center.test, .idle)

        // After the test, presses run the capture again.
        try press(XCTUnwrap(center.eventID(for: .snip)))
        XCTAssertEqual(snips, 1)
    }

    func testRecordingReleasesTheShortcuts() throws {
        let center = makeCenter()
        center.registerAll()
        center.suspend()
        XCTAssertTrue(center.suspended)
        var probe: EventHotKeyRef?
        XCTAssertEqual(register(hyperJ, &probe), noErr, "suspended shortcuts are released")
        if let probe { UnregisterEventHotKey(probe) }

        center.resume()
        XCTAssertFalse(center.suspended)
        XCTAssertEqual(center.state(of: .snip), .active(hyperJ))
        XCTAssertEqual(foreignRegistration(hyperJ), OSStatus(eventHotKeyExistsErr))
    }

    func testShortcutFromKeyEvent() throws {
        let shortcut = Shortcut(keyCode: UInt16(kVK_ANSI_4), flags: [.control, .shift, .capsLock, .function])
        XCTAssertEqual(shortcut, CaptureAction.snip.defaultShortcut)
        let data = try JSONEncoder().encode(shortcut)
        XCTAssertEqual(try JSONDecoder().decode(Shortcut.self, from: data), shortcut)
        XCTAssertEqual(Shortcut(keyCode: UInt32(kVK_F13), modifiers: UInt32(cmdKey)).displayString, "⌘F13")
        XCTAssertNotNil(hyperJ.keyboardShortcut)
    }

    // MARK: - Open at login

    func testLoginItemNeedsApprovalMessage() {
        let service = FakeLoginService(status: .notRegistered, onRegister: .requiresApproval)
        let item = LoginItem(service: service)
        XCTAssertFalse(item.isOn)
        item.set(true)
        XCTAssertTrue(item.isOn)
        XCTAssertTrue(item.needsApproval)
        XCTAssertEqual(
            item.message, "Allow Saver in System Settings > General > Login Items to open it at login.")
    }

    func testLoginItemFailureMessage() {
        let service = FakeLoginService(status: .notRegistered, onRegister: nil)
        let item = LoginItem(service: service)
        item.set(true)
        XCTAssertFalse(item.isOn)
        XCTAssertEqual(item.message, "Saver could not turn on Open at login. Try again.")
    }

    // MARK: - Helpers

    private func makeCenter(
        isSystemShortcut: @escaping (Shortcut) -> Bool = { _ in false }, testTimeout: Duration = .seconds(10)
    ) -> HotkeyCenter {
        let center = HotkeyCenter(store: store, isSystemShortcut: isSystemShortcut, testTimeout: testTimeout)
        centers.append(center)
        return center
    }

    /// An exclusive registration by "another app"; released in tearDown.
    private func foreignRegistration(_ shortcut: Shortcut) -> OSStatus {
        var ref: EventHotKeyRef?
        let status = register(shortcut, &ref)
        if let ref { foreign.append(ref) }
        return status
    }

    private func register(_ shortcut: Shortcut, _ ref: inout EventHotKeyRef?) -> OSStatus {
        RegisterEventHotKey(
            shortcut.keyCode, shortcut.modifiers, EventHotKeyID(signature: 0x5445_5354, id: 1),
            GetApplicationEventTarget(), OptionBits(kEventHotKeyExclusive), &ref)
    }

    /// Sends the event macOS sends when the shortcut is pressed. Posting real key events needs
    /// the Accessibility permission, which test runs do not have.
    private func press(_ id: EventHotKeyID) throws {
        var event: EventRef?
        XCTAssertEqual(
            CreateEvent(
                nil, UInt32(kEventClassKeyboard), UInt32(kEventHotKeyPressed), GetCurrentEventTime(),
                EventAttributes(kEventAttributeNone), &event), noErr)
        let created = try XCTUnwrap(event)
        defer { ReleaseEvent(created) }
        var hotKeyID = id
        XCTAssertEqual(
            SetEventParameter(
                created, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID),
                MemoryLayout<EventHotKeyID>.size, &hotKeyID), noErr)
        XCTAssertEqual(SendEventToEventTarget(created, GetApplicationEventTarget()), noErr)
    }
}

/// WP-2.21: the menu bar item and the shortcuts need the app to keep running.
@MainActor
final class MenuBarTests: XCTestCase {
    func testAppKeepsRunningWhenTheLibraryWindowCloses() {
        XCTAssertNotEqual(NSApp.delegate?.applicationShouldTerminateAfterLastWindowClosed?(NSApp), true)
    }
}

private final class FakeLoginService: LoginItemService {
    var status: SMAppService.Status
    let onRegister: SMAppService.Status?

    /// `onRegister` nil: `register()` throws.
    init(status: SMAppService.Status, onRegister: SMAppService.Status?) {
        self.status = status
        self.onRegister = onRegister
    }

    func register() throws {
        guard let onRegister else { throw NSError(domain: "FakeLoginService", code: 1) }
        status = onRegister
    }

    func unregister() throws {
        status = .notRegistered
    }
}
