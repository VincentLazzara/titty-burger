import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// WP-10.2: the library rules the web library ports (`web/src/core`) are pinned by fixtures that
/// both read. SaverCore is the reference: a failing case here means the fixture is wrong.
/// Fixtures: `tools/fixtures/{library-scope,search-chip,sort-key,organize}-cases.json`.
@MainActor
final class WebFixtureTests: XCTestCase {
    private var roots: [URL] = []
    private var stores: [LocalStore] = []

    override func tearDown() async throws {
        for store in stores { try? store.close() }
        for root in roots { try? FileManager.default.removeItem(at: root) }
    }

    // MARK: - Fixtures

    private static func fixture(_ name: String) throws -> JSONMap {
        let file = AdapterBundleTests.repository.appendingPathComponent("tools/fixtures/\(name)")
        return try JSONDecoder().decode(JSONMap.self, from: Data(contentsOf: file))
    }

    /// Ids of refs: UUIDv5(id_namespace, ref), as `web/src/test/fixtures.ts` makes them.
    private struct Refs {
        let namespace: UUID
        var names: [EntityID: String] = [:]

        init(_ namespace: String) { self.namespace = UUID(uuidString: namespace)! }

        mutating func id(_ ref: String) -> EntityID {
            let id = EntityID(TagRules.uuidV5(namespace: namespace, name: ref))
            names[id] = ref
            return id
        }

        func ref(_ id: EntityID) -> String { names[id] ?? id.string }

        mutating func resolve(_ value: JSONValue) -> JSONValue {
            switch value {
            case let .array(items): return .array(items.map { resolve($0) })
            case let .object(map):
                if map.count == 1, case let .string(ref)? = map["$ref"] { return .string(id(ref).string) }
                return .object(map.mapValues { resolve($0) })
            default: return value
            }
        }
    }

    private static var isoParser: ISO8601DateFormatter {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }

    private static func date(_ text: String) -> Date { isoParser.date(from: text)! }

    private static func iso(_ date: Date?) -> JSONValue {
        guard let date else { return .null }
        return .string(isoParser.string(from: date))
    }

    private static func calendar(timeZone: String, firstWeekday: Int) -> Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: timeZone)!
        calendar.firstWeekday = firstWeekday
        return calendar
    }

    private func newEngine(userID: EntityID, now: Date) throws -> (SyncEngine, LocalStore) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("webfixture-\(UUID().uuidString)")
        roots.append(root)
        let store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: userID)
        stores.append(store)
        let engine = try SyncEngine(
            store: store, transport: InertTransport(state: .valid), platform: .web, deviceName: "Web fixture",
            clock: { now })
        return (engine, store)
    }

    /// The fixture's rows as a pull applies them, with the defaults `serverRow` adds.
    private func seed(_ engine: SyncEngine, rows: [JSONValue], defaults: JSONMap, refs: inout Refs) async throws {
        var resolved: [(SyncEntity, JSONMap)] = []
        for case let .object(seed) in rows {
            guard case let .string(entity)? = seed["entity"], case let .string(ref)? = seed["ref"],
                case let .object(fields) = refs.resolve(seed["fields"] ?? .object([:]))
            else { return XCTFail("bad seed row \(seed)") }
            let created = fields["created_at"] ?? defaults["created_at"] ?? .null
            var row: JSONMap = [
                "id": .string(refs.id(ref).string), "seq": defaults["seq"] ?? .number(1), "created_at": created,
                "updated_at": created, "deleted_at": .null, "field_versions": .object([:]),
            ]
            row.merge(fields) { _, new in new }
            switch entity {
            case "items":
                for (key, value) in [
                    ("captured_by", JSONValue.string("mac")), ("favorite", .bool(false)), ("archived", .bool(false)),
                    ("conflict", .bool(false)),
                ] where row[key] == nil {
                    row[key] = value
                }
            case "item_tags":
                if row["tag_norm"] == nil, case let .string(tag)? = row["tag"] {
                    row["tag_norm"] = .string(TagNormalization.normalize(tag))
                }
                if row["source"] == nil { row["source"] = .string("user") }
                if row["added_at"] == nil { row["added_at"] = created }
            case "item_collections":
                if row["added_at"] == nil { row["added_at"] = created }
            default: break
            }
            resolved.append((SyncEntity(rawValue: entity), row))
        }
        try await engine.applyFixtureRows(resolved)
    }

    // MARK: - library-scope-cases.json

    func testLibraryScopeCases() async throws {
        let fixture = try Self.fixture("library-scope-cases.json")
        var refs = Refs(fixture["id_namespace"]!.stringValue!)
        guard case let .object(cal)? = fixture["calendar"] else { return XCTFail("calendar") }
        let calendar = Self.calendar(
            timeZone: cal["time_zone"]!.stringValue!, firstWeekday: Int(cal["first_weekday"]!.numberValue!))
        let now = Self.date(fixture["now"]!.stringValue!)
        let (engine, store) = try newEngine(userID: EntityID(), now: now)
        guard case let .array(rows)? = fixture["rows"], case let .object(defaults)? = fixture["row_defaults"] else {
            return XCTFail("rows")
        }
        try await seed(engine, rows: rows, defaults: defaults, refs: &refs)

        guard case let .array(cases)? = fixture["cases"] else { return XCTFail("cases") }
        var checked = 0
        for case let .object(item) in cases where item["web_only"] != .bool(true) {
            let name = item["name"]!.stringValue!
            let scope = try XCTUnwrap(Self.scope(refs.resolve(item["scope"]!)), name)
            let filter = Self.filter(refs.resolve(item["filter"]!))
            let ids = try await store.pool.read { db in
                try LibraryQuery.items(db, scope: scope, filter: filter, now: now, calendar: calendar).map(\.id)
            }
            XCTAssertEqual(.array(ids.map { .string(refs.ref($0)) }), item["items"], name)
            checked += 1
        }
        XCTAssertGreaterThanOrEqual(checked, 20)

        guard case let .object(labels)? = fixture["labels"] else { return XCTFail("labels") }
        let labelIDs = labels.keys.map { refs.id($0) }
        let (collections, tagNames, tagState) = try await store.pool.read { db in
            (try LibraryQuery.orderedCollections(db), try LibraryQuery.tagNames(db), try TagQuery.state(db, itemIDs: labelIDs))
        }
        XCTAssertEqual(.array(collections.map { .string(refs.ref($0.id)) }), fixture["collection_order"], "collection order")
        let names = tagNames.map { name -> JSONValue in
            .object(["norm": .string(name.norm), "display": .string(name.display), "count": .number(Double(name.count))])
        }
        XCTAssertEqual(.array(names), fixture["tag_names"], "tag names")
        for (ref, expected) in labels {
            let got = (tagState.labels[refs.id(ref)] ?? []).map { label -> JSONValue in
                .object([
                    "norm": .string(label.norm), "display": .string(label.display),
                    "added_by_rule": .bool(label.addedByRule),
                    "rule_id": label.ruleID.map { .string(refs.ref($0)) } ?? .null,
                ])
            }
            XCTAssertEqual(.array(got), expected, "labels of \(ref)")
        }

        guard case let .array(colors)? = fixture["colors"], case let .object(swatches)? = fixture["swatches"] else {
            return XCTFail("colors")
        }
        for case let .object(color) in colors {
            let bucket = ColorBucket.of(hex: color["hex"]?.stringValue)
            XCTAssertEqual(bucket.map { .string($0.rawValue) } ?? .null, color["bucket"], "\(String(describing: color["hex"]))")
        }
        for bucket in ColorBucket.allCases {
            XCTAssertEqual(.string(bucket.swatch), swatches[bucket.rawValue], "swatch \(bucket)")
        }
        guard case let .array(trash)? = fixture["trash_days_left"] else { return XCTFail("trash") }
        for case let .object(t) in trash {
            let days = LibraryQuery.trashDaysLeft(
                deletedAt: Self.date(t["deleted_at"]!.stringValue!), now: Self.date(t["now"]!.stringValue!))
            XCTAssertEqual(.number(Double(days)), t["days"])
        }
    }

    private static func scope(_ value: JSONValue) -> LibraryScope? {
        guard case let .object(map) = value, let kind = map["kind"]?.stringValue else { return nil }
        switch kind {
        case "inbox": return .inbox
        case "all": return .all
        case "favorites": return .favorites
        case "trash": return .trash
        case "auctions": return .auctions
        case "plan": return .plan
        case "category": return map["category"]?.stringValue.flatMap(LibraryCategory.init(rawValue:)).map { .category($0) }
        case "collection": return map["id"]?.stringValue.flatMap(EntityID.init).map { .collection($0) }
        case "tag": return map["norm"]?.stringValue.map { .tag($0) }
        default: return nil
        }
    }

    private static func filter(_ value: JSONValue) -> LibraryFilter {
        guard case let .object(map) = value else { return LibraryFilter() }
        var filter = LibraryFilter()
        filter.text = map["text"]?.stringValue ?? ""
        filter.types = Set(map["types"]?.arrayValue?.compactMap(\.stringValue).map(ItemType.init(rawValue:)) ?? [])
        filter.collectionID = map["collection_id"]?.stringValue.flatMap(EntityID.init)
        filter.dates = map["dates"]?.stringValue.flatMap(DatePreset.init(rawValue:))
        filter.colors = Set(map["colors"]?.arrayValue?.compactMap(\.stringValue).compactMap(ColorBucket.init(rawValue:)) ?? [])
        return filter
    }

    // MARK: - search-chip-cases.json

    func testSearchChipCases() throws {
        let fixture = try Self.fixture("search-chip-cases.json")
        guard case let .object(calendars)? = fixture["calendars"], case let .array(parse)? = fixture["parse"],
            case let .array(resolve)? = fixture["resolve"]
        else { return XCTFail("fixture") }
        func setting(_ name: String) -> (Date, Calendar) {
            guard case let .object(c)? = calendars[name] else { fatalError("calendar \(name)") }
            return (
                Self.date(c["now"]!.stringValue!),
                Self.calendar(timeZone: c["time_zone"]!.stringValue!, firstWeekday: Int(c["first_weekday"]!.numberValue!))
            )
        }
        XCTAssertGreaterThanOrEqual(parse.count, 60)
        for case let .object(item) in parse {
            let (now, calendar) = setting(item["calendar"]!.stringValue!)
            let text = item["text"]!.stringValue!
            let got = Self.meaning(SearchChipParser.parse(text, now: now, calendar: calendar))
            XCTAssertEqual(got, item["meaning"], "\(text) (\(item["calendar"]!.stringValue!))")
        }
        for case let .object(item) in resolve {
            let (now, calendar) = setting(item["calendar"]!.stringValue!)
            let chips = item["chips"]!.arrayValue!.compactMap(\.stringValue).map { SearchChip($0) }
            var base = SearchCriteria()
            if case let .object(b)? = item["base"] {
                base.types = Set(b["types"]?.arrayValue?.compactMap(\.stringValue).map(ItemType.init(rawValue:)) ?? [])
                base.dates = b["preset"]?.stringValue.flatMap(DatePreset.init(rawValue:)).map { .preset($0) }
            }
            let r = ChipSearch(chips: chips, typing: item["typing"]!.stringValue!)
                .resolve(now: now, calendar: calendar, base: base)
            let dates: JSONValue = r.criteria.dates.map { dates in
                let (start, end) = dates.interval(now: now, calendar: calendar)
                return .object(["start": Self.iso(start), "end": Self.iso(end)])
            } ?? .null
            let got: JSONValue = .object([
                "text": .string(r.criteria.text),
                "types": .array(r.criteria.types.map(\.rawValue).sorted().map { .string($0) }),
                "colors": .array(r.criteria.colors.map(\.rawValue).sorted().map { .string($0) }),
                "dates": dates,
                "tags": .array(r.tags.sorted().map { .string($0) }),
                "sites": .array(r.sites.map { .string($0) }),
                "excluded": .array(r.excluded.map { .string($0) }),
                "impossible": .bool(r.impossible),
            ])
            XCTAssertEqual(got, item["resolved"], "\(chips.map(\.text)) + \(item["typing"]!.stringValue!)")
        }
    }

    private static func meaning(_ m: SearchChipMeaning) -> JSONValue {
        switch m {
        case let .text(t): .object(["kind": .string("text"), "text": .string(t)])
        case let .phrase(t): .object(["kind": .string("phrase"), "text": .string(t)])
        case let .exclude(t): .object(["kind": .string("exclude"), "text": .string(t)])
        case let .types(types): .object(["kind": .string("types"), "types": .array(types.map(\.rawValue).sorted().map { .string($0) })])
        case let .tag(norm): .object(["kind": .string("tag"), "norm": .string(norm)])
        case let .site(host): .object(["kind": .string("site"), "host": .string(host)])
        case let .color(color): .object(["kind": .string("color"), "color": .string(color.rawValue)])
        case let .dates(start, end): .object(["kind": .string("dates"), "start": iso(start), "end": iso(end)])
        }
    }

    // MARK: - sort-key-cases.json

    func testSortKeyCases() throws {
        let fixture = try Self.fixture("sort-key-cases.json")
        guard case let .array(between)? = fixture["between"], case let .array(sequence)? = fixture["sequence"],
            case let .array(spread)? = fixture["spread"]
        else { return XCTFail("fixture") }
        for case let .object(c) in between {
            XCTAssertEqual(
                .string(SortKey.between(c["lower"]?.stringValue, c["upper"]?.stringValue)), c["key"], "\(c)")
        }
        for case let .object(c) in sequence {
            let keys = SortKey.sequence(after: c["after"]?.stringValue, count: Int(c["count"]!.numberValue!))
            XCTAssertEqual(.array(keys.map { .string($0) }), c["keys"], "\(c)")
        }
        for case let .object(c) in spread {
            let keys = SortKey.spread(count: Int(c["count"]!.numberValue!))
            XCTAssertEqual(.array(keys.map { .string($0) }), c["keys"], "spread \(c["count"]!)")
        }
    }

    // MARK: - organize-cases.json

    func testOrganizeCases() async throws {
        let fixture = try Self.fixture("organize-cases.json")
        guard case let .array(cases)? = fixture["cases"], case let .array(rows)? = fixture["rows"],
            case let .object(defaults)? = fixture["row_defaults"]
        else { return XCTFail("fixture") }
        let now = Self.date(fixture["now"]!.stringValue!)
        XCTAssertGreaterThanOrEqual(cases.count, 25)
        for case let .object(item) in cases {
            let name = item["name"]!.stringValue!
            // The web nests any depth (ADR-0018); SaverCore's own writes stay one level.
            if item["only"]?.stringValue == "web" { continue }
            var refs = Refs(fixture["id_namespace"]!.stringValue!)
            let (engine, store) = try newEngine(userID: refs.id(fixture["user"]!.stringValue!), now: now)
            try await seed(engine, rows: rows, defaults: defaults, refs: &refs)
            let before = try await state(engine, store: store, refs: refs)
            var failure: String?
            for case let .object(action) in item["actions"]?.arrayValue ?? [] {
                do {
                    try await perform(action, engine: engine, refs: &refs)
                } catch {
                    failure = try XCTUnwrap(Self.code(error), "\(name): unexpected \(error)")
                    let after = try await state(engine, store: store, refs: refs)
                    XCTAssertEqual(after, before, "\(name): a failed action changes nothing")
                }
            }
            XCTAssertEqual(failure.map { .string($0) } ?? .null, item["error"], "\(name): error")
            let got = try await state(engine, store: store, refs: refs)
            if got != item["state"] {
                XCTFail("\(name): state\n got: \(Self.text(got))\nwant: \(Self.text(item["state"] ?? .null))")
            }
        }
    }

    private static func text(_ value: JSONValue) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return (try? String(decoding: encoder.encode(value), as: UTF8.self)) ?? "?"
    }

    private static func code(_ error: any Error) -> String? {
        switch error {
        case LibraryError.emptyName: "empty_name"
        case LibraryError.noSuchCollection: "no_such_collection"
        case LibraryError.nestingTooDeep: "nesting_too_deep"
        case CollectionError.sameCollection: "same_collection"
        case TagError.emptyTag: "empty_tag"
        default: nil
        }
    }

    private func perform(_ a: JSONMap, engine: SyncEngine, refs: inout Refs) async throws {
        func ids(_ key: String) -> [EntityID] { a[key]!.arrayValue!.compactMap(\.stringValue).map { refs.id($0) } }
        func id(_ key: String) -> EntityID { refs.id(a[key]!.stringValue!) }
        func optional(_ key: String) -> EntityID? { a[key]?.stringValue.map { refs.id($0) } }
        func strings(_ key: String) -> [String] { a[key]!.arrayValue!.compactMap(\.stringValue) }
        let bool = { (key: String) in a[key] == .bool(true) }
        let int = { (key: String) in Int(a[key]!.numberValue!) }
        switch a["do"]!.stringValue! {
        case "update_tags": try await engine.updateTags(itemIDs: ids("items"), add: strings("add"), remove: strings("remove"))
        case "rename_tag": try await engine.renameTag(a["norm"]!.stringValue!, to: a["to"]!.stringValue!)
        case "merge_tags": try await engine.mergeTags(strings("norms"), into: a["into"]!.stringValue!)
        case "delete_tag": try await engine.deleteTag(a["norm"]!.stringValue!, deletingRules: bool("deleting_rules"))
        case "create_collection":
            let parent = optional("parent")
            let newID = id("ref")
            try await engine.createCollection(name: a["name"]!.stringValue!, parentID: parent, id: newID)
        case "rename_collection": try await engine.renameCollection(id("ref"), name: a["name"]!.stringValue!)
        case "move_collection": try await engine.moveCollection(id("ref"), toIndex: int("index"))
        case "set_parent": try await engine.setCollectionParent(id("ref"), parentID: optional("parent"))
        case "merge_collection": try await engine.mergeCollection(id("source"), into: id("target"))
        case "delete_collection": try await engine.deleteCollection(id("ref"))
        case "set_membership":
            try await engine.setMembership(bool("member"), itemIDs: ids("items"), collectionID: id("collection"))
        case "update_collections": try await engine.updateCollections(itemID: id("item"), add: ids("add"), remove: ids("remove"))
        case "pin": try await engine.pin(itemIDs: ids("items"))
        case "unpin": try await engine.unpin(itemIDs: ids("items"))
        case "move_pin": try await engine.movePin(id("item"), toIndex: int("index"))
        case "set_favorite": try await engine.setFavorite(bool("value"), itemIDs: ids("items"))
        case "set_archived": try await engine.setArchived(bool("value"), itemIDs: ids("items"))
        case "trash": try await engine.moveToTrash(itemIDs: ids("items"))
        case "restore": try await engine.restoreFromTrash(itemIDs: ids("items"))
        default: XCTFail("unknown action \(a)")
        }
    }

    /// The local state as `web/src/core/organize.test.ts` reads it.
    private func state(_ engine: SyncEngine, store: LocalStore, refs: Refs) async throws -> JSONValue {
        let userID = engine.userID
        let pins = try await engine.pinnedItemIDs()
        return try await store.pool.read { db -> JSONValue in
            let collections = try LibraryQuery.orderedCollections(db)
            let live = Set(collections.map(\.id))
            let items = try Item.fetchAll(db, sql: "SELECT * FROM items WHERE purged_at IS NULL")
            let tags = try TagQuery.state(db, itemIDs: items.map(\.id)).labels
            var memberships: [EntityID: Set<EntityID>] = [:]
            for m in try CollectionMembership.filter(Column("deleted_at") == nil).fetchAll(db) where live.contains(m.collectionId) {
                memberships[m.itemId, default: []].insert(m.collectionId)
            }
            var itemMap: JSONMap = [:]
            for item in items {
                let labels = (tags[item.id] ?? []).sorted { $0.norm < $1.norm }
                itemMap[refs.ref(item.id)] = .object([
                    "deleted": .bool(item.deletedAt != nil),
                    "favorite": .bool(item.favorite),
                    "archived": .bool(item.archived),
                    "tags": .array(labels.map { .object(["name": .string($0.display), "rule": .bool($0.addedByRule)]) }),
                    "collections": .array(collections.filter { memberships[item.id]?.contains($0.id) ?? false }.map { .string(refs.ref($0.id)) }),
                ])
            }
            var rules: JSONMap = [:]
            for rule in try TagRule.fetchAll(db) {
                let value: JSONValue =
                    rule.matchKind == .collection
                    ? .string(EntityID(rule.matchValue).map { refs.ref($0) } ?? rule.matchValue) : .string(rule.matchValue)
                rules[refs.ref(rule.id)] = .object([
                    "tag": .string(rule.tag), "match_value": value, "deleted": .bool(rule.deletedAt != nil),
                ])
            }
            let remembered = try String.fetchOne(
                db, sql: "SELECT default_collection_id FROM user_settings WHERE id = ?", arguments: [userID]
            ).flatMap(EntityID.init)
            return .object([
                "collections": .array(collections.map { c in
                    .object([
                        "ref": .string(refs.ref(c.id)), "name": .string(c.name),
                        "parent": c.parentId.map { .string(refs.ref($0)) } ?? .null,
                    ])
                }),
                "items": .object(itemMap),
                "pins": .array(pins.map { .string(refs.ref($0)) }),
                "rules": .object(rules),
                "default_collection": remembered.map { .string(refs.ref($0)) } ?? .null,
            ])
        }
    }
}

extension JSONValue {
    fileprivate var numberValue: Double? {
        if case let .number(value) = self { return value }
        return nil
    }
}

extension SyncEngine {
    /// Applies server rows as a pull does (WebFixtureTests).
    fileprivate func applyFixtureRows(_ rows: [(SyncEntity, JSONMap)]) throws {
        try dbWrite { db in
            for (entity, row) in rows { try applyIncoming(entity, row: row, db: db) }
        }
    }
}
