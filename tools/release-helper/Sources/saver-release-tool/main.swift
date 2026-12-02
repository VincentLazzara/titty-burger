// Release-stage helper (not part of the product): signs the Mac app's real store in with
// email and password through SaverCore (the same code path as the app), and tracks listings.
// The Keychain item is written with the `security` tool; -T names the Mac app as the only
// application that may read it without a prompt (an item made by this process would prompt).
import Foundation
import SaverCore
import Supabase
import WebKit

@discardableResult
func run(_ args: [String]) throws -> String {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/security")
    p.arguments = args
    let out = Pipe()
    p.standardOutput = out
    p.standardError = FileHandle.nullDevice
    try p.run()
    let data = out.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    guard p.terminationStatus == 0 else { throw NSError(domain: "security", code: Int(p.terminationStatus)) }
    return String(decoding: data, as: UTF8.self)
}

struct ShellKeychain: AuthLocalStorage {
    let service: String
    let trustedApp: String
    func store(key: String, value: Data) throws {
        let hex = value.map { String(format: "%02x", $0) }.joined()
        try run(["add-generic-password", "-U", "-T", trustedApp, "-T", "/usr/bin/security",
                 "-s", service, "-a", key, "-X", hex])
    }
    func retrieve(key: String) throws -> Data? {
        guard let out = try? run(["find-generic-password", "-s", service, "-a", key, "-w"]) else { return nil }
        return out.trimmingCharacters(in: .newlines).data(using: .utf8)
    }
    func remove(key: String) throws {
        _ = try? run(["delete-generic-password", "-s", service, "-a", key])
    }
}

extension ListingFiller {
    @MainActor func use<T: Sendable>(_ body: @MainActor (ListingFiller) async throws -> T) async rethrows -> T {
        try await body(self)
    }
}

let env = ProcessInfo.processInfo.environment
func need(_ key: String) -> String {
    guard let v = env[key], !v.isEmpty else { fputs("missing \(key)\n", stderr); exit(2) }
    return v
}
let args = CommandLine.arguments
guard args.count >= 2 else { fputs("usage: saver-release-tool signin | track <url> <site> | sync\n", stderr); exit(2) }

let container = try StoreContainer.applicationSupport(folder: "Saver")
let config = RemoteConfiguration(url: URL(string: need("SAVER_SUPABASE_URL"))!, apiKey: need("SAVER_SUPABASE_ANON_KEY"))
let auth = AccountAuth(
    configuration: config, registry: AccountRegistry(container: container), role: .standalone,
    sessionStorage: ShellKeychain(service: config.keychainService, trustedApp: need("SAVER_MAC_APP")))

func openEngine() async throws -> (AccountSwitcher, SyncEngine) {
    let switcher = AccountSwitcher(auth: auth, platform: .mac, deviceName: Host.current().localizedName ?? "Mac")
    guard let engine = try await switcher.restore() else { fputs("no current account\n", stderr); exit(1) }
    return (switcher, engine)
}

// Top-level code is main-actor; a blocked main thread would deadlock an inherited Task.
Task.detached {
    do {
        switch args[1] {
        case "signin":
            let account = try await auth.signIn(email: need("SAVER_USER_EMAIL"), password: need("SAVER_USER_PASSWORD"))
            print("signed in: user \(account.userID.string), store \(container.rootURL.path)")
        case "track":
            guard args.count == 4, let url = URL(string: args[2]) else { fputs("track <url> <site>\n", stderr); exit(2) }
            let (switcher, engine) = try await openEngine()
            let id = try await engine.trackListing(url: url, site: ListingSite(rawValue: args[3]))
            let outcome = try await engine.sync()
            print("tracked: item \(id.string) site \(args[3]) sync \(outcome)")
            try await switcher.close()
        case "sync":
            let (switcher, engine) = try await openEngine()
            let outcome = try await engine.sync()
            print("sync \(outcome)")
            try await switcher.close()
        case "pull":
            // The app's launch work: sync, then the download queue (thumbnails first).
            let (switcher, engine) = try await openEngine()
            let outcome = try await engine.sync()
            try await engine.refreshDownloadQueue()
            let downloads = try await engine.processDownloads()
            print("sync \(outcome)\ndownloads \(downloads)")
            try await switcher.close()
        case "fill":
            // Track Listing without the window: ListingFiller (SaverCore) with the Mac app's adapter
            // bundle reads each URL in a hidden WKWebView. Then the rows push, the covers upload
            // (the engine uploads only assets the server has) and the states push.
            let (switcher, engine) = try await openEngine()
            guard let bundle = Bundle(url: URL(fileURLWithPath: need("SAVER_MAC_APP"))) else { exit(2) }
            let urls = args.dropFirst(2).compactMap(URL.init(string:))
            let ids = try await MainActor.run { () -> ListingFiller in
                ListingFiller(engine: engine, bridge: try AdapterBridge(bundle: bundle))
            }.use { filler in
                let ids = try await filler.track(urls)
                print("tracked \(ids.map(\.string))")
                await filler.waitUntilIdle()
                return ids
            }
            for id in ids {
                let fill = try await engine.listingFill(itemID: id)
                print("fill \(id.string) state \(fill?.state.rawValue ?? "-") error \(fill?.lastError ?? "-")")
            }
            _ = try await engine.sync()
            let uploads = try await engine.upload()
            let outcome = try await engine.sync()
            print("uploads \(uploads)\nsync \(outcome)")
            try await switcher.close()
        case "upload":
            // Pending covers: the rows are pushed first, then the files, then the states push.
            let (switcher, engine) = try await openEngine()
            _ = try await engine.sync()
            let uploads = try await engine.upload()
            let outcome = try await engine.sync()
            print("uploads \(uploads)\nsync \(outcome)")
            try await switcher.close()
        default:
            fputs("unknown command\n", stderr)
            exit(2)
        }
    } catch {
        fputs("error: \(error)\n", stderr)
        exit(1)
    }
    exit(0)
}
RunLoop.main.run()
