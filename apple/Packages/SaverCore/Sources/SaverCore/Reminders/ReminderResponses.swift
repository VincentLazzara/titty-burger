import Foundation

/// A reminder notification that was shown in the foreground or tapped (`04` device side).
public struct ReminderResponse: Equatable, Sendable {
    public var userID: EntityID
    public var reminderID: EntityID
    public var rev: Int
    /// Local requests carry the item; an APNs alert does not, so the reminder row gives it.
    public var itemID: EntityID?
    /// A tap (`opened_rev`, opens the item); else shown in the foreground (`presented_rev`).
    public var opened: Bool

    public init(userID: EntityID, reminderID: EntityID, rev: Int, itemID: EntityID?, opened: Bool) {
        self.userID = userID
        self.reminderID = reminderID
        self.rev = rev
        self.itemID = itemID
        self.opened = opened
    }

    /// Nil for a notification that is not a reminder.
    public init?(userInfo: [AnyHashable: Any], opened: Bool) {
        guard let parsed = ReminderPayload.parse(userInfo) else { return nil }
        let item = (userInfo[ReminderPayload.itemID] as? String).flatMap(EntityID.init)
        self.init(userID: parsed.userID, reminderID: parsed.reminderID, rev: parsed.rev, itemID: item, opened: opened)
    }
}

/// Sends reminder responses to the open account: records `presented_rev` or `opened_rev`, and a
/// tap opens the item.
/// - A tap that launched the app arrives before the app has opened its account. It waits for
///   `accountOpened`; when another account opens, it is dropped.
/// - A push for a reminder that this device has not pulled (REMINDERS-02) has no local row: one
///   pull runs first, so the report can be written and the row gives the item.
@MainActor
public final class ReminderResponseRouter {
    private var waiting: ReminderResponse?
    private let open: @MainActor (EntityID) -> Void
    private let fetchMissing: @Sendable (SyncEngine) async -> Void

    public init(
        open: @escaping @MainActor (EntityID) -> Void,
        fetchMissing: @escaping @Sendable (SyncEngine) async -> Void = { engine in _ = try? await engine.pull() }
    ) {
        self.open = open
        self.fetchMissing = fetchMissing
    }

    /// `engine` is the open account's engine, nil while no account is open.
    public func receive(_ response: ReminderResponse, engine: SyncEngine?) async {
        guard let engine else {
            if response.opened { waiting = response }
            return
        }
        guard engine.userID == response.userID else { return }
        await handle(response, engine: engine)
    }

    /// The app opened `engine`'s account.
    public func accountOpened(_ engine: SyncEngine) async {
        guard let response = waiting else { return }
        waiting = nil
        guard response.userID == engine.userID else { return }
        await handle(response, engine: engine)
    }

    private func handle(_ response: ReminderResponse, engine: SyncEngine) async {
        var row = try? await engine.row(.reminders, id: response.reminderID)
        if row == nil {
            await fetchMissing(engine)
            row = try? await engine.row(.reminders, id: response.reminderID)
        }
        do {
            try await engine.recordReminderShown(
                response.reminderID, rev: response.rev, opened: response.opened, at: Date())
        } catch {
            SaverLog.failure(.reminders, response.opened ? "opened_report_failed" : "presented_report_failed", error)
        }
        guard response.opened,
            let item = response.itemID ?? row?["item_id"]?.stringValue.flatMap(EntityID.init)
        else { return }
        open(item)
    }
}
