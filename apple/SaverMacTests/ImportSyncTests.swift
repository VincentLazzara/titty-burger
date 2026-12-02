import CryptoKit
import Foundation
import SaverCore
import XCTest

@testable import SaverMac

/// WP-2.8 against the local stack: imported items sync like any other (CAP-11).
/// - `sync_push` applies the type and domain tag rules to imported items (`02`, tag rules).
/// - A second device pulls an imported file and downloads its original byte for byte.
@MainActor
final class ImportSyncTests: XCTestCase {
    private var harness: MacHarness!

    override func setUp() async throws {
        harness = try MacHarness()
    }

    override func tearDown() async throws {
        harness?.cleanUp()
    }

    func testRulesApplyAndAnotherDeviceGetsTheOriginal() async throws {
        let stack = harness.stack
        let user = try await stack.createUser()
        let app = await harness.signedInApp(user)
        let engine = try XCTUnwrap(app.library).engine

        let domainRule = EntityID()
        let typeRule = EntityID()
        try await engine.write(
            .tagRules, id: domainRule,
            fields: [
                "match_kind": .string("domain"), "match_value": .string("example.com"), "tag": .string("Example"),
                "enabled": .bool(true),
            ])
        try await engine.write(
            .tagRules, id: typeRule,
            fields: [
                "match_kind": .string("type"), "match_value": .string("file"), "tag": .string("Papers"),
                "enabled": .bool(true),
            ])
        try await engine.sync()

        let folder = harness.root.appendingPathComponent("sources", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let bytes = Data((0..<20_000).map { UInt8(($0 * 31) % 251) })
        let source = folder.appendingPathComponent("Lease.pdf")
        try bytes.write(to: source)

        let link = URL(string: "https://shop.example.com/lamp")!
        let outcome = await ImportService(engine: engine).run(
            [.webLink(link, title: "Brass lamp"), .file(source)], destination: nil)
        XCTAssertEqual(outcome.failed, [])
        let linkID = try XCTUnwrap(outcome.saved.first { $0.type == .link }).id
        let fileID = try XCTUnwrap(outcome.saved.first { $0.type == .file }).id

        try await engine.sync()
        try await engine.upload()
        try await engine.sync()

        func ruleTags(_ item: EntityID) async throws -> [String] {
            try await engine.rows(.itemTags).filter {
                $0["item_id"] == .string(item.string) && $0["source"] == .string("rule")
                    && ($0["deleted_at"] == nil || $0["deleted_at"] == .null)
            }
            .compactMap { row in
                guard case let .string(tag)? = row["tag"], case let .string(rule)? = row["rule_id"] else { return nil }
                return "\(tag):\(rule)"
            }
        }
        try await waitUntil("the rule tags") {
            let link = (try? await ruleTags(linkID)) ?? []
            let file = (try? await ruleTags(fileID)) ?? []
            return !link.isEmpty && !file.isEmpty
        }
        let linkTags = try await ruleTags(linkID)
        let fileTags = try await ruleTags(fileID)
        XCTAssertEqual(linkTags, ["Example:\(domainRule.string)"])
        XCTAssertEqual(fileTags, ["Papers:\(typeRule.string)"])

        let peer = try await PeerDevice.signIn(stack, user: user, name: "Studio Mac")
        try await peer.pushRows()
        let item = try present(try await peer.engine.row(.items, id: fileID))
        XCTAssertEqual(item["captured_by"], .string("import"))
        XCTAssertEqual(item["title"], .string("Lease.pdf"))
        let linkItem = try present(try await peer.engine.row(.items, id: linkID))
        XCTAssertEqual(linkItem["source_domain"], .string("shop.example.com"))
        XCTAssertEqual(linkItem["source_title"], .string("Brass lamp"))

        try await peer.engine.download(itemID: fileID)
        let peerAssets = try await peer.engine.rows(.assets)
        let asset = try XCTUnwrap(peerAssets.first { $0["item_id"] == .string(fileID.string) })
        XCTAssertEqual(asset["acquisition"], .string("import"))
        XCTAssertEqual(asset["state"], .string("uploaded"))
        let sha = try XCTUnwrap(asset["sha256"]?.stringValue)
        XCTAssertEqual(sha, SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined())
        XCTAssertEqual(try Data(contentsOf: peer.engine.store.blobURL(sha256: sha)), bytes)

        await peer.close()
        await app.shutDown()
    }
}

/// `XCTUnwrap` takes an autoclosure, which cannot hold an `await`.
private func present<T>(_ value: T?, file: StaticString = #filePath, line: UInt = #line) throws -> T {
    try XCTUnwrap(value, file: file, line: line)
}
