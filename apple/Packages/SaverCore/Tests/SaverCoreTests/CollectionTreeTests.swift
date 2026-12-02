import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// xctest:collection_tree (WP-10.36, ADR-0018 §1): SaverCore reads the collection tree with the web's rule
/// (`tools/fixtures/collection-tree-cases.json`, shared with vitest:hierarchy and pgtap:nested_collections): the
/// same depth-first order with depths, the same descendants, and "in a collection" shows the items of every level.
@MainActor
final class CollectionTreeTests: XCTestCase {
    private var roots: [URL] = []
    private var stores: [LocalStore] = []

    override func tearDown() async throws {
        for store in stores { try? store.close() }
        for root in roots { try? FileManager.default.removeItem(at: root) }
    }

    private func makeEngine() throws -> (LocalStore, SyncEngine) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("tree-\(UUID().uuidString)")
        roots.append(root)
        let store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        stores.append(store)
        let engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "Test Mac")
        return (store, engine)
    }

    private static func cases() throws -> [JSONMap] {
        let file = AdapterBundleTests.repository.appendingPathComponent("tools/fixtures/collection-tree-cases.json")
        let root = try JSONDecoder().decode(JSONMap.self, from: Data(contentsOf: file))
        return root["cases"]?.arrayValue?.compactMap(\.objectValue) ?? []
    }

    /// Ids that sort as the refs do (the fixture's rule for ties).
    private static func ids(_ collections: [JSONMap]) -> [String: EntityID] {
        var refs = Set<String>()
        for c in collections {
            if let ref = c["ref"]?.stringValue { refs.insert(ref) }
            if let parent = c["parent"]?.stringValue { refs.insert(parent) }
        }
        var out: [String: EntityID] = [:]
        for (index, ref) in refs.sorted().enumerated() {
            out[ref] = EntityID(String(format: "01920000-0000-7000-8000-%012d", index + 1))!
        }
        return out
    }

    private func load(_ testCase: JSONMap, into store: LocalStore) throws -> [String: EntityID] {
        let collections = testCase["collections"]?.arrayValue?.compactMap(\.objectValue) ?? []
        let ids = Self.ids(collections)
        try store.pool.write { db in
            for c in collections {
                let ref = c["ref"]!.stringValue!
                try LibraryCollection(
                    id: ids[ref]!, deletedAt: c["deleted"]?.boolValue == true ? Date() : nil, name: ref,
                    parentId: c["parent"]?.stringValue.flatMap { ids[$0] }, sortKey: c["sort_key"]!.stringValue!
                ).insert(db)
            }
        }
        return ids
    }

    func testOrderAndDepthMatchTheWeb() throws {
        for testCase in try Self.cases() {
            let name = testCase["name"]?.stringValue ?? "?"
            let (store, _) = try makeEngine()
            let ids = try load(testCase, into: store)
            let refOf = Dictionary(uniqueKeysWithValues: ids.map { ($1, $0) })
            let tree = try store.pool.read { db in try LibraryQuery.collectionTree(db) }
            let want = (testCase["ordered"]?.arrayValue ?? []).map { pair in
                "\(pair.arrayValue![0].stringValue!):\(pair.arrayValue![1].intValue!)"
            }
            XCTAssertEqual(tree.map { "\(refOf[$0.collection.id]!):\($0.depth)" }, want, name)
            let ordered = try store.pool.read { db in try LibraryQuery.orderedCollections(db) }
            XCTAssertEqual(ordered.map(\.id), tree.map(\.collection.id), name)
            for (ref, list) in testCase["descendants"]?.objectValue ?? [:] {
                let got = try store.pool.read { db in try LibraryQuery.descendants(of: ids[ref]!, db) }
                XCTAssertEqual(got.map { refOf[$0]! }, list.arrayValue!.map { $0.stringValue! }, "\(name) \(ref)")
            }
        }
    }

    func testACollectionShowsTheItemsOfEveryLevel() async throws {
        let testCase = try XCTUnwrap(try Self.cases().first { $0["name"]?.stringValue == "Depth 4 with siblings" })
        let (store, engine) = try makeEngine()
        let ids = try load(testCase, into: store)
        let knob = EntityID()
        let lamp = EntityID()
        try await engine.write(.items, id: knob, fields: ["type": .string("image"), "title": .string("Knob")])
        try await engine.write(.items, id: lamp, fields: ["type": .string("image"), "title": .string("Lamp")])
        try await engine.addToCollection(itemID: knob, collectionID: ids["drawer"]!)
        try await engine.addToCollection(itemID: lamp, collectionID: ids["office"]!)
        func shown(_ ref: String) throws -> [EntityID] {
            try store.pool.read { db in
                try LibraryQuery.items(db, scope: .collection(ids[ref]!), filter: LibraryFilter()).map(\.id)
            }
        }
        XCTAssertEqual(try shown("home"), [knob], "depth 4 shows in its top level")
        XCTAssertEqual(try shown("bath"), [knob])
        XCTAssertEqual(try shown("drawer"), [knob])
        XCTAssertEqual(try shown("bed"), [])
        XCTAssertEqual(try shown("office"), [lamp])
        let filtered = try await store.pool.read { db in
            try LibraryQuery.items(
                db, scope: .all, filter: LibraryFilter(collectionID: ids["apt"]!)).map(\.id)
        }
        XCTAssertEqual(filtered, [knob], "the collection filter reads descendants too")
    }
}
