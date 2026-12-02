import Foundation
import Supabase

/// Typed client for the `02` RPC catalog. Each RPC takes one `jsonb` argument `p`.
///
/// Every call first gets a valid access token, so no request is sent without the user's JWT.
/// `upgrade_required` and `account_deleted` responses throw `RemoteError`. A 401 makes the app
/// refresh once and retry.
public struct SyncRPC: Sendable {
    let account: RemoteAccount

    public func push(_ request: PushRequest) async throws -> PushResponse {
        try await invoke("sync_push", request)
    }

    public func pull(_ request: PullRequest) async throws -> PullResponse {
        try await invoke("sync_pull", request)
    }

    public func snapshot(_ request: SnapshotRequest) async throws -> SnapshotResponse {
        try await invoke("sync_snapshot", request)
    }

    public func registerDevice(_ request: RegisterDeviceRequest) async throws -> RegisterDeviceResponse {
        try await invoke("register_device", request)
    }

    /// Calls `function` with `{"p": request}` and decodes the response. Typed wrappers for the
    /// RPCs that later WPs add (`asset_mark_uploaded`, `delete_account`, `search`,
    /// `refresh_claim`) call this.
    public func invoke<Request: Encodable & Sendable, Response: Decodable>(
        _ function: String, _ request: Request
    ) async throws -> Response {
        let data: Data
        do {
            data = try await send(function, request)
        } catch RemoteError.accessTokenRejected where account.role.refreshesSessions {
            try await account.refreshSession()
            data = try await send(function, request)
        }
        return try Self.decode(Response.self, from: data)
    }

    private func send<Request: Encodable & Sendable>(_ function: String, _ request: Request) async throws -> Data {
        _ = try await account.accessToken()
        do {
            return try await account.client.rpc(function, params: Envelope(p: request)).execute().data
        } catch let error as PostgrestError {
            throw Self.map(error)
        } catch let error as HTTPError {
            if error.response.statusCode == 401 { throw RemoteError.accessTokenRejected }
            throw RemoteError.server(
                code: String(error.response.statusCode), message: String(decoding: error.data, as: UTF8.self))
        }
    }

    static func decode<Response: Decodable>(_ type: Response.Type, from data: Data) throws -> Response {
        let decoder = WireDate.decoder()
        let status = try decoder.decode(StatusFields.self, from: data)
        if status.upgradeRequired == true {
            throw RemoteError.upgradeRequired(minimumProtocolVersion: status.minProtocolVersion)
        }
        if status.status == "account_deleted" || status.accountDeleted == true {
            throw RemoteError.accountDeleted
        }
        do {
            return try decoder.decode(Response.self, from: data)
        } catch {
            throw RemoteError.unexpectedResponse("\(error)")
        }
    }

    static func map(_ error: PostgrestError) -> RemoteError {
        switch error.code {
        case "22023": .malformedRequest(error.message)
        case "42501": .notAuthorized(error.message)
        // PostgREST: JWT expired or invalid.
        case "PGRST301", "PGRST302", "PGRST303": .accessTokenRejected
        default: .server(code: error.code, message: error.message)
        }
    }

    private struct Envelope<P: Encodable & Sendable>: Encodable, Sendable {
        let p: P
    }

    /// Fields every response can carry (`02` §3 wire details, `03` account deletion).
    private struct StatusFields: Decodable {
        var upgradeRequired: Bool?
        var minProtocolVersion: Int?
        var status: String?
        var accountDeleted: Bool?

        enum CodingKeys: String, CodingKey {
            case upgradeRequired = "upgrade_required", minProtocolVersion = "min_protocol_version", status
            case accountDeleted = "account_deleted"
        }
    }
}
