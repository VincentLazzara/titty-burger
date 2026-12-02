import Foundation
import SaverCore
import XCTest

@testable import SaverMac

/// WP-2.28: the `register_device` payload from the Mac, denied handling, retries, account
/// switches and the wake triggers. The last test sends the payload to the local stack.
@MainActor
final class MacPushRegistrationTests: XCTestCase {
    private let token = Data([0x0a, 0xff, 0x00, 0x12])
    private let configuration = PushConfiguration(environment: .production, topic: "com.saver.mac", appVersion: "0.1.0")
    private let apnsKeys: Set<String> = ["apns_token", "apns_env", "apns_topic"]

    func testPayloadCarriesTokenEnvironmentTopicAndPermission() async throws {
        let server = FakeServer()
        let registrar = PushRegistrar(configuration: configuration, authorization: FakeAuthorization(.allowed))
        let account = server.account(name: "Studio Mac")
        registrar.accountOpened(account)
        await registrar.settle()
        registrar.didRegister(deviceToken: token)
        await registrar.settle()

        let sent = server.payloads
        XCTAssertEqual(sent.count, 2)
        // Before APNs answers, the APNs keys are absent, so the server keeps its values.
        XCTAssertEqual(
            Set(sent[0].keys), ["protocol_version", "device_id", "platform", "name", "notifications", "app_version"])
        XCTAssertEqual(
            sent[1] as NSDictionary,
            [
                "protocol_version": SyncProtocol.version, "device_id": account.deviceID.string, "platform": "mac",
                "name": "Studio Mac", "apns_token": "0aff0012", "apns_env": "production",
                "apns_topic": "com.saver.mac", "notifications": "allowed", "app_version": "0.1.0",
            ] as NSDictionary)
        XCTAssertEqual(registrar.registered?.token, "0aff0012")
    }

    func testConfigurationComesFromTheBuild() {
        // The hosted tests run the Debug app: SAVER_APNS_ENV is development, the topic is the bundle id.
        XCTAssertEqual(Bundle.main.object(forInfoDictionaryKey: "SaverAPNsEnvironment") as? String, "development")
        let loaded = PushConfiguration.load()
        XCTAssertEqual(loaded.environment, .development)
        XCTAssertEqual(loaded.topic, "com.saver.mac")
        XCTAssertEqual(loaded.appVersion, "0.1.0")
    }

    func testSystemStatusMapsToPermission() {
        XCTAssertEqual(SystemNotificationAuthorization.permission(.authorized), .allowed)
        XCTAssertEqual(SystemNotificationAuthorization.permission(.provisional), .allowed)
        XCTAssertEqual(SystemNotificationAuthorization.permission(.denied), .denied)
        XCTAssertEqual(SystemNotificationAuthorization.permission(.notDetermined), .unknown)
    }

    func testDeniedPermissionRegistersDeniedAndDoesNotPromptAgain() async {
        let server = FakeServer()
        let authorization = FakeAuthorization(.denied)
        let registrar = PushRegistrar(configuration: configuration, authorization: authorization)
        registrar.accountOpened(server.account())
        registrar.didRegister(deviceToken: token)
        await registrar.settle()
        XCTAssertEqual(server.payloads.last?["notifications"] as? String, "denied")
        // The token still goes up: the dispatcher skips a denied device by its permission.
        XCTAssertEqual(server.payloads.last?["apns_token"] as? String, "0aff0012")

        XCTAssertEqual(server.payloads.count, 1)

        let answer = await registrar.requestPermission()
        XCTAssertEqual(answer, .denied)
        XCTAssertEqual(authorization.prompts, 0)
        XCTAssertEqual(server.payloads.count, 1)
    }

    func testRequestPermissionPromptsOnceAndRegistersTheAnswer() async {
        let server = FakeServer()
        let authorization = FakeAuthorization(.unknown, answer: .allowed)
        let registrar = PushRegistrar(configuration: configuration, authorization: authorization)
        registrar.accountOpened(server.account())
        await registrar.settle()
        XCTAssertEqual(server.payloads.last?["notifications"] as? String, "unknown")

        let answer = await registrar.requestPermission()
        XCTAssertEqual(answer, .allowed)
        XCTAssertEqual(authorization.prompts, 1)
        XCTAssertEqual(server.payloads.last?["notifications"] as? String, "allowed")

        let again = await registrar.requestPermission()
        XCTAssertEqual(again, .allowed)
        XCTAssertEqual(authorization.prompts, 1)
        XCTAssertEqual(server.payloads.count, 2)
    }

    func testPermissionTurnedOffInSystemSettingsIsRegisteredOnActivation() async {
        let server = FakeServer()
        let authorization = FakeAuthorization(.allowed)
        let registrar = PushRegistrar(configuration: configuration, authorization: authorization)
        registrar.accountOpened(server.account())
        registrar.didRegister(deviceToken: token)
        await registrar.settle()
        registrar.appBecameActive()
        await registrar.settle()
        XCTAssertEqual(server.payloads.count, 1, "no change, no call")

        authorization.status = .denied
        registrar.appBecameActive()
        await registrar.settle()
        XCTAssertEqual(server.payloads.count, 2)
        XCTAssertEqual(server.payloads.last?["notifications"] as? String, "denied")
    }

    func testFailedTokenRegistrationSendsThePermissionWithoutAPNsKeys() async {
        let server = FakeServer()
        let registrar = PushRegistrar(configuration: configuration, authorization: FakeAuthorization(.allowed))
        registrar.accountOpened(server.account())
        registrar.didFailToRegister(NSError(domain: NSCocoaErrorDomain, code: 3000))
        await registrar.settle()
        XCTAssertEqual(server.payloads.count, 1)
        XCTAssertTrue(apnsKeys.isDisjoint(with: server.payloads[0].keys), "the server keeps the token it has")
        XCTAssertEqual(server.payloads[0]["notifications"] as? String, "allowed")
    }

    func testFailedCallIsSentAgainAtTheNextEvent() async {
        let server = FakeServer()
        server.failures = 1
        let registrar = PushRegistrar(configuration: configuration, authorization: FakeAuthorization(.allowed))
        registrar.accountOpened(server.account())
        registrar.didRegister(deviceToken: token)
        await registrar.settle()
        // The first call failed; the next event sent the same values again.
        XCTAssertEqual(server.payloads.count, 2)
        XCTAssertEqual(registrar.registered?.token, "0aff0012")

        registrar.appBecameActive()
        await registrar.settle()
        XCTAssertEqual(server.payloads.count, 2, "already registered")

        let offline = FakeServer()
        offline.failures = 1
        let second = PushRegistrar(configuration: configuration, authorization: FakeAuthorization(.allowed))
        second.accountOpened(offline.account())
        await second.settle()
        XCTAssertNil(second.registered)
        second.systemDidWake()
        await second.settle()
        XCTAssertEqual(offline.payloads.count, 2)
        XCTAssertNotNil(second.registered)
    }

    func testRejectedCallIsNotTakenAsRegistered() async {
        let server = FakeServer()
        server.status = .forbiddenReference
        let registrar = PushRegistrar(configuration: configuration, authorization: FakeAuthorization(.allowed))
        registrar.accountOpened(server.account())
        await registrar.settle()
        XCTAssertNil(registrar.registered)
        server.status = .applied
        registrar.sessionResumed()
        await registrar.settle()
        XCTAssertNotNil(registrar.registered)
        XCTAssertEqual(server.payloads.count, 2)
    }

    func testEveryLaunchAndEveryAccountSwitchRegisters() async {
        let server = FakeServer()
        let first = server.account(name: "Mac A")
        let other = server.account(name: "Mac B")
        let registrar = PushRegistrar(configuration: configuration, authorization: FakeAuthorization(.allowed))
        registrar.didRegister(deviceToken: token)
        await registrar.settle()
        XCTAssertTrue(server.payloads.isEmpty, "no account, no call")

        registrar.accountOpened(first)
        await registrar.settle()
        registrar.accountClosed()
        registrar.accountOpened(other)
        await registrar.settle()
        registrar.accountClosed()
        registrar.accountOpened(first)
        await registrar.settle()
        // Each switch registers the token under the open account; the server moves it there.
        XCTAssertEqual(
            server.payloads.map { $0["device_id"] as? String },
            [first.deviceID.string, other.deviceID.string, first.deviceID.string])
        XCTAssertTrue(server.payloads.allSatisfy { $0["apns_token"] as? String == "0aff0012" })

        // The next launch sends the same values again: tokens can change between launches.
        let relaunched = PushRegistrar(configuration: configuration, authorization: FakeAuthorization(.allowed))
        relaunched.accountOpened(first)
        relaunched.didRegister(deviceToken: token)
        await relaunched.settle()
        XCTAssertEqual(server.payloads.count, 4)
        XCTAssertEqual(server.payloads.last?["apns_token"] as? String, "0aff0012")
    }

    func testWakePushAndSleepWakeAskForASync() async {
        let server = FakeServer()
        let registrar = PushRegistrar(configuration: configuration, authorization: FakeAuthorization(.allowed))
        registrar.didReceiveRemoteNotification()
        await registrar.settle()
        XCTAssertTrue(server.triggers.isEmpty, "no account, no sync")

        registrar.accountOpened(server.account())
        registrar.didReceiveRemoteNotification()
        registrar.systemDidWake()
        await registrar.settle()
        XCTAssertEqual(server.triggers, [.wakePush, .foreground])
    }

    /// The real `register_device` accepts the payload; a second account takes the token over.
    func testLocalStackStoresThePayloadAndMovesTheTokenOnSwitch() async throws {
        let stack = try TestStack.load()
        let userA = try await stack.createUser()
        let userB = try await stack.createUser()
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("MacPush-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let app = AppModel(
            environment: AppEnvironment(
                remote: stack.configuration, container: StoreContainer(rootURL: root), inMemorySessions: true,
                deviceName: "Push Mac", sessionCheckInterval: 0))
        let push = PushRegistrar(configuration: .load(), authorization: FakeAuthorization(.denied))
        app.push = push
        await app.start()
        let deviceToken = Data((0..<32).map { _ in UInt8.random(in: 0...255) })
        let hex = PushRegistration.hex(deviceToken)
        push.didRegister(deviceToken: deviceToken)

        await app.signIn(email: userA.email, password: userA.password)
        let macA = try XCTUnwrap(app.library?.engine.deviceID)
        await push.settle()
        XCTAssertEqual(push.registered?.userID, userA.id)

        let peer = try await PeerDevice.signIn(stack, user: userA, name: "Peer")
        let row = try await deviceRow(macA, peer: peer)
        XCTAssertEqual(row["platform"]?.stringValue, "mac")
        XCTAssertEqual(row["name"]?.stringValue, "Push Mac")
        XCTAssertEqual(row["apns_token"]?.stringValue, hex)
        XCTAssertEqual(row["apns_env"]?.stringValue, "development")
        XCTAssertEqual(row["apns_topic"]?.stringValue, "com.saver.mac")
        XCTAssertEqual(row["notifications"]?.stringValue, "denied")
        XCTAssertEqual(row["app_version"]?.stringValue, "0.1.0")

        await app.signIn(email: userB.email, password: userB.password)
        await push.settle()
        XCTAssertEqual(push.registered?.userID, userB.id)
        let moved = try await deviceRow(macA, peer: peer)
        XCTAssertNil(moved["apns_token"]?.stringValue, "A no longer has the token")

        await peer.close()
        await app.shutDown()
    }

    private func deviceRow(_ id: EntityID, peer: PeerDevice) async throws -> JSONMap {
        let outcome = try await peer.engine.sync()
        XCTAssertEqual(outcome, .completed)
        let row = try await peer.engine.row(.devices, id: id)
        return try XCTUnwrap(row)
    }
}

/// Records `register_device` payloads and sync triggers. `failures` makes the next calls throw.
@MainActor
private final class FakeServer {
    var payloads: [[String: Any]] = []
    var triggers: [SyncTrigger] = []
    var failures = 0
    var status: AckStatus = .applied

    func account(name: String = "Test Mac") -> PushRegistrar.Account {
        PushRegistrar.Account(
            userID: EntityID(), deviceID: EntityID(), deviceName: name,
            send: { [weak self] request in try await self?.receive(request) ?? Self.response(.applied) },
            trigger: { [weak self] reason in await self?.record(reason) })
    }

    private func record(_ reason: SyncTrigger) {
        triggers.append(reason)
    }

    private func receive(_ request: RegisterDeviceRequest) throws -> RegisterDeviceResponse {
        let data = try JSONEncoder().encode(request)
        payloads.append(try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any]))
        if failures > 0 {
            failures -= 1
            throw URLError(.notConnectedToInternet)
        }
        return Self.response(status)
    }

    nonisolated private static func response(_ status: AckStatus) -> RegisterDeviceResponse {
        let json = #"{"status": "\#(status.rawValue)", "server_time": "2026-10-05T12:00:00Z"}"#
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        return try! decoder.decode(RegisterDeviceResponse.self, from: Data(json.utf8))
    }
}

private final class FakeAuthorization: NotificationAuthorizing, @unchecked Sendable {
    private let lock = NSLock()
    private var _status: NotificationPermission
    private var _prompts = 0
    private let answer: NotificationPermission

    init(_ status: NotificationPermission, answer: NotificationPermission = .denied) {
        _status = status
        self.answer = answer
    }

    var status: NotificationPermission {
        get { lock.withLock { _status } }
        set { lock.withLock { _status = newValue } }
    }

    var prompts: Int { lock.withLock { _prompts } }

    func permission() async -> NotificationPermission { status }

    func request() async throws {
        lock.withLock {
            _prompts += 1
            if _status == .unknown { _status = answer }
        }
    }
}
