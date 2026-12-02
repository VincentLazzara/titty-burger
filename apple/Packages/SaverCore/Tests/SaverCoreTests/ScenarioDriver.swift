import Foundation
import Supabase
import XCTest

@testable import SaverCore

/// The Swift driver of `tools/fixtures/sync-scenarios/<id>.json`: each device is an install with
/// its own container, account registry and session storage, running SaverCore's `AccountSwitcher`
/// and `SyncEngine` against the local stack. Step and expectation semantics: schema.json there.
final class ScenarioRunner: @unchecked Sendable {
    static let directory = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("tools/fixtures/sync-scenarios", isDirectory: true)

    static let networkSteps: Set<String> = [
        "sync", "push", "pull", "full_resync", "upload", "interrupt_upload", "download",
    ]

    /// The fixtures this driver runs: every one whose `drivers` (default: all) names swift.
    static func scenarioIDs() throws -> [String] {
        try FileManager.default.contentsOfDirectory(atPath: directory.path)
            .filter { $0.hasSuffix(".json") && $0 != "schema.json" }
            .filter { try runsInSwift($0) }
            .map { String($0.dropLast(5)) }.sorted()
    }

    private static func runsInSwift(_ file: String) throws -> Bool {
        let data = try Data(contentsOf: directory.appendingPathComponent(file))
        guard case let .object(scenario) = try JSONDecoder().decode(JSONValue.self, from: data),
              case let .array(drivers)? = scenario["drivers"]
        else { return true }
        return drivers.contains { $0.stringValue == "swift" }
    }

    let id: String
    let scenario: JSONMap
    let admin: ScenarioStack
    let root: URL
    private(set) var users: [String: (id: EntityID, email: String, password: String)] = [:]
    private(set) var installs: [String: Install] = [:]
    private var installOrder: [String] = []
    private var refs: [String: EntityID] = [:]
    private var tokens: [String: String] = [:]
    private var worker: WorkerSimulator!
    private var log: [String] = []

    init(id: String, stack: LocalStack) throws {
        self.id = id
        let data = try Data(contentsOf: Self.directory.appendingPathComponent("\(id).json"))
        guard case let .object(scenario) = try JSONDecoder().decode(JSONValue.self, from: data) else {
            throw StackError("\(id).json is not an object")
        }
        self.scenario = scenario
        admin = ScenarioStack(stack: stack)
        root = FileManager.default.temporaryDirectory.appendingPathComponent("scenario-\(id)-\(UUID().uuidString)")
    }

    // MARK: - Run

    func run() async throws {
        do {
            try await setUp()
            for (index, step) in objects(scenario["steps"]).enumerated() {
                try await perform(step, index: index)
            }
            try await check(objects(scenario["expect"]), label: "expect")
        } catch {
            await tearDown()
            throw error
        }
        await tearDown()
    }

    private func setUp() async throws {
        for case let .string(name) in array(scenario["users"]) {
            let email = "wp08c-\(UUID().uuidString.prefix(12).lowercased())-\(name.lowercased())@saver.test"
            let password = "pw-\(UUID().uuidString)"
            let id = try await admin.createUser(email: email, password: password)
            users[name] = (id, email, password)
        }
        worker = WorkerSimulator(stack: admin, users: Set(users.values.map(\.id.string)))
        for spec in objects(scenario["devices"]) {
            let name = spec["name"]?.stringValue ?? ""
            let install = Install(
                name: name, platform: DevicePlatform(rawValue: spec["platform"]?.stringValue ?? "mac"),
                root: root.appendingPathComponent(name), stack: admin.stack)
            installs[name] = install
            installOrder.append(name)
            try await install.signIn(user(spec["user"]?.stringValue))
        }
    }

    private func tearDown() async {
        for install in installs.values { await install.shutDown() }
        for user in users.values { try? await admin.deleteUser(user.id) }
        try? FileManager.default.removeItem(at: root)
    }

    private func user(_ name: String?) throws -> (id: EntityID, email: String, password: String) {
        guard let name, let user = users[name] else { throw StackError("unknown user \(name ?? "nil")") }
        return user
    }

    private func install(_ name: String?) throws -> Install {
        guard let name, let install = installs[name] else { throw StackError("unknown device \(name ?? "nil")") }
        return install
    }

    // MARK: - Values

    /// A ref names one uuid for the whole scenario; its first use binds a new UUIDv7.
    func ref(_ name: String) -> EntityID {
        if let id = refs[name] { return id }
        let id = EntityID()
        refs[name] = id
        return id
    }

    /// Replaces `{"$ref"}`, `{"$user"}` and `{"$device"}` placeholders.
    func resolve(_ value: JSONValue) async throws -> JSONValue {
        switch value {
        case let .object(map):
            if let name = map["$ref"]?.stringValue { return .string(ref(name).string) }
            if let name = map["$user"]?.stringValue {
                return .string(try user(name).id.string + (map["suffix"]?.stringValue ?? ""))
            }
            if let name = map["$device"]?.stringValue {
                let install = try install(name)
                let account = try map["user"]?.stringValue.map { try user($0).id }
                return .string(try await install.deviceID(account: account).string)
            }
            var resolved: JSONMap = [:]
            for (key, inner) in map { resolved[key] = try await resolve(inner) }
            return .object(resolved)
        case let .array(values):
            var resolved: [JSONValue] = []
            for inner in values { resolved.append(try await resolve(inner)) }
            return .array(resolved)
        default:
            return value
        }
    }

    func resolveMap(_ value: JSONValue?) async throws -> JSONMap {
        guard let value, case let .object(map) = try await resolve(value) else { return [:] }
        return map
    }

    // MARK: - Steps

    private func perform(_ step: JSONMap, index: Int) async throws {
        let kind = step["do"]?.stringValue ?? ""
        let where_ = "step \(index) (\(kind)\(step["device"]?.stringValue.map { " " + $0 } ?? ""))"
        log.append(where_)
        do {
            if Self.networkSteps.contains(kind) {
                try await network(step, kind: kind)
            } else {
                try await local(step, kind: kind)
            }
        } catch {
            throw StackError("\(id) \(where_): \(error)\n" + log.suffix(8).joined(separator: "\n"))
        }
    }

    private func network(_ step: JSONMap, kind: String) async throws {
        let install = try install(step["device"]?.stringValue)
        guard let engine = await install.switcher.current else {
            log.append("  no signed-in account: nothing was sent")
            return
        }
        let outcome: SyncOutcome
        switch kind {
        case "sync": outcome = try await engine.sync()
        case "push": outcome = try await engine.push()
        case "pull": outcome = try await engine.pull()
        case "full_resync":
            outcome = try await engine.fullResync(
                pageLimit: step["page_limit"]?.intValue, stopAfterPages: step["stop_after_pages"]?.intValue)
        case "upload", "interrupt_upload":
            install.faults.interruptUploads = kind == "interrupt_upload"
            defer { install.faults.interruptUploads = false }
            outcome = try await engine.upload(assetID: step["asset"]?.stringValue.map(ref))
        default:
            outcome = try await engine.download(
                assetID: step["asset"]?.stringValue.map(ref), itemID: step["item"]?.stringValue.map(ref))
        }
        if outcome != .completed { log.append("  \(outcome): nothing more was sent") }
    }

    private func local(_ step: JSONMap, kind: String) async throws {
        let device = step["device"]?.stringValue
        func engine() async throws -> SyncEngine {
            let install = try install(device)
            guard let engine = await install.switcher.current else {
                throw StackError("\(device ?? "?") has no signed-in account")
            }
            return engine
        }
        func refID(_ key: String) -> EntityID? { step[key]?.stringValue.map(ref) }
        let entity = SyncEntity(rawValue: step["entity"]?.stringValue ?? "items")
        switch kind {
        case "create", "update":
            let engine = try await engine()
            // The one user_settings row's id is the user's id (WP-10.28).
            if entity == .userSettings, let name = step["ref"]?.stringValue, refs[name] == nil {
                refs[name] = engine.userID
            }
            try await engine.write(entity, id: refID("ref")!, fields: resolveMap(step["fields"]))
        case "delete":
            try await engine().delete(entity, id: refID("ref")!)
        case "restore":
            try await engine().restore(itemID: refID("ref")!)
        case "purge":
            try await engine().purge(itemID: refID("ref")!)
        case "add_to_collection":
            try await engine().addToCollection(
                itemID: refID("item")!, collectionID: refID("collection")!, addID: refID("ref") ?? EntityID())
        case "remove_from_collection":
            try await engine().removeFromCollection(itemID: refID("item")!, collectionID: refID("collection")!)
        case "add_tag":
            try await engine().addTag(
                itemID: refID("item")!, tag: step["tag"]?.stringValue ?? "", rowID: refID("ref") ?? EntityID())
        case "remove_tag":
            try await engine().removeTag(itemID: refID("item")!, tag: step["tag"]?.stringValue ?? "")
        case "edit_note":
            let name = step["ref"]?.stringValue
            let bound = name.flatMap { refs[$0] }
            let revision = try await engine().editNote(
                itemID: refID("item")!, body: step["body"]?.stringValue ?? "", newRevisionID: bound ?? EntityID())
            if let name {
                if let bound, bound != revision { throw StackError("ref \(name) is bound to another revision") }
                refs[name] = revision
            }
        case "resolve_conflict":
            try await engine().resolveConflict(
                itemID: refID("item")!, keep: refID("keep"), combine: step["combine"]?.stringValue,
                newRevisionID: refID("ref") ?? EntityID())
        case "attach_asset":
            let role = AssetRole(rawValue: step["role"]?.stringValue ?? "original")
            let acquisition: Acquisition =
                role == .screenshot ? .screenshot : role == .thumbnail ? .pageLocalReencoded : .pageLocal
            let mime =
                [AssetRole.snapshot, .articleHtml].contains(role)
                ? "text/html" : role == .transcript ? "application/json" : "image/jpeg"
            try await engine().attachAsset(
                itemID: refID("item")!, assetID: refID("ref")!, role: role, acquisition: acquisition, mime: mime,
                data: Data((step["content"]?.stringValue ?? "").utf8), fields: resolveMap(step["fields"]),
                cover: step["cover"] == .bool(true))
        case "drop_next_ack":
            try install(device).faults.dropNextAck = true
        case "offline", "online":
            try await install(device).setOnline(kind == "online")
        case "clock_offset":
            try install(device).faults.clockOffset = step["seconds"]?.doubleValue ?? 0
        case "expire_session":
            try await install(device).expireSession(admin: admin)
        case "sign_in":
            try await install(device).signIn(user(step["user"]?.stringValue))
        case "switch_account":
            let install = try install(device)
            try await install.switcher.signOut()
            try await install.signIn(user(step["user"]?.stringValue))
        case "sign_out":
            try await install(device).switcher.signOut()
        case "restart":
            try await install(device).restart()
        case "retry":
            try await engine().retry()
        case "discard":
            try await engine().discard(kind: step["kind"]?.stringValue)
        case "run_cron":
            let name = step["name"]?.stringValue ?? ""
            var p: JSONMap = ["name": .string(name)]
            if !["schedule_storage_gc", "schedule_mirror", "dispatch_due_reminders"].contains(name) {
                p["users"] = .array(users.values.map { .string($0.id.string) })
            }
            if let at = step["at"] { p["now"] = at }
            _ = try await admin.serviceRPC("test_run_cron", p)
        case "assistant":
            let name = step["user"]?.stringValue ?? ""
            guard let account = users[name] else { throw StackError("unknown user \(name)") }
            if tokens[name] == nil {
                tokens[name] = try await admin.accessToken(email: account.email, password: account.password)
            }
            let change: JSONMap = [
                "client_change_id": .string(UUID().uuidString.lowercased()),
                "entity": step["entity"] ?? .null, "id": .string(ref(step["ref"]?.stringValue ?? "").string),
                "op": .string("upsert"), "fields": .object(try await resolveMap(step["fields"])),
            ]
            let body = try await admin.request(
                "POST", "/rest/v1/rpc/assistant_apply",
                json: .object(["p": .object(["protocol_version": .number(2), "changes": .array([.object(change)])])]),
                token: tokens[name])
            let answer = try JSONDecoder().decode(JSONMap.self, from: body)
            guard case let .array(acks)? = answer["acks"], case let .object(ack)? = acks.first,
                ack["status"] == .string("applied")
            else { throw StackError("assistant_apply answered \(answer)") }
        case "worker":
            try await runWorker(step)
        case "check":
            try await check(objects(step["expect"]), label: "check")
        default:
            throw StackError("unknown step \(kind)")
        }
    }

    private func runWorker(_ step: JSONMap) async throws {
        let queue = step["queue"]?.stringValue ?? ""
        let action = step["action"]?.stringValue ?? ""
        let item = step["item"]?.stringValue.map { ref($0).string }
        let result: JSONMap
        switch action {
        case "claim":
            result = ["claimed": .number(Double(try await worker.claim(queue: queue)))]
        case "complete":
            result = try await worker.complete(queue: queue, item: item)
        default:
            result = try await worker.fail(
                queue: queue, item: item, retryable: step["retryable"] != .bool(false),
                outcome: step["outcome"]?.stringValue, error: step["error"]?.stringValue ?? "simulated")
        }
        if case let .object(expected)? = step["result"] {
            for (key, value) in expected where !Self.match(value, result[key]) {
                throw StackError("worker \(action) \(key): expected \(value), got \(result)")
            }
        } else if action != "claim", !["done", "queued", "failed"].contains(result["status"]?.stringValue ?? "") {
            throw StackError("worker \(action): \(result)")
        }
    }

    // MARK: - Expectations

    private func check(_ expectations: [JSONMap], label: String) async throws {
        var failures: [String] = []
        for (index, expectation) in expectations.enumerated() {
            for error in try await evaluate(expectation) {
                failures.append("\(label)[\(index)] \(Self.text(.object(expectation))): \(error)")
            }
        }
        if !failures.isEmpty { throw StackError(failures.joined(separator: "\n")) }
    }

    private func evaluate(_ exp: JSONMap) async throws -> [String] {
        if exp["visible_to"] != nil { return try await expectVisible(exp) }
        if exp["job"] != nil { return try await expectJob(exp) }
        if exp["objects"] != nil { return try await expectObjects(exp) }
        if exp["server_row"] == .bool(true) {
            return try await expectRows(exp, rows: serverRows(exp), label: "server", engine: nil)
        }
        var names: [String]
        switch exp["device"] {
        case .string("*")?: names = installOrder
        case let .string(name)?: names = [name]
        case let .array(values)?: names = values.compactMap(\.stringValue)
        default: names = []
        }
        var errors: [String] = []
        for name in names {
            let install = try install(name)
            let account = try exp["account"]?.stringValue.map { try user($0).id }
            try await install.inspect(account: account) { engine, userID in
                for error in try await self.expectDevice(exp, engine: engine, install: install, userID: userID) {
                    errors.append("\(name): \(error)")
                }
            }
        }
        return errors
    }

    private func expectDevice(_ exp: JSONMap, engine: SyncEngine, install: Install, userID: EntityID) async throws
        -> [String]
    {
        var errors: [String] = []
        if (exp["entity"] != nil || exp["asset_state"] != nil || exp["local_bytes"] != nil)
            && !Self.notStoredEntities.contains(exp["entity"]?.stringValue ?? "")
        {
            errors += try await expectRows(exp, rows: deviceRows(exp, engine: engine), label: "local", engine: engine)
        }
        if exp["item"] != nil { errors += try await expectItem(exp, engine: engine) }
        let outbox = try await engine.outbox()
        if let want = exp["outbox_empty"], want != .bool(outbox.isEmpty) {
            errors.append("outbox: \(outbox.map { "\($0.entity) \($0.op) \($0.paused ?? "-")" })")
        }
        if case let .object(want)? = exp["outbox_status"] {
            let got: JSONMap = [
                "pending": .number(Double(outbox.filter { $0.paused == nil }.count)),
                "paused": .number(Double(outbox.filter { $0.paused != nil }.count)),
            ]
            if want.contains(where: { !Self.match($0.value, got[$0.key]) }) { errors.append("outbox_status: \(got)") }
        }
        if let want = exp["needs_attention"] {
            let kinds = try await engine.attention().map(\.kind).sorted()
            let ok: Bool =
                if case let .number(count) = want { Double(kinds.count) == count } else {
                    kinds == array(want).compactMap(\.stringValue).sorted()
                }
            if !ok { errors.append("needs_attention: \(kinds)") }
        }
        if let want = exp["clock_skew_warning"] {
            let skew = try await engine.clockSkewSeconds()
            if want != .bool(skew != nil) { errors.append("clock_skew_seconds: \(String(describing: skew))") }
        }
        if let want = exp["upload_queue"], case let count = try await engine.uploadQueue().count,
            !Self.match(want, .number(Double(count)))
        {
            errors.append("upload_queue: \(count)")
        }
        if let want = exp["full_resyncs"], case let count = try await engine.syncState().fullResyncs,
            !Self.match(want, .number(Double(count)))
        {
            errors.append("full_resyncs: \(count)")
        }
        if let want = exp["active_account"] {
            let current = try install.registry.currentAccount()?.userID
            let name = users.first { $0.value.id == current }?.key
            if want != (name.map(JSONValue.string) ?? .null) { errors.append("active_account: \(name ?? "null")") }
        }
        if let want = exp["session"] {
            let state = install.auth.state(of: userID)
            if want != .string(state.rawValue) { errors.append("session: \(state.rawValue)") }
        }
        return errors
    }

    /// Server fields SaverCore decodes away: the web library's synced preferences (WP-10.28) and an item's stack
    /// (WP-10.24, ADR-0016: the Mac shows stacked items one by one).
    static let notStored: [String: [String]] = ["user_settings": ["web_prefs"], "items": ["stack_id", "stack_key"]]
    /// Entities SaverCore does not store (ADR-0016; a page cover, ADR-0018 §7): device row checks of them hold on the
    /// server only.
    static let notStoredEntities: Set<String> = ["stacks", "collection_media"]

    private func deviceRows(_ exp: JSONMap, engine: SyncEngine) async throws -> [JSONMap] {
        let entity = SyncEntity(rawValue: exp["entity"]?.stringValue ?? "assets")
        if let name = exp["ref"]?.stringValue {
            return try await engine.row(entity, id: ref(name)).map { [$0] } ?? []
        }
        let filter = try await resolveMap(exp["where"])
        return try await engine.rows(entity).filter { row in filter.allSatisfy { Self.match($0.value, row[$0.key]) } }
    }

    private func serverRows(_ exp: JSONMap) async throws -> [JSONMap] {
        let entity = exp["entity"]?.stringValue ?? "assets"
        var filters: [(String, String)] = []
        if let name = exp["ref"]?.stringValue {
            filters = [("id", "eq.\(ref(name).string)")]
        } else {
            for (key, value) in try await resolveMap(exp["where"]).sorted(by: { $0.key < $1.key }) {
                filters.append((key, value == .null ? "is.null" : "eq.\(Self.scalar(value))"))
            }
        }
        return try await admin.select(entity, filters: filters)
    }

    private func expectRows(_ exp: JSONMap, rows: [JSONMap], label: String, engine: SyncEngine?) async throws
        -> [String]
    {
        var errors: [String] = []
        if let want = exp["count"], !Self.match(want, .number(Double(rows.count))) {
            errors.append("\(label) count \(rows.count): \(rows.map { $0["id"]?.stringValue ?? "?" })")
        }
        if let want = exp["absent"], want != .bool(rows.isEmpty) {
            errors.append("\(label) row \(rows.isEmpty ? "is absent" : "exists")")
        }
        let checks = ["fields", "deleted", "purged", "asset_state", "local_bytes"].filter { exp[$0] != nil }
        if !checks.isEmpty && rows.isEmpty && exp["absent"] != .bool(true) { errors.append("\(label) row is absent") }
        var fields = try await resolveMap(exp["fields"])
        if engine != nil, let entity = exp["entity"]?.stringValue {
            // Fields SaverCore does not store (ADR-0015 §5) are checked on the server row only.
            for key in Self.notStored[entity] ?? [] { fields[key] = nil }
        }
        for row in rows {
            for (key, value) in fields.sorted(by: { $0.key < $1.key }) where !Self.match(value, row[key]) {
                errors.append("\(label) \(key) = \(Self.text(row[key] ?? .null)), expected \(Self.text(value))")
            }
            if let want = exp["deleted"], want != .bool((row["deleted_at"] ?? .null) != .null) {
                errors.append("\(label) deleted_at = \(Self.text(row["deleted_at"] ?? .null))")
            }
            if let want = exp["purged"], want != .bool((row["purged_at"] ?? .null) != .null) {
                errors.append("\(label) purged_at = \(Self.text(row["purged_at"] ?? .null))")
            }
            if let want = exp["asset_state"], want != (row["state"] ?? .null) {
                errors.append("\(label) asset state = \(Self.text(row["state"] ?? .null))")
            }
            if let want = exp["local_bytes"], let engine, let id = row["id"]?.stringValue.flatMap(EntityID.init) {
                let held = try await engine.hasLocalBytes(assetID: id)
                if want != .bool(held) { errors.append("local bytes of \(id): \(held)") }
            }
        }
        return errors
    }

    private func expectItem(_ exp: JSONMap, engine: SyncEngine) async throws -> [String] {
        let item = ref(exp["item"]?.stringValue ?? "").string
        var errors: [String] = []
        if exp["leaves"] != nil || exp["leaf_bodies"] != nil {
            let revisions = try await engine.rows(.noteRevisions).filter { $0["item_id"]?.stringValue == item }
            let leaves = RowMerge.leaves(revisions)
            if let want = exp["leaves"], !Self.match(want, .number(Double(leaves.count))) {
                errors.append("leaves: \(leaves.count)")
            }
            let bodies = leaves.compactMap { $0["body_md"]?.stringValue }.sorted()
            if let want = exp["leaf_bodies"], bodies != array(want).compactMap(\.stringValue).sorted() {
                errors.append("leaf_bodies: \(bodies)")
            }
        }
        if let want = exp["conflict"] {
            let got = try await engine.row(.items, id: EntityID(item)!)?["conflict"] ?? .null
            if want != .bool(got == .bool(true)) { errors.append("conflict: \(Self.text(got))") }
        }
        if let want = exp["tags"] {
            let got = Set(
                try await engine.rows(.itemTags)
                    .filter { $0["item_id"]?.stringValue == item && ($0["deleted_at"] ?? .null) == .null }
                    .compactMap { $0["tag_norm"]?.stringValue }
            ).sorted()
            if got != array(want).compactMap(\.stringValue).sorted() { errors.append("tags: \(got)") }
        }
        if let want = exp["collections"] {
            let got = Set(
                try await engine.rows(.itemCollections)
                    .filter { $0["item_id"]?.stringValue == item && ($0["deleted_at"] ?? .null) == .null }
                    .compactMap { $0["collection_id"]?.stringValue }
            ).sorted()
            let expected = array(want).compactMap(\.stringValue).map { ref($0).string }.sorted()
            if got != expected { errors.append("collections: \(got), expected \(expected)") }
        }
        if exp["sync"] != nil || exp["content"] != nil || exp["available_offline"] != nil {
            let status = try await engine.status(of: EntityID(item)!)
            if let want = exp["sync"], want != .string(status.sync.rawValue) { errors.append("sync: \(status.sync)") }
            if let want = exp["content"], want != .string(status.content.rawValue) {
                errors.append("content: \(status.content)")
            }
            if let want = exp["available_offline"], want != .bool(status.availableOffline) {
                errors.append("available_offline: \(status.availableOffline)")
            }
        }
        return errors
    }

    private func expectVisible(_ exp: JSONMap) async throws -> [String] {
        let id = ref(exp["ref"]?.stringValue ?? "").string
        var visible: [String] = []
        for (name, user) in users {
            if tokens[name] == nil { tokens[name] = try await admin.accessToken(email: user.email, password: user.password) }
            let rows = try await admin.select(
                exp["entity"]?.stringValue ?? "items", filters: [("id", "eq.\(id)")], token: tokens[name])
            if !rows.isEmpty { visible.append(name) }
        }
        let want = array(exp["visible_to"]).compactMap(\.stringValue).sorted()
        return visible.sorted() == want ? [] : ["visible_to: \(visible.sorted())"]
    }

    private func expectJob(_ exp: JSONMap) async throws -> [String] {
        guard case let .object(spec)? = exp["job"] else { return ["job spec"] }
        let response = try await admin.serviceRPC(
            "test_jobs", ["item_id": .string(ref(spec["item"]?.stringValue ?? "").string), "kind": spec["kind"] ?? .null])
        guard case let .object(map) = response else { return ["test_jobs: \(response)"] }
        let jobs = objects(map["jobs"])
        let states = jobs.compactMap { $0["state"]?.stringValue }
        var errors: [String] = []
        if let want = exp["job_states"], array(want).compactMap(\.stringValue) != states {
            errors.append("job_states: \(states)")
        }
        if let want = exp["job_state"], want != (states.last.map(JSONValue.string) ?? .null) {
            errors.append("job_state: \(states)")
        }
        if let want = exp["job_attempts"], !Self.match(want, jobs.last?["attempts"]) {
            errors.append("job_attempts: \(jobs.map { Self.text($0["attempts"] ?? .null) })")
        }
        return errors
    }

    private func expectObjects(_ exp: JSONMap) async throws -> [String] {
        guard case let .object(spec)? = exp["objects"] else { return ["objects spec"] }
        let user = try user(spec["user"]?.stringValue)
        let objects = try await admin.listObjects(bucket: spec["bucket"]?.stringValue ?? "", prefix: "\(user.id.string)/")
            .filter { ($0["id"] ?? .null) != .null }
        return Self.match(exp["count"] ?? .null, .number(Double(objects.count)))
            ? [] : ["objects: \(objects.compactMap { $0["name"]?.stringValue })"]
    }

    // MARK: - Helpers

    /// Equality as schema.json defines it: numbers by value, objects and arrays whole,
    /// `{"$not_null": true}` matches any non-null value, a missing value is null.
    static func match(_ expected: JSONValue, _ actual: JSONValue?) -> Bool {
        let actual = actual ?? .null
        switch (expected, actual) {
        case let (.object(map), _) where map["$not_null"] == .bool(true): return actual != .null
        case let (.object(a), .object(b)):
            return a.count == b.count && a.allSatisfy { match($0.value, b[$0.key]) }
        case let (.array(a), .array(b)): return a.count == b.count && zip(a, b).allSatisfy { match($0, $1) }
        default: return expected == actual
        }
    }

    static func scalar(_ value: JSONValue) -> String {
        switch value {
        case let .bool(flag): flag ? "true" : "false"
        case let .number(number) where number == number.rounded(): String(Int64(number))
        case let .number(number): String(number)
        case let .string(text): text
        default: text(value)
        }
    }

    static func text(_ value: JSONValue) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return (try? String(decoding: encoder.encode(value), as: UTF8.self)) ?? "?"
    }

    private func objects(_ value: JSONValue?) -> [JSONMap] {
        array(value).compactMap { if case let .object(map) = $0 { map } else { nil } }
    }

    private func array(_ value: JSONValue?) -> [JSONValue] {
        if case let .array(values)? = value { return values }
        return []
    }
}

extension JSONValue {
    var doubleValue: Double? {
        if case let .number(number) = self { return number }
        return nil
    }

    var intValue: Int? { doubleValue.map { Int($0) } }
}

/// Faults the driver injects into one install: a lost push response, an interrupted transfer,
/// and the install's clock offset.
final class Faults: @unchecked Sendable {
    private let lock = NSLock()
    private var _dropNextAck = false
    private var _interruptUploads = false
    private var _clockOffset: TimeInterval = 0

    var dropNextAck: Bool {
        get { lock.withLock { _dropNextAck } }
        set { lock.withLock { _dropNextAck = newValue } }
    }

    var interruptUploads: Bool {
        get { lock.withLock { _interruptUploads } }
        set { lock.withLock { _interruptUploads = newValue } }
    }

    var clockOffset: TimeInterval {
        get { lock.withLock { _clockOffset } }
        set { lock.withLock { _clockOffset = newValue } }
    }

    /// True once after `drop_next_ack`.
    func takeDropNextAck() -> Bool {
        lock.withLock {
            defer { _dropNextAck = false }
            return _dropNextAck
        }
    }
}

/// The real transport with the driver's faults on top.
struct FaultTransport: SyncTransport {
    let base: RemoteSyncTransport
    let faults: Faults

    func registerDevice(_ request: RegisterDeviceRequest) async throws -> RegisterDeviceResponse {
        try await base.registerDevice(request)
    }

    func push(_ request: PushRequest) async throws -> PushResponse {
        if faults.takeDropNextAck() {
            // The batch reaches the server and applies; the response is lost.
            _ = try await base.push(request)
            throw URLError(.networkConnectionLost)
        }
        return try await base.push(request)
    }

    func pull(_ request: PullRequest) async throws -> PullResponse { try await base.pull(request) }

    func snapshot(_ request: SnapshotRequest) async throws -> SnapshotResponse { try await base.snapshot(request) }

    func markUploaded(assetID: EntityID) async throws -> MarkUploadedResponse {
        try await base.markUploaded(assetID: assetID)
    }

    func upload(fileURL: URL, bucket: StorageBucket, sha256: String, mime: String) async throws {
        // The connection drops before the transfer completes: no object is written.
        if faults.interruptUploads { throw URLError(.networkConnectionLost) }
        try await base.upload(fileURL: fileURL, bucket: bucket, sha256: sha256, mime: mime)
    }

    func download(bucket: StorageBucket, sha256: String) async throws -> Data {
        try await base.download(bucket: bucket, sha256: sha256)
    }

    func subscribeToChanges() async throws -> any ChangeSubscription { try await base.subscribeToChanges() }

    func sessionState() -> SessionState { base.sessionState() }
}

/// For reading an account's database while another account is current: sends nothing.
struct InertTransport: SyncTransport {
    let state: SessionState

    func registerDevice(_ request: RegisterDeviceRequest) async throws -> RegisterDeviceResponse { throw inert }
    func push(_ request: PushRequest) async throws -> PushResponse { throw inert }
    func pull(_ request: PullRequest) async throws -> PullResponse { throw inert }
    func snapshot(_ request: SnapshotRequest) async throws -> SnapshotResponse { throw inert }
    func markUploaded(assetID: EntityID) async throws -> MarkUploadedResponse { throw inert }
    func upload(fileURL: URL, bucket: StorageBucket, sha256: String, mime: String) async throws { throw inert }
    func download(bucket: StorageBucket, sha256: String) async throws -> Data { throw inert }
    func subscribeToChanges() async throws -> any ChangeSubscription { throw inert }
    func sessionState() -> SessionState { state }
    private var inert: URLError { URLError(.notConnectedToInternet) }
}

/// One install (an app on a Mac or an iPhone): its container, account registry and session
/// storage survive `restart`; the `AccountAuth`, clients and engines do not.
final class Install: @unchecked Sendable {
    let name: String
    let platform: DevicePlatform
    let root: URL
    let stack: LocalStack
    let container: StoreContainer
    let registry: AccountRegistry
    let sessions = InMemorySessionStorage()
    let faults = Faults()
    private(set) var auth: AccountAuth
    private(set) var switcher: AccountSwitcher
    private(set) var online = true
    private var remotes: [RemoteAccount] = []

    init(name: String, platform: DevicePlatform, root: URL, stack: LocalStack) {
        self.name = name
        self.platform = platform
        self.root = root
        self.stack = stack
        container = StoreContainer(rootURL: root)
        registry = AccountRegistry(container: container)
        (auth, switcher) = Self.make(stack: stack, registry: registry, sessions: sessions, faults: faults, platform: platform, name: name)
    }

    private static func make(
        stack: LocalStack, registry: AccountRegistry, sessions: InMemorySessionStorage, faults: Faults,
        platform: DevicePlatform, name: String
    ) -> (AccountAuth, AccountSwitcher) {
        let auth = AccountAuth(configuration: stack.configuration, registry: registry, role: .app, sessionStorage: sessions)
        let switcher = AccountSwitcher(
            auth: auth, platform: platform, deviceName: name,
            clock: { Date().addingTimeInterval(faults.clockOffset) },
            makeTransport: { FaultTransport(base: RemoteSyncTransport(account: $0), faults: faults) })
        return (auth, switcher)
    }

    func signIn(_ user: (id: EntityID, email: String, password: String)) async throws {
        let remote = try await auth.signIn(email: user.email, password: user.password)
        if !remotes.contains(where: { $0 === remote }) { remotes.append(remote) }
        try await switcher.activate(remote)
    }

    func setOnline(_ value: Bool) async {
        online = value
        await switcher.setOnline(value)
    }

    /// The server stops accepting the session: the refresh token is revoked and the stored
    /// access token becomes unusable. The client finds out on its next request.
    func expireSession(admin: ScenarioStack) async throws {
        guard let userID = try registry.currentAccount()?.userID else { return }
        let key = AccountAuth.sessionKey(for: userID)
        guard let data = try sessions.retrieve(key: key) else { return }
        var session = try JSONDecoder().decode(Session.self, from: data)
        try await admin.logout(accessToken: session.accessToken)
        session.accessToken = "expired." + session.accessToken.suffix(16)
        try sessions.store(key: key, value: JSONEncoder().encode(session))
    }

    /// The app quits and starts again: memory is lost; databases and stored sessions stay.
    func restart() async throws {
        try await switcher.close()
        for remote in remotes { await remote.close() }
        remotes = []
        faults.dropNextAck = false
        (auth, switcher) = Self.make(
            stack: stack, registry: registry, sessions: sessions, faults: faults, platform: platform, name: name)
        if let engine = try await switcher.restore() {
            remotes.append(auth.account(for: engine.userID))
        }
        await switcher.setOnline(online)
    }

    func shutDown() async {
        try? await switcher.close()
        for remote in remotes { await remote.close() }
        remotes = []
    }

    func deviceID(account: EntityID?) async throws -> EntityID {
        var id: EntityID?
        try await inspect(account: account) { engine, _ in id = engine.deviceID }
        return id!
    }

    /// Runs `body` with the engine of `account` (default: the current account). Another
    /// account's database is opened read-only for the call, with a transport that sends nothing.
    func inspect(account: EntityID?, _ body: (SyncEngine, EntityID) async throws -> Void) async throws {
        let current = await switcher.current
        if let current, account == nil || account == current.userID {
            try await body(current, current.userID)
            return
        }
        guard let userID = try account ?? registry.currentAccount()?.userID else {
            throw StackError("\(name) has no signed-in account")
        }
        let store = try LocalStore.open(container: container, userID: userID)
        defer { try? store.close() }
        let engine = try SyncEngine(
            store: store, transport: InertTransport(state: auth.state(of: userID)), platform: platform,
            deviceName: name)
        await engine.setOnline(online)
        try await body(engine, userID)
    }
}
