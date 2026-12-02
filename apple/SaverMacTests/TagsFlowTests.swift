import AppKit
import Foundation
import SaverCore
import SwiftUI
import XCTest

@testable import SaverMac

/// WP-2.6: the `TagsUITests` steps through the tag models, against the local stack. It runs
/// where XCUITest cannot (no Automation Mode): a rule tag shows "Added by rule: <rule>"; a
/// removed rule tag stays removed on the server and on another device, also when it was removed
/// before the first push; a rename keeps every item tagged on both devices.
@MainActor
final class TagsFlowTests: XCTestCase {
    private var root: URL!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("TagsFlow-\(UUID().uuidString)")
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: root)
    }

    func testRuleBadgeRemovalSticksAndRenameKeepsEveryItemTagged() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let app = AppModel(
            environment: AppEnvironment(
                remote: stack.configuration, container: StoreContainer(rootURL: root), inMemorySessions: true,
                deviceName: "Test Mac", sessionCheckInterval: 0))
        await app.start()
        await app.signIn(email: user.email, password: user.password)
        let library = try XCTUnwrap(app.library)
        let engine = library.engine

        // Another device: a website rule, a save from that website, two items tagged Walnut.
        let peer = try await PeerDevice.signIn(stack, user: user, name: "Studio Firefox")
        try await peer.engine.createTagRule(kind: .domain, value: "example.com", tag: "Example")
        let lamp = EntityID()
        try await peer.engine.write(
            .items, id: lamp,
            fields: [
                "type": .string("link"), "title": .string("Lamp"), "source_url": .string("https://shop.example.com/lamp"),
                "source_domain": .string("shop.example.com"),
            ])
        let chair = try await note(peer.engine, "Chair")
        let table = try await note(peer.engine, "Table")
        try await peer.engine.addTag("Walnut", to: [chair, table])
        try await peer.pushRows()

        // This Mac: the rule tag shows its badge.
        try await sync(engine)
        let field = TagFieldModel(engine: engine, itemIDs: [lamp])
        field.start()
        let chip = try await waitFor("the rule tag") { field.chips.first { $0.norm == "example" } }
        XCTAssertTrue(chip.addedByRule)
        XCTAssertEqual(chip.badge, "Added by rule: Website is example.com")
        XCTAssertEqual(chip.display, "Example")

        // Removed like any tag; after both devices sync it is gone everywhere.
        await field.remove("example")
        _ = try await waitFor("the chip to go") { field.chips.isEmpty ? true : nil }
        try await sync(engine)
        try await peer.pushRows()
        var peerLabels = try await peer.engine.tagState(itemIDs: [lamp]).labels[lamp] ?? []
        XCTAssertEqual(peerLabels, [], "the other device has no live rule tag")

        // An item saved here from the website: the rule tag is added here, removed before the
        // first push, and the server's own rule run does not bring it back.
        let vase = EntityID()
        try await engine.write(
            .items, id: vase,
            fields: ["type": .string("link"), "title": .string("Vase"), "source_domain": .string("example.com")])
        let vaseField = TagFieldModel(engine: engine, itemIDs: [vase])
        vaseField.start()
        _ = try await waitFor("the local rule tag") { vaseField.chips.first { $0.addedByRule } }
        await vaseField.remove("example")
        try await sync(engine)
        try await peer.pushRows()
        peerLabels = try await peer.engine.tagState(itemIDs: [vase]).labels[vase] ?? []
        XCTAssertEqual(peerLabels, [], "the server applied the rule, then the delete")
        let local = try await engine.tagState(itemIDs: [vase, lamp])
        XCTAssertTrue(local.labels.isEmpty, "a pull does not bring it back here")

        // Rename from the sidebar's sheet model: every item keeps a tag, on both devices.
        let rename = TagNameModel(engine: engine, norm: "walnut")
        await rename.load()
        XCTAssertEqual(rename.itemCount, 2)
        rename.name = "Oak"
        let renamed = await rename.rename()
        XCTAssertTrue(renamed)
        try await sync(engine)
        try await peer.pushRows()
        let peerState = try await peer.engine.tagState(itemIDs: [chair, table])
        let macState = try await engine.tagState(itemIDs: [chair, table])
        for id in [chair, table] {
            XCTAssertEqual(peerState.labels[id]?.map(\.display), ["Oak"])
            XCTAssertEqual(macState.labels[id]?.map(\.display), ["Oak"])
        }
        _ = try await waitFor("the sidebar") {
            library.contents.tags.map(\.norm) == ["oak"] ? true : nil
        }

        field.stop()
        vaseField.stop()
        await peer.close()
        await app.shutDown()
    }

    /// The tag sheets and the rule editor lay out (set `SAVER_SNAPSHOT_DIR` for PNGs).
    func testTagViewsLayOut() async throws {
        let seed = try LibrarySeed()
        let engine = seed.engine
        let home = try await engine.createCollection(name: "Home")
        try await engine.createTagRule(kind: .domain, value: "example.com", tag: "Example")
        try await engine.createTagRule(kind: .collection, value: home.string, tag: "Home")
        try await engine.createTagRule(kind: .type, value: "image", tag: "Pictures", enabled: false)
        let item = EntityID()
        try await engine.write(.items, id: item, fields: ["type": .string("link"), "source_domain": .string("example.com")])
        try await engine.addToCollection(itemID: item, collectionID: home)
        try await engine.addTag("Walnut", to: [item])

        let field = TagFieldModel(engine: engine, itemIDs: [item])
        field.start()
        _ = try await waitFor("three chips") { field.chips.count == 3 ? true : nil }
        XCTAssertEqual(field.chips.compactMap(\.badge), [
            "Added by rule: Website is example.com", "Added by rule: Collection is Home",
        ])
        field.draft = "wal"
        XCTAssertEqual(field.suggestions.map(\.norm), [], "a name the item has is not proposed")
        render(TagField(model: field), "tag-field")
        render(TagEditorSheet(engine: engine, itemIDs: [item], close: {}), "tag-editor")
        let rules = TagRulesModel(engine: engine)
        rules.start()
        _ = try await waitFor("the rules") { rules.rules.count == 3 ? true : nil }
        render(TagRulesView(model: rules, close: {}), "tag-rules")
        let name = TagNameModel(engine: engine, norm: "walnut")
        await name.load()
        XCTAssertEqual(name.itemCount, 1)
        render(TagRenameSheet(model: name) { _ in }, "tag-rename")
        render(TagMergeSheet(model: name) { _ in }, "tag-merge")

        // A rule of a deleted collection says so; its tag stays on the item. (The rendered views
        // stopped the models above when they went away, so a new field observes.)
        try await engine.deleteCollection(home)
        let after = TagFieldModel(engine: engine, itemIDs: [item])
        after.start()
        _ = try await waitFor("the deleted collection") {
            after.chips.compactMap(\.badge).contains("Added by rule: Collection is Home (deleted)") ? true : nil
        }
        let state = try await engine.tagState()
        let homeRule = try XCTUnwrap(state.liveRules.first { $0.matchKind == .collection })
        XCTAssertEqual(TagText.condition(homeRule, state: state), "Collection is Home (deleted)")
        after.stop()
        field.stop()
        rules.stop()
        await seed.close()
    }

    // MARK: - Helpers

    private func note(_ engine: SyncEngine, _ title: String) async throws -> EntityID {
        let id = EntityID()
        try await engine.write(.items, id: id, fields: ["type": .string("note"), "title": .string(title)])
        return id
    }

    private func sync(_ engine: SyncEngine) async throws {
        let outcome = try await engine.sync()
        guard outcome == .completed else { throw TestStackError("sync: \(outcome)") }
    }

    private func waitFor<T>(_ what: String, timeout: TimeInterval = 30, _ value: () -> T?) async throws -> T {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let found = value() { return found }
            try await Task.sleep(for: .milliseconds(50))
        }
        throw TestStackError("timed out waiting for \(what)")
    }

    private func render(_ view: some View, _ name: String) {
        let host = NSHostingView(rootView: view.background(Color(nsColor: .windowBackgroundColor)))
        let size = host.fittingSize
        XCTAssertGreaterThan(size.height, 20, name)
        host.frame = NSRect(origin: .zero, size: NSSize(width: max(size.width, 300), height: max(size.height, 100)))
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        guard let directory = ProcessInfo.processInfo.environment["SAVER_SNAPSHOT_DIR"],
            let bitmap = host.bitmapImageRepForCachingDisplay(in: host.bounds)
        else { return }
        host.cacheDisplay(in: host.bounds, to: bitmap)
        try? FileManager.default.createDirectory(atPath: directory, withIntermediateDirectories: true)
        try? bitmap.representation(using: .png, properties: [:])?.write(to: URL(fileURLWithPath: "\(directory)/\(name).png"))
    }
}
