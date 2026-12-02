import Foundation

/// App Group identifiers and the background upload session shared by the app and the share extension.
public enum S3Config {
    public static var groupID: String {
        Bundle.main.object(forInfoDictionaryKey: "S3AppGroup") as? String ?? "group.com.saver"
    }
    public static var groupURL: URL {
        FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: groupID)!
    }
    public static var defaults: UserDefaults { UserDefaults(suiteName: groupID)! }
    public static let accountID = "spike-account"
    public static var uploadSessionID: String { "\(groupID).share.upload" }

    public static var receiverBase: String {
        get { defaults.string(forKey: "receiverBase") ?? "http://192.168.0.10:8099" }
        set { defaults.set(newValue, forKey: "receiverBase") }
    }
    public static var killAfterSaved: Bool {
        get { defaults.bool(forKey: "killAfterSaved") }
        set { defaults.set(newValue, forKey: "killAfterSaved") }
    }
}

public enum Uploader {
    /// A background session. The extension and the app use the same identifier and shared container,
    /// so the app can finish the bookkeeping for tasks the extension started.
    public static func session(delegate: URLSessionDelegate?) -> URLSession {
        let config = URLSessionConfiguration.background(withIdentifier: S3Config.uploadSessionID)
        config.sharedContainerIdentifier = S3Config.groupID
        config.sessionSendsLaunchEvents = true
        config.isDiscretionary = false
        config.waitsForConnectivity = true
        return URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
    }

    @discardableResult
    public static func start(asset: AssetRow, session: URLSession) -> URLSessionUploadTask? {
        guard let url = URL(string: S3Config.receiverBase)?.appendingPathComponent(asset.id) else { return nil }
        var request = URLRequest(url: url)
        request.httpMethod = "PUT"
        request.setValue(asset.sha256, forHTTPHeaderField: "X-Sha256")
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let task = session.uploadTask(with: request, fromFile: URL(fileURLWithPath: asset.path))
        task.taskDescription = asset.id
        task.resume()
        return task
    }
}

/// Results go to one JSON lines file in the App Group so the app can show and export them.
public enum ResultLog {
    public static var url: URL { S3Config.groupURL.appendingPathComponent("s3-results.jsonl") }

    public static func write(_ event: String, _ fields: [String: Any]) {
        var entry = fields
        entry["event"] = event
        entry["t"] = ISO8601DateFormatter().string(from: Date())
        entry["process"] = Bundle.main.bundleIdentifier ?? "?"
        guard let data = try? JSONSerialization.data(withJSONObject: entry, options: [.sortedKeys]) else { return }
        let line = Data(data + Data("\n".utf8))
        if let handle = try? FileHandle(forWritingTo: url) {
            handle.seekToEndOfFile()
            handle.write(line)
            try? handle.close()
        } else {
            try? line.write(to: url)
        }
    }

    public static func tail(_ count: Int) -> [String] {
        let text = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
        return Array(text.split(separator: "\n").suffix(count)).map(String.init)
    }
}
