import Foundation
import Observation

/// The accounts' geocoding queues: one per account, so every view of the account shares the
/// one-request-at-a-time rule and the cache.
public enum GeocodingQueues {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var queues: [EntityID: GeocodingQueue] = [:]

    /// Tests set the queue of an account (a fake geocoder); nil removes it.
    public static func set(_ queue: GeocodingQueue?, for userID: EntityID) {
        lock.withLock { queues[userID] = queue }
    }

    public static func queue(for engine: SyncEngine) -> GeocodingQueue {
        lock.withLock {
            if let queue = queues[engine.userID] { return queue }
            let queue = engine.makeGeocodingQueue()
            queues[engine.userID] = queue
            return queue
        }
    }
}

/// The "~12 mi" of one item's detail. It finds the home and pickup positions it lacks, on this
/// device, and stays nil (blank) while one is unknown or a lookup fails.
@MainActor @Observable
public final class PickupDistanceModel {
    public private(set) var text: String?
    private let engine: SyncEngine
    private let locale: Locale

    public init(engine: SyncEngine, locale: Locale = .current) {
        self.engine = engine
        self.locale = locale
    }

    public func update(itemID: EntityID) async {
        let queue = GeocodingQueues.queue(for: engine)
        do {
            if try await engine.homeCoordinate() == nil { try await engine.geocodeHome(using: queue) }
            try await engine.geocodePickup(itemID: itemID, using: queue)
            text = try await engine.pickupDistance(itemID: itemID, locale: locale)
        } catch {
            text = try? await engine.pickupDistance(itemID: itemID, locale: locale)
            SaverLog.failure(.store, "distance_lookup_failed", error)
        }
    }
}
