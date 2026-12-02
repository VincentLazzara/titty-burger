#if DEBUG
    import Foundation
    import Network

    /// Debug builds only: a loopback HTTP server for recorded listing pages (`05`: tests serve
    /// recorded pages locally). One request per connection; routes can change during a test.
    public final class ListingFixtureServer: @unchecked Sendable {
        public struct Response: Sendable {
            public var status: Int
            public var contentType: String
            public var body: Data

            public init(status: Int = 200, contentType: String = "text/html; charset=utf-8", body: Data) {
                self.status = status
                self.contentType = contentType
                self.body = body
            }

            public static func html(_ text: String, status: Int = 200) -> Response {
                Response(status: status, body: Data(text.utf8))
            }
        }

        private let listener: NWListener
        private let queue = DispatchQueue(label: "saver.fixture-server")
        private let lock = NSLock()
        private var routes: [String: Response] = [:]
        private var handlers: [String: @Sendable (String) -> Response] = [:]
        private var requests: [(path: String, headers: [String: String])] = []
        private var requestBodies: [(path: String, body: String)] = []

        public private(set) var port: UInt16 = 0
        /// `http://127.0.0.1:<port>`.
        public var origin: String { "http://127.0.0.1:\(port)" }
        /// The `host:port` key of `AdapterOptions.fixtureAliases`.
        public var host: String { "127.0.0.1:\(port)" }

        public init() throws {
            let parameters = NWParameters.tcp
            parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
            listener = try NWListener(using: parameters)
        }

        public func start() async throws {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                let once = Once()
                listener.stateUpdateHandler = { [weak self] state in
                    switch state {
                    case .ready:
                        self?.port = self?.listener.port?.rawValue ?? 0
                        if once.claim() { continuation.resume() }
                    case let .failed(error):
                        if once.claim() { continuation.resume(throwing: error) }
                    default: break
                    }
                }
                listener.newConnectionHandler = { [weak self] connection in self?.serve(connection) }
                listener.start(queue: queue)
            }
        }

        public func stop() { listener.cancel() }

        public func set(_ path: String, _ response: Response) {
            lock.withLock { routes[path] = response }
        }

        /// A route that answers from the request body, such as GraphQL POSTs (WP-6.2).
        public func handle(_ path: String, _ handler: @escaping @Sendable (String) -> Response) {
            lock.withLock { handlers[path] = handler }
        }

        public func url(_ path: String) -> URL { URL(string: origin + path)! }

        /// Bodies of requests that had one, in order.
        public var receivedBodies: [(path: String, body: String)] { lock.withLock { requestBodies } }

        /// Paths requested so far, with lower-case header names.
        public var received: [(path: String, headers: [String: String])] { lock.withLock { requests } }

        private func serve(_ connection: NWConnection) {
            connection.start(queue: queue)
            receive(connection, buffer: Data())
        }

        private func receive(_ connection: NWConnection, buffer: Data) {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, done, error in
                guard let self else { return }
                var buffer = buffer
                if let data { buffer.append(data) }
                guard let end = buffer.range(of: Data("\r\n\r\n".utf8)) else {
                    if done || error != nil { connection.cancel() } else { self.receive(connection, buffer: buffer) }
                    return
                }
                let head = String(decoding: buffer[..<end.lowerBound], as: UTF8.self)
                let length = head.components(separatedBy: "\r\n")
                    .first { $0.lowercased().hasPrefix("content-length:") }
                    .flatMap { Int($0.split(separator: ":", maxSplits: 1)[1].trimmingCharacters(in: .whitespaces)) } ?? 0
                let body = buffer[end.upperBound...]
                if body.count < length, !done, error == nil {
                    self.receive(connection, buffer: buffer)
                    return
                }
                self.respond(head, body: String(decoding: body.prefix(length), as: UTF8.self), on: connection)
            }
        }

        private func respond(_ head: String, body: String, on connection: NWConnection) {
            let lines = head.components(separatedBy: "\r\n")
            let target = lines.first?.split(separator: " ").dropFirst().first.map(String.init) ?? "/"
            let path = target.split(separator: "?", maxSplits: 1).first.map(String.init) ?? target
            var headers: [String: String] = [:]
            for line in lines.dropFirst() {
                guard let colon = line.firstIndex(of: ":") else { continue }
                headers[line[..<colon].lowercased()] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            }
            let (route, handler) = lock.withLock {
                requests.append((path, headers))
                if !body.isEmpty { requestBodies.append((path, body)) }
                return (routes[path], handlers[path])
            }
            let response = handler?(body) ?? route ?? .html("<h1>Not found</h1>", status: 404)
            var data = Data(
                """
                HTTP/1.1 \(response.status) Fixture\r
                Content-Type: \(response.contentType)\r
                Content-Length: \(response.body.count)\r
                Cache-Control: no-store\r
                Connection: close\r
                \r

                """.utf8)
            data.append(response.body)
            connection.send(content: data, completion: .contentProcessed { _ in connection.cancel() })
        }
    }

    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var done = false

        func claim() -> Bool {
            lock.withLock {
                defer { done = true }
                return !done
            }
        }
    }
#endif
