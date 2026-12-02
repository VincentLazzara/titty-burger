import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-2.6 acceptance: `tag-rule-cases.json` (through the matcher and through the engine's write
/// path), `tag-norm-cases.json`, and the host and UUIDv5 fixtures they depend on. Also the tag
/// batches (rename, merge, delete) and rule edits. No server.
final class TagRuleTests: XCTestCase {
    private var roots: [URL] = []

    override func tearDown() async throws {
        for root in roots { try? FileManager.default.removeItem(at: root) }
    }

    // MARK: - Fixtures

    private struct RuleFixture: Decodable {
        struct Rule: Decodable {
            let id: EntityID
            let match_kind: String
            let match_value: String
            let tag: String
            let enabled: Bool
            let deleted: Bool
        }
        struct Item: Decodable {
            let type: String
            let source_domain: String?
        }
        struct Expect: Decodable, Equatable {
            let rule: String
            let id: EntityID
            let tag: String
            let tag_norm: String
        }
        struct Case: Decodable {
            let name: String
            let event: String
            let item: Item
            let collection: String?
            let rules: [String]
            let removed: [String]?
            let expect: [Expect]
        }
        let item_id: EntityID
        let collections: [String: EntityID]
        let rules: [String: Rule]
        let cases: [Case]
    }

    private func fixtureURL(_ name: String) -> URL {
        ScenarioRunner.directory.deletingLastPathComponent().appendingPathComponent(name)
    }

    private func ruleFixture() throws -> RuleFixture {
        try JSONDecoder().decode(RuleFixture.self, from: Data(contentsOf: fixtureURL("tag-rule-cases.json")))
    }

    private func tagRule(_ rule: RuleFixture.Rule) -> TagRule {
        TagRule(
            id: rule.id, deletedAt: rule.deleted ? Date(timeIntervalSince1970: 1_790_000_000) : nil,
            matchKind: TagRuleMatch(rawValue: rule.match_kind), matchValue: rule.match_value, tag: rule.tag,
            enabled: rule.enabled)
    }

    func testRuleCasesThroughTheMatcher() throws {
        let fixture = try ruleFixture()
        XCTAssertGreaterThanOrEqual(fixture.cases.count, 20)
        for item in fixture.cases {
            let rules = item.rules.map { tagRule(fixture.rules[$0]!) }
            let removed = Set((item.removed ?? []).map {
                TagRules.rowID(itemID: fixture.item_id, ruleID: fixture.rules[$0]!.id)
            })
            let event: TagRuleEvent =
                item.event == "item_created" ? .itemCreated : .addedToCollection(fixture.collections[item.collection!]!)
            let rows = TagRules.rows(
                for: event, itemID: fixture.item_id, type: ItemType(rawValue: item.item.type),
                sourceDomain: item.item.source_domain, rules: rules, existing: removed)
            XCTAssertEqual(expectations(rows, fixture), item.expect, item.name)
            for row in rows { XCTAssertEqual(row.itemID, fixture.item_id, item.name) }
        }
    }

    /// The same cases on a store: rules as rows (written raw, so `match_value` is not cleaned up),
    /// then the item create or the collection add through `SyncEngine.write`.
    func testRuleCasesThroughTheEngine() async throws {
        let fixture = try ruleFixture()
        for item in fixture.cases {
            let (engine, store) = try makeEngine()
            for (name, id) in fixture.collections { try await engine.createCollection(name: name, id: id) }
            let itemFields: JSONMap = [
                "type": .string(item.item.type), "source_domain": item.item.source_domain.map(JSONValue.string) ?? .null,
            ]
            let created = item.event == "item_created"
            if !created { try await engine.write(.items, id: fixture.item_id, fields: itemFields) }
            for key in item.rules {
                let rule = fixture.rules[key]!
                try await engine.write(
                    .tagRules, id: rule.id,
                    fields: [
                        "match_kind": .string(rule.match_kind), "match_value": .string(rule.match_value),
                        "tag": .string(rule.tag), "enabled": .bool(rule.enabled),
                    ])
                if rule.deleted { try await engine.delete(.tagRules, id: rule.id) }
            }
            for key in item.removed ?? [] {
                let id = TagRules.rowID(itemID: fixture.item_id, ruleID: fixture.rules[key]!.id)
                try await engine.write(
                    .itemTags, id: id,
                    fields: [
                        "item_id": .string(fixture.item_id.string), "tag": .string(fixture.rules[key]!.tag),
                        "source": .string("rule"), "rule_id": .string(fixture.rules[key]!.id.string),
                    ])
                try await engine.delete(.itemTags, id: id)
            }
            if created {
                try await engine.write(.items, id: fixture.item_id, fields: itemFields)
            } else {
                try await engine.addToCollection(itemID: fixture.item_id, collectionID: fixture.collections[item.collection!]!)
            }
            let live = try await store.pool.read { db in
                try ItemTag.filter(Column("source") == "rule" && Column("deleted_at") == nil).fetchAll(db)
            }
            let rows = live.map {
                RuleTagRow(id: $0.id, itemID: $0.itemId, tag: $0.tag, tagNorm: $0.tagNorm, ruleID: $0.ruleId!)
            }
            XCTAssertEqual(expectations(rows, fixture), item.expect, item.name)
            // Every rule row the client made is in the outbox, so the push carries it (`02`).
            let pushed = Set(try await engine.outbox().filter { $0.entity == .itemTags && $0.op == .upsert }.map(\.entityId))
            XCTAssertTrue(Set(rows.map(\.id)).isSubset(of: pushed), item.name)
        }
    }

    private func expectations(_ rows: [RuleTagRow], _ fixture: RuleFixture) -> [RuleFixture.Expect] {
        rows.map { row in
            let key = fixture.rules.first { $0.value.id == row.ruleID }!.key
            return RuleFixture.Expect(rule: key, id: row.id, tag: row.tag, tag_norm: row.tagNorm)
        }
        .sorted { $0.rule < $1.rule }
    }

    func testTagNormalizationCases() throws {
        struct Fixture: Decodable {
            struct Case: Decodable {
                let name: String
                let input: String
                let tag_norm: String
            }
            let cases: [Case]
        }
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: fixtureURL("tag-norm-cases.json")))
        XCTAssertFalse(fixture.cases.isEmpty)
        for item in fixture.cases {
            XCTAssertEqual(TagNormalization.normalize(item.input), item.tag_norm, item.name)
        }
    }

    func testHostNormalizationCases() throws {
        struct Fixture: Decodable {
            struct Case: Decodable {
                let name: String
                let host: String
                let normalized: String?
            }
            let host_cases: [Case]
        }
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: fixtureURL("url-normalization.json")))
        XCTAssertFalse(fixture.host_cases.isEmpty)
        for item in fixture.host_cases {
            XCTAssertEqual(TagRules.normalizeHost(item.host), item.normalized, item.name)
        }
        XCTAssertEqual(TagRules.normalizeHost("example.com\r\n"), "example.com", "CR LF at the end")
    }

    func testUUIDv5Cases() throws {
        struct Fixture: Decodable {
            struct Case: Decodable {
                let namespace: String
                let name: String
                let uuid: String
            }
            let namespaces: [String: String]
            let cases: [Case]
        }
        let fixture = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: fixtureURL("uuid-namespaces.json")))
        XCTAssertEqual(fixture.namespaces["NS_RULE_TAG"].flatMap(UUID.init(uuidString:)), TagRules.namespace)
        for item in fixture.cases {
            let namespace = UUID(uuidString: fixture.namespaces[item.namespace]!)!
            XCTAssertEqual(EntityID(TagRules.uuidV5(namespace: namespace, name: item.name)).string, item.uuid, item.name)
        }
    }

    // MARK: - Engine

    func testRuleRowsFollowTheItemInTheOutboxAndRemovalSticks() async throws {
        let (engine, store) = try makeEngine()
        let rule = try await engine.createTagRule(kind: .domain, value: "https://www.Example.com/lamps", tag: "Example")
        let saved = try await engine.row(.tagRules, id: rule)
        XCTAssertEqual(saved?["match_value"]?.stringValue, "example.com")
        let item = EntityID()
        try await engine.write(
            .items, id: item, fields: ["type": .string("link"), "source_domain": .string("shop.example.com")])
        let ruleRow = TagRules.rowID(itemID: item, ruleID: rule)
        let ops = try await engine.outbox().map { "\($0.entity.rawValue) \($0.op.rawValue) \($0.entityId)" }
        XCTAssertEqual(
            ops, ["tag_rules upsert \(rule)", "items upsert \(item)", "item_tags upsert \(ruleRow)"],
            "the rule row comes right after the item create")
        var tags = try await labels(engine, item)
        XCTAssertEqual(tags, [TagLabel(norm: "example", display: "Example", addedByRule: true, ruleID: rule)])

        // Removed like any tag; the rule never adds it again, and the delete stays in the outbox.
        try await engine.removeTag(norm: "example", from: [item])
        let again = try await engine.applyTagRules(itemID: item, event: .itemCreated)
        XCTAssertEqual(again, [])
        tags = try await labels(engine, item)
        XCTAssertEqual(tags, [])
        let tagOps = try await engine.outbox().filter { $0.entityId == ruleRow }.map(\.op)
        XCTAssertEqual(tagOps, [.upsert, .delete])
        let removed = try await store.pool.read { db in try ItemTag.fetchOne(db, key: ruleRow) }
        XCTAssertNotNil(removed?.deletedAt)

        // A user tag of the same name is a user tag, not a rule tag.
        try await engine.addTag("example", to: [item])
        tags = try await labels(engine, item)
        XCTAssertEqual(tags.map(\.addedByRule), [false])
    }

    func testCollectionRuleAppliesOnEveryMembershipPath() async throws {
        let (engine, _) = try makeEngine()
        let home = try await engine.createCollection(name: "Home")
        let rule = try await engine.createTagRule(kind: .collection, value: home.string, tag: "Home")
        let first = try await item(engine, type: "image")
        let second = try await item(engine, type: "note")
        let onCreate = try await labels(engine, first)
        XCTAssertEqual(onCreate, [], "not on create")
        try await engine.addToCollection(itemID: first, collectionID: home)
        try await engine.updateCollections(itemID: second, add: [home], remove: [])
        let firstTags = try await labels(engine, first)
        let secondTags = try await labels(engine, second)
        XCTAssertEqual(firstTags.first?.ruleID, rule)
        XCTAssertEqual(secondTags.first?.ruleID, rule)

        // Out and back in: the row exists, so nothing is added twice.
        try await engine.updateCollections(itemID: first, add: [], remove: [home])
        try await engine.addToCollection(itemID: first, collectionID: home)
        let rows = try await engine.rows(.itemTags).filter { $0["item_id"]?.stringValue == first.string }
        XCTAssertEqual(rows.count, 1)
    }

    func testDisabledEditedAndDeletedRules() async throws {
        let (engine, _) = try makeEngine()
        let rule = try await engine.createTagRule(kind: .type, value: "image", tag: "Pictures", enabled: false)
        let first = try await item(engine, type: "image")
        var tags = try await labels(engine, first)
        XCTAssertEqual(tags, [])

        try await engine.updateTagRule(rule, enabled: true)
        let second = try await item(engine, type: "image")
        tags = try await labels(engine, second)
        XCTAssertEqual(tags.map(\.display), ["Pictures"])
        tags = try await labels(engine, first)
        XCTAssertEqual(tags, [], "rules never re-apply")

        try await engine.updateTagRule(rule, kind: .domain, value: "Bücher.de", tag: "Books")
        let row = try await engine.row(.tagRules, id: rule)
        XCTAssertEqual(row?["match_kind"]?.stringValue, "domain")
        XCTAssertEqual(row?["match_value"]?.stringValue, "xn--bcher-kva.de", "domains are saved in ASCII form")
        let book = EntityID()
        try await engine.write(
            .items, id: book, fields: ["type": .string("link"), "source_domain": .string("shop.xn--bcher-kva.de")])
        tags = try await labels(engine, book)
        XCTAssertEqual(tags.map(\.display), ["Books"])

        try await engine.deleteTagRule(rule)
        tags = try await labels(engine, book)
        XCTAssertEqual(tags.map(\.display), ["Books"], "tags stay")
        let third = try await item(engine, type: "image")
        tags = try await labels(engine, third)
        XCTAssertEqual(tags, [])
        let rules = try await engine.tagState().liveRules
        XCTAssertTrue(rules.isEmpty)
    }

    func testRuleValuesAreChecked() async throws {
        let (engine, _) = try makeEngine()
        await assertThrows(TagError.emptyTag) { try await engine.createTagRule(kind: .type, value: "image", tag: "  ") }
        await assertThrows(TagError.invalidMatch) { try await engine.createTagRule(kind: .domain, value: " / ", tag: "A") }
        await assertThrows(TagError.invalidMatch) {
            try await engine.createTagRule(kind: .collection, value: EntityID().string, tag: "A")
        }
        await assertThrows(TagError.invalidMatch) { try await engine.createTagRule(kind: .type, value: "", tag: "A") }
        await assertThrows(TagError.emptyTag) { try await engine.addTag("\u{3000}", to: [EntityID()]) }
        let outbox = try await engine.outbox()
        XCTAssertTrue(outbox.isEmpty, "nothing invalid reaches the outbox")
    }

    func testRenameIsOneBatchAndKeepsEveryItemTagged() async throws {
        let (engine, _) = try makeEngine()
        let rule = try await engine.createTagRule(kind: .type, value: "image", tag: "walnut")
        let ruled = try await item(engine, type: "image")
        let users = [try await item(engine, type: "note"), try await item(engine, type: "link")]
        try await engine.addTag("Walnut", to: users)
        let both = try await item(engine, type: "note")
        try await engine.addTag("Walnut", to: [both])
        try await engine.addTag("Wood", to: [both])
        try await engine.moveToTrash(itemIDs: [users[1]])
        let before = try await engine.outbox().count

        try await engine.renameTag("walnut", to: "Wood")
        let state = try await engine.tagState(itemIDs: [ruled, both] + users)
        for id in [ruled, both] + users {
            XCTAssertEqual(state.labels[id]?.map(\.norm), ["wood"], "every item keeps one tag, Trash included")
        }
        XCTAssertEqual(state.labels[ruled]?.first?.addedByRule, false, "a renamed rule tag is a user tag")
        XCTAssertEqual(state.names.map(\.norm), ["wood"])
        let renamedRule = try await engine.row(.tagRules, id: rule)
        XCTAssertEqual(renamedRule?["tag"]?.stringValue, "Wood", "the rule adds the new name")

        // One batch: per item the add comes before the tombstones; the item with both names gets no add.
        let ops = Array(try await engine.outbox().dropFirst(before))
        var seen: [String: [String]] = [:]
        for op in ops where op.entity == .itemTags {
            let row = try await engine.row(.itemTags, id: op.entityId)
            seen[row?["item_id"]?.stringValue ?? "", default: []].append(op.op.rawValue)
        }
        XCTAssertEqual(seen[ruled.string], ["upsert", "delete"])
        XCTAssertEqual(seen[users[0].string], ["upsert", "delete"])
        XCTAssertEqual(seen[both.string], ["delete"])
        XCTAssertEqual(ops.last?.entity, .tagRules)

        // A spelling change of the same name.
        try await engine.renameTag("wood", to: "WOOD")
        let names = try await engine.tagState().names
        XCTAssertEqual(names.map(\.display), ["WOOD"])
    }

    func testMergeAndDelete() async throws {
        let (engine, _) = try makeEngine()
        let a = try await item(engine, type: "note")
        let b = try await item(engine, type: "note")
        let c = try await item(engine, type: "note")
        try await engine.addTag("Oak", to: [a, b])
        try await engine.addTag("oak tree", to: [b, c])
        try await engine.addTag("Teak", to: [c])
        try await engine.mergeTags(["oak", "oak tree", "teak"], into: "Hardwood")
        var state = try await engine.tagState(itemIDs: [a, b, c])
        XCTAssertEqual(state.names.map { "\($0.display) \($0.count)" }, ["Hardwood 3"])
        XCTAssertEqual(state.labels[b]?.count, 1)

        let rule = try await engine.createTagRule(kind: .type, value: "note", tag: "hardwood")
        let rules = try await engine.rules(adding: "hardwood")
        XCTAssertEqual(rules.map(\.id), [rule])
        try await engine.deleteTag("hardwood")
        state = try await engine.tagState(itemIDs: [a, b, c])
        XCTAssertTrue(state.names.isEmpty)
        XCTAssertEqual(state.liveRules.map(\.id), [rule], "rules stay unless asked")
        try await engine.addTag("Hardwood", to: [a])
        try await engine.deleteTag("hardwood", deletingRules: true)
        state = try await engine.tagState()
        XCTAssertTrue(state.liveRules.isEmpty)
        XCTAssertTrue(state.names.isEmpty)
    }

    func testBatchAddSkipsTaggedItemsAndRemoveTakesEveryRow() async throws {
        let (engine, _) = try makeEngine()
        let a = try await item(engine, type: "note")
        let b = try await item(engine, type: "note")
        try await engine.addTag(itemID: a, tag: "Lamp")
        let added = try await engine.addTag(" lamp ", to: [a, b])
        XCTAssertEqual(added, 1)
        try await engine.addTag(itemID: b, tag: "LAMP")
        try await engine.removeTag(norm: "lamp", from: [a, b])
        let state = try await engine.tagState(itemIDs: [a, b])
        XCTAssertTrue(state.labels.isEmpty)
    }

    // MARK: - Helpers

    private func labels(_ engine: SyncEngine, _ id: EntityID) async throws -> [TagLabel] {
        try await engine.tagState(itemIDs: [id]).labels[id] ?? []
    }

    private func makeEngine() throws -> (SyncEngine, LocalStore) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("tags-\(UUID().uuidString)")
        roots.append(root)
        let store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        let engine = try SyncEngine(store: store, transport: InertTransport(state: .valid), platform: .mac, deviceName: "Test Mac")
        return (engine, store)
    }

    private func item(_ engine: SyncEngine, type: String) async throws -> EntityID {
        let id = EntityID()
        try await engine.write(.items, id: id, fields: ["type": .string(type)])
        return id
    }

    private func assertThrows<E: Error & Equatable>(
        _ expected: E, file: StaticString = #filePath, line: UInt = #line, _ body: () async throws -> Void
    ) async {
        do {
            try await body()
            XCTFail("no error, expected \(expected)", file: file, line: line)
        } catch {
            XCTAssertEqual(error as? E, expected, file: file, line: line)
        }
    }
}
