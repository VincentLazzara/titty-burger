import CryptoKit
import Foundation
import XCTest

@testable import SaverCore

/// WP-0.8b against the local stack: sign-in, typed RPCs, Storage and Realtime.
final class SupabaseClientTests: XCTestCase {
    private var fixture: StackFixture!

    override func setUpWithError() throws {
        fixture = try StackFixture()
    }

    override func tearDown() {
        fixture?.tearDown()
    }

    func testSignInStoresTheSessionPerAccountAndPulls() async throws {
        let user = try await fixture.createUser()
        let auth = fixture.auth()
        let account = try await auth.signIn(email: user.email, password: user.password)

        XCTAssertEqual(account.userID, user.id)
        XCTAssertEqual(account.sessionState(), .valid)
        XCTAssertEqual(try fixture.registry.currentAccount()?.userID, user.id)
        XCTAssertNotNil(try fixture.keychain.retrieve(key: AccountAuth.sessionKey(for: user.id)))
        XCTAssertTrue(auth.account(for: user.id) === account)

        let pull = try await account.rpc.pull(PullRequest(since: 0))
        XCTAssertEqual(pull.changes, [])
        XCTAssertEqual(pull.cursor, 0)
        XCTAssertFalse(pull.hasMore)
        XCTAssertFalse(pull.fullResyncRequired)
        XCTAssertLessThan(abs(pull.serverTime.timeIntervalSinceNow), 60)

        let snapshot = try await account.rpc.snapshot(SnapshotRequest())
        XCTAssertFalse(snapshot.hasMore)
        XCTAssertNil(snapshot.cursor)
        XCTAssertEqual(snapshot.completedEntities.first, .devices)
        XCTAssertTrue(snapshot.completedEntities.contains(.userSettings))
        XCTAssertEqual(
            snapshot.completedEntities.suffix(5),
            [.pastPurchases, "page_blocks", "collection_places", "stacks", "collection_media"],
            "WP-7.1 appends the research entities, WP-10.11 the collection pages, WP-10.24 stacks, WP-10.35 page covers"
                + " (no Mac tables)")

        try await auth.removeAccount(user.id)
        XCTAssertNil(try fixture.keychain.retrieve(key: AccountAuth.sessionKey(for: user.id)))
        XCTAssertEqual(try fixture.registry.accounts(), [])
        XCTAssertEqual(auth.state(of: user.id), .none)
    }

    func testRegisterPushAndPullAnItem() async throws {
        let user = try await fixture.createUser()
        let account = try await fixture.auth().signIn(email: user.email, password: user.password)
        let device = EntityID()

        let registered = try await account.rpc.registerDevice(
            RegisterDeviceRequest(deviceID: device, platform: .mac, name: "Test Mac", appVersion: "0.0.0"))
        XCTAssertEqual(registered.status, .applied)
        XCTAssertEqual(registered.device?["platform"], .string("mac"))

        let item = EntityID()
        let version = hlc(device: device)
        let change = PushChange(
            clientChangeID: EntityID(), entity: .items, id: item, op: .upsert,
            fields: ["type": .string("note"), "captured_by": .string("mac"), "title": .string("Walnut side table")],
            versions: ["type": version, "captured_by": version, "title": version])
        let push = try await account.rpc.push(PushRequest(deviceID: device, cursor: 0, changes: [change]))
        let ack = try XCTUnwrap(push.acks.first)
        XCTAssertEqual(ack.clientChangeID, change.clientChangeID)
        XCTAssertEqual(ack.status, .applied)
        let seq = try XCTUnwrap(ack.seq)
        XCTAssertNil(push.clockSkewSeconds)

        let replay = try await account.rpc.push(PushRequest(deviceID: device, cursor: 0, changes: [change]))
        XCTAssertEqual(replay.acks.first?.status, .alreadyApplied)
        XCTAssertEqual(replay.acks.first?.seq, seq)

        let pull = try await account.rpc.pull(PullRequest(since: 0, deviceID: device))
        let pulled = try XCTUnwrap(pull.changes.first { $0.id == item })
        XCTAssertEqual(pulled.entity, .items)
        XCTAssertEqual(pulled.op, .upsert)
        XCTAssertEqual(pulled.row?["title"], .string("Walnut side table"))
        XCTAssertGreaterThanOrEqual(pull.cursor, seq)
    }

    func testMalformedPushIsATypedError() async throws {
        let user = try await fixture.createUser()
        let account = try await fixture.auth().signIn(email: user.email, password: user.password)
        do {
            _ = try await account.rpc.push(PushRequest(deviceID: EntityID(), cursor: 0, changes: []))
            XCTFail("an unregistered device must be rejected")
        } catch let RemoteError.malformedRequest(message) {
            XCTAssertTrue(message.contains("device_id"), message)
        }
    }

    func testUploadAndDownloadABlob() async throws {
        let user = try await fixture.createUser()
        let account = try await fixture.auth().signIn(email: user.email, password: user.password)
        let bytes = Data((0..<4096).map { _ in UInt8.random(in: 0...255) })
        let sha256 = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        let file = fixture.root.appendingPathComponent(sha256)
        try FileManager.default.createDirectory(at: fixture.root, withIntermediateDirectories: true)
        try bytes.write(to: file)

        guard case let .signed(signed) = try await account.blobs.uploadTarget(bucket: .originals, sha256: sha256),
            case let .signed(second) = try await account.blobs.uploadTarget(bucket: .originals, sha256: sha256)
        else { return XCTFail("a new object needs an upload") }
        XCTAssertEqual(signed.path, "\(user.id.string)/\(sha256)")
        let request = BlobTransfer.uploadRequest(for: signed, mime: "application/octet-stream")
        XCTAssertEqual(request.httpMethod, "PUT")
        XCTAssertNil(request.value(forHTTPHeaderField: "Authorization"))

        // The token in the URL is the only credential: a changed token is refused.
        var components = try XCTUnwrap(URLComponents(url: signed.url, resolvingAgainstBaseURL: false))
        components.queryItems = components.queryItems?.map {
            $0.name == "token" ? URLQueryItem(name: "token", value: ($0.value ?? "") + "x") : $0
        }
        let tampered = SignedUpload(bucket: signed.bucket, path: signed.path, url: try XCTUnwrap(components.url))
        let refused = try await account.blobs.upload(fileURL: file, to: tampered, mime: "application/octet-stream")
        XCTAssertEqual(refused, .urlExpired)

        let outcome = try await account.blobs.upload(fileURL: file, to: signed, mime: "application/octet-stream")
        XCTAssertEqual(outcome, .uploaded)

        // Same bytes again: the path is the content hash, so "already exists" is a success, both
        // for a URL issued before the first upload finished and for a new request.
        let duplicate = try await account.blobs.upload(fileURL: file, to: second, mime: "application/octet-stream")
        XCTAssertEqual(duplicate, .alreadyExists)
        XCTAssertTrue(duplicate.isSuccess)
        let again = try await account.blobs.uploadTarget(bucket: .originals, sha256: sha256)
        XCTAssertEqual(again, .alreadyExists)

        let download = try await account.blobs.signedDownloadURL(bucket: .originals, sha256: sha256)
        let (data, response) = try await URLSession.shared.data(from: download)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        XCTAssertEqual(data, bytes)
    }

    func testReceivesABroadcastOnThePrivateUserTopic() async throws {
        let user = try await fixture.createUser()
        let account = try await fixture.auth().signIn(email: user.email, password: user.password)
        let feed = try await account.subscribeToChanges()

        try await fixture.stack.broadcast(
            topic: ChangeFeed.topic(for: user.id), event: ChangeFeed.event, payload: ["seq": 42])
        let seq = await first(of: feed.seqs, within: 10)
        XCTAssertEqual(seq, 42)
        await feed.cancel()
        await account.close()
    }
}
