import CryptoKit
import Foundation
import SaverCore

/// The worker's side of a transcribe job, driven from the test runner with the service role:
/// claims the job of one item, then completes it with a transcript file or fails it with a
/// reason (`job_complete`, `job_fail`; `03` "Transcribe output").
struct TranscriptWorker: Sendable {
    let stack: TestStack
    let serviceKey: String

    struct Failure: Error, CustomStringConvertible {
        let description: String
        init(_ description: String) { self.description = description }
    }

    /// The service key comes from `make test-apple-mac-ui` (TEST_RUNNER_SUPABASE_SERVICE_ROLE_KEY).
    static func load(_ stack: TestStack) throws -> TranscriptWorker {
        guard let key = ProcessInfo.processInfo.environment["SUPABASE_SERVICE_ROLE_KEY"] else {
            throw Failure("set SUPABASE_SERVICE_ROLE_KEY (run `make test-apple-mac-ui`)")
        }
        return TranscriptWorker(stack: stack, serviceKey: key)
    }

    /// Completes the item's job with `file` as the `transcript` asset and `text` as the search text.
    func complete(item: EntityID, file: Data, source: String = "captions", language: String = "en", text: String) async throws {
        let job = try await claim(item: item)
        let user = try string(job, "user_id")
        let sha = SHA256.hash(data: file).map { String(format: "%02x", $0) }.joined()
        try await call("POST", "/storage/v1/object/derived/\(user)/\(sha)", body: file, headers: ["x-upsert": "true"])
        let asset = UUID().uuidString.lowercased()
        let outputs: [[String: Any]] = [
            [
                "entity": "assets", "id": asset,
                "fields": [
                    "role": "transcript", "mime": "application/json", "bytes": file.count, "sha256": sha,
                    "width": NSNull(), "height": NSNull(),
                ] as [String: Any],
            ],
            [
                "entity": "transcripts", "id": item.string,
                "fields": [
                    "state": "available", "source": source, "language": language, "segments_asset_id": asset,
                    "text": text, "error": NSNull(),
                ] as [String: Any],
            ],
        ]
        let result = try await rpc(
            "job_complete",
            [
                "job_id": job["job_id"] ?? NSNull(), "claim_token": job["claim_token"] ?? NSNull(),
                "input_key": job["input_key"] ?? NSNull(), "outputs": outputs,
            ])
        guard result["status"] as? String == "done" else { throw Failure("job_complete: \(result)") }
    }

    /// Fails the item's job at once; the item's transcript becomes `unsupported` with `reason`.
    func markUnsupported(item: EntityID, reason: String) async throws {
        let job = try await claim(item: item)
        let result = try await rpc(
            "job_fail",
            [
                "job_id": job["job_id"] ?? NSNull(), "claim_token": job["claim_token"] ?? NSNull(), "error": reason,
                "retryable": false, "outcome": "unsupported",
            ])
        guard result["status"] as? String == "failed" else { throw Failure("job_fail: \(result)") }
    }

    // MARK: - Calls

    /// Claims jobs until the item's comes; jobs of other tests go back to the queue.
    private func claim(item: EntityID) async throws -> [String: Any] {
        let deadline = Date().addingTimeInterval(60)
        while Date() < deadline {
            let answer = try await rpc("job_claim", ["queue": "transcribe", "vt_seconds": 600, "max": 10])
            let jobs = (answer["jobs"] as? [[String: Any]]) ?? []
            var mine: [String: Any]?
            for job in jobs {
                if mine == nil, job["item_id"] as? String == item.string {
                    mine = job
                } else {
                    _ = try await rpc("test_release_claim", ["job_id": job["job_id"] ?? NSNull(), "claim_token": job["claim_token"] ?? NSNull()])
                }
            }
            if let mine { return mine }
            try await Task.sleep(for: .milliseconds(500))
        }
        throw Failure("no transcribe job for item \(item.string)")
    }

    private func string(_ job: [String: Any], _ key: String) throws -> String {
        guard let value = job[key] as? String else { throw Failure("job without \(key): \(job)") }
        return value
    }

    private func rpc(_ name: String, _ p: [String: Any]) async throws -> [String: Any] {
        let body = try JSONSerialization.data(withJSONObject: ["p": p])
        let data = try await call("POST", "/rest/v1/rpc/\(name)", body: body, headers: ["Content-Type": "application/json"])
        return (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }

    @discardableResult
    private func call(_ method: String, _ path: String, body: Data, headers: [String: String]) async throws -> Data {
        var request = URLRequest(url: URL(string: stack.url.absoluteString + path)!)
        request.httpMethod = method
        request.httpBody = body
        request.setValue(serviceKey, forHTTPHeaderField: "apikey")
        request.setValue("Bearer \(serviceKey)", forHTTPHeaderField: "Authorization")
        if headers["Content-Type"] == nil { request.setValue("application/json", forHTTPHeaderField: "Content-Type") }
        for (name, value) in headers { request.setValue(value, forHTTPHeaderField: name) }
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            throw Failure("\(path) answered \(status): \(String(decoding: data, as: UTF8.self))")
        }
        return data
    }
}
