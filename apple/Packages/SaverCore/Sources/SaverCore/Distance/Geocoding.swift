import CoreLocation
import Foundation

/// Looks up the position of an address on this device. Nothing leaves for a server of ours.
public protocol AddressGeocoder: Sendable {
    /// Nil when the service finds no place. Throws when the request fails (network, rate limit).
    func coordinate(of address: String) async throws -> Coordinate?
}

public struct AppleAddressGeocoder: AddressGeocoder {
    public init() {}

    public func coordinate(of address: String) async throws -> Coordinate? {
        do {
            let placemarks = try await CLGeocoder().geocodeAddressString(address)
            guard let point = placemarks.first?.location?.coordinate else { return nil }
            return Coordinate(latitude: point.latitude, longitude: point.longitude)
        } catch let error as CLError where error.code == .geocodeFoundNoResult {
            return nil
        }
    }
}

public enum GeocodingError: Error, Equatable, Sendable {
    /// A request failed a short time ago; the queue waits before it asks again.
    case backingOff(until: Date)
}

/// The geocoding queue: one request at a time, a pause between requests, results cached by the
/// normalized address, and a growing wait after a failure (`CLGeocoder` rate-limits).
public actor GeocodingQueue {
    public struct Timing: Sendable {
        public var minInterval: TimeInterval
        public var firstBackoff: TimeInterval
        public var maxBackoff: TimeInterval

        public init(minInterval: TimeInterval = 1.5, firstBackoff: TimeInterval = 30, maxBackoff: TimeInterval = 600) {
            self.minInterval = minInterval
            self.firstBackoff = firstBackoff
            self.maxBackoff = maxBackoff
        }
    }

    private let geocoder: any AddressGeocoder
    private let timing: Timing
    private let clock: @Sendable () -> Date
    private let sleep: @Sendable (TimeInterval) async -> Void
    private let cacheFile: URL?

    private var found: [String: Coordinate] = [:]
    private var missing: Set<String> = []
    private var busy = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    private var lastRequest: Date?
    private var backoff: TimeInterval = 0
    private var backoffUntil: Date?
    /// How many requests reached the geocoder.
    public private(set) var requestCount = 0

    /// `cacheFile` keeps found places between launches; places the service did not find are kept
    /// in memory only.
    public init(
        geocoder: any AddressGeocoder = AppleAddressGeocoder(), timing: Timing = Timing(), cacheFile: URL? = nil,
        clock: @escaping @Sendable () -> Date = { Date() },
        sleep: @escaping @Sendable (TimeInterval) async -> Void = { try? await Task.sleep(for: .seconds($0)) }
    ) {
        self.geocoder = geocoder
        self.timing = timing
        self.cacheFile = cacheFile
        self.clock = clock
        self.sleep = sleep
        if let cacheFile, let data = try? Data(contentsOf: cacheFile),
            let stored = try? JSONDecoder().decode([String: Coordinate].self, from: data)
        {
            found = stored
        }
    }

    /// Lower case, trimmed, runs of white space and commas folded. Nil for a blank address.
    public static func normalize(_ address: String) -> String? {
        let folded = address.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
        let words = folded.split(whereSeparator: { $0.isWhitespace || $0 == "," }).joined(separator: " ")
        return words.isEmpty ? nil : words
    }

    /// Nil for a blank address or when the service finds no place. Throws `GeocodingError.backingOff`
    /// during a wait, or the geocoder's error (the next call after the wait asks again).
    public func coordinate(of address: String) async throws -> Coordinate? {
        guard let key = Self.normalize(address) else { return nil }
        if let hit = cached(key) { return hit.coordinate }
        await acquire()
        defer { release() }
        if let hit = cached(key) { return hit.coordinate }
        if let until = backoffUntil, until > clock() { throw GeocodingError.backingOff(until: until) }
        if let lastRequest {
            let wait = timing.minInterval - clock().timeIntervalSince(lastRequest)
            if wait > 0 { await sleep(wait) }
        }
        lastRequest = clock()
        requestCount += 1
        do {
            let result = try await geocoder.coordinate(of: address.trimmingCharacters(in: .whitespacesAndNewlines))
            backoff = 0
            backoffUntil = nil
            if let result {
                found[key] = result
                persist()
            } else {
                missing.insert(key)
            }
            return result
        } catch {
            backoff = backoff == 0 ? timing.firstBackoff : min(timing.maxBackoff, backoff * 2)
            backoffUntil = clock().addingTimeInterval(backoff)
            throw error
        }
    }

    /// True when the address has an answer in the cache (a place or no place).
    public func isCached(_ address: String) -> Bool {
        Self.normalize(address).flatMap(cached) != nil
    }

    private func cached(_ key: String) -> (coordinate: Coordinate?, Void)? {
        if let place = found[key] { return (place, ()) }
        return missing.contains(key) ? (nil, ()) : nil
    }

    private func acquire() async {
        if !busy {
            busy = true
            return
        }
        await withCheckedContinuation { waiters.append($0) }
    }

    private func release() {
        if waiters.isEmpty {
            busy = false
        } else {
            waiters.removeFirst().resume()
        }
    }

    private func persist() {
        guard let cacheFile, let data = try? JSONEncoder().encode(found) else { return }
        try? data.write(to: cacheFile, options: .atomic)
    }
}
