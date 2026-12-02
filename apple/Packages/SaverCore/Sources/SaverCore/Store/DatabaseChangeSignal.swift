import CoreFoundation
import Foundation

/// The cross-process signal `com.saver.db-changed.<uid>`, a Darwin notification. The share
/// extension posts it after each write; the app observes it and refreshes its observations.
/// Darwin notifications carry no payload, so the user id is part of the name.
public enum DatabaseChangeSignal {
    public static let prefix = "com.saver.db-changed."

    public static func name(for userID: EntityID) -> String {
        prefix + userID.string
    }

    public static func post(for userID: EntityID) {
        CFNotificationCenterPostNotification(
            CFNotificationCenterGetDarwinNotifyCenter(),
            CFNotificationName(name(for: userID) as CFString), nil, nil, true)
    }

    /// Calls `handler` each time any process posts the signal for `userID`, until the returned
    /// observation is cancelled or released. The handler runs on the thread the system picks.
    public static func observe(
        _ userID: EntityID, handler: @escaping @Sendable () -> Void
    ) -> DatabaseChangeObservation {
        let name = name(for: userID)
        return DatabaseChangeObservation(name: name, token: DarwinObservers.shared.add(name: name, handler: handler))
    }
}

public final class DatabaseChangeObservation: Sendable {
    private let name: String
    private let token: Int

    init(name: String, token: Int) {
        self.name = name
        self.token = token
    }

    public func cancel() {
        DarwinObservers.shared.remove(token: token, name: name)
    }

    deinit {
        cancel()
    }
}

/// Handlers live here, keyed by an integer token passed as the CF observer pointer, so a late
/// callback never dereferences a released object.
private final class DarwinObservers: @unchecked Sendable {
    static let shared = DarwinObservers()

    private let lock = NSLock()
    private var nextToken = 1
    private var handlers: [Int: @Sendable () -> Void] = [:]

    func add(name: String, handler: @escaping @Sendable () -> Void) -> Int {
        let token = lock.withLock {
            let token = nextToken
            nextToken += 1
            handlers[token] = handler
            return token
        }
        CFNotificationCenterAddObserver(
            CFNotificationCenterGetDarwinNotifyCenter(), UnsafeRawPointer(bitPattern: token),
            { _, observer, _, _, _ in
                guard let observer else { return }
                DarwinObservers.shared.fire(token: Int(bitPattern: observer))
            },
            name as CFString, nil, .deliverImmediately)
        return token
    }

    func remove(token: Int, name: String) {
        let removed = lock.withLock { handlers.removeValue(forKey: token) != nil }
        guard removed else { return }
        CFNotificationCenterRemoveObserver(
            CFNotificationCenterGetDarwinNotifyCenter(), UnsafeRawPointer(bitPattern: token),
            CFNotificationName(name as CFString), nil)
    }

    private func fire(token: Int) {
        let handler = lock.withLock { handlers[token] }
        handler?()
    }
}
