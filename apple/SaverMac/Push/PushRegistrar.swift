import Foundation
import SaverCore

/// APNs registration for the open account (`04` device side). Sends `register_device` with the
/// token, environment, topic and permission once per launch, again when one of them changes, and
/// when another account opens (the server then moves the token to that account). A failed call is
/// sent again at the next event. macOS delivers a wake push only while the app runs, so the app
/// also syncs after the Mac wakes from sleep. Events run one at a time, in order.
@MainActor
final class PushRegistrar {
    /// The open account, as registration sees it.
    struct Account: Sendable {
        let userID: EntityID
        let deviceID: EntityID
        let deviceName: String
        let send: @Sendable (RegisterDeviceRequest) async throws -> RegisterDeviceResponse
        let trigger: @Sendable (SyncTrigger) async -> Void
    }

    let configuration: PushConfiguration
    private let authorization: any NotificationAuthorizing
    private(set) var token: String?
    private(set) var permission: NotificationPermission = .unknown
    /// The last payload the server applied in this run.
    private(set) var registered: PushRegistration?
    private var account: Account?
    private var tail: Task<Void, Never>?

    init(configuration: PushConfiguration, authorization: any NotificationAuthorizing) {
        self.configuration = configuration
        self.authorization = authorization
    }

    // MARK: - Events

    func accountOpened(_ account: Account) {
        self.account = account
        enqueue { await $0.refresh() }
    }

    func accountClosed() {
        account = nil
    }

    func didRegister(deviceToken: Data) {
        token = PushRegistration.hex(deviceToken)
        enqueue { await $0.sendIfNeeded() }
    }

    /// Builds without the `aps-environment` entitlement (ad hoc, local) end here: the permission
    /// is still registered, and the server keeps the token it has.
    func didFailToRegister(_ error: any Error) {
        SaverLog.failure(.reminders, "apns_register_failed", error)
        enqueue { await $0.sendIfNeeded() }
    }

    /// A remote notification while the app runs. A wake push asks for a pull; the reminder
    /// scheduler (WP-3.4) reschedules and reports after the pull.
    func didReceiveRemoteNotification() {
        enqueue { await $0.account?.trigger(.wakePush) }
    }

    func systemDidWake() {
        enqueue { registrar in
            await registrar.account?.trigger(.foreground)
            await registrar.refresh()
        }
    }

    /// The user may have changed the permission in System Settings.
    func appBecameActive() {
        enqueue { await $0.refresh() }
    }

    /// A session that is valid again can send what failed while it was expired.
    func sessionResumed() {
        enqueue { await $0.sendIfNeeded() }
    }

    /// WP-3.4 calls this when the user creates the first reminder, after it says why. Returns the
    /// permission, which is registered.
    @discardableResult
    func requestPermission() async -> NotificationPermission {
        await enqueue { registrar in
            if await registrar.authorization.permission() == .unknown {
                do {
                    try await registrar.authorization.request()
                } catch {
                    SaverLog.failure(.reminders, "notification_request_failed", error)
                }
            }
            await registrar.refresh()
        }.value
        return permission
    }

    /// Waits until every queued event is handled.
    func settle() async {
        while let task = tail {
            await task.value
            if tail == task { return }
        }
    }

    // MARK: - Registration

    private func refresh() async {
        permission = await authorization.permission()
        await sendIfNeeded()
    }

    private func sendIfNeeded() async {
        guard let account else { return }
        let registration = PushRegistration(
            userID: account.userID, deviceID: account.deviceID, deviceName: account.deviceName, token: token,
            permission: permission)
        guard registration != registered else { return }
        let fields: [String: LogValue] = [
            "token": .bool(token != nil), "notifications": .string(permission.rawValue),
            "env": .string(configuration.environment.rawValue),
        ]
        do {
            let response = try await account.send(registration.request(configuration))
            guard response.status == .applied else {
                SaverLog.log(
                    .warn, .reminders, "push_register_rejected",
                    fields.merging(["status": .string(response.status.rawValue)]) { first, _ in first })
                return
            }
            registered = registration
            SaverLog.log(.info, .reminders, "push_registered", fields)
        } catch {
            SaverLog.failure(.reminders, "push_register_failed", error, fields)
        }
    }

    @discardableResult
    private func enqueue(_ body: @escaping @MainActor (PushRegistrar) async -> Void) -> Task<Void, Never> {
        let previous = tail
        let task = Task { @MainActor [weak self] in
            await previous?.value
            guard let self else { return }
            await body(self)
        }
        tail = task
        return task
    }
}

extension PushRegistrar.Account {
    init(engine: SyncEngine, remote: RemoteAccount, deviceName: String) {
        self.init(
            userID: engine.userID, deviceID: engine.deviceID, deviceName: deviceName,
            send: { try await remote.rpc.registerDevice($0) }, trigger: { await engine.trigger($0) })
    }
}
