import CryptoKit
import Foundation

@testable import SaverCore

/// Service-role access to the local stack for the scenario driver: Auth admin, PostgREST reads,
/// test-only RPCs, Storage (schema.json in tools/fixtures/sync-scenarios).
struct ScenarioStack: Sendable {
    let stack: LocalStack

    struct HTTPFailure: Error, CustomStringConvertible {
        let status: Int
        let body: String
        let path: String
        var description: String { "HTTP \(status) for \(path): \(body)" }
    }

    @discardableResult
    func request(
        _ method: String, _ path: String, json: JSONValue? = nil, data: Data? = nil, token: String? = nil,
        key: String? = nil, headers: [String: String] = [:]
    ) async throws -> Data {
        let url = path.hasPrefix("http") ? URL(string: path)! : URL(string: stack.url.absoluteString + path)!
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.setValue(key ?? stack.anonKey, forHTTPHeaderField: "apikey")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let json {
            request.httpBody = try JSONEncoder().encode(json)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        } else if let data {
            request.httpBody = data
        }
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        let (body, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            throw HTTPFailure(status: status, body: String(decoding: body, as: UTF8.self), path: path)
        }
        return body
    }

    func decode(_ data: Data) throws -> JSONValue {
        data.isEmpty ? .null : try JSONDecoder().decode(JSONValue.self, from: data)
    }

    var service: String { stack.serviceRoleKey }

    // MARK: - Auth

    func createUser(email: String, password: String) async throws -> EntityID {
        let body = try decode(
            await request(
                "POST", "/auth/v1/admin/users",
                json: .object(["email": .string(email), "password": .string(password), "email_confirm": .bool(true)]),
                token: service, key: service))
        guard case let .object(user) = body, let id = user["id"]?.stringValue.flatMap(EntityID.init) else {
            throw StackError("admin create user returned \(body)")
        }
        return id
    }

    func deleteUser(_ id: EntityID) async throws {
        try await request("DELETE", "/auth/v1/admin/users/\(id.string)", token: service, key: service)
    }

    func accessToken(email: String, password: String) async throws -> String {
        let body = try decode(
            await request(
                "POST", "/auth/v1/token?grant_type=password",
                json: .object(["email": .string(email), "password": .string(password)])))
        guard case let .object(session) = body, let token = session["access_token"]?.stringValue else {
            throw StackError("sign-in returned \(body)")
        }
        return token
    }

    /// Revokes this session's refresh token (scope local). The access token stays valid until exp.
    func logout(accessToken: String) async throws {
        do {
            try await request("POST", "/auth/v1/logout?scope=local", token: accessToken)
        } catch let failure as HTTPFailure where [401, 403, 404].contains(failure.status) {}
    }

    // MARK: - PostgREST

    func serviceRPC(_ name: String, _ p: JSONMap) async throws -> JSONValue {
        try decode(
            await request(
                "POST", "/rest/v1/rpc/\(name)", json: .object(["p": .object(p)]), token: service, key: service))
    }

    /// Rows of `public.<table>`; filters are PostgREST filters such as `eq.<value>`.
    func select(_ table: String, filters: [(String, String)], token: String? = nil) async throws -> [JSONMap] {
        var components = URLComponents()
        components.queryItems = filters.map { URLQueryItem(name: $0.0, value: $0.1) }
        let query = components.percentEncodedQuery ?? ""
        let body = try decode(
            await request(
                "GET", "/rest/v1/\(table)?\(query)", token: token ?? service, key: token == nil ? service : nil))
        guard case let .array(rows) = body else { throw StackError("select returned \(body)") }
        return rows.compactMap { if case let .object(row) = $0 { row } else { nil } }
    }

    // MARK: - Storage

    func serviceUpload(bucket: String, path: String, data: Data, mime: String) async throws {
        try await request(
            "POST", "/storage/v1/object/\(bucket)/\(path)", data: data, token: service, key: service,
            headers: ["Content-Type": mime, "x-upsert": "true"])
    }

    func serviceDownload(bucket: String, path: String) async throws -> Data {
        let signed = try decode(
            await request(
                "POST", "/storage/v1/object/sign/\(bucket)/\(path)", json: .object(["expiresIn": .number(3600)]),
                token: service, key: service))
        guard case let .object(map) = signed, let url = map["signedURL"]?.stringValue else {
            throw StackError("sign returned \(signed)")
        }
        return try await request("GET", "/storage/v1\(url)", key: service)
    }

    func listObjects(bucket: String, prefix: String) async throws -> [JSONMap] {
        let body = try decode(
            await request(
                "POST", "/storage/v1/object/list/\(bucket)",
                json: .object(["prefix": .string(prefix), "limit": .number(1000), "offset": .number(0)]),
                token: service, key: service))
        guard case let .array(objects) = body else { throw StackError("list returned \(body)") }
        return objects.compactMap { if case let .object(object) = $0 { object } else { nil } }
    }
}

/// The worker with fixed outputs (schema.json `worker` step; `tools/syncsim/worker.py`).
final class WorkerSimulator: @unchecked Sendable {
    let stack: ScenarioStack
    let users: Set<String>
    private var claims: [String: [JSONMap]] = [:]

    init(stack: ScenarioStack, users: Set<String>) {
        self.stack = stack
        self.users = users
    }

    /// Claims at most one job of this scenario's users; every other job handed out is handed
    /// back with `test_release_claim` once the search ends. Returns 0 or 1.
    func claim(queue: String) async throws -> Int {
        var mine: JSONMap?
        var others: [JSONMap] = []
        for _ in 0..<20 {
            let response = try await stack.serviceRPC(
                "job_claim", ["queue": .string(queue), "vt_seconds": .number(600), "max": .number(10)])
            guard case let .object(map) = response, case let .array(jobs)? = map["jobs"] else {
                throw StackError("job_claim returned \(response)")
            }
            for case let .object(job) in jobs {
                if mine == nil, let user = job["user_id"]?.stringValue, users.contains(user) {
                    mine = job
                } else {
                    others.append(job)
                }
            }
            if mine != nil || jobs.isEmpty { break }
        }
        for job in others {
            _ = try await stack.serviceRPC(
                "test_release_claim", ["job_id": job["job_id"] ?? .null, "claim_token": job["claim_token"] ?? .null])
        }
        guard let mine else { return 0 }
        claims[queue, default: []].append(mine)
        return 1
    }

    func complete(queue: String, item: String?) async throws -> JSONMap {
        let job = try take(queue: queue, item: item)
        let outputs = try await self.outputs(job)
        return try object(
            await stack.serviceRPC(
                "job_complete",
                [
                    "job_id": job["job_id"] ?? .null, "claim_token": job["claim_token"] ?? .null,
                    "input_key": job["input_key"] ?? .null, "outputs": .array(outputs),
                ]))
    }

    func fail(queue: String, item: String?, retryable: Bool, outcome: String?, error: String) async throws -> JSONMap {
        let job = try take(queue: queue, item: item)
        var p: JSONMap = [
            "job_id": job["job_id"] ?? .null, "claim_token": job["claim_token"] ?? .null, "error": .string(error),
            "retryable": .bool(retryable),
        ]
        if let outcome { p["outcome"] = .string(outcome) }
        return try object(await stack.serviceRPC("job_fail", p))
    }

    private func object(_ value: JSONValue) throws -> JSONMap {
        guard case let .object(map) = value else { throw StackError("worker RPC returned \(value)") }
        return map
    }

    private func take(queue: String, item: String?) throws -> JSONMap {
        var jobs = claims[queue] ?? []
        guard let index = jobs.firstIndex(where: { item == nil || $0["item_id"]?.stringValue == item }) else {
            throw StackError("no claimed \(queue) job" + (item.map { " for item \($0)" } ?? ""))
        }
        let job = jobs.remove(at: index)
        claims[queue] = jobs
        return job
    }

    private func upload(user: String, data: Data, mime: String) async throws -> JSONMap {
        let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        try await stack.serviceUpload(bucket: "derived", path: "\(user)/\(sha)", data: data, mime: mime)
        return [
            "mime": .string(mime), "bytes": .number(Double(data.count)), "sha256": .string(sha), "width": .null,
            "height": .null,
        ]
    }

    private func outputs(_ job: JSONMap) async throws -> [JSONValue] {
        let user = job["user_id"]?.stringValue ?? ""
        let inputKey = job["input_key"]?.stringValue ?? ""
        switch job["kind"]?.stringValue {
        case "polish":
            guard case let .object(inputs)? = job["inputs"], case let .array(assets)? = inputs["assets"],
                case let .object(source)? = assets.first, let bucket = source["bucket"]?.stringValue,
                let path = source["path"]?.stringValue, let sha = source["sha256"]?.stringValue
            else { throw StackError("polish job without an input asset: \(job)") }
            let data = try await stack.serviceDownload(bucket: bucket, path: path)
            guard SHA256.hash(data: data).map({ String(format: "%02x", $0) }).joined() == sha else {
                throw StackError("the polish input object does not match its sha256")
            }
            var fields = try await upload(user: user, data: Data("polished:\(sha)".utf8), mime: "image/png")
            fields["role"] = .string("polished")
            return [.object(["entity": .string("assets"), "id": .string(EntityID().string), "fields": .object(fields)])]
        case "archive":
            let assetID = EntityID().string
            var fields = try await upload(
                user: user, data: Data("<html><body>archived \(inputKey)</body></html>".utf8), mime: "text/html")
            fields["role"] = .string("article_html")
            let snapshot = inputKey.hasPrefix("asset:")
            return [
                .object(["entity": .string("assets"), "id": .string(assetID), "fields": .object(fields)]),
                .object([
                    "entity": .string("reading_content"), "id": job["item_id"] ?? .null,
                    "fields": .object([
                        "state": .string("available"), "extracted_by": .string(snapshot ? "extension_dom" : "server_fetch"),
                        "word_count": .number(2), "html_asset_id": .string(assetID),
                        "content_text": .string("archived \(inputKey)"),
                    ]),
                ]),
            ]
        case "transcribe":
            let assetID = EntityID().string
            var fields = try await upload(
                user: user, data: Data(#"{"segments": [{"start": 0, "text": "transcript"}]}"#.utf8),
                mime: "application/json")
            fields["role"] = .string("transcript")
            return [
                .object(["entity": .string("assets"), "id": .string(assetID), "fields": .object(fields)]),
                .object([
                    "entity": .string("transcripts"), "id": job["item_id"] ?? .null,
                    "fields": .object([
                        "state": .string("available"), "source": .string("captions"), "language": .string("en"),
                        "segments_asset_id": .string(assetID), "text": .string("transcript"),
                    ]),
                ]),
            ]
        default:
            return []
        }
    }
}
