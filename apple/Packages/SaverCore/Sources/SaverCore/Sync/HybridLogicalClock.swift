import Foundation

/// The hybrid logical clock of one account on one install (`02` §6).
///
/// A version is `lpad(ms, 15) ":" lpad(counter, 5) ":" device_id`. Versions compare as byte
/// strings (`COLLATE "C"`). `tick` makes a version for a local write; `receive` is the HLC receive
/// rule, fed with every `server_time` and every field version of an applied row.
public struct HybridLogicalClock: Sendable, Equatable {
    public let deviceID: EntityID
    public private(set) var lastMS: Int64
    public private(set) var counter: Int

    static let maxCounter = 99_999

    public init(deviceID: EntityID, lastMS: Int64 = 0, counter: Int = 0) {
        self.deviceID = deviceID
        self.lastMS = lastMS
        self.counter = counter
    }

    /// Restores a clock from `sync_state.hlc_last`.
    public init(deviceID: EntityID, stored: String?) {
        self.init(deviceID: deviceID)
        if let stored, let parsed = Self.parse(stored) {
            lastMS = parsed.ms
            counter = parsed.counter
        }
    }

    /// The text kept in `sync_state.hlc_last`.
    public var stored: String { Self.format(ms: lastMS, counter: counter, device: deviceID.string) }

    public mutating func tick(now: Date) -> String {
        let ms = Self.milliseconds(now)
        if ms > lastMS {
            lastMS = ms
            counter = 0
        } else {
            counter += 1
            if counter > Self.maxCounter {
                lastMS += 1
                counter = 0
            }
        }
        return stored
    }

    public mutating func receive(ms: Int64, counter: Int = 0) {
        if (ms, counter) > (lastMS, self.counter) {
            lastMS = ms
            self.counter = counter
        }
    }

    public mutating func receive(version: String) {
        if let parsed = Self.parse(version) { receive(ms: parsed.ms, counter: parsed.counter) }
    }

    public mutating func receive(time: Date) {
        receive(ms: Self.milliseconds(time))
    }

    public static func format(ms: Int64, counter: Int, device: String) -> String {
        String(format: "%015lld:%05d:", ms, counter) + device
    }

    public static func parse(_ version: String) -> (ms: Int64, counter: Int, device: Substring)? {
        let parts = version.split(separator: ":", maxSplits: 2, omittingEmptySubsequences: false)
        guard parts.count == 3, let ms = Int64(parts[0]), let counter = Int(parts[1]) else { return nil }
        return (ms, counter, parts[2])
    }

    /// `a` wins against `b`. A missing version loses.
    public static func newer(_ a: String?, than b: String?) -> Bool {
        guard let a else { return false }
        guard let b else { return true }
        return b.utf8.lexicographicallyPrecedes(a.utf8)
    }

    static func milliseconds(_ date: Date) -> Int64 {
        Int64((date.timeIntervalSince1970 * 1000).rounded(.down))
    }
}
