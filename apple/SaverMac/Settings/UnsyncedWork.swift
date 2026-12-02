import SaverCore

/// Work that exists only on this Mac until it syncs (SYS-05).
struct UnsyncedWork: Equatable, Sendable {
    /// Local changes the server does not have, paused ones included.
    var changes = 0
    /// The part of `changes` that waits for Retry or Discard.
    var needingAttention = 0
    /// Files this Mac still has to upload, and files that failed to upload.
    var files = 0

    var isEmpty: Bool { changes == 0 && files == 0 }
}

extension SyncEngine {
    func unsyncedWork() async -> UnsyncedWork {
        let outbox = (try? outbox()) ?? []
        var files = Set((try? uploadQueue()) ?? [])
        for entry in (try? attention()) ?? [] where entry.kind == "asset_failed" {
            if let id = entry.entityID { files.insert(id) }
        }
        return UnsyncedWork(
            changes: outbox.count, needingAttention: outbox.filter { $0.paused != nil }.count, files: files.count)
    }
}
