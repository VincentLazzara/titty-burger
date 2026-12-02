import Foundation
import GRDB

/// A server job that failed for an item: its reading or transcript state, or its cut-out. The
/// diagnostics export lists the same rows under `processing_failures`.
public struct ProcessingFailure: Sendable, Equatable, Identifiable {
    public enum Kind: String, Sendable, CaseIterable {
        case reading, transcript, polish

        /// The `jobs.kind` that `rerun` takes (`03`).
        public var jobKind: String {
            switch self {
            case .reading: "archive"
            case .transcript: "transcribe"
            case .polish: "polish"
            }
        }
    }

    public var itemID: EntityID
    public var kind: Kind
    /// The server's message (`reading_content.error`, `transcripts.error`); a cut-out has none.
    public var error: String?
    /// A `rerun` op for this job is waiting in the outbox.
    public var retrying: Bool

    public var id: String { "\(kind.rawValue):\(itemID.string)" }
}

extension SyncEngine {
    /// Failed jobs of live items. `unsupported` is not here: a retry cannot change it.
    public func processingFailures() throws -> [ProcessingFailure] {
        try dbRead { db in
            let pending = try Self.pendingReruns(db)
            var failures: [ProcessingFailure] = []
            let sources: [(ProcessingFailure.Kind, String)] = [
                (.reading, "SELECT t.id AS id, t.error AS error FROM reading_content t WHERE t.state = 'failed'"),
                (.transcript, "SELECT t.id AS id, t.error AS error FROM transcripts t WHERE t.state = 'failed'"),
                (.polish, "SELECT t.id AS id, NULL AS error FROM product_details t WHERE t.polish_state = 'failed'"),
            ]
            for (kind, select) in sources {
                let rows = try Row.fetchAll(
                    db,
                    sql: """
                        \(select) AND t.deleted_at IS NULL AND t.id IN
                            (SELECT id FROM items WHERE deleted_at IS NULL AND purged_at IS NULL)
                        ORDER BY t.id
                        """)
                for row in rows {
                    let itemID: EntityID = row["id"]
                    failures.append(
                        ProcessingFailure(
                            itemID: itemID, kind: kind, error: row["error"],
                            retrying: pending.contains("\(itemID.string):\(kind.jobKind)")))
                }
            }
            return failures
        }
    }

    /// Retry: a `rerun` op starts the failed job again (`03`). One op waits per job. Returns false
    /// when one is already waiting.
    @discardableResult
    public func retryProcessing(itemID: EntityID, kind: ProcessingFailure.Kind) throws -> Bool {
        let queued = try dbWrite { db -> Bool in
            guard try !Self.pendingReruns(db).contains("\(itemID.string):\(kind.jobKind)") else { return false }
            var entry = OutboxEntry(
                entity: .jobs, entityId: itemID, op: .rerun,
                fields: ["item_id": .string(itemID.string), "kind": .string(kind.jobKind)], createdAt: clock())
            try entry.insert(db)
            return true
        }
        if queued { trigger(.localChange) }
        return queued
    }

    /// `<item id>:<job kind>` of every `rerun` op that waits to be pushed.
    static func pendingReruns(_ db: Database) throws -> Set<String> {
        let ops = try OutboxEntry.filter(Column("op") == OutboxOp.rerun && Column("paused") == nil).fetchAll(db)
        return Set(
            ops.compactMap { op in
                guard let item = op.fields["item_id"]?.stringValue, let kind = op.fields["kind"]?.stringValue else {
                    return nil
                }
                return "\(item):\(kind)"
            })
    }
}
