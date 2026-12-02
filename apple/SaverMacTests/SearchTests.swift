import AppKit
import GRDB
import SaverCore
import SwiftUI
import XCTest

@testable import SaverMac

/// WP-2.7 (LIB-07): each field is searchable (title, source site and link, notes, tags, article text
/// and transcript on this device); type, collection, date and color filters combine with the words
/// and each other; offline (or when the server fails) the strip says "Results cover this device
/// only"; server matches merge by item id. The last test uses the local stack.
@MainActor
final class SearchTests: XCTestCase {
    private var seed: LibrarySeed!
    private var browser: LibraryBrowser!

    override func setUp() async throws {
        seed = try LibrarySeed()
        let defaults = UserDefaults(suiteName: "SearchTests-\(UUID().uuidString)")!
        browser = LibraryBrowser(library: seed.library, defaults: defaults)
    }

    override func tearDown() async throws {
        await seed.close()
    }

    private func model(server: (any ServerSearching)? = nil) -> LibrarySearchModel {
        let model = LibrarySearchModel(browser: browser, library: seed.library, server: server, app: nil)
        model.typingDelay = .zero
        return model
    }

    private func search(_ model: LibrarySearchModel, _ text: String) async -> Set<EntityID> {
        model.criteria.text = text
        await model.refresh()
        return Set(browser.visibleIDs)
    }

    // MARK: - Fields

    func testEachFieldIsSearchable() async throws {
        let ids = try seedFields()
        await seed.library.reload()
        let model = model()
        let cases: [(String, EntityID, String)] = [
            ("walnut", ids.title, "title"),
            ("oak chair", ids.link, "source title"),
            ("example.com", ids.link, "source site"),
            ("rattan", ids.link, "a word of the link"),
            ("kitchen", ids.note, "notes"),
            ("mid cent", ids.tagged, "tags, as prefixes"),
            ("brutal", ids.article, "article text on this device"),
            ("teak", ids.video, "transcript on this device"),
        ]
        for (text, expected, field) in cases {
            let found = await search(model, text)
            XCTAssertEqual(found, [expected], "\(field): \(text)")
        }
        let none = await search(model, "walnut kitchen")
        XCTAssertEqual(none, [], "every word must match")
        let other = await search(model, "sideboard")
        XCTAssertEqual(other, [ids.tagged, ids.video], "a title on one item, a transcript on another")
        model.clear()
        XCTAssertNil(browser.narrowing, "Clear shows the sidebar choice again")
    }

    func testSearchTextFollowsTheFilesHere() throws {
        let ids = try seedFields()
        let store = seed.store
        func stored(_ item: EntityID) throws -> SearchText? {
            try store.pool.read { db in try SearchText.fetchOne(db, key: item) }
        }
        XCTAssertEqual(try SearchTextIndex.update(store, now: Self.date(10)), .init(indexed: 2))
        XCTAssertEqual(try stored(ids.article)?.article, "Brutalist concrete housing & estates. Second paragraph")
        XCTAssertEqual(try stored(ids.video)?.transcript, "today we restore a teak sideboard")
        XCTAssertEqual(try SearchTextIndex.update(store, now: Self.date(11)), .init(), "nothing changed, nothing is read")

        // A new archive of the article replaces the text; the old file no longer counts.
        let html = try seedFile("<p>Second archive about terrazzo</p>")
        let seed = seed!
        try store.pool.write { db in
            let asset = try seed.insertAsset(db, item: ids.article, role: .articleHtml, width: 0, height: 0, sha: html)
            try Self.cache(db, asset: asset, sha: html, at: Self.date(20))
            try db.execute(sql: "UPDATE reading_content SET html_asset_id = ? WHERE id = ?", arguments: [asset, ids.article])
        }
        XCTAssertEqual(try SearchTextIndex.update(store, now: Self.date(21)), .init(indexed: 1))
        XCTAssertEqual(try stored(ids.article)?.article, "Second archive about terrazzo")

        // The transcript file leaves the cache ("Clear cache"): its text leaves search too.
        try store.pool.write { db in
            try db.execute(
                sql: """
                    DELETE FROM local_asset_cache WHERE asset_id = (SELECT segments_asset_id FROM transcripts WHERE id = ?)
                    """, arguments: [ids.video])
        }
        XCTAssertEqual(try SearchTextIndex.update(store, now: Self.date(30)), .init(cleared: 1))
        XCTAssertNil(try stored(ids.video), "a row with no text left is removed")
        let local = try store.pool.read { db in try LibrarySearch.localMatches(db, text: "teak") }
        XCTAssertEqual(local, [], "the transcript is not searched once its file is gone")
    }

    func testPlainText() {
        XCTAssertEqual(
            SearchTextIndex.plainText(
                html: "<h1>Title</h1><p>One&nbsp;<b>bo</b>ld &amp; <a href=\"x>y\">link</a></p><script>no</script>"
                    + "<!-- note --><ul><li>a&#233;</li><li>&#x41;&unknown;</li></ul>"),
            "Title One bold & link aé A&unknown;")
        XCTAssertEqual(
            SearchTextIndex.plainText(transcript: Data(#"{"version":1,"segments":[{"start":0,"end":1,"text":"a b"},{"start":1,"end":2,"text":"c"}]}"#.utf8)),
            "a b c")
        XCTAssertNil(SearchTextIndex.plainText(transcript: Data("[]".utf8)))
        XCTAssertEqual(
            SearchTextIndex.plainText(html: String(repeating: "word ", count: 100_000)).count,
            SearchTextIndex.maxCharacters)
    }

    // MARK: - Filters

    func testFiltersCombine() async throws {
        let seed = seed!
        let store = seed.store
        let red = EntityID()
        let blue = EntityID()
        let note = EntityID()
        let old = EntityID()
        let room = try await store.pool.write { db in
            try seed.insertItem(db, id: red, type: .image, title: "Walnut lamp")
            try seed.insertItem(db, id: blue, type: .image, title: "Blue vase")
            try seed.insertItem(db, id: note, type: .note, title: "Walnut idea")
            try seed.insertItem(db, id: old, type: .image, title: "Walnut chair")
            try db.execute(sql: "UPDATE items SET dominant_color = '#d02020' WHERE id IN (?, ?)", arguments: [red, old])
            try db.execute(sql: "UPDATE items SET dominant_color = '#2040d0' WHERE id = ?", arguments: [blue])
            try db.execute(
                sql: "UPDATE items SET created_at = ? WHERE id = ?", arguments: [StoreDate.text(Date(timeIntervalSinceNow: -40 * 86_400)), old])
            // The seed clock's fixed date drifts out of "past month"; the recent items are from yesterday.
            try db.execute(
                sql: "UPDATE items SET created_at = ? WHERE id IN (?, ?, ?)",
                arguments: [StoreDate.text(Date(timeIntervalSinceNow: -86_400)), red, blue, note])
            let room = try seed.insertCollection(db, name: "Room", sortKey: "a0")
            let corner = try seed.insertCollection(db, name: "Corner", parent: room, sortKey: "a0")
            try seed.insertMembership(db, item: red, collection: corner)
            try seed.insertMembership(db, item: note, collection: room)
            try seed.insertMembership(db, item: old, collection: room)
            return room
        }
        await seed.library.reload()
        let model = model()
        func shown(_ criteria: SearchCriteria) async -> Set<EntityID> {
            model.criteria = criteria
            await model.refresh()
            return Set(browser.visibleIDs)
        }
        var result = await shown(SearchCriteria(types: [.image]))
        XCTAssertEqual(result, [red, blue, old], "type")
        result = await shown(SearchCriteria(types: [.image, .note]))
        XCTAssertEqual(result, [red, blue, note, old], "types are any of")
        result = await shown(SearchCriteria(collectionID: room))
        XCTAssertEqual(result, [red, note, old], "a collection includes its subcollections")
        result = await shown(SearchCriteria(dates: .preset(.pastMonth)))
        XCTAssertEqual(result, [red, blue, note], "date preset")
        result = await shown(SearchCriteria(dates: .range(from: Date(timeIntervalSinceNow: -45 * 86_400), to: Date(timeIntervalSinceNow: -35 * 86_400))))
        XCTAssertEqual(result, [old], "custom date range, whole days")
        result = await shown(SearchCriteria(colors: [.red]))
        XCTAssertEqual(result, [red, old], "color bucket from dominant_color")
        result = await shown(SearchCriteria(colors: [.red, .blue]))
        XCTAssertEqual(result, [red, blue, old], "colors are any of")
        result = await shown(SearchCriteria(types: [.image], collectionID: room, dates: .preset(.pastMonth), colors: [.red]))
        XCTAssertEqual(result, [red], "type, collection, date and color combine")
        result = await shown(SearchCriteria(text: "walnut", collectionID: room, colors: [.red]))
        XCTAssertEqual(result, [red, old], "words combine with filters")
        result = await shown(SearchCriteria(text: "walnut", types: [.note], colors: [.red]))
        XCTAssertEqual(result, [], "no item passes every filter")
        XCTAssertNotNil(browser.narrowing)

        browser.destination = .category(.quickNotes)
        result = await shown(SearchCriteria(text: "walnut"))
        XCTAssertEqual(result, [note], "the sidebar choice applies too")
    }

    // MARK: - Coverage

    func testOfflineLabelAppears() async throws {
        _ = try seedFields()
        await seed.library.reload()
        let host = BarHost(seed: seed, browser: browser)
        let model = LibrarySearchModels.model(for: host.context)
        model.typingDelay = .zero
        XCTAssertFalse(host.shown, "no strip without words or filters")

        await seed.engine.setOnline(false)
        model.criteria.text = "walnut"
        await model.refresh()
        XCTAssertTrue(host.shown)
        XCTAssertEqual(model.coverage, .deviceOnly(.offline))
        let strip = SearchStrip(model)
        XCTAssertEqual(strip.coverage, "Results cover this device only")
        XCTAssertEqual(strip.coverageHelp, SearchStrings.offlineHelp)
        XCTAssertFalse(strip.retry, "offline: nothing to retry until the Mac is online")
        XCTAssertEqual(strip.count, "1 result")
        XCTAssertGreaterThan(host.render(model).height, 0)

        model.criteria = SearchCriteria(types: [.note])
        await model.refresh()
        XCTAssertNil(SearchStrip(model).coverage, "filters alone read only rows that every device has")
        XCTAssertEqual(SearchStrip(model).count, "1 result")
    }

    func testFailedServerShowsTheLabelAndOnlineMerges() async throws {
        let ids = try seedFields()
        await seed.library.reload()
        let server = FakeServer()
        let model = LibrarySearchModel(browser: browser, library: seed.library, server: server, app: nil)
        model.typingDelay = .zero

        server.failure = URLError(.timedOut)
        let failed = await search(model, "walnut")
        XCTAssertEqual(failed, [ids.title])
        XCTAssertEqual(model.coverage, .deviceOnly(.serverUnavailable))
        XCTAssertEqual(SearchStrip(model).coverage, "Results cover this device only")
        XCTAssertTrue(SearchStrip(model).retry)

        // Online: the server also matched the link through article text that is not here, and an item
        // this Mac has not pulled yet.
        server.failure = nil
        server.hits = [
            ServerSearchHit(itemID: ids.title, matched: [.title]),
            ServerSearchHit(itemID: ids.link, matched: [.article]),
            ServerSearchHit(itemID: EntityID(), matched: [.title]),
        ]
        model.criteria.text = "walnut "
        await model.refresh()
        XCTAssertEqual(Set(browser.visibleIDs), [ids.title, ids.link], "server matches merge by item id")
        XCTAssertEqual(model.coverage, .deviceAndServer)
        XCTAssertEqual(model.needsConnection, [ids.link])
        XCTAssertEqual(model.results?.notHereYet, 1)
        let strip = SearchStrip(model)
        XCTAssertNil(strip.coverage)
        XCTAssertEqual(strip.count, "2 results")
        XCTAssertEqual(strip.needsConnection, "1 needs a connection to open")
        XCTAssertEqual(strip.notHereYet, "1 more on the server, not on this Mac yet")
        let request = try XCTUnwrap(server.requests.last)
        XCTAssertEqual(request.query, "walnut")
        XCTAssertFalse(request.trash)

        // A server match of article text that is here is not marked.
        server.hits = [ServerSearchHit(itemID: ids.article, matched: [.article])]
        model.criteria.text = "concrete housing"
        await model.refresh()
        XCTAssertEqual(Set(browser.visibleIDs), [ids.article])
        XCTAssertEqual(model.needsConnection, [])

        browser.destination = .trash
        await model.refresh()
        XCTAssertEqual(server.requests.last?.trash, true, "Trash searches the server's Trash")
    }

    // MARK: - Local stack

    /// The Swift wire types against the real RPC: a second device of the same user finds what the
    /// first pushed before it pulls it (counted, not shown), then after the pull; another user
    /// finds nothing.
    func testServerSearchOnTheStack() async throws {
        let stack = try TestStack.load()
        let user = try await stack.createUser()
        let first = try await PeerDevice.signIn(stack, user: user, name: "First")
        let second = try await PeerDevice.signIn(stack, user: user, name: "Second")
        let stranger = try await PeerDevice.signIn(stack, user: try await stack.createUser(), name: "Stranger")
        defer {
            Task {
                await first.close()
                await second.close()
                await stranger.close()
            }
        }
        let saved = try await first.saveImage(title: "Walnut stool", source: "https://shop.example.com/stool", note: "kitchen")
        try await first.pushRows()

        let account = second.auth.account(for: user.id)
        let response = try await account.search(ServerSearchRequest(query: "walnut kitch"))
        XCTAssertEqual(response.results, [ServerSearchHit(itemID: saved.itemID, matched: [.title, .notes])])
        XCTAssertFalse(response.truncated)
        let none = try await stranger.auth.account(for: stranger.engine.userID).search(ServerSearchRequest(query: "walnut"))
        XCTAssertEqual(none.results, [], "another user's items never match")

        let before = try await LibrarySearch.run(
            SearchCriteria(text: "walnut"), trash: false, store: second.engine.store, server: account, online: true)
        XCTAssertEqual(before.matches, [])
        XCTAssertEqual(before.notHereYet, 1)
        XCTAssertEqual(before.coverage, .deviceAndServer)
        _ = try await second.engine.sync()
        let after = try await LibrarySearch.run(
            SearchCriteria(text: "walnut", types: [.image]), trash: false, store: second.engine.store, server: account,
            online: true)
        XCTAssertEqual(after.matches, [saved.itemID])
        XCTAssertEqual(after.notHereYet, 0)
    }

    // MARK: - Seed

    private struct FieldItems {
        var title, link, note, tagged, article, video: EntityID
    }

    private nonisolated static func date(_ seconds: TimeInterval) -> Date {
        Date(timeIntervalSince1970: 1_800_000_000 + seconds)
    }

    /// One item per field. The article and transcript files are in the cache.
    private func seedFields() throws -> FieldItems {
        let ids = FieldItems(
            title: EntityID(), link: EntityID(), note: EntityID(), tagged: EntityID(), article: EntityID(),
            video: EntityID())
        let seed = seed!
        let html = try seedFile("<p>Brutalist <b>concrete</b> housing &amp; estates.</p><p>Second paragraph</p>")
        let transcript = try seedFile(
            #"{"version":1,"source":"captions","language":"en","segments":[{"start":0,"end":2,"text":"today we restore"},{"start":2,"end":4,"text":"a teak sideboard"}]}"#
        )
        try seed.store.pool.write { db in
            try seed.insertItem(db, id: ids.title, type: .image, title: "Walnut side table")
            try seed.insertItem(db, id: ids.link, type: .bookmark, title: nil)
            try db.execute(
                sql: """
                    UPDATE items SET source_title = 'Oak Chair | Shop', source_domain = 'shop.example.com',
                        source_url = 'https://shop.example.com/products/rattan-chair?id=7' WHERE id = ?
                    """, arguments: [ids.link])
            try seed.insertItem(db, id: ids.note, type: .note, title: nil, body: "Remember the **kitchen** shelf")
            try seed.insertItem(db, id: ids.tagged, type: .image, title: "Sideboard")
            try seed.insertTag(db, item: ids.tagged, tag: "Mid Century")
            try seed.insertItem(db, id: ids.article, type: .article, title: "Housing")
            let htmlAsset = try seed.insertAsset(db, item: ids.article, role: .articleHtml, width: 0, height: 0, sha: html)
            try Self.cache(db, asset: htmlAsset, sha: html, at: Self.date(0))
            try db.execute(
                sql: "INSERT INTO reading_content (id, created_at, updated_at, seq, state, html_asset_id) VALUES (?, ?, ?, 1, 'available', ?)",
                arguments: [ids.article, seed.clock.now, seed.clock.now, htmlAsset])
            try seed.insertItem(db, id: ids.video, type: .video, title: "Restoration")
            let segments = try seed.insertAsset(db, item: ids.video, role: .transcript, width: 0, height: 0, sha: transcript)
            try Self.cache(db, asset: segments, sha: transcript, at: Self.date(0))
            try db.execute(
                sql: "INSERT INTO transcripts (id, created_at, updated_at, seq, state, segments_asset_id) VALUES (?, ?, ?, 1, 'available', ?)",
                arguments: [ids.video, seed.clock.now, seed.clock.now, segments])
        }
        return ids
    }

    /// Writes `text` into the blob folder; returns its sha256 name.
    private func seedFile(_ text: String) throws -> String {
        let data = Data(text.utf8)
        let sha = SHA256Hex.of(data)
        try data.write(to: seed.store.blobURL(sha256: sha))
        return sha
    }

    private nonisolated static func cache(_ db: Database, asset: EntityID, sha: String, at date: Date) throws {
        try db.execute(
            sql: "INSERT INTO local_asset_cache (asset_id, path, bytes, last_used_at) VALUES (?, ?, 1, ?)",
            arguments: [asset, "blobs/\(sha)", StoreDate.text(date)])
    }
}

import CryptoKit

private enum SHA256Hex {
    static func of(_ data: Data) -> String { SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() }
}

/// A `search` RPC that answers from `hits`, or fails with `failure`.
private final class FakeServer: ServerSearching, @unchecked Sendable {
    private let lock = NSLock()
    private var _hits: [ServerSearchHit] = []
    private var _failure: (any Error)?
    private var _requests: [ServerSearchRequest] = []

    var hits: [ServerSearchHit] {
        get { lock.withLock { _hits } }
        set { lock.withLock { _hits = newValue } }
    }
    var failure: (any Error)? {
        get { lock.withLock { _failure } }
        set { lock.withLock { _failure = newValue } }
    }
    var requests: [ServerSearchRequest] { lock.withLock { _requests } }

    func search(_ request: ServerSearchRequest) async throws -> ServerSearchResponse {
        let (hits, failure) = lock.withLock { () -> ([ServerSearchHit], (any Error)?) in
            _requests.append(request)
            return (_hits, _failure)
        }
        if let failure { throw failure }
        return ServerSearchResponse(results: hits)
    }
}

/// The library context of an offscreen window, for `SearchFeature`; renders the strip as the
/// library window does.
@MainActor
private final class BarHost {
    let context: LibraryContext
    private let app = AppModel(environment: nil)
    private var window: NSWindow?

    init(seed: LibrarySeed, browser: LibraryBrowser) {
        context = LibraryContext(app: app, library: seed.library, browser: browser)
    }

    /// Whether the library window shows the strip (`SearchFeature.accessory`).
    var shown: Bool { SearchFeature().accessory(context) != nil }

    /// Lays out the strip of `model` in a window; returns its size.
    func render(_ model: LibrarySearchModel) -> CGSize {
        let view = NSHostingView(rootView: SearchResultsBar(model: model, browser: context.browser))
        let window = NSWindow(
            contentRect: CGRect(x: 0, y: 0, width: 900, height: 60), styleMask: [.titled], backing: .buffered,
            defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = view
        view.layoutSubtreeIfNeeded()
        window.displayIfNeeded()
        self.window = window
        return view.fittingSize
    }
}
