import CryptoKit
import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-0.12: the diagnostics export has ids, states, counts and error codes, and no content; the
/// log ring is bounded and survives a relaunch; the redaction rules are the fixture's.
final class DiagnosticsExportTests: XCTestCase {
    private enum Secret {
        static let title = "Blue lamp from Hay"
        static let note = "call the landlord about the lamp"
        static let url = "https://shop.example.com/lamp?id=77"
        static let bytes = "LAMP-IMAGE-BYTES-0123456789"
        static let pausedDetail = "title Blue lamp from Hay is too long for https://shop.example.com/lamp"
        static let error = "The saved page has no article text at https://shop.example.com/lamp."
        static let uploadError = "upload to https://storage.example.com/lamp failed"
        static let token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl"
        static let all = [title, note, url, bytes, pausedDetail, error, uploadError, token, "shop.example.com"]
    }

    private func makeEngine(status: @escaping @Sendable (PushChange) -> String = { _ in "applied" }) throws -> (
        SyncEngine, LocalStore
    ) {
        var transport = RecordingTransport(userID: EntityID(), recorder: Recorder())
        transport.status = status
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("Diagnostics-\(UUID().uuidString)")
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        let store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: transport.userID)
        return (try SyncEngine(store: store, transport: transport, platform: .mac, deviceName: "mac"), store)
    }

    func testExportHasNoTitlesNotesURLsOrImageData() async throws {
        let (engine, store) = try makeEngine { change in
            change.entity == .items && change.fields["title"] != nil ? "invalid" : "applied"
        }
        defer { try? store.close() }
        let item = EntityID()
        let photo = EntityID()
        try await engine.write(
            .items, id: item,
            fields: [
                "type": .string("image"), "title": .string(Secret.title), "source_url": .string(Secret.url),
                "source_title": .string(Secret.title),
            ])
        try await engine.attachAsset(
            itemID: item, assetID: photo, role: .original, acquisition: .pageLocal, mime: "image/jpeg",
            data: Data(Secret.bytes.utf8), cover: true)
        try await engine.editNote(itemID: item, body: Secret.note)
        _ = try await engine.sync()

        let sha = SHA256.hash(data: Data(Secret.bytes.utf8)).map { String(format: "%02x", $0) }.joined()
        try await store.pool.write { db in
            try db.execute(
                sql: "UPDATE outbox SET detail = ?, last_error = ? WHERE paused IS NOT NULL",
                arguments: [JSONValue.object(["detail": .string(Secret.pausedDetail)]), Secret.uploadError])
            try db.execute(
                sql: "UPDATE upload_queue SET attempts = 2, last_error = ?", arguments: [Secret.uploadError])
            try SyncDatabase.addNotice(
                db, kind: "purged", entity: .items, id: item, detail: ["detail": .string(Secret.error)], at: Date())
            try db.execute(
                sql: """
                    INSERT INTO reading_content (id, created_at, updated_at, field_versions, state, error)
                    VALUES (?, '2026-10-05T00:00:00.000Z', '2026-10-05T00:00:00.000Z', '{}', 'failed', ?)
                    """, arguments: [item, Secret.error])
            try db.execute(
                sql: """
                    INSERT INTO reminder_deliveries
                        (id, created_at, updated_at, field_versions, reminder_id, occurrence_rev, device_id, channel, state, error)
                    VALUES (?, '2026-10-05T00:00:00.000Z', '2026-10-05T00:00:00.000Z', '{}', ?, 1, ?, 'apns_alert', 'failed', ?)
                    """, arguments: [EntityID(), EntityID(), EntityID(), Secret.error])
        }

        let ring = LogRing()
        SaverLog.log(
            .warn, .sync, "push failed for \(Secret.url)",
            [
                "title": .string(Secret.title), "body_md": .string(Secret.note), "source_url": .string(Secret.url),
                "authorization": .string("Bearer \(Secret.token)"), "access_token": .string(Secret.token),
                "detail": .string("GET \(Secret.url) gave 500"), "status": "invalid",
            ], ring: ring)
        SaverLog.failure(
            .sync, "request_failed",
            URLError(.badURL, userInfo: [NSURLErrorFailingURLStringErrorKey: Secret.url, NSLocalizedDescriptionKey: Secret.error]),
            ring: ring)

        let data = try await engine.exportDiagnostics(appVersion: "0.1.0", ring: ring)
        let text = String(decoding: data, as: UTF8.self)
        for secret in Secret.all + [sha, Data(Secret.bytes.utf8).base64EncodedString()] {
            XCTAssertFalse(text.contains(secret), "the export has \(secret)")
        }

        let report = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        XCTAssertEqual(report["format"] as? Int, 1)
        XCTAssertEqual(report["platform"] as? String, "mac")
        XCTAssertEqual(report["network"] as? String, "online")
        XCTAssertEqual(report["session"] as? String, "valid")
        let sync = report["sync"] as! [String: Any]
        XCTAssertEqual(sync["user_id"] as? String, store.userID.string)
        XCTAssertEqual(sync["registered"] as? Bool, true)
        let outbox = report["outbox"] as! [String: Any]
        XCTAssertEqual(outbox["paused"] as? Int, 1)
        let groups = outbox["groups"] as! [[String: Any]]
        XCTAssertTrue(groups.contains { $0["paused"] as? String == "invalid" && $0["entity"] as? String == "items" })
        let queues = report["queues"] as! [String: Any]
        XCTAssertEqual(queues["uploads_queued"] as? Int, 1)
        XCTAssertEqual(queues["uploads_failing"] as? Int, 1)
        XCTAssertEqual((report["notices"] as! [String: Int]), ["purged": 1])
        let failures = report["processing_failures"] as! [[String: String]]
        XCTAssertEqual(Set(failures.compactMap { $0["entity"] }), ["reading_content", "reminder_deliveries"])
        XCTAssertEqual(failures.first { $0["entity"] == "reading_content" }?["id"], item.string)
        let log = report["log"] as! [[String: Any]]
        XCTAssertEqual(log.count, 2)
        XCTAssertEqual((log[0]["fields"] as! [String: Any])["status"] as? String, "invalid")
        XCTAssertEqual((log[1]["fields"] as! [String: Any])["code"] as? Int, URLError.badURL.rawValue)
    }

    private struct RedactionFixture: Decodable {
        struct Rule: Decodable {
            let name: String
            let pattern: String
            let flags: String
            let replace: String
        }
        struct Case: Decodable {
            let name: String
            let key: String
            let value: LogValue
            let expect: LogValue
        }
        let key_words: [String]
        let max_chars: Int
        let rules: [Rule]
        let cases: [Case]
    }

    private func fixture() throws -> RedactionFixture {
        let url = ScenarioRunner.directory.deletingLastPathComponent().appendingPathComponent("log-redaction-cases.json")
        return try JSONDecoder().decode(RedactionFixture.self, from: Data(contentsOf: url))
    }

    func testRedactionRulesAreTheFixtureRules() throws {
        let fixture = try fixture()
        XCTAssertEqual(LogRedaction.keyWords, fixture.key_words)
        XCTAssertEqual(LogRedaction.maxChars, fixture.max_chars)
        XCTAssertEqual(
            LogRedaction.rules.map { [$0.name, $0.pattern, $0.flags, $0.replace] },
            fixture.rules.map { [$0.name, $0.pattern, $0.flags, $0.replace] })
    }

    func testRedactionFixtureCases() throws {
        let fixture = try fixture()
        XCTAssertGreaterThan(fixture.cases.count, 20)
        for item in fixture.cases {
            XCTAssertEqual(LogRedaction.field(key: item.key, value: item.value), item.expect, item.name)
        }
    }

    func testRingKeepsTheLast1000EntriesAndContinuesAfterARelaunch() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("log-\(UUID().uuidString).jsonl")
        addTeardownBlock { try? FileManager.default.removeItem(at: file) }
        let ring = LogRing()
        ring.persist(to: file)
        for i in 1...1200 { ring.append(.info, "test", "tick", ["i": .int(i)]) }
        let entries = ring.entries()
        XCTAssertEqual(entries.count, LogRing.defaultCapacity)
        XCTAssertEqual(entries.first?.n, 201)
        XCTAssertEqual(entries.last?.n, 1200)
        XCTAssertEqual(entries.map { $0.fields["i"] }, (201...1200).map { .int($0) })

        // A new process over the same file: the ring comes back, and numbering goes on.
        let relaunched = LogRing()
        relaunched.persist(to: file)
        relaunched.append(.warn, "test", "after")
        let after = relaunched.entries()
        XCTAssertEqual(after.count, LogRing.defaultCapacity)
        XCTAssertEqual(after.last?.n, 1201)
        XCTAssertEqual(after.first?.n, 202)
        // The file was rewritten once it held three times the ring.
        let lines = try String(contentsOf: file, encoding: .utf8).split(separator: "\n").count
        XCTAssertLessThan(lines, 3 * LogRing.defaultCapacity + 1)
    }

    func testEntriesAreBoundedAndKeepContentOut() {
        let ring = LogRing()
        var fields: [String: LogValue] = [:]
        for i in 0..<30 { fields["f\(i)"] = .string(String(repeating: "x", count: 500)) }
        ring.append(.info, "test", "wide", fields)
        let entry = ring.entries()[0]
        XCTAssertEqual(entry.fields.count, LogRedaction.maxFields)
        XCTAssertTrue(entry.fields.values.allSatisfy { $0.text.unicodeScalars.count <= LogRedaction.maxChars + 1 })
    }

    func testErrorFieldsHaveTheTypeAndCodeNotTheMessage() {
        let url = URLError(.notConnectedToInternet, userInfo: [NSLocalizedDescriptionKey: "no route to \(Secret.url)"])
        let fields = SaverLog.errorFields(url)
        XCTAssertEqual(fields["code"], .int(URLError.notConnectedToInternet.rawValue))
        XCTAssertEqual(fields["domain"], .string(NSURLErrorDomain))
        XCTAssertFalse(String(describing: fields).contains("shop.example.com"))

        let sync = SaverLog.errorFields(SyncTransferError.uploadRejected(statusCode: 403, message: Secret.url))
        XCTAssertEqual(sync["case"], .string("uploadRejected"))
        XCTAssertFalse(String(describing: sync).contains("shop.example.com"))

        struct Plain: Error, CustomStringConvertible {
            var description: String { "INSERT INTO items (title) VALUES (?) arguments [\"\(Secret.title)\"]" }
        }
        XCTAssertNil(SaverLog.errorFields(Plain())["case"])
    }
}
