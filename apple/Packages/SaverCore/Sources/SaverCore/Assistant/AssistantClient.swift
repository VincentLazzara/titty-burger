import Foundation

/// Calls the assistant Edge Functions (ADR-0011) with the account's access token. Claude runs only
/// on the server; the device sends what it read and the images it downloaded.
public protocol AssistantTransport: Sendable {
    /// POSTs `body` to `functions/v1/<function>`. Returns the status and the response body.
    func post(_ function: String, body: Data) async throws -> (status: Int, data: Data)
    /// The same for a streaming function: the status, then each server-sent event as it arrives.
    func events(_ function: String, body: Data) async throws -> (status: Int, events: AsyncThrowingStream<AssistantEvent, Error>)
}

/// One server-sent event of a streaming assistant function.
public struct AssistantEvent: Equatable, Sendable {
    public var name: String
    public var data: JSONValue

    public init(name: String, data: JSONValue) {
        self.name = name
        self.data = data
    }

    /// The events of an SSE body.
    public static func parse(_ text: String) -> [AssistantEvent] {
        text.components(separatedBy: "\n\n").compactMap { chunk in
            var name = "message"
            var data = ""
            for line in chunk.split(separator: "\n", omittingEmptySubsequences: true) {
                if line.hasPrefix("event: ") { name = String(line.dropFirst(7)) }
                if line.hasPrefix("data: ") { data += line.dropFirst(6) }
            }
            guard !data.isEmpty, let value = try? JSONDecoder().decode(JSONValue.self, from: Data(data.utf8)) else {
                return nil
            }
            return AssistantEvent(name: name, data: value)
        }
    }
}

extension AssistantTransport {
    /// Reads the whole body, then yields its events (fakes and short answers).
    public func events(_ function: String, body: Data) async throws -> (status: Int, events: AsyncThrowingStream<AssistantEvent, Error>) {
        let (status, data) = try await post(function, body: body)
        let events = AssistantEvent.parse(String(decoding: data, as: UTF8.self))
        return (status, AsyncThrowingStream { continuation in
            for event in events { continuation.yield(event) }
            continuation.finish()
        })
    }
}

/// The transport of a signed-in account.
public struct RemoteAssistantTransport: AssistantTransport {
    let account: RemoteAccount
    let session: URLSession

    public init(account: RemoteAccount, session: URLSession = .shared) {
        self.account = account
        self.session = session
    }

    public func post(_ function: String, body: Data) async throws -> (status: Int, data: Data) {
        var request = URLRequest(url: account.configuration.url.appendingPathComponent("functions/v1/\(function)"))
        request.httpMethod = "POST"
        request.httpBody = body
        request.timeoutInterval = 120
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(account.configuration.apiKey, forHTTPHeaderField: "apikey")
        request.setValue("Bearer \(try await account.accessToken())", forHTTPHeaderField: "Authorization")
        let (data, response) = try await session.data(for: request)
        return ((response as? HTTPURLResponse)?.statusCode ?? 0, data)
    }

    public func events(_ function: String, body: Data) async throws -> (status: Int, events: AsyncThrowingStream<AssistantEvent, Error>) {
        var request = URLRequest(url: account.configuration.url.appendingPathComponent("functions/v1/\(function)"))
        request.httpMethod = "POST"
        request.httpBody = body
        request.timeoutInterval = 420
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(account.configuration.apiKey, forHTTPHeaderField: "apikey")
        request.setValue("Bearer \(try await account.accessToken())", forHTTPHeaderField: "Authorization")
        let (bytes, response) = try await session.bytes(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            var data = Data()
            for try await byte in bytes { data.append(byte) }
            let answer = String(decoding: data, as: UTF8.self)
            let value = (try? JSONDecoder().decode(JSONValue.self, from: data)) ?? .string(answer)
            return (status, AsyncThrowingStream { $0.yield(AssistantEvent(name: "error", data: value)); $0.finish() })
        }
        let events = AsyncThrowingStream<AssistantEvent, Error> { continuation in
            let task = Task {
                do {
                    var chunk = ""
                    for try await line in bytes.lines {
                        if line.isEmpty {
                            AssistantEvent.parse(chunk).forEach { continuation.yield($0) }
                            chunk = ""
                        } else {
                            chunk += line + "\n"
                        }
                    }
                    AssistantEvent.parse(chunk).forEach { continuation.yield($0) }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
        return (status, events)
    }
}

public enum AssistantError: Error, Equatable, Sendable {
    /// This month's Claude spend reached the cap (`assistant_profile.monthly_budget_usd`).
    case budgetExhausted
    case unauthorized
    /// Claude declined the request.
    case refused
    /// The function refused the request (`code` from its answer).
    case rejected(String)
    /// The model answered with values that do not match the schema; nothing was stored.
    case invalidOutput
    case unavailable(Int)
}

/// An image the device downloaded and made small, for the assistant.
public struct AssistantImage: Equatable, Sendable {
    public var mediaType: String
    public var data: Data

    public init(mediaType: String, data: Data) {
        self.mediaType = mediaType
        self.data = data
    }
}

/// What `assistant-tag` reads.
public struct TagRequest: Sendable {
    public enum Target: String, Sendable { case lot, item }
    public var target: Target
    public var id: EntityID
    public var title: String?
    public var description: String?
    public var siteCategory: String?
    public var price: Decimal?
    public var currency: String?
    public var wishList: [String]
    public var images: [AssistantImage]

    public init(
        target: Target, id: EntityID, title: String?, description: String?, siteCategory: String?, price: Decimal?,
        currency: String?, wishList: [String] = [], images: [AssistantImage] = []
    ) {
        self.target = target
        self.id = id
        self.title = title
        self.description = description
        self.siteCategory = siteCategory
        self.price = price
        self.currency = currency
        self.wishList = wishList
        self.images = images
    }
}

public struct AssistantClient: Sendable {
    public let transport: any AssistantTransport

    public init(transport: any AssistantTransport) {
        self.transport = transport
    }

    /// Suggested attributes (LIB-10) as `attributes` map values.
    public func tag(_ request: TagRequest) async throws -> JSONMap {
        var body: [String: Any] = [
            "target": ["kind": request.target.rawValue, "id": request.id.string],
            "wish_list": request.wishList,
            "images": request.images.map { ["media_type": $0.mediaType, "data": $0.data.base64EncodedString()] },
        ]
        body["title"] = request.title
        body["description"] = request.description
        body["site_category"] = request.siteCategory
        if let price = request.price { body["price"] = NSDecimalNumber(decimal: price).doubleValue }
        body["currency"] = request.currency
        let answer = try await call("assistant-tag", body: body)
        guard case let .object(attributes)? = answer["attributes"] else { throw AssistantError.invalidOutput }
        return attributes
    }

    /// A research report (SHOP-11). `progress` sees each status event. Returns the report's fields.
    public func research(
        target: TagRequest.Target, id: EntityID, kind: String?, effort: String?, budget: Decimal?,
        images: [AssistantImage] = [], progress: @Sendable (JSONMap) -> Void = { _ in }
    ) async throws -> JSONMap {
        var body: [String: Any] = ["target": ["kind": target.rawValue, "id": id.string]]
        body["kind"] = kind
        body["effort"] = effort
        if let budget { body["budget"] = NSDecimalNumber(decimal: budget).doubleValue }
        if !images.isEmpty {
            body["images"] = images.map { ["media_type": $0.mediaType, "data": $0.data.base64EncodedString()] }
        }
        let (status, events) = try await transport.events(
            "assistant-research", body: JSONSerialization.data(withJSONObject: body))
        for try await event in events {
            switch event.name {
            case "status": progress(event.data.objectValue ?? [:])
            case "report":
                guard let report = event.data.objectValue else { throw AssistantError.invalidOutput }
                return report
            case "error":
                let code = event.data.objectValue?["error"]?.stringValue ?? "http_\(status)"
                throw Self.error(status: status, code: code)
            default: continue
            }
        }
        throw Self.error(status: status, code: nil)
    }

    static func error(status: Int, code: String?) -> AssistantError {
        switch (status, code) {
        case (401, _): .unauthorized
        case (402, _), (_, "budget_exhausted"): .budgetExhausted
        case (_, "refused"): .refused
        case (_, "model_output_invalid"): .invalidOutput
        case (400..<500, let code): .rejected(code ?? "http_\(status)")
        case (_, let code?): .rejected(code)
        default: .unavailable(status)
        }
    }

    func call(_ function: String, body: [String: Any]) async throws -> JSONMap {
        let (status, data) = try await transport.post(function, body: JSONSerialization.data(withJSONObject: body))
        let answer = (try? JSONDecoder().decode(JSONMap.self, from: data)) ?? [:]
        let code = answer["error"]?.stringValue
        switch status {
        case 200..<300: return answer
        case 401: throw AssistantError.unauthorized
        case 402: throw AssistantError.budgetExhausted
        case 422 where code == "refused": throw AssistantError.refused
        case 400..<500: throw AssistantError.rejected(code ?? "http_\(status)")
        default:
            throw code == "model_output_invalid" ? AssistantError.invalidOutput : AssistantError.unavailable(status)
        }
    }
}

extension SyncEngine {
    /// The assistant of a signed-in account; nil for a local-only engine (tests set their own).
    public nonisolated var assistantClient: AssistantClient? {
        (transport as? RemoteSyncTransport).map { AssistantClient(transport: RemoteAssistantTransport(account: $0.account)) }
    }
}
