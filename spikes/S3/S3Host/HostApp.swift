import S3Core
import SwiftUI
import UIKit

final class HostDelegate: NSObject, UIApplicationDelegate, URLSessionTaskDelegate {
    static var backgroundCompletion: (() -> Void)?
    var session: URLSession?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        session = Uploader.session(delegate: self)
        ResultLog.write("host-launch", ["background_launch": application.applicationState == .background])
        return true
    }

    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String, completionHandler: @escaping () -> Void) {
        ResultLog.write("host-background-events", ["identifier": identifier])
        Self.backgroundCompletion = completionHandler
        session = Uploader.session(delegate: self)
    }

    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        DispatchQueue.main.async {
            Self.backgroundCompletion?()
            Self.backgroundCompletion = nil
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let status = (task.response as? HTTPURLResponse)?.statusCode ?? 0
        let ok = error == nil && (200..<300).contains(status)
        let assetID = task.taskDescription ?? ""
        if let store = try? SpikeStore(groupURL: S3Config.groupURL, accountID: S3Config.accountID) {
            try? store.setOutboxState(assetID: assetID, state: ok ? "done" : "failed", bumpAttempts: true)
        }
        ResultLog.write(ok ? "upload-done" : "upload-failed", ["asset": assetID, "status": status, "error": error.map { "\($0)" } ?? ""])
    }

}

@main
struct S3HostApp: App {
    @UIApplicationDelegateAdaptor(HostDelegate.self) private var delegate
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup { HostView(delegate: delegate) }
            .onChange(of: phase) { _, new in
                if new == .background { NotificationCenter.default.post(name: Database.suspendNotification, object: nil) }
                if new == .active { NotificationCenter.default.post(name: Database.resumeNotification, object: nil) }
                ResultLog.write("host-phase", ["phase": "\(new)"])
            }
    }
}

