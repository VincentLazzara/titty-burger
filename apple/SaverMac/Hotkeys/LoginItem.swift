import Observation
import SaverCore
import ServiceManagement

/// What `LoginItem` needs from `SMAppService`; tests pass a fake.
protocol LoginItemService {
    var status: SMAppService.Status { get }
    func register() throws
    func unregister() throws
}

extension SMAppService: LoginItemService {}

/// "Open Saver at login" (`SMAppService.mainApp`). The shortcuts and the menu bar work only
/// while Saver is open.
@MainActor
@Observable
final class LoginItem {
    private(set) var status: SMAppService.Status
    private(set) var message: String?
    private let service: any LoginItemService

    init(service: any LoginItemService = SMAppService.mainApp) {
        self.service = service
        status = service.status
    }

    /// On, or waiting for the user to allow it in System Settings.
    var isOn: Bool { status == .enabled || status == .requiresApproval }
    var needsApproval: Bool { status == .requiresApproval }

    func refresh() {
        status = service.status
        if status != .requiresApproval { message = nil }
    }

    func set(_ on: Bool) {
        message = nil
        do {
            if on { try service.register() } else { try service.unregister() }
        } catch {
            SaverLog.failure(.capture, on ? "login_item_register_failed" : "login_item_unregister_failed", error)
            message =
                on
                ? String(localized: "Saver could not turn on Open at login. Try again.", table: "Hotkeys")
                : String(localized: "Saver could not turn off Open at login. Try again.", table: "Hotkeys")
        }
        status = service.status
        if status == .requiresApproval {
            message = String(
                localized: "Allow Saver in System Settings > General > Login Items to open it at login.",
                table: "Hotkeys")
        }
    }

    func openSystemSettings() {
        SMAppService.openSystemSettingsLoginItems()
    }
}
