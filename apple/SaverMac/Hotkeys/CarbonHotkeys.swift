import Carbon.HIToolbox
import SaverCore

enum HotkeyRegistrationError: Error, Equatable {
    /// `eventHotKeyExistsErr`: another app holds the shortcut exclusively.
    case taken
    case failed(OSStatus)
}

/// Global shortcuts through Carbon `RegisterEventHotKey`, which needs no Accessibility
/// permission. Every registration is exclusive (`kEventHotKeyExclusive`), so a shortcut another
/// app holds exclusively fails with `eventHotKeyExistsErr`. An app that holds it non-exclusively
/// cannot be detected (checked on macOS 27.0, 2026-10-05); "Test shortcut" covers that case.
@MainActor
final class CarbonHotkeys {
    static let signature: OSType = 0x5356_5248  // "SVRH"
    /// Unique in the process, so several instances (tests) never claim each other's events.
    private static var lastID: UInt32 = 0

    // Not isolated, so `deinit` can release them.
    nonisolated(unsafe) private var refs: [UInt32: EventHotKeyRef] = [:]
    nonisolated(unsafe) private var handler: EventHandlerRef?
    var onPress: ((UInt32) -> Void)?

    init() {
        var spec = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        let status = InstallEventHandler(
            GetApplicationEventTarget(), carbonHotkeyPressed, 1, &spec, Unmanaged.passUnretained(self).toOpaque(),
            &handler)
        if status != noErr {
            SaverLog.log(.warn, .capture, "hotkey_handler_failed", ["code": .int(Int(status))])
        }
    }

    deinit {
        refs.values.forEach { _ = UnregisterEventHotKey($0) }
        if let handler { RemoveEventHandler(handler) }
    }

    func register(_ shortcut: Shortcut) -> Result<UInt32, HotkeyRegistrationError> {
        Self.lastID += 1
        let id = Self.lastID
        var ref: EventHotKeyRef?
        let status = RegisterEventHotKey(
            shortcut.keyCode, shortcut.modifiers, EventHotKeyID(signature: Self.signature, id: id),
            GetApplicationEventTarget(), OptionBits(kEventHotKeyExclusive), &ref)
        switch status {
        case noErr:
            guard let ref else { return .failure(.failed(status)) }
            refs[id] = ref
            return .success(id)
        case OSStatus(eventHotKeyExistsErr):
            return .failure(.taken)
        default:
            return .failure(.failed(status))
        }
    }

    func unregister(_ id: UInt32) {
        if let ref = refs.removeValue(forKey: id) { UnregisterEventHotKey(ref) }
    }

    func eventID(_ id: UInt32) -> EventHotKeyID { EventHotKeyID(signature: Self.signature, id: id) }

    fileprivate func handle(_ id: EventHotKeyID) -> Bool {
        guard id.signature == Self.signature, refs[id.id] != nil else { return false }
        onPress?(id.id)
        return true
    }
}

/// Carbon delivers hotkey events on the main thread, through the application event target.
private func carbonHotkeyPressed(_: EventHandlerCallRef?, event: EventRef?, userData: UnsafeMutableRawPointer?)
    -> OSStatus
{
    guard let event, let userData else { return OSStatus(eventNotHandledErr) }
    var id = EventHotKeyID()
    let status = GetEventParameter(
        event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil,
        MemoryLayout<EventHotKeyID>.size, nil, &id)
    guard status == noErr else { return OSStatus(eventNotHandledErr) }
    nonisolated(unsafe) let owner = userData
    let handled = MainActor.assumeIsolated {
        Unmanaged<CarbonHotkeys>.fromOpaque(owner).takeUnretainedValue().handle(id)
    }
    return handled ? noErr : OSStatus(eventNotHandledErr)
}
