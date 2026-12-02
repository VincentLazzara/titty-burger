import Foundation

/// Bytes sent or received so far, and the total (-1 when unknown).
public typealias TransferProgressHandler = @Sendable (_ done: Int64, _ total: Int64) -> Void

/// The HTTP status, the response body of an upload, and the file of a download.
public struct TransferResponse: Sendable {
    public var statusCode: Int
    public var body: Data
    public var file: URL?
}

/// URLSession transfers driven by a delegate, so one code path runs on a background session
/// (iOS: the app and the share extension, each with its own identifier) and on a default session
/// (macOS, tests). Background uploads must come from files (`uploadTask(with:fromFile:)`).
///
/// Every task carries a key in `taskDescription` (for example `upload:originals/<uid>/<sha256>`),
/// which the system keeps across launches. `adopt(key:)` returns a transfer that finished while
/// no caller waited (the app was relaunched for `handleEventsForBackgroundURLSession`) or waits
/// for one that is still running, so a relaunched app never starts the same upload twice.
public final class TransferSession: NSObject, @unchecked Sendable {
    /// Nil for a default (foreground) session.
    public let identifier: String?
    private var session: URLSession!

    /// A default session for the Mac app and tests.
    public static let foreground = TransferSession(configuration: .default, identifier: nil)

    private static let state = State()

    private init(configuration: URLSessionConfiguration, identifier: String?) {
        self.identifier = identifier
        super.init()
        let queue = OperationQueue()
        queue.maxConcurrentOperationCount = 1
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
    }

    /// A new default session (tests use one per case).
    public static func makeForeground() -> TransferSession {
        TransferSession(configuration: .default, identifier: nil)
    }

    /// A background session; one identifier per process (see `forCurrentProcess`). The app passes
    /// the App Group too when it recreates the share extension's session for its events.
    public static func background(identifier: String, sharedContainerIdentifier: String? = nil) -> TransferSession {
        state.session(identifier) {
            let configuration = URLSessionConfiguration.background(withIdentifier: identifier)
            configuration.sharedContainerIdentifier = sharedContainerIdentifier
            configuration.sessionSendsLaunchEvents = true
            configuration.isDiscretionary = false
            return TransferSession(configuration: configuration, identifier: identifier)
        }
    }

    /// On iOS the background session `<bundle id>.blobs` (the app and the share extension differ
    /// in bundle id; the extension passes the App Group), on macOS `foreground`.
    public static func forCurrentProcess(sharedContainerIdentifier: String? = nil) -> TransferSession {
        #if os(iOS)
            background(
                identifier: "\(Bundle.main.bundleIdentifier ?? "com.saver").blobs",
                sharedContainerIdentifier: sharedContainerIdentifier)
        #else
            foreground
        #endif
    }

    /// Call from `application(_:handleEventsForBackgroundURLSession:completionHandler:)`. The
    /// session delivers its finished tasks (kept for `adopt(key:)`), then calls `completion` on
    /// the main queue. The app then runs `SyncEngine.upload()`, which calls `asset_mark_uploaded`.
    public static func handleEvents(
        identifier: String, sharedContainerIdentifier: String? = nil, completion: @escaping @Sendable () -> Void
    ) {
        _ = background(identifier: identifier, sharedContainerIdentifier: sharedContainerIdentifier)
        state.setEventsCompletion(identifier, completion)
    }

    // MARK: - Transfers

    /// A finished transfer for `key` that no caller received, or the result of a running one in
    /// any session of this process. Nil when there is neither.
    public func adopt(key: String) async throws -> TransferResponse? {
        // A transfer that failed with nobody waiting is dropped: the caller starts a new one.
        if case let .success(response)? = Self.state.takeFinished(key) { return response }
        for owner in Self.state.sessions(including: self) {
            let tasks = await owner.session.allTasks
            if let task = tasks.first(where: { $0.taskDescription == key && $0.state == .running }) {
                return try await owner.wait(for: task, key: key, progress: nil, start: false)
            }
        }
        if case let .success(response)? = Self.state.takeFinished(key) { return response }
        return nil
    }

    /// PUTs (or POSTs) the file. The caller keeps the bytes in place until the call returns.
    public func upload(
        _ request: URLRequest, fromFile file: URL, key: String, progress: TransferProgressHandler? = nil
    ) async throws -> TransferResponse {
        try await wait(for: session.uploadTask(with: request, fromFile: file), key: key, progress: progress, start: true)
    }

    /// Downloads to a file that the caller moves or deletes.
    public func download(
        _ request: URLRequest, key: String, progress: TransferProgressHandler? = nil
    ) async throws -> TransferResponse {
        try await wait(for: session.downloadTask(with: request), key: key, progress: progress, start: true)
    }

    /// Cancels the running tasks of `key`; their callers get `URLError(.cancelled)`.
    public func cancel(key: String) async {
        for task in await session.allTasks where task.taskDescription == key { task.cancel() }
    }

    private func wait(
        for task: URLSessionTask, key: String, progress: TransferProgressHandler?, start: Bool
    ) async throws -> TransferResponse {
        let ref = TaskRef(session: ObjectIdentifier(self), task: task.taskIdentifier)
        let waiter = UUID()
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let entry = State.Waiter(id: waiter, continuation: continuation, progress: progress)
                if start {
                    Self.state.addWaiter(entry, ref: ref, key: nil)
                    task.taskDescription = key
                    task.resume()
                } else if let finished = Self.state.addWaiter(entry, ref: ref, key: key) {
                    // The task finished between `allTasks` and now.
                    continuation.resume(with: finished)
                }
            }
        } onCancel: {
            // The transfer goes on; a later run adopts it or finds it finished.
            Self.state.cancelWaiter(waiter, ref: ref)
        }
    }

    struct TaskRef: Hashable {
        let session: ObjectIdentifier
        let task: Int
    }

    /// All transfer state of the process under one lock: waiters per task, response bodies and
    /// files, transfers that finished with no waiter (by key), background sessions by identifier
    /// (a process creates each at most once) and their events completion handlers.
    final class State: @unchecked Sendable {
        struct Waiter {
            let id: UUID
            let continuation: CheckedContinuation<TransferResponse, any Error>
            let progress: TransferProgressHandler?
        }

        private let lock = NSLock()
        private var waiters: [TaskRef: [Waiter]] = [:]
        private var bodies: [TaskRef: Data] = [:]
        private var files: [TaskRef: URL] = [:]
        private var finished: [String: Result<TransferResponse, any Error>] = [:]
        private var byIdentifier: [String: TransferSession] = [:]
        private var eventsCompletions: [String: @Sendable () -> Void] = [:]

        /// Adds the waiter, unless `key` already finished: then returns that result instead.
        @discardableResult
        func addWaiter(_ waiter: Waiter, ref: TaskRef, key: String?) -> Result<TransferResponse, any Error>? {
            lock.withLock {
                if let key, let result = finished.removeValue(forKey: key) { return result }
                waiters[ref, default: []].append(waiter)
                return nil
            }
        }

        func cancelWaiter(_ id: UUID, ref: TaskRef) {
            let removed = lock.withLock { () -> Waiter? in
                guard let index = waiters[ref]?.firstIndex(where: { $0.id == id }) else { return nil }
                return waiters[ref]?.remove(at: index)
            }
            removed?.continuation.resume(throwing: CancellationError())
        }

        func progress(_ ref: TaskRef, done: Int64, total: Int64) {
            let handlers = lock.withLock { waiters[ref]?.compactMap(\.progress) ?? [] }
            for handler in handlers { handler(done, total) }
        }

        func append(_ ref: TaskRef, data: Data) {
            lock.withLock { bodies[ref, default: Data()].append(data) }
        }

        func setFile(_ ref: TaskRef, url: URL) {
            lock.withLock { files[ref] = url }
        }

        /// Hands the result to the task's waiters, or keeps it under `key` when nobody waits.
        func finish(_ ref: TaskRef, key: String?, result: (Data, URL?) -> Result<TransferResponse, any Error>) {
            let (taken, outcome) = lock.withLock { () -> ([Waiter], Result<TransferResponse, any Error>) in
                let taken = waiters.removeValue(forKey: ref) ?? []
                let outcome = result(bodies.removeValue(forKey: ref) ?? Data(), files.removeValue(forKey: ref))
                if taken.isEmpty, let key { finished[key] = outcome }
                return (taken, outcome)
            }
            for waiter in taken { waiter.continuation.resume(with: outcome) }
        }

        func takeFinished(_ key: String) -> Result<TransferResponse, any Error>? {
            lock.withLock { finished.removeValue(forKey: key) }
        }

        func session(_ identifier: String, make: () -> TransferSession) -> TransferSession {
            lock.withLock {
                if let existing = byIdentifier[identifier] { return existing }
                let session = make()
                byIdentifier[identifier] = session
                return session
            }
        }

        func sessions(including own: TransferSession) -> [TransferSession] {
            lock.withLock { [own] + byIdentifier.values.filter { $0 !== own } }
        }

        func setEventsCompletion(_ identifier: String, _ completion: @escaping @Sendable () -> Void) {
            lock.withLock { eventsCompletions[identifier] = completion }
        }

        func takeEventsCompletion(_ identifier: String?) -> (@Sendable () -> Void)? {
            guard let identifier else { return nil }
            return lock.withLock { eventsCompletions.removeValue(forKey: identifier) }
        }
    }
}

extension TransferSession: URLSessionDataDelegate, URLSessionDownloadDelegate {
    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        Self.state.append(ref(dataTask), data: data)
    }

    public func urlSession(
        _ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64,
        totalBytesExpectedToSend: Int64
    ) {
        Self.state.progress(ref(task), done: totalBytesSent, total: totalBytesExpectedToSend)
    }

    public func urlSession(
        _ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64,
        totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64
    ) {
        Self.state.progress(ref(downloadTask), done: totalBytesWritten, total: totalBytesExpectedToWrite)
    }

    /// The system deletes `location` when this returns, so the file moves now.
    public func urlSession(
        _ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL
    ) {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("saver-transfers", isDirectory: true)
        let target = directory.appendingPathComponent(UUID().uuidString)
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: location, to: target)
            Self.state.setFile(ref(downloadTask), url: target)
        } catch {}
    }

    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        Self.state.finish(ref(task), key: task.taskDescription) { body, file in
            if let error { return .failure((error as? URLError) ?? error) }
            guard let http = task.response as? HTTPURLResponse else { return .failure(URLError(.badServerResponse)) }
            if task is URLSessionDownloadTask, file == nil { return .failure(URLError(.cannotWriteToFile)) }
            // A failed download's body (Storage's error JSON) is in its file.
            let ok = (200..<300).contains(http.statusCode)
            let errorBody = ok ? body : (file.flatMap { try? Data(contentsOf: $0) } ?? body)
            return .success(TransferResponse(statusCode: http.statusCode, body: errorBody, file: file))
        }
    }

    private func ref(_ task: URLSessionTask) -> TaskRef {
        TaskRef(session: ObjectIdentifier(self), task: task.taskIdentifier)
    }

    public func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        guard let completion = Self.state.takeEventsCompletion(identifier) else { return }
        DispatchQueue.main.async { completion() }
    }
}
