import Foundation
import XCTest

@testable import SaverCore

/// Shared fixtures in `tools/fixtures/` (read from the repository on macOS and the simulator).
enum Fixture {
    static let directory = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("tools/fixtures", isDirectory: true)

    static func json(_ path: String) throws -> JSONMap {
        let data = try Data(contentsOf: directory.appendingPathComponent(path))
        guard case let .object(map) = try JSONDecoder().decode(JSONValue.self, from: data) else {
            throw StackError("\(path) is not a JSON object")
        }
        return map
    }
}

/// WP-0.8d: `StatusDerivation.derive` against every case in `tools/fixtures/status-cases.json`
/// (`02` §12). `extension/src/status.ts` and `tools/syncsim/status.py` read the same file.
final class StatusDerivationTests: XCTestCase {
    func testEveryFixtureCase() throws {
        let cases = try XCTUnwrap(Fixture.json("status-cases.json")["cases"]?.arrayValue)
        XCTAssertGreaterThanOrEqual(cases.count, 41)
        var types = Set<String>()
        var syncs = Set<String>()
        var contents = Set<String>()
        for value in cases {
            guard case let .object(item) = value, let name = item["name"]?.stringValue,
                case let .object(input)? = item["input"], case let .object(expect)? = item["expect"]
            else { return XCTFail("malformed case \(value)") }
            let output = StatusDerivation.derive(try Self.input(input))
            XCTAssertEqual(output.sync.rawValue, expect["sync"]?.stringValue, name)
            XCTAssertEqual(output.content.rawValue, expect["content"]?.stringValue, name)
            XCTAssertEqual(output.availableOffline, expect["available_offline"]?.boolValue, name)
            types.insert(input["type"]?.stringValue ?? "")
            syncs.insert(output.sync.rawValue)
            contents.insert(output.content.rawValue)
        }
        // At least one case per item type and per branch (`02` fixture format).
        XCTAssertEqual(types.count, 11)
        XCTAssertEqual(syncs.count, 5)
        XCTAssertEqual(contents.count, 4)
    }

    /// Fixture asset ids (`o1`, `c1`) are names; each gets one uuid per case.
    static func input(_ input: JSONMap) throws -> StatusDerivation.Input {
        var ids: [String: EntityID] = [:]
        func id(_ name: String) -> EntityID {
            if let known = ids[name] { return known }
            let new = EntityID()
            ids[name] = new
            return new
        }
        let outbox = input["outbox"]?.objectValue ?? [:]
        let assets = try (input["assets"]?.arrayValue ?? []).map { value -> StatusDerivation.AssetInput in
            guard case let .object(asset) = value, let name = asset["id"]?.stringValue,
                let role = asset["role"]?.stringValue, let state = asset["server_state"]?.stringValue
            else { throw StackError("malformed asset \(value)") }
            return StatusDerivation.AssetInput(
                id: id(name), role: AssetRole(rawValue: role), serverState: AssetState(rawValue: state),
                originHere: asset["origin_here"]?.boolValue ?? false, local: asset["local"]?.boolValue ?? false,
                uploading: asset["uploading"]?.boolValue ?? false, mime: asset["mime"]?.stringValue,
                deleted: asset["deleted_at"]?.stringValue != nil)
        }
        return StatusDerivation.Input(
            type: ItemType(rawValue: input["type"]?.stringValue ?? ""),
            coverAssetId: input["cover_asset_id"]?.stringValue.map(id),
            pending: outbox["pending"]?.intValue ?? 0, inFlight: outbox["in_flight"]?.intValue ?? 0,
            pausedError: outbox["paused_error"]?.stringValue,
            network: StatusDerivation.Network(rawValue: input["network"]?.stringValue ?? "") ?? .online,
            session: SessionState(rawValue: input["session"]?.stringValue ?? "") ?? .valid, assets: assets,
            reading: input["reading"]?.stringValue)
    }
}

extension JSONValue {
    var arrayValue: [JSONValue]? {
        if case let .array(values) = self { return values }
        return nil
    }

    var objectValue: JSONMap? {
        if case let .object(map) = self { return map }
        return nil
    }

    var boolValue: Bool? {
        if case let .bool(flag) = self { return flag }
        return nil
    }
}
