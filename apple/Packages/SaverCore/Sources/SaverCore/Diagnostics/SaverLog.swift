import Foundation
import os

/// OSLog categories of the SaverCore subsystem. Console.app filters by them.
public enum LogCategory: String, CaseIterable, Sendable {
    case sync, store, auth, blobs, jobs, capture, reminders, diagnostics
}

public enum LogLevel: String, Codable, Sendable {
    case debug, info, warn, error

    var osType: OSLogType {
        switch self {
        case .debug: .debug
        case .info: .info
        case .warn: .default
        case .error: .error
        }
    }
}

/// One stored log entry. `n` counts up for the life of the ring, so a gap shows dropped entries.
public struct LogEntry: Codable, Equatable, Sendable {
    public var n: Int
    public var t: String
    public var level: LogLevel
    public var category: String
    public var event: String
    public var fields: [String: LogValue]

    enum CodingKeys: String, CodingKey {
        case n, t, level, category = "area", event, fields
    }
}

/// The last `capacity` log entries of this process. With a file they also survive a relaunch:
/// the file takes one JSON line per entry and is rewritten when it holds three times the ring.
/// Use one file per process; two processes must not share a file.
public final class LogRing: Sendable {
    public static let defaultCapacity = 1000

    private struct State {
        var entries: [LogEntry] = []
        var next = 1
        var fileURL: URL?
        var fileLines = 0
    }

    public let capacity: Int
    private let state = OSAllocatedUnfairLock(initialState: State())
    private let now: @Sendable () -> Date

    public init(capacity: Int = LogRing.defaultCapacity, now: @escaping @Sendable () -> Date = { Date() }) {
        self.capacity = capacity
        self.now = now
    }

    /// Loads the entries a previous run wrote to `fileURL` and keeps writing there.
    public func persist(to fileURL: URL) {
        let lines = (try? String(contentsOf: fileURL, encoding: .utf8))?.split(separator: "\n") ?? []
        let decoder = JSONDecoder()
        let stored = lines.compactMap { try? decoder.decode(LogEntry.self, from: Data($0.utf8)) }
        state.withLock { state in
            state.fileURL = fileURL
            state.fileLines = lines.count
            state.entries = Array((stored + state.entries).suffix(capacity))
            state.next = (state.entries.last?.n ?? 0) + 1
        }
    }

    @discardableResult
    public func append(
        _ level: LogLevel, _ category: String, _ event: String, _ fields: [String: LogValue] = [:]
    ) -> LogEntry {
        let date = now()
        return state.withLock { state in
            let entry = LogEntry(
                n: state.next, t: StoreDate.text(date), level: level,
                category: LogRedaction.cut(LogRedaction.text(category), to: 40),
                event: LogRedaction.cut(LogRedaction.text(event), to: 60), fields: LogRedaction.fields(fields))
            state.next += 1
            state.entries.append(entry)
            if state.entries.count > capacity { state.entries.removeFirst(state.entries.count - capacity) }
            if let url = state.fileURL { write(entry, to: url, state: &state) }
            return entry
        }
    }

    public func entries() -> [LogEntry] {
        state.withLock { $0.entries }
    }

    public func clear() {
        state.withLock { state in
            state.entries = []
            if let url = state.fileURL { try? FileManager.default.removeItem(at: url) }
            state.fileLines = 0
        }
    }

    private func write(_ entry: LogEntry, to url: URL, state: inout State) {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard let data = try? encoder.encode(entry) else { return }
        if state.fileLines >= capacity * 3 {
            let all = state.entries.compactMap { try? encoder.encode($0) }
            try? (all.map { String(decoding: $0, as: UTF8.self) }.joined(separator: "\n") + "\n")
                .write(to: url, atomically: true, encoding: .utf8)
            state.fileLines = all.count
            return
        }
        let line = data + Data("\n".utf8)
        if let handle = try? FileHandle(forWritingTo: url) {
            defer { try? handle.close() }
            _ = try? handle.seekToEnd()
            try? handle.write(contentsOf: line)
        } else {
            try? FileManager.default.createDirectory(
                at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? line.write(to: url)
        }
        state.fileLines += 1
    }
}

/// The log of every Apple target. An entry goes to the unified log (subsystem = the bundle id,
/// one category per area; only ids, states, counts and codes, so every field is public) and to
/// the ring that the diagnostics export reads. Never pass a title, note, URL or token: fields
/// pass `LogRedaction`, and `error` records the type and code, never the message.
public enum SaverLog {
    public static let subsystem = Bundle.main.bundleIdentifier ?? "com.saver"
    public static let ring = LogRing()

    public static func log(
        _ level: LogLevel, _ category: LogCategory, _ event: String, _ fields: [String: LogValue] = [:],
        ring: LogRing = SaverLog.ring
    ) {
        let entry = ring.append(level, category.rawValue, event, fields)
        let rendered = entry.fields.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value.text)" }
            .joined(separator: " ")
        Logger(subsystem: subsystem, category: category.rawValue)
            .log(level: level.osType, "\(entry.event, privacy: .public) \(rendered, privacy: .public)")
    }

    /// A failure: the error's type, case and code. Messages carry URLs, so they stay out.
    public static func failure(
        _ category: LogCategory, _ event: String, _ error: any Error, _ fields: [String: LogValue] = [:],
        ring: LogRing = SaverLog.ring
    ) {
        log(.warn, category, event, fields.merging(errorFields(error)) { first, _ in first }, ring: ring)
    }

    public static func errorFields(_ error: any Error) -> [String: LogValue] {
        let ns = error as NSError
        let description = String(describing: error)
        var out: [String: LogValue] = [
            "error": .string(String(describing: type(of: error))), "domain": .string(ns.domain), "code": .int(ns.code),
        ]
        // A case name of a Swift error enum, without its payload. Other descriptions (a database
        // error has SQL text and arguments) are not logged.
        if Mirror(reflecting: error).displayStyle == .enum, let name = description.split(separator: "(").first {
            out["case"] = .string(String(name))
        }
        return out
    }
}
