import AppKit
import Observation
import SaverCore
import SwiftUI
import UserNotifications

/// Reminder notifications of the Mac app (`04` device side). While an account is open, its local
/// notifications follow the synced reminders (`ReminderAutoScheduling`: at open, after each pull
/// (the timer, Realtime, a wake push while the app runs), after each reminder or auction change).
/// When the account closes (switch or sign-out), its pending requests go. An alert shown while the
/// app is active records `presented_rev`; a click records `opened_rev` and opens the item
/// (`ReminderResponseRouter`: a click that launched the app waits for the account).
@MainActor
@Observable
final class ReminderService: NSObject {
    static let shared = ReminderService()
    /// The item a clicked reminder opens; the library window's `RemindersFeature` accessory opens it.
    var openRequest: EntityID?
    @ObservationIgnored private var auto: ReminderAutoScheduling?
    @ObservationIgnored private weak var model: AppModel?
    @ObservationIgnored private lazy var responses = ReminderResponseRouter(open: { [weak self] in
        NSApp.activate()
        self?.openRequest = $0
    })

    nonisolated static let scheduler = ReminderScheduler(center: SystemReminderCenter(), text: RemindersText.notification)

    static func install(model: AppModel) {
        guard !AppEnvironment.isHostingUnitTests else { return }
        UNUserNotificationCenter.current().delegate = shared
        shared.model = model
        shared.watch(model)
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
        let engine = model?.library?.engine
        guard engine?.userID != auto?.engine.userID else { return }
        if let old = auto {
            old.stop()
            let user = old.engine.userID
            Task { await Self.scheduler.removeAll(userID: user) }
        }
        auto = engine.map {
            ReminderAutoScheduling(engine: $0, scheduler: Self.scheduler, permission: { await SystemReminderCenter.permission() })
        }
        auto?.start()
        if let engine { Task { await responses.accountOpened(engine) } }
    }

    fileprivate func respond(_ response: ReminderResponse) async {
        await responses.receive(response, engine: model?.library?.engine)
    }
}

extension ReminderService: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, willPresent notification: UNNotification
    ) async -> UNNotificationPresentationOptions {
        if let response = ReminderResponse(userInfo: notification.request.content.userInfo, opened: false) {
            await respond(response)
        }
        return [.banner, .list, .sound]
    }

    /// A notification of another account records nothing and opens nothing.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse
    ) async {
        guard let clicked = ReminderResponse(userInfo: response.notification.request.content.userInfo, opened: true)
        else { return }
        await respond(clicked)
    }
}

/// WP-3.4 in the library window: opens the item of a clicked reminder.
struct RemindersFeature: LibraryFeature {
    func accessory(_ context: LibraryContext) -> AnyView? {
        AnyView(ReminderOpener(browser: context.browser))
    }
}

private struct ReminderOpener: View {
    let browser: LibraryBrowser
    private let service = ReminderService.shared

    var body: some View {
        Color.clear.frame(height: 0)
            .task(id: service.openRequest) {
                guard let id = service.openRequest else { return }
                service.openRequest = nil
                browser.open(id)
            }
    }
}
