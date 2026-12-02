import CoreGraphics
import Foundation
import ImageIO
import SaverCore
import UniformTypeIdentifiers

/// The local Supabase stack for the Mac app tests. URL and anon key come from `SUPABASE_URL` and
/// `SUPABASE_ANON_KEY` (with the `TEST_RUNNER_` prefix for `xcodebuild`), else from the
/// `SaverSupabase*` Info.plist values of the app (hosted tests) or the UI test bundle. Tests do
/// not run `supabase status`: the test processes may not read the repository (TCC).
struct TestStack: Sendable {
    let url: URL
    let anonKey: String

    struct User: Sendable {
        let id: EntityID
        let email: String
        let password: String
    }

    static func load() throws -> TestStack {
        let environment = ProcessInfo.processInfo.environment
        let bundles = [Bundle.main, Bundle(for: PeerDevice.self)]
        func value(_ name: String, _ key: String) -> String? {
            if let value = environment[name], !value.isEmpty { return value }
            return bundles.lazy.compactMap { $0.object(forInfoDictionaryKey: key) as? String }.first { !$0.isEmpty }
        }
        guard let raw = value("SUPABASE_URL", "SaverSupabaseURL"), let url = URL(string: raw),
            let key = value("SUPABASE_ANON_KEY", "SaverSupabaseAnonKey")
        else { throw TestStackError("no stack URL or anon key: set SUPABASE_URL and SUPABASE_ANON_KEY") }
        return TestStack(url: url, anonKey: key)
    }

    var configuration: RemoteConfiguration { RemoteConfiguration(url: url, apiKey: anonKey) }

    /// A new confirmed user (`enable_confirmations = false` on the local stack).
    func createUser() async throws -> User {
        let email = "wp12-\(UUID().uuidString.lowercased())@test.local"
        let password = "pw-\(UUID().uuidString)"
        let body = try await auth("signup", body: ["email": email, "password": password])
        let user = (body["user"] as? [String: Any]) ?? body
        guard let raw = user["id"] as? String, let id = EntityID(raw) else {
            throw TestStackError("sign-up returned no user id")
        }
        return User(id: id, email: email, password: password)
    }

    /// Signs in on another client and signs out every session of the user, which revokes the
    /// refresh tokens that other clients hold (the dashboard's "sign out all sessions").
    func revokeAllSessions(_ user: User) async throws {
        let session = try await auth("token?grant_type=password", body: ["email": user.email, "password": user.password])
        guard let token = session["access_token"] as? String else { throw TestStackError("no access token") }
        _ = try await auth("logout?scope=global", body: [:], bearer: token)
    }

    private func auth(_ path: String, body: [String: String], bearer: String? = nil) async throws -> [String: Any] {
        var request = URLRequest(url: URL(string: "\(url.absoluteString)/auth/v1/\(path)")!)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue(anonKey, forHTTPHeaderField: "apikey")
        request.setValue("Bearer \(bearer ?? anonKey)", forHTTPHeaderField: "Authorization")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else {
            throw TestStackError("auth \(path): HTTP \(status) \(String(decoding: data, as: UTF8.self))")
        }
        return data.isEmpty ? [:] : (try JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    }
}

struct TestStackError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

/// "Another driver": a second install of the same user (its own store and device id) that saves
/// an image the way a capture does: rows and bytes locally, then push, then upload.
final class PeerDevice: Sendable {
    struct SavedImage: Sendable {
        let itemID: EntityID
        let originalID: EntityID
        let thumbnailID: EntityID
    }

    let root: URL
    let auth: AccountAuth
    let engine: SyncEngine

    private init(root: URL, auth: AccountAuth, engine: SyncEngine) {
        self.root = root
        self.auth = auth
        self.engine = engine
    }

    static func signIn(_ stack: TestStack, user: TestStack.User, name: String) async throws -> PeerDevice {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("SaverPeer-\(UUID().uuidString)")
        let container = StoreContainer(rootURL: root)
        let auth = AccountAuth(
            configuration: stack.configuration, registry: AccountRegistry(container: container), role: .standalone,
            sessionStorage: InMemorySessionStorage())
        let remote = try await auth.signIn(email: user.email, password: user.password)
        let store = try LocalStore.open(container: container, userID: remote.userID)
        let engine = try SyncEngine(
            store: store, transport: RemoteSyncTransport(account: remote, transfers: .makeForeground()),
            platform: .firefox, deviceName: name)
        return PeerDevice(root: root, auth: auth, engine: engine)
    }

    /// Commits the item, its original, its thumbnail and a note on this device only.
    func saveImage(title: String, source: String, note: String) async throws -> SavedImage {
        let saved = SavedImage(itemID: EntityID(), originalID: EntityID(), thumbnailID: EntityID())
        let original = try TestImage.png(width: 640, height: 400)
        let thumbnail = try Thumbnailer.make(from: original)
        try await engine.write(
            .items, id: saved.itemID,
            fields: ["type": .string("image"), "title": .string(title), "source_url": .string(source)])
        try await engine.attachAsset(
            itemID: saved.itemID, assetID: saved.originalID, role: .original, acquisition: .pageLocal,
            mime: "image/png", data: original, fields: ["width": .number(640), "height": .number(400)], cover: true)
        try await engine.attachAsset(
            itemID: saved.itemID, assetID: saved.thumbnailID, role: .thumbnail, acquisition: .pageLocalReencoded,
            mime: thumbnail.mime, data: thumbnail.data,
            fields: ["width": .number(Double(thumbnail.width)), "height": .number(Double(thumbnail.height))])
        try await engine.editNote(itemID: saved.itemID, body: note)
        return saved
    }

    /// Pushes the rows; the bytes stay here, so other devices see the image as arriving.
    func pushRows() async throws {
        let outcome = try await engine.sync()
        guard outcome == .completed else { throw TestStackError("peer sync: \(outcome)") }
    }

    /// Pushes the rows (bytes go up only for asset rows the server has), uploads the bytes
    /// (`asset_mark_uploaded` flips the assets), then syncs.
    func uploadBlobs() async throws {
        try await pushRows()
        let outcome = try await engine.upload()
        guard outcome == .completed else { throw TestStackError("peer upload: \(outcome)") }
        try await pushRows()
    }

    func close() async {
        await engine.stop()
        try? engine.store.close()
        await auth.account(for: engine.userID).close()
        try? FileManager.default.removeItem(at: root)
    }
}

enum TestImage {
    /// A PNG with a gradient, so its bytes and thumbnail are real image data.
    static func png(width: Int, height: Int) throws -> Data {
        guard
            let context = CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { throw TestStackError("no bitmap context") }
        for x in stride(from: 0, to: width, by: 8) {
            context.setFillColor(red: CGFloat(x) / CGFloat(width), green: 0.4, blue: 0.7, alpha: 1)
            context.fill(CGRect(x: x, y: 0, width: 8, height: height))
        }
        let data = NSMutableData()
        guard let image = context.makeImage(),
            let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil)
        else { throw TestStackError("no PNG encoder") }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { throw TestStackError("PNG encoding failed") }
        return data as Data
    }
}
