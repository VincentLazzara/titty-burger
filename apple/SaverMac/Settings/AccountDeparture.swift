import Foundation
import GRDB
import SaverCore

/// Leaving an account on this Mac (SYS-05, `03` Account deletion, `02` §11): the server request
/// for account deletion and removing downloaded content. Signing out keeps an account's database
/// and pending work; only deletion removes them, and only for the deleted account.
enum AccountDeparture {
    enum DeletionRequest: Equatable, Sendable {
        case requested
        case emailMismatch
    }

    /// `delete_account`. A repeated request (`account_deleted`) counts as requested. Nothing on
    /// this Mac changes here: when the request fails, the error is thrown and the account stays.
    static func requestDeletion(remote: RemoteAccount, confirmEmail: String) async throws -> DeletionRequest {
        do {
            let response: DeleteResponse = try await remote.rpc.invoke(
                "delete_account", DeleteRequest(confirmEmail: confirmEmail))
            switch response.status {
            case "requested": return .requested
            case "email_mismatch": return .emailMismatch
            default: throw RemoteError.unexpectedResponse("delete_account status \(response.status)")
            }
        } catch RemoteError.accountDeleted {
            return .requested
        }
    }

    /// Stops the engine, then deletes every downloaded file that the server also holds: uploaded
    /// originals, thumbnails and files of items kept offline (pins stay; the files download again
    /// after the next sign-in). Files that unsynced work needs stay: an asset that is not
    /// `uploaded`, one in the upload queue or named by an outbox op, one kept for "Keep as new
    /// item", and a file that such an asset shares by equal bytes. Returns the bytes freed.
    @discardableResult
    static func removeDownloadedContent(from engine: SyncEngine) async throws -> Int64 {
        await engine.stop()
        let directory = engine.store.directoryURL
        return try await engine.store.pool.write { db in
            let rows = try Row.fetchAll(
                db,
                sql: """
                    SELECT c.asset_id, c.path, c.bytes,
                        (a.id IS NOT NULL AND (a.state != 'uploaded'
                            OR c.asset_id IN (SELECT asset_id FROM upload_queue)
                            OR c.asset_id IN (SELECT entity_id FROM outbox WHERE entity = 'assets')))
                        OR c.asset_id IN (SELECT id FROM sync_kept WHERE entity = 'assets') AS needed
                    FROM local_asset_cache c LEFT JOIN assets a ON a.id = c.asset_id
                    """)
            let neededPaths = Set(rows.filter { $0["needed"] as Bool }.map { $0["path"] as String })
            var freed: [String: Int64] = [:]
            for row in rows where !(row["needed"] as Bool) {
                let path: String = row["path"]
                try db.execute(
                    sql: "DELETE FROM local_asset_cache WHERE asset_id = ?", arguments: [row["asset_id"] as String])
                if !neededPaths.contains(path) { freed[path] = max(freed[path] ?? 0, row["bytes"] as Int64) }
            }
            // Inside the transaction, so a concurrent write of the same bytes cannot point at a deleted file.
            for path in freed.keys { try? FileManager.default.removeItem(at: directory.appendingPathComponent(path)) }
            let bytes = freed.values.reduce(0, +)
            SaverLog.log(.info, .blobs, "removed_downloads", ["files": .int(freed.count), "bytes": .int(Int(bytes))])
            return bytes
        }
    }

    private struct DeleteRequest: Encodable, Sendable {
        let confirmEmail: String

        enum CodingKeys: String, CodingKey {
            case protocolVersion = "protocol_version", confirmEmail = "confirm_email"
        }

        func encode(to encoder: any Encoder) throws {
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encode(SyncProtocol.version, forKey: .protocolVersion)
            try container.encode(confirmEmail, forKey: .confirmEmail)
        }
    }

    private struct DeleteResponse: Decodable, Sendable {
        let status: String
    }
}
