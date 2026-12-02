import Foundation
import Supabase
import XCTest

@testable import SaverCore

/// WP-0.8b without the local stack: Keychain storage, wire coding and response classification.
final class RemoteCodingTests: XCTestCase {
    func testKeychainStorageKeepsOneItemPerKey() throws {
        let storage = KeychainSessionStorage(service: "com.saver.tests.\(UUID().uuidString)")
        defer {
            try? storage.remove(key: "a")
            try? storage.remove(key: "b")
        }
        do {
            try storage.store(key: "a", value: Data("one".utf8))
        } catch let error as KeychainError where error.status == errSecMissingEntitlement {
            // A package test bundle on the iOS simulator has no host app and so no Keychain
            // entitlement. The app targets have one (`keychain-access-groups`).
            throw XCTSkip("no Keychain entitlement in this test host")
        }
        try storage.remove(key: "a")
        XCTAssertNil(try storage.retrieve(key: "a"))
        try storage.store(key: "a", value: Data("one".utf8))
        try storage.store(key: "b", value: Data("two".utf8))
        try storage.store(key: "a", value: Data("three".utf8))
        XCTAssertEqual(try storage.retrieve(key: "a"), Data("three".utf8))
        XCTAssertEqual(try storage.retrieve(key: "b"), Data("two".utf8))
        try storage.remove(key: "a")
        try storage.remove(key: "a")
        XCTAssertNil(try storage.retrieve(key: "a"))
        XCTAssertEqual(try storage.retrieve(key: "b"), Data("two".utf8))
    }

    func testPushChangesEncodeThePayloadOfTheirOp() throws {
        let ids = (EntityID(), EntityID())
        func json(_ change: PushChange) throws -> [String: Any] {
            let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(change))
            return try XCTUnwrap(object as? [String: Any])
        }
        let upsert = try json(
            PushChange(
                clientChangeID: ids.0, entity: .userSettings, id: ids.1, op: .upsert,
                fields: ["hover_save_sites": .object(["Example.com": .bool(true)])],
                versions: ["hover_save_sites.Example.com": "v"]))
        XCTAssertEqual(upsert["client_change_id"] as? String, ids.0.string)
        XCTAssertEqual(upsert["entity"] as? String, "user_settings")
        XCTAssertEqual(upsert["op"] as? String, "upsert")
        XCTAssertEqual((upsert["fields"] as? [String: Any])?["hover_save_sites"] as? [String: Bool], ["Example.com": true])
        XCTAssertEqual(upsert["versions"] as? [String: String], ["hover_save_sites.Example.com": "v"])

        let delete = try json(
            PushChange(clientChangeID: ids.0, entity: .items, id: ids.1, op: .delete, versions: ["deleted_at": "v"]))
        XCTAssertNil(delete["fields"])
        XCTAssertEqual(delete["versions"] as? [String: String], ["deleted_at": "v"])

        let report = try json(
            PushChange(
                clientChangeID: ids.0, entity: .auctionDetails, id: ids.1, op: .report,
                fields: ["observation": .object(["kind": .string("visit")])]))
        XCTAssertNil(report["fields"])
        XCTAssertEqual((report["observation"] as? [String: String])?["kind"], "visit")

        let purge = try json(PushChange(clientChangeID: ids.0, entity: .items, id: ids.1, op: .purge))
        XCTAssertEqual(Set(purge.keys), ["client_change_id", "entity", "id", "op"])

        let request = try JSONSerialization.jsonObject(
            with: JSONEncoder().encode(
                PushRequest(
                    deviceID: ids.0, cursor: 7, clientNow: Date(timeIntervalSince1970: 1_759_424_400.412), changes: [])))
        let fields = try XCTUnwrap(request as? [String: Any])
        XCTAssertEqual(fields["protocol_version"] as? Int, SyncProtocol.version)
        XCTAssertEqual(fields["client_now"] as? String, "2025-10-02T17:00:00.412Z")
        XCTAssertEqual(fields["cursor"] as? Int, 7)
    }

    func testRegisterDeviceSendsOnlyTheFieldsThatAreSet() throws {
        let request = RegisterDeviceRequest(deviceID: EntityID(), platform: .ios, apnsToken: .some(nil))
        let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(request))
        let fields = try XCTUnwrap(object as? [String: Any])
        XCTAssertEqual(Set(fields.keys), ["protocol_version", "device_id", "platform", "apns_token"])
        XCTAssertTrue(fields["apns_token"] is NSNull)
    }

    func testResponsesDecodeAndStatusFieldsThrow() throws {
        let push = Data(
            """
            {"acks": [{"client_change_id": "0192f0c2-0000-7000-8000-000000000001", "status": "target_deleted",
                       "deleted_at": "2025-10-02T17:00:00.412Z", "purged_at": "2025-10-03T08:00:00.123456+00:00"}],
             "server_time": "2026-10-02T17:00:00.412Z", "full_resync_required": false, "clock_skew_seconds": 3600,
             "upgrade_required": false}
            """.utf8)
        let response = try SyncRPC.decode(PushResponse.self, from: push)
        XCTAssertEqual(response.acks.first?.status, .targetDeleted)
        let ack = try XCTUnwrap(response.acks.first)
        XCTAssertEqual(try XCTUnwrap(ack.deletedAt).timeIntervalSince1970, 1_759_424_400.412, accuracy: 0.0005)
        XCTAssertEqual(try XCTUnwrap(ack.purgedAt).timeIntervalSince1970, 1_759_478_400.123, accuracy: 0.0005)
        XCTAssertEqual(response.clockSkewSeconds, 3600)

        let upgrade = Data(#"{"upgrade_required": true, "min_protocol_version": 2, "acks": []}"#.utf8)
        XCTAssertThrowsError(try SyncRPC.decode(PushResponse.self, from: upgrade)) {
            XCTAssertEqual($0 as? RemoteError, .upgradeRequired(minimumProtocolVersion: 2))
        }
        let deleted = Data(#"{"status": "account_deleted"}"#.utf8)
        XCTAssertThrowsError(try SyncRPC.decode(PullResponse.self, from: deleted)) {
            XCTAssertEqual($0 as? RemoteError, .accountDeleted)
        }
    }

    func testUploadOutcomes() {
        func body(_ text: String) -> Data { Data(text.utf8) }
        XCTAssertEqual(UploadOutcome.classify(statusCode: 200, body: nil), .uploaded)
        XCTAssertEqual(UploadOutcome.classify(statusCode: 409, body: nil), .alreadyExists)
        XCTAssertEqual(
            UploadOutcome.classify(statusCode: 400, body: body(#"{"statusCode":"409","error":"Duplicate","message":"x"}"#)),
            .alreadyExists)
        XCTAssertEqual(UploadOutcome.classify(statusCode: 403, body: nil), .urlExpired)
        XCTAssertEqual(
            UploadOutcome.classify(statusCode: 400, body: body(#"{"statusCode":"400","error":"InvalidJWT","message":"jwt expired"}"#)),
            .urlExpired)
        XCTAssertEqual(UploadOutcome.classify(statusCode: 413, body: nil), .failed(statusCode: 413, message: nil))
    }

    func testBroadcastSeqIsReadFromThePayload() {
        XCTAssertEqual(ChangeFeed.seq(in: ["event": "changes", "payload": ["seq": 1044], "type": "broadcast"]), 1044)
        XCTAssertNil(ChangeFeed.seq(in: ["event": "changes", "payload": [:], "type": "broadcast"]))
        XCTAssertEqual(ChangeFeed.topic(for: "0192f0c1-0000-7000-8000-000000000001"), "user:0192f0c1-0000-7000-8000-000000000001")
    }
}
