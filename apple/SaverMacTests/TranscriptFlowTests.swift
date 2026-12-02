import AppKit
import Foundation
import GRDB
import SaverCore
import SwiftUI
import XCTest

@testable import SaverMac

/// WP-4.4: the `TranscriptUITests` steps without XCUITest (no Automation Mode). A saved video
/// opens as paragraphs with timestamp links and the "Text only" label; search marks the hit
/// paragraphs; a video with no text says why, and keeps its link.
@MainActor
final class TranscriptFlowTests: XCTestCase {
    private var seed: LibrarySeed!
    private let watch = "https://www.youtube.com/watch?v=abc123"

    override func setUp() async throws {
        seed = try LibrarySeed()
    }

    override func tearDown() async throws {
        await seed.close()
    }

    private let file = Data(
        """
        {"version":1,"source":"captions","language":"en","segments":[
        {"start":0,"end":3,"text":"Welcome to the workshop."},{"start":3.5,"end":6,"text":"Today we build a walnut table."},
        {"start":12,"end":15,"text":"First, plane the boards."},{"start":75,"end":78,"text":"Next, the legs."}]}
        """.utf8)

    private func video(state: String?, error: String? = nil, file: Data? = nil) async throws -> ItemSnapshot {
        let id = EntityID()
        let seed = seed!
        let watch = watch
        try await seed.store.pool.write { db in
            try seed.insertItem(db, id: id, type: .video, title: "Table workshop", domain: "www.youtube.com")
            try db.execute(sql: "UPDATE items SET source_url = ? WHERE id = ?", arguments: [watch, id])
            var asset: EntityID?
            if file != nil {
                let sha = String(format: "%064x", 9_999)
                asset = try seed.insertAsset(db, item: id, role: .transcript, width: 0, height: 0, sha: sha)
                try db.execute(
                    sql: "INSERT INTO local_asset_cache (asset_id, path, bytes, last_used_at) VALUES (?, ?, 1, ?)",
                    arguments: [asset, "blobs/\(sha)", seed.clock.now])
            }
            if let state {
                let now = seed.clock.now
                try db.execute(
                    sql: """
                        INSERT INTO transcripts (id, created_at, updated_at, seq, state, source, language, segments_asset_id, error)
                        VALUES (?, ?, ?, 1, ?, 'captions', 'en', ?, ?)
                        """, arguments: [id, now, now, state, asset, error])
            }
        }
        if let file { try file.write(to: seed.store.blobURL(sha256: String(format: "%064x", 9_999))) }
        await seed.library.reload()
        return try XCTUnwrap(seed.library.contents.items.first { $0.id == id })
    }

    private func open(_ item: ItemSnapshot, query: String = "") async throws -> TranscriptView {
        let model = TranscriptModel(
            itemID: item.id, sourceURL: item.item.sourceUrl.flatMap(URL.init(string:)), engine: seed.engine)
        model.reload()
        try await libraryEventually("the transcript state") { model.load != nil }
        model.query = query
        return TranscriptView(model: model, title: item.title, sync: item.status.syncText)
    }

    // MARK: - Ready

    func testReadyTranscriptShowsParagraphsLinksAndTheLabel() async throws {
        let item = try await video(state: "available", file: file)
        let shown = render(AnyView(try await open(item)))
        XCTAssertEqual(shown.values["transcript.label"]?.text, "Text only — the video is not saved")
        XCTAssertNotNil(shown.values["transcript.source"])
        let paragraphs = shown.values.keys.filter { $0.hasPrefix("transcript.paragraph.") }.sorted()
        XCTAssertEqual(paragraphs, ["transcript.paragraph.0", "transcript.paragraph.1", "transcript.paragraph.2"])
        XCTAssertEqual(shown.values["transcript.paragraph.0"]?.text, "Welcome to the workshop. Today we build a walnut table.")
        XCTAssertEqual(shown.values["transcript.time.1"]?.value, "\(watch)&t=12s")
        XCTAssertEqual(shown.values["transcript.time.2"]?.value, "\(watch)&t=75s")
        XCTAssertEqual(shown.values["transcript.origin"]?.text, "Captions, EN")
    }

    func testSearchKeepsTheHitParagraphsAndMarksThem() async throws {
        let item = try await video(state: "available", file: file)
        let shown = render(AnyView(try await open(item, query: "walnut")))
        XCTAssertEqual(shown.values["transcript.hit.0"]?.text, "Welcome to the workshop. Today we build a walnut table.")
        XCTAssertNil(shown.values["transcript.paragraph.0"], "a hit is marked")
        XCTAssertNil(shown.values["transcript.paragraph.1"], "paragraphs without a hit are not listed")
        XCTAssertEqual(shown.values["transcript.hitCount"]?.text, "Matches: 1")

        let none = render(AnyView(try await open(item, query: "zebra")))
        XCTAssertNotNil(none.values["transcript.noMatch"])
    }

    // MARK: - Not ready

    func testUnsupportedVideoSaysWhyAndKeepsItsLink() async throws {
        let item = try await video(state: "unsupported", error: "This video is private.")
        let shown = render(AnyView(try await open(item)))
        XCTAssertNotNil(shown.values["transcript.unsupported"])
        XCTAssertTrue(shown.texts.contains { $0.contains("This video is private.") }, "\(shown.texts)")
        XCTAssertNotNil(shown.values["transcript.source"], "the link to the video stays")
        XCTAssertNotNil(shown.values["transcript.label"])
    }

    func testPreparingFailedAndMissingStates() async throws {
        let preparing = render(AnyView(try await open(try await video(state: "preparing"))))
        XCTAssertNotNil(preparing.values["transcript.preparing"])
        let failed = render(AnyView(try await open(try await video(state: "failed", error: "The video site did not answer."))))
        XCTAssertNotNil(failed.values["transcript.failed"])
        XCTAssertTrue(failed.texts.contains { $0.contains("The video site did not answer.") })
        let none = render(AnyView(try await open(try await video(state: nil))))
        XCTAssertNotNil(none.values["transcript.none"])
    }

    func testTheFeatureOpensVideosOnly() async throws {
        let item = try await video(state: "available", file: file)
        let host = GridHost(seed: seed)
        defer { host.close() }
        let context = LibraryContext(app: host.app, library: seed.library, browser: host.browser)
        XCTAssertNotNil(TranscriptFeature().openedView(item, context: context))
        XCTAssertTrue(LibraryFeatures.all.contains { $0 is TranscriptFeature })
        try await seed.store.pool.write { [seed = seed!] db in
            try seed.insertItem(db, id: EntityID(), type: .bookmark, title: "A page")
        }
        await seed.library.reload()
        let bookmark = try XCTUnwrap(seed.library.contents.items.first { $0.item.type == .bookmark })
        XCTAssertNil(TranscriptFeature().openedView(bookmark, context: context))
    }

    // MARK: - Rendering

    private struct Rendered {
        struct Node: Equatable {
            var label: String
            var value: String
            /// What the element reads: Text puts its string in the value, Label and Link in the label.
            var text: String { label.isEmpty ? value : label }
        }
        var values: [String: Node] = [:]
        var texts: [String] = []
    }

    /// The accessibility tree of `view` hosted offscreen (the tree is built only for an assistive
    /// client, so the test says it is one), once it holds still.
    private func render(_ view: AnyView) -> Rendered {
        let attributes = ["AXEnhancedUserInterface", "AXManualAccessibility"].map(NSAccessibility.Attribute.init)
        for attribute in attributes { NSApp.accessibilitySetValue(true, forAttribute: attribute) }
        defer { for attribute in attributes { NSApp.accessibilitySetValue(false, forAttribute: attribute) } }
        let window = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: 900, height: 700), styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        defer { window.close() }
        let hosting = NSHostingView(rootView: view.frame(width: 900, height: 700))
        window.contentView = hosting
        hosting.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
        var found = Rendered()
        var stable = 0
        let deadline = Date().addingTimeInterval(5)
        while Date() < deadline, stable < 3 {
            RunLoop.main.run(until: Date().addingTimeInterval(0.15))
            let now = Self.walk(hosting)
            stable = !now.values.isEmpty && now.values == found.values && now.texts == found.texts ? stable + 1 : 0
            found = now
        }
        return found
    }

    private static func walk(_ root: NSView) -> Rendered {
        var result = Rendered()
        var seen = Set<ObjectIdentifier>()
        func send(_ object: NSObject, _ name: String) -> Any? {
            let selector = Selector(name)
            guard object.responds(to: selector) else { return nil }
            return object.perform(selector)?.takeUnretainedValue()
        }
        func text(_ any: Any?) -> String {
            if let string = any as? String { return string }
            if let url = any as? URL { return url.absoluteString }
            return ""
        }
        func visit(_ element: Any, depth: Int) {
            guard depth < 80, let object = element as? NSObject, seen.insert(ObjectIdentifier(object)).inserted else { return }
            let label = text(send(object, "accessibilityLabel"))
            let value = text(send(object, "accessibilityValue")).isEmpty
                ? text(send(object, "accessibilityURL")) : text(send(object, "accessibilityValue"))
            if let identifier = send(object, "accessibilityIdentifier") as? String, !identifier.isEmpty {
                result.values[identifier] = Rendered.Node(label: label, value: value)
            }
            if !label.isEmpty { result.texts.append(label) }
            if !value.isEmpty { result.texts.append(value) }
            for child in send(object, "accessibilityChildren") as? [Any] ?? [] { visit(child, depth: depth + 1) }
        }
        visit(root, depth: 0)
        return result
    }
}
