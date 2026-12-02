import Foundation
import GRDB

/// The diagnostics export (`10` WP-0.12): the log ring, the `sync_state` row and a summary of
/// the outbox, the queues and failed jobs. It has ids, states, counts and error codes. It never
/// has item content: no titles, notes, URLs, image data, op payloads, acks or error messages.
public struct DiagnosticsReport: Codable, Equatable, Sendable {
    public static let format = 1

    public struct OutboxGroup: Codable, Equatable, Sendable {
        public var entity: String
        public var op: String
        public var paused: String?
        public var attempts: Int
        public var count: Int
    }

    public struct Outbox: Codable, Equatable, Sendable {
        public var total: Int
        public var paused: Int
        public var oldestCreatedAt: String?
        public var groups: [OutboxGroup]
    }

    public struct Failure: Codable, Equatable, Sendable {
        public var entity: String
        public var id: String
        public var state: String
    }

    public struct SyncSummary: Codable, Equatable, Sendable {
        public var userId: String
        public var deviceId: String?
        public var registered: Bool
        public var hasCursor: Bool
        public var cursor: Int64
        public var fullResyncs: Int
        public var snapshotUnfinished: Bool
        public var stopped: String?
        public var clockSkewSeconds: Int?
        public var lastServerTime: String?
    }

    public struct Queues: Codable, Equatable, Sendable {
        public var uploadsQueued: Int
        public var uploadsFailing: Int
        public var downloads: [String: Int]
        public var cachedAssets: Int
        public var cachedBytes: Int64
    }

    public var format: Int
    public var exportedAt: String
    public var appVersion: String
    public var platform: String
    public var network: String?
    public var session: String?
    public var sync: SyncSummary
    public var outbox: Outbox
    public var queues: Queues
    public var assets: [String: Int]
    public var notices: [String: Int]
    public var processingFailures: [Failure]
    public var log: [LogEntry]
}

public enum DiagnosticsExport {
    static let maxFailures = 50

    /// A store string that goes in the export: a state, a status or a code.
    private static func safe(_ value: String) -> String {
        LogRedaction.cut(LogRedaction.text(value), to: 60)
    }

    public static func report(
        store: LocalStore, platform: String, appVersion: String, online: Bool?, session: SessionState?,
        ring: LogRing = SaverLog.ring, now: Date = Date()
    ) throws -> DiagnosticsReport {
        try store.pool.read { db in
            let state = try SyncState.fetchOne(db, key: 1) ?? SyncState()
            let groups = try Row.fetchAll(
                db,
                sql: """
                    SELECT entity, op, paused, attempts, COUNT(*) AS n, MIN(created_at) AS oldest FROM outbox
                    GROUP BY entity, op, paused, attempts ORDER BY entity, op, paused, attempts
                    """
            ).map { row in
                (
                    DiagnosticsReport.OutboxGroup(
                        entity: safe(row["entity"]), op: safe(row["op"]),
                        paused: (row["paused"] as String?).map(safe), attempts: row["attempts"], count: row["n"]),
                    row["oldest"] as String?
                )
            }
            let uploads = try Row.fetchOne(
                db, sql: "SELECT COUNT(*) AS queued, COALESCE(SUM(attempts > 0), 0) AS failing FROM upload_queue")
            let cache = try Row.fetchOne(
                db, sql: "SELECT COUNT(*) AS n, COALESCE(SUM(bytes), 0) AS bytes FROM local_asset_cache")
            return DiagnosticsReport(
                format: DiagnosticsReport.format, exportedAt: StoreDate.text(now), appVersion: safe(appVersion),
                platform: safe(platform), network: online.map { $0 ? "online" : "offline" }, session: session?.rawValue,
                sync: DiagnosticsReport.SyncSummary(
                    userId: store.userID.string, deviceId: state.deviceId?.string, registered: state.registered,
                    hasCursor: state.hasCursor, cursor: state.cursor, fullResyncs: state.fullResyncs,
                    snapshotUnfinished: state.snapshotSeq != nil, stopped: state.stopped.map(safe),
                    clockSkewSeconds: state.clockSkewSeconds, lastServerTime: state.lastServerTime.map(StoreDate.text)),
                outbox: DiagnosticsReport.Outbox(
                    total: groups.reduce(0) { $0 + $1.0.count },
                    paused: groups.filter { $0.0.paused != nil }.reduce(0) { $0 + $1.0.count },
                    oldestCreatedAt: groups.compactMap(\.1).min().map(safe), groups: groups.map(\.0)),
                queues: DiagnosticsReport.Queues(
                    uploadsQueued: uploads?["queued"] ?? 0, uploadsFailing: uploads?["failing"] ?? 0,
                    downloads: try counts(db, "SELECT state AS k, COUNT(*) AS n FROM download_queue GROUP BY state"),
                    cachedAssets: cache?["n"] ?? 0, cachedBytes: cache?["bytes"] ?? 0),
                assets: try counts(
                    db, "SELECT state AS k, COUNT(*) AS n FROM assets WHERE deleted_at IS NULL GROUP BY state"),
                notices: try counts(db, "SELECT kind AS k, COUNT(*) AS n FROM sync_notices GROUP BY kind"),
                processingFailures: try failures(db), log: ring.entries())
        }
    }

    /// The report as JSON with sorted keys, snake_case.
    public static func build(
        store: LocalStore, platform: String, appVersion: String, online: Bool?, session: SessionState?,
        ring: LogRing = SaverLog.ring, now: Date = Date()
    ) throws -> Data {
        let report = try report(
            store: store, platform: platform, appVersion: appVersion, online: online, session: session, ring: ring,
            now: now)
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        return try encoder.encode(report)
    }

    private static func counts(_ db: Database, _ sql: String) throws -> [String: Int] {
        var out: [String: Int] = [:]
        for row in try Row.fetchAll(db, sql: sql) { out[safe(row["k"])] = row["n"] }
        return out
    }

    /// Jobs and pushes that failed: a failed reading, transcript or polish state, and a reminder
    /// delivery that failed or expired. Ids and states only; the error text stays in the row.
    private static func failures(_ db: Database) throws -> [DiagnosticsReport.Failure] {
        let sources: [(String, String, String)] = [
            ("reading_content", "state", "state = 'failed'"),
            ("transcripts", "state", "state = 'failed'"),
            ("product_details", "polish_state", "polish_state = 'failed'"),
            ("reminder_deliveries", "state", "state IN ('failed', 'expired')"),
        ]
        var out: [DiagnosticsReport.Failure] = []
        for (table, column, condition) in sources {
            let rows = try Row.fetchAll(
                db, sql: "SELECT id, \(column) AS state FROM \(table) WHERE deleted_at IS NULL AND \(condition) ORDER BY id")
            out += rows.map { DiagnosticsReport.Failure(entity: table, id: safe($0["id"]), state: safe($0["state"])) }
        }
        return Array(out.prefix(maxFailures))
    }
}

extension SyncEngine {
    /// The diagnostics file for this account (Settings offers it for sharing).
    public func exportDiagnostics(appVersion: String, ring: LogRing = SaverLog.ring) throws -> Data {
        try DiagnosticsExport.build(
            store: store, platform: platform.rawValue, appVersion: appVersion, online: online,
            session: transport.sessionState(), ring: ring, now: clock())
    }
}
