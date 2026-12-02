import Foundation
import GRDB

/// How a network operation ended. Only `completed` means everything was sent and applied.
public enum SyncOutcome: Equatable, Sendable {
    case completed
    /// No network: nothing was sent.
    case offline
    /// No valid session (`expired` or signed out): push and pull wait for sign-in (`02` §11).
    case sessionUnavailable
    /// `upgrade_required` or `account_deleted` stopped sync for this account.
    case stopped(String)
    /// The connection failed mid-way. Unacknowledged ops stay in the outbox.
    case networkError(String)
}

/// Why an operation stopped early; turned into a `SyncOutcome` at the public API.
enum SyncInterruption: Error {
    case offline, session, stopped(String), network(String)

    var outcome: SyncOutcome {
        switch self {
        case .offline: .offline
        case .session: .sessionUnavailable
        case let .stopped(reason): .stopped(reason)
        case let .network(message): .networkError(message)
        }
    }

    /// For the log: a code, never the network error's message.
    var code: String {
        switch self {
        case .offline: "offline"
        case .session: "session"
        case let .stopped(reason): reason
        case .network: "network"
        }
    }
}

extension SyncEngine {
    // MARK: - Public operations

    /// Registers if needed, resumes an unfinished full resync, pushes, runs a full resync when the
    /// push asked for one or the account has no cursor yet (first sign-in), then pulls until
    /// caught up.
    @discardableResult
    public func sync() async throws -> SyncOutcome {
        try await run {
            try await self.ensureRegistered()
            if try self.syncState().snapshotSeq != nil { _ = try await self.runFullResync(pageLimit: nil, stopAfter: nil) }
            let resync = try await self.runPush()
            if try resync || !self.syncState().hasCursor { _ = try await self.runFullResync(pageLimit: nil, stopAfter: nil) }
            try await self.runPull()
        }
    }

    /// Pushes every op that is not paused, in FIFO batches.
    @discardableResult
    public func push() async throws -> SyncOutcome {
        try await run {
            try await self.ensureRegistered()
            _ = try await self.runPush()
        }
    }

    /// Pulls pages until `has_more` is false. `full_resync_required` runs a full resync first.
    @discardableResult
    public func pull() async throws -> SyncOutcome {
        try await run { try await self.runPull() }
    }

    /// Runs or resumes a full resync (`02` §5), then pulls. With `stopAfterPages` it stops after
    /// that many pages and keeps its progress; the next `sync` or `fullResync` resumes it.
    @discardableResult
    public func fullResync(pageLimit: Int? = nil, stopAfterPages: Int? = nil) async throws -> SyncOutcome {
        try await run {
            if try await self.runFullResync(pageLimit: pageLimit, stopAfter: stopAfterPages) {
                try await self.runPull()
            }
        }
    }

    /// Runs `body` alone, after the network checks, and maps interruptions to outcomes.
    func run(_ operation: String = #function, _ body: @escaping () async throws -> Void) async throws -> SyncOutcome {
        await acquire()
        defer { release() }
        let started = Date()
        do {
            try requireNetwork()
            try await body()
            SaverLog.log(
                .info, .sync, "run",
                ["op": .string(operation), "outcome": "completed", "ms": .int(Int(Date().timeIntervalSince(started) * 1000))])
            return .completed
        } catch let interruption as SyncInterruption {
            let quiet = interruption.code == "offline" || interruption.code == "session"
            SaverLog.log(
                quiet ? .info : .warn, .sync, "run", ["op": .string(operation), "outcome": .string(interruption.code)])
            return interruption.outcome
        } catch {
            SaverLog.failure(.sync, "run_failed", error, ["op": .string(operation)])
            throw error
        }
    }

    func acquire() async {
        while busy { await withCheckedContinuation { waiters.append($0) } }
        busy = true
    }

    func release() {
        busy = false
        if !waiters.isEmpty { waiters.removeFirst().resume() }
    }

    func requireNetwork() throws {
        guard online else { throw SyncInterruption.offline }
        if let stopped = try syncState().stopped {
            // upgrade_required is kept with the protocol version it answered; a newer build retries.
            if stopped.hasPrefix(Self.upgradeRequired), stopped != Self.upgradeMarker {
                try dbWrite { db in try db.execute(sql: "UPDATE sync_state SET stopped = NULL WHERE id = 1") }
            } else {
                throw SyncInterruption.stopped(stopped.hasPrefix(Self.upgradeRequired) ? Self.upgradeRequired : stopped)
            }
        }
        guard transport.sessionState() == .valid else { throw SyncInterruption.session }
    }

    /// One server call. Session, protocol and network failures become interruptions; every
    /// answer's `server_time` advances the clock.
    func call<T: Sendable>(_ request: () async throws -> T, serverTime: (T) -> Date) async throws -> T {
        let response: T
        do {
            response = try await request()
        } catch {
            try interrupt(error)
        }
        let time = serverTime(response)
        hlc.receive(time: time)
        try dbWrite { db in
            try saveClock(db)
            try db.execute(
                sql: "UPDATE sync_state SET last_server_time = ? WHERE id = 1", arguments: [StoreDate.text(time)])
        }
        return response
    }

    /// Rethrows session, protocol and network failures as interruptions; other errors unchanged.
    func interrupt(_ error: any Error) throws -> Never {
        switch error {
        case RemoteError.sessionExpired, RemoteError.signedOut, RemoteError.accessTokenUnavailable,
            RemoteError.accessTokenRejected:
            throw SyncInterruption.session
        case RemoteError.upgradeRequired:
            try halt(Self.upgradeMarker)
            throw SyncInterruption.stopped(Self.upgradeRequired)
        case RemoteError.accountDeleted:
            try halt(Self.accountDeleted)
            throw SyncInterruption.stopped(Self.accountDeleted)
        case let error as URLError:
            throw SyncInterruption.network(error.localizedDescription)
        default:
            throw error
        }
    }

    static var upgradeRequired: String { "upgrade_required" }
    static var accountDeleted: String { "account_deleted" }
    static var upgradeMarker: String { "\(upgradeRequired):\(SyncProtocol.version)" }

    /// Stops sync for this account. `account_deleted` also tells the stop handler, which signs out.
    private func halt(_ reason: String) throws {
        SaverLog.log(.warn, .sync, "stopped", ["reason": .string(reason)])
        try dbWrite { db in
            try db.execute(sql: "UPDATE sync_state SET stopped = ? WHERE id = 1", arguments: [reason])
        }
        if reason == Self.accountDeleted, let onStop {
            Task { await onStop(reason) }
        }
    }

    func ensureRegistered() async throws {
        guard try !syncState().registered else { return }
        let request = RegisterDeviceRequest(deviceID: deviceID, platform: .some(platform), name: .some(deviceName))
        let response = try await call({ try await self.transport.registerDevice(request) }, serverTime: \.serverTime)
        guard response.status == .applied else {
            throw SyncEngineError.registrationRejected(response.status.rawValue)
        }
        try dbWrite { db in
            try db.execute(sql: "UPDATE sync_state SET registered = 1 WHERE id = 1")
        }
        SaverLog.log(.info, .sync, "registered", ["device": .string(deviceID.string)])
    }

    // MARK: - Push (02 §3)

    /// Returns `full_resync_required`.
    func runPush() async throws -> Bool {
        var resync = false
        var sent = Set<EntityID>()
        let encoder = JSONEncoder()
        while true {
            let ops = try dbRead { db in try SyncDatabase.ops(db, paused: false) }
                .filter { !sent.contains($0.clientChangeId) }
            guard !ops.isEmpty else { return resync }
            var batch: [OutboxEntry] = []
            var size = 0
            for op in ops {
                size += try encoder.encode(PushChange(op)).count
                if !batch.isEmpty && (batch.count >= Self.batchChanges || size > Self.batchBytes) { break }
                batch.append(op)
            }
            let ids = batch.map(\.clientChangeId)
            sent.formUnion(ids)
            let state = try syncState()
            let request = PushRequest(
                deviceID: deviceID, cursor: state.hasCursor ? state.cursor : nil, clientNow: clock(),
                changes: batch.map(PushChange.init))
            // Counted before sending: the server may apply a batch whose answer never arrives, so an
            // op with attempts > 0 is never edited in place again (note coalescing).
            try countAttempt(ids)
            inFlight.formUnion(ids)
            defer { inFlight.subtract(ids) }
            let response: PushResponse
            do {
                response = try await call({ try await self.transport.push(request) }, serverTime: \.serverTime)
            } catch SyncInterruption.network(let message) {
                try recordError(ids, error: message)
                SaverLog.log(.warn, .sync, "push_failed", ["ops": .int(ids.count)])
                throw SyncInterruption.network(message)
            }
            resync = resync || response.fullResyncRequired
            let acks = Dictionary(response.acks.map { ($0.clientChangeID, $0) }) { first, _ in first }
            try dbWrite { db in
                try db.execute(
                    sql: "UPDATE sync_state SET clock_skew_seconds = ? WHERE id = 1",
                    arguments: [response.clockSkewSeconds])
                for op in batch { try acknowledge(op, acks[op.clientChangeId], db: db) }
            }
            SaverLog.log(
                .info, .sync, "push",
                ["ops": .int(batch.count), "acked": .int(acks.count), "resync": .bool(response.fullResyncRequired)])
        }
    }

    private func countAttempt(_ ids: [EntityID]) throws {
        try dbWrite { db in
            for id in ids {
                try db.execute(
                    sql: "UPDATE outbox SET attempts = attempts + 1 WHERE client_change_id = ?", arguments: [id])
            }
        }
    }

    private func recordError(_ ids: [EntityID], error: String) throws {
        try dbWrite { db in
            for id in ids {
                try db.execute(
                    sql: "UPDATE outbox SET last_error = ? WHERE client_change_id = ?", arguments: [error, id])
            }
        }
    }

    /// The client action for each ack status (`02` Acknowledgements).
    private func acknowledge(_ op: OutboxEntry, _ ack: Ack?, db: Database) throws {
        guard let ack else {
            SaverLog.log(.warn, .sync, "no_ack", ["entity": .string(op.entity.rawValue), "id": .string(op.entityId.string)])
            try db.execute(
                sql: "UPDATE outbox SET last_error = 'no ack' WHERE client_change_id = ?",
                arguments: [op.clientChangeId])
            return
        }
        switch ack.status {
        case .applied, .alreadyApplied:
            try db.execute(sql: "DELETE FROM outbox WHERE client_change_id = ?", arguments: [op.clientChangeId])
            if let seq = ack.seq, SyncedTables.type(for: op.entity) != nil {
                try db.execute(
                    sql: "UPDATE \(op.entity.rawValue) SET seq = ? WHERE id = ? AND (seq IS NULL OR seq < ?)",
                    arguments: [seq, op.entityId, seq])
            }
        case .purged:
            // A restore of an item purged meanwhile: nothing to keep; the user is told.
            SaverLog.log(
                .warn, .sync, "restore_dropped", ["entity": .string(op.entity.rawValue), "id": .string(op.entityId.string)])
            try db.execute(sql: "DELETE FROM outbox WHERE client_change_id = ?", arguments: [op.clientChangeId])
            try SyncDatabase.addNotice(
                db, kind: ack.status.rawValue, entity: op.entity, id: op.entityId, detail: Self.detail(ack), at: clock())
            // The answer names the purge: the item is its tombstone now, not after the next pull.
            if let purgedAt = ack.purgedAt {
                let current = try RowCodec.load(op.entity, id: op.entityId, in: db)
                let tombstone: JSONMap = [
                    "id": .string(op.entityId.string), "seq": current?["seq"] ?? .null,
                    "deleted_at": .string(WireDate.string(ack.deletedAt ?? purgedAt)),
                    "purged_at": .string(WireDate.string(purgedAt)),
                ]
                try applyIncoming(op.entity, row: tombstone, db: db)
            }
        case .targetDeleted, .forbiddenReference, .forbiddenField, .invalid:
            SaverLog.log(
                .warn, .sync, "op_paused",
                [
                    "status": .string(ack.status.rawValue), "entity": .string(op.entity.rawValue),
                    "id": .string(op.entityId.string),
                ])
            var paused = op
            paused.paused = ack.status.rawValue
            paused.detail = Self.detail(ack)
            try paused.update(db, columns: ["paused", "detail"])
        default:
            throw SyncEngineError.unknownAckStatus(ack.status.rawValue)
        }
    }

    static func detail(_ ack: Ack) -> JSONMap {
        var detail: JSONMap = ["status": .string(ack.status.rawValue)]
        if let field = ack.field { detail["field"] = .string(field) }
        if let text = ack.detail { detail["detail"] = .string(text) }
        if let date = ack.deletedAt { detail["deleted_at"] = .string(WireDate.string(date)) }
        if let date = ack.purgedAt { detail["purged_at"] = .string(WireDate.string(date)) }
        return detail
    }

    // MARK: - Pull (02 §4)

    func runPull() async throws {
        var changes = 0
        while true {
            let since = try syncState().cursor
            let request = PullRequest(since: since, limit: Self.pullLimit, deviceID: deviceID)
            let response = try await call({ try await self.transport.pull(request) }, serverTime: \.serverTime)
            if response.fullResyncRequired {
                _ = try await runFullResync(pageLimit: nil, stopAfter: nil)
                continue
            }
            try dbWrite { db in
                for change in response.changes {
                    if change.op == .purge {
                        try applyServerPurge(change.entity, id: change.id, db: db)
                    } else if let row = change.row {
                        try applyIncoming(change.entity, row: row, db: db)
                    }
                }
                // last_server_time: the server time of the last pull page (reminder "as of" text, WP-3.4).
                try db.execute(
                    sql: "UPDATE sync_state SET cursor = ?, has_cursor = 1, last_server_time = ? WHERE id = 1",
                    arguments: [response.cursor, StoreDate.text(response.serverTime)])
                try saveClock(db)
            }
            changes += response.changes.count
            if !response.hasMore {
                if changes > 0 { SaverLog.log(.info, .sync, "pull", ["changes": .int(changes)]) }
                return
            }
        }
    }

    // MARK: - Full resync (02 §5)

    /// Returns true when the resync finished, false when it stopped after `stopAfter` pages.
    func runFullResync(pageLimit: Int?, stopAfter: Int?) async throws -> Bool {
        var pages = 0
        while true {
            let state = try syncState()
            var request = SnapshotRequest(
                limit: state.snapshotLimit ?? pageLimit ?? Self.snapshotLimit, deviceID: deviceID)
            if let seq = state.snapshotSeq, let entity = state.snapshotEntity {
                request.snapshotSeq = seq
                request.cursor = SnapshotCursor(entity: SyncEntity(rawValue: entity), id: state.snapshotAfterId)
            }
            let response = try await call({ try await self.transport.snapshot(request) }, serverTime: \.serverTime)
            if response.fullResyncRequired {
                try dbWrite { db in try resetSnapshot(db) }
                continue
            }
            try dbWrite { db in
                if state.snapshotSeq == nil {
                    try db.execute(sql: "DELETE FROM sync_snapshot_seen")
                }
                for item in response.rows {
                    try applyIncoming(item.entity, row: item.row, db: db)
                    try db.execute(
                        sql: "INSERT OR IGNORE INTO sync_snapshot_seen (entity, id) VALUES (?, ?)",
                        arguments: [item.entity, item.id])
                }
                for entity in response.completedEntities { try prune(entity, db: db) }
                if response.hasMore {
                    try db.execute(
                        sql: """
                            UPDATE sync_state SET snapshot_seq = ?, snapshot_entity = ?, snapshot_after_id = ?,
                                snapshot_limit = ? WHERE id = 1
                            """,
                        arguments: [
                            response.snapshotSeq, response.cursor?.entity, response.cursor?.id, request.limit,
                        ])
                } else {
                    try resetSnapshot(db)
                    try db.execute(
                        sql: """
                            UPDATE sync_state SET cursor = ?, has_cursor = 1, full_resyncs = full_resyncs + 1
                            WHERE id = 1
                            """,
                        arguments: [response.snapshotSeq])
                }
                try saveClock(db)
            }
            if !response.hasMore {
                SaverLog.log(.info, .sync, "full_resync", ["pages": .int(pages + 1)])
                return true
            }
            pages += 1
            if let stopAfter, pages >= stopAfter { return false }
        }
    }

    private func resetSnapshot(_ db: Database) throws {
        try db.execute(
            sql: """
                UPDATE sync_state SET snapshot_seq = NULL, snapshot_entity = NULL, snapshot_after_id = NULL,
                    snapshot_limit = NULL WHERE id = 1
                """)
        try db.execute(sql: "DELETE FROM sync_snapshot_seen")
    }

    /// §5 step 4: local rows of a finished entity that were in no page and have no pending op go.
    private func prune(_ entity: SyncEntity, db: Database) throws {
        guard SyncedTables.type(for: entity) != nil else { return }
        let gone = try EntityID.fetchAll(
            db,
            sql: """
                SELECT id FROM \(entity.rawValue)
                WHERE id NOT IN (SELECT id FROM sync_snapshot_seen WHERE entity = ?)
                  AND id NOT IN (SELECT entity_id FROM outbox WHERE entity = ?)
                """,
            arguments: [entity, entity])
        for id in gone { try applyServerPurge(entity, id: id, db: db) }
    }

    // MARK: - Merge on apply

    /// The server row, then every op of the row in the outbox (paused ones too) on top by the
    /// server's rules. A purged item is only its tombstone; rows of an item with a pending local
    /// purge are ignored.
    func applyIncoming(_ entity: SyncEntity, row: JSONMap, db: Database) throws {
        for version in RowMerge.fieldVersions(of: row).values { hlc.receive(version: version) }
        // An entity with no local table (collection pages, WP-10.11, are web-only) is skipped.
        guard SyncedTables.type(for: entity) != nil else { return }
        guard let id = row["id"]?.stringValue.flatMap(EntityID.init) else { return }
        if entity == .items, (row["purged_at"] ?? .null) != .null {
            if let current = try RowCodec.load(.items, id: id, in: db) { try keepBeforePurge(.items, row: current, db: db) }
            let tombstone = RowMerge.tombstone(row, now: nowText)
            try RowCodec.save(.items, row: tombstone, in: db, now: clock())
            try SyncDatabase.saveBase(db, entity: .items, id: id, row: tombstone)
            return
        }
        if let item = RowMerge.itemID(of: entity, row: row).flatMap(EntityID.init),
            try OutboxEntry.filter(Column("entity") == SyncEntity.items && Column("entity_id") == item
                && Column("op") == OutboxOp.purge).fetchCount(db) > 0
        {
            return
        }
        try rebuild(entity, id: id, base: row, db: db)
    }

    /// Local row = `base` with every pending op of the row on top. With no base and no op the row
    /// goes (a local create that was discarded).
    func rebuild(_ entity: SyncEntity, id: EntityID, base: JSONMap?, db: Database) throws {
        let ops = try SyncDatabase.ops(db, entity: entity, id: id).filter { [.upsert, .delete, .restore].contains($0.op) }
        if base == nil && ops.isEmpty {
            try applyPurge(entity, id: id, db: db)
            return
        }
        var merged = base ?? Self.emptyRow(id)
        for op in ops {
            merged = RowMerge.overlay(merged, op: op.op, fields: op.fields, versions: op.versions, now: nowText)
        }
        try RowCodec.save(entity, row: merged, in: db, now: clock())
        if let base { try SyncDatabase.saveBase(db, entity: entity, id: id, row: base) }
        if entity == .noteRevisions, let item = merged["item_id"]?.stringValue {
            try refreshNote(item, db: db)
        } else if entity == .items {
            try refreshNote(id.string, db: db)
        }
    }

    /// A row the server hard-deleted (a pull's `op: purge`, or a row no snapshot page held).
    func applyServerPurge(_ entity: SyncEntity, id: EntityID, db: Database) throws {
        guard SyncedTables.type(for: entity) != nil else { return }
        if let row = try RowCodec.load(entity, id: id, in: db) { try keepBeforePurge(entity, row: row, db: db) }
        try applyPurge(entity, id: id, db: db)
    }

    /// A server purge is about to remove `row` locally. While its item has pending work (the
    /// edit that gets `target_deleted`), the local item, its revisions and its assets are kept
    /// first, so "Keep as new item" can still copy them.
    func keepBeforePurge(_ entity: SyncEntity, row: JSONMap, db: Database) throws {
        guard let item = RowMerge.itemID(of: entity, row: row), let itemID = EntityID(item),
            try SyncDatabase.hasWork(db, itemID: item)
        else { return }
        if let itemRow = try RowCodec.load(.items, id: itemID, in: db), (itemRow["purged_at"] ?? .null) == .null {
            try SyncDatabase.keep(db, entity: .items, itemID: item, row: itemRow)
        }
        for revision in try revisions(of: item, db: db) {
            try SyncDatabase.keep(db, entity: .noteRevisions, itemID: item, row: revision)
        }
        let assets = try EntityID.fetchAll(db, sql: "SELECT id FROM assets WHERE item_id = ?", arguments: [itemID])
        for asset in assets {
            if let assetRow = try RowCodec.load(.assets, id: asset, in: db) {
                try SyncDatabase.keep(db, entity: .assets, itemID: item, row: assetRow)
            }
        }
    }

    /// Removes a row locally (a server purge, or a local create that was discarded).
    func applyPurge(_ entity: SyncEntity, id: EntityID, db: Database) throws {
        let row = try RowCodec.load(entity, id: id, in: db)
        try RowCodec.delete(entity, id: id, in: db)
        try SyncDatabase.deleteBase(db, entity: entity, id: id)
        if entity == .noteRevisions, let item = row?["item_id"]?.stringValue { try refreshNote(item, db: db) }
    }
}
