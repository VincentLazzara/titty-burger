import CoreGraphics
import CryptoKit
import Foundation
import GRDB
import ImageIO
import Network
import WebKit
import XCTest

@testable import SaverCore

/// WP-4.2 (TEST-10, TEST-21): the reader. Offline, a prepared article shows its text and images
/// from the local cache; an article that is not prepared or not downloaded is not labeled ready;
/// scripts never run, and the reader loads nothing from the network. No server: a transport serves
/// the bytes of "uploaded" assets while the engine is online.
@MainActor
final class ReaderTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var served: ServedBlobs!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("reader-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        served = ServedBlobs()
        engine = try SyncEngine(
            store: store, transport: ServingTransport(blobs: served), platform: .ios, deviceName: "Test iPhone")
    }

    override func tearDown() async throws {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    // MARK: - TEST-10 / TEST-21: prepared content opens offline

    func testPreparedArticleShowsItsTextAndImagesOffline() async throws {
        let first = Self.png(width: 2, height: 3)
        let second = Self.png(width: 4, height: 5)
        let article = try await seedArticle(
            body: "<h2>Lamps</h2><p>Lamps glow at night.</p>{0}<p>Brass &amp; glass.</p>{1}",
            images: [first, second])
        await engine.setOnline(true)
        try await engine.downloadArticle(itemID: article.item)
        await engine.setOnline(false)

        let state = try await engine.readerState(itemID: article.item)
        XCTAssertEqual(state.label, .availableOffline)
        XCTAssertTrue(try XCTUnwrap(state.label).isReady)
        let status = try await engine.status(of: article.item)
        XCTAssertTrue(status.availableOffline, "the label agrees with the shared status derivation")
        let content = try XCTUnwrap(state.article)
        XCTAssertEqual(Set(content.images.keys), Set(article.images))
        XCTAssertEqual(content.missingImages, [])
        XCTAssertEqual(content.byline, "A. Writer")

        let reader = ReaderWebController()
        try await reader.load(ReaderPage.html(article: content, title: "All about lamps", style: .mac), images: content.images)
        let text = try await js("return document.body.innerText", in: reader, as: String.self)
        XCTAssertTrue(text?.contains("Lamps glow at night.") == true, text ?? "")
        XCTAssertTrue(text?.contains("Brass & glass.") == true)
        XCTAssertTrue(text?.contains("All about lamps") == true)
        XCTAssertTrue(text?.contains("A. Writer") == true)
        let column = try await js(
            "return getComputedStyle(document.querySelector('.reader-column')).maxWidth", in: reader, as: String.self)
        XCTAssertNotEqual(column, "none", "the policy's hash lets the page's own style apply")
        let sizes = try await js(
            "return Array.from(document.images).map(i => [i.complete ? 1 : 0, i.naturalWidth, i.naturalHeight])",
            in: reader, as: [[Int]].self)
        XCTAssertEqual(sizes, [[1, 2, 3], [1, 4, 5]], "both images decode from the local files")
        XCTAssertEqual(Set(reader.assets.served), Set(article.images))
        XCTAssertEqual(reader.assets.refused, [])
    }

    func testBookmarkMadeAvailableForReadingFollowsTheArticleRule() async throws {
        let plain = EntityID()
        try await save([(.items, Self.text(["id": plain.string, "type": "bookmark", "title": "Saved link", "captured_by": "extension"]))])
        let none = try await engine.readerState(itemID: plain)
        XCTAssertEqual(none, .none, "a bookmark without a reading copy has no reader")

        let bookmark = try await seedArticle(type: "bookmark", body: "<p>Read later.</p>{0}", images: [Self.png(width: 1, height: 1)])
        await engine.setOnline(true)
        try await engine.downloadArticle(itemID: bookmark.item)
        await engine.setOnline(false)
        let state = try await engine.readerState(itemID: bookmark.item)
        XCTAssertEqual(state.label, .availableOffline)
        XCTAssertEqual(state.article?.images.count, 1)
    }

    // MARK: - TEST-10: incomplete captures are not labeled ready

    func testArticleThatIsNotPreparedIsNotLabeledReady() async throws {
        let saved = try await seedArticle(state: "link_saved", body: nil, images: [])
        let linkSaved = try await engine.readerState(itemID: saved.item)
        XCTAssertEqual(linkSaved.label, .linkSaved)
        XCTAssertNil(linkSaved.article)

        let preparing = try await seedArticle(state: "preparing", body: nil, images: [])
        let preparingState = try await engine.readerState(itemID: preparing.item)
        XCTAssertEqual(preparingState.label, .preparing)
        let preparingStatus = try await engine.status(of: preparing.item)
        XCTAssertFalse(preparingStatus.availableOffline)

        let unsupported = try await seedArticle(
            state: "unsupported", body: nil, images: [], error: "Saver cannot archive this kind of page.")
        let unsupportedState = try await engine.readerState(itemID: unsupported.item)
        XCTAssertEqual(
            unsupportedState.label,
            .couldNotArchive(reason: "Saver cannot archive this kind of page.", canRetry: false, retrying: false))

        let pulledBeforeItsRow = EntityID()
        try await save([(.items, Self.text(["id": pulledBeforeItsRow.string, "type": "article", "captured_by": "extension"]))])
        let early = try await engine.readerState(itemID: pulledBeforeItsRow)
        XCTAssertEqual(early.label, .linkSaved)
        for state in [linkSaved, preparingState, unsupportedState, early] {
            XCTAssertFalse(state.label?.isReady ?? true)
        }
    }

    func testFailedArchiveOffersRetryOnce() async throws {
        let failed = try await seedArticle(
            state: "failed", body: nil, images: [], error: "The page could not be downloaded. Open it in Firefox and save again.")
        let model = ReaderModel(itemID: failed.item, engine: engine)
        model.reload()
        try await eventually { model.label != nil }
        XCTAssertEqual(
            model.label,
            .couldNotArchive(
                reason: "The page could not be downloaded. Open it in Firefox and save again.", canRetry: true,
                retrying: false))
        await model.retry()
        await model.retry()
        let reruns = try await store.pool.read { db in
            try OutboxEntry.filter(Column("op") == OutboxOp.rerun).fetchAll(db)
        }
        XCTAssertEqual(reruns.count, 1, "one rerun op waits per job")
        XCTAssertEqual(reruns.first?.fields["kind"], .string("archive"))
        model.reload()
        try await eventually {
            if case .couldNotArchive(_, _, true)? = model.label { true } else { false }
        }
    }

    // MARK: - TEST-21: anything not downloaded needs a connection

    func testArticleNotDownloadedNeedsAConnectionOffline() async throws {
        let image = Self.png(width: 3, height: 3)
        let article = try await seedArticle(body: "<p>Not here yet.</p>{0}", images: [image])
        await engine.setOnline(false)
        let offline = try await engine.readerState(itemID: article.item)
        XCTAssertEqual(offline.label, .needsConnection)
        XCTAssertNil(offline.article)
        XCTAssertTrue(offline.canDownload)
        do {
            try await engine.downloadArticle(itemID: article.item)
            XCTFail("offline, the download stops")
        } catch let error as FetchNowError {
            XCTAssertEqual(error, .interrupted(.offline))
        }
        let stillOffline = try await engine.readerState(itemID: article.item)
        XCTAssertNil(stillOffline.article, "nothing was downloaded offline")

        await engine.setOnline(true)
        let online = try await engine.readerState(itemID: article.item)
        XCTAssertEqual(online.label, .downloading)
    }

    func testArticleWithAnImageMissingIsNotReady() async throws {
        let kept = Self.png(width: 2, height: 2)
        let lost = Self.png(width: 6, height: 6)
        let article = try await seedArticle(body: "<p>Half here.</p>{0}{1}", images: [kept, lost], serve: [true, false])
        await engine.setOnline(true)
        try await engine.downloadArticle(itemID: article.item)
        await engine.setOnline(false)

        let state = try await engine.readerState(itemID: article.item)
        XCTAssertEqual(state.label, .needsConnection, "an image that is not here keeps the article from being ready")
        let content = try XCTUnwrap(state.article, "the text shows while an image is missing")
        XCTAssertEqual(Set(content.images.keys), [article.images[0]])
        XCTAssertEqual(content.missingImages, [article.images[1]])

        let reader = ReaderWebController()
        try await reader.load(ReaderPage.html(article: content, title: "Half", style: .dynamicType), images: content.images)
        let sizes = try await js(
            "return Array.from(document.images).map(i => i.naturalWidth)", in: reader, as: [Int].self)
        XCTAssertEqual(sizes, [2, 0])
        XCTAssertEqual(reader.assets.refused, ["saver-asset://\(article.images[1].string)"])
    }

    func testFailedArchiveFileOffersRetry() async throws {
        let article = try await seedArticle(body: "<p>Text.</p>{0}", images: [Self.png(width: 1, height: 1)])
        try await store.pool.write { db in
            try db.execute(sql: "UPDATE assets SET state = 'failed' WHERE id = ?", arguments: [article.images[0]])
        }
        let state = try await engine.readerState(itemID: article.item)
        XCTAssertEqual(state.label, .couldNotArchive(reason: nil, canRetry: true, retrying: false))
    }

    // MARK: - Scripts never run, nothing loads from the network

    func testSanitizerKeepsTheArticleAndRemovesActiveContent() throws {
        let image = EntityID()
        let hostile = """
            <h2 class="x" id="y" style="color:red">Title</h2><p onclick="alert(1)">Text &amp; more &copy; 1 < 2</p>\
            <script>document.title='pwned'</script><SCRIPT SRC=//evil.example/x.js></SCRIPT>\
            <style>body{background:url(https://evil.example/bg)}</style>\
            <img src="saver-asset://\(image.string.uppercased())" alt="a &amp; b" onerror="alert(1)" srcset="https://evil.example/2x 2x">\
            <img src="https://evil.example/pixel.png"><img src=x onerror=alert(1)><img src="data:image/png;base64,AAAA">\
            <a href="javascript:alert(1)">bad</a><a href="java&#x09;script:alert(1)">tab</a>\
            <a href="  JAVASCRIPT:alert(1)">case</a><a href="https://example.com/a?b=1&amp;c=2" target="_blank">good</a>\
            <a href="mailto:me@example.com">mail</a><a href="data:text/html,<script>alert(1)</script>">data</a>\
            <svg onload="alert(1)"><text>svg text</text></svg><math><mi>x</mi></math>\
            <iframe srcdoc="<script>alert(1)</script>" src="https://evil.example"></iframe>\
            <object data="https://evil.example/x.swf"></object><embed src="https://evil.example/x">\
            <form action="https://evil.example"><input autofocus onfocus="alert(1)"><button>Go</button></form>\
            <base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example">\
            <link rel="prefetch" href="https://evil.example/next"><!-- --><script>alert(1)</script> -->\
            <scr<script>ipt>alert(1)</script><ol start="3" type="a"><li>three</li></ol>\
            <table><tr><th scope="col" colspan="2" width="9">h</th><td rowspan="x">d</td></tr></table>\
            <time datetime="2026-10-12">today</time></div></article></body></html><p>open
            """
        let clean = ArticleSanitizer.sanitize(hostile)
        for forbidden in [
            "<script", "</script", "onerror", "onclick", "onload", "onfocus", "javascript", "JAVASCRIPT", "evil.example",
            "<style", "<svg", "<math", "<iframe", "<object", "<embed", "<form", "<input", "<base", "<meta", "<link",
            "srcset", "style=", "class=", "id=", "target=", "data:", "width=", "type=", "pwned", "<!--",
        ] {
            XCTAssertFalse(clean.contains(forbidden), "\(forbidden) must go: \(clean)")
        }
        XCTAssertTrue(clean.hasPrefix("<h2>Title</h2><p>Text &amp; more &copy; 1 &lt; 2</p>"), clean)
        XCTAssertTrue(clean.contains("<img src=\"saver-asset://\(image.string)\" alt=\"a &amp; b\">"), clean)
        XCTAssertEqual(clean.components(separatedBy: "<img").count - 1, 1, "only the saver-asset image stays")
        XCTAssertTrue(
            clean.contains("<a href=\"https://example.com/a?b=1&amp;c=2\" rel=\"noopener noreferrer\">good</a>"), clean)
        XCTAssertTrue(clean.contains("<a href=\"mailto:me@example.com\" rel=\"noopener noreferrer\">mail</a>"))
        XCTAssertTrue(clean.contains("<a>bad</a><a>tab</a><a>case</a>"), clean)
        XCTAssertFalse(clean.contains("svg text"), "foreign content goes with its element")
        XCTAssertTrue(clean.contains("<ol start=\"3\"><li>three</li></ol>"), clean)
        XCTAssertTrue(clean.contains("<th colspan=\"2\" scope=\"col\">h</th><td>d</td>"), clean)
        XCTAssertTrue(clean.contains("<time datetime=\"2026-10-12\">today</time>"))
        XCTAssertTrue(clean.hasSuffix("<p>open</p>"), "unclosed elements close; stray end tags go: \(clean)")
        XCTAssertFalse(clean.contains("</article>") || clean.contains("</body>") || clean.contains("</div>"))
        XCTAssertEqual(ArticleSanitizer.sanitize(clean), clean, "a second pass changes nothing")
    }

    func testScriptsNeverRunAndNothingLoadsFromTheNetwork() async throws {
        let listener = try await ConnectionCounter.start()
        defer { listener.stop() }
        let base = "http://127.0.0.1:\(listener.port)"
        // Not sanitized: the web view itself must refuse scripts and loads.
        let hostile = ReaderArticle(
            htmlAssetID: EntityID(),
            fragment: """
                <p id="text">Plain text</p>
                <script>document.title = 'pwned'; document.body.dataset.ran = '1';</script>
                <img src="saver-asset://\(EntityID().string)" onerror="document.title = 'pwned-onerror'">
                <img src="\(base)/pixel.png">
                <link rel="stylesheet" href="\(base)/style.css">
                <iframe src="\(base)/frame"></iframe>
                <object data="\(base)/object"></object>
                <video src="\(base)/clip.mp4" autoplay></video>
                <meta http-equiv="refresh" content="0;url=\(base)/refresh">
                <form action="\(base)/form" method="post"><input name="q" value="x"></form>
                <a id="link" href="\(base)/link">link</a>
                """,
            images: [:], missingImages: [], byline: nil, wordCount: nil)
        var opened: [URL] = []
        let reader = ReaderWebController(openExternal: { opened.append($0) })
        try await reader.load(ReaderPage.html(article: hostile, title: "Reader test", style: .mac), images: [:])
        try await Task.sleep(for: .milliseconds(1500))

        let title = try await js("return document.title", in: reader, as: String.self)
        XCTAssertEqual(title, "Reader test", "no page script ran")
        let ran = try await js("return document.body.dataset.ran ?? 'no'", in: reader, as: String.self)
        XCTAssertEqual(ran, "no")
        XCTAssertEqual(listener.connections, 0, "the reader opened no network connection")
        XCTAssertEqual(reader.refusedNavigations.map(\.absoluteString), ["\(base)/refresh"], "the refresh is refused")

        // Without the page's content security policy, the web view settings alone still refuse
        // the script (JavaScript off) and the loads (content rule list, navigation policy).
        let bare = "<!DOCTYPE html><html><head><title>Reader test</title></head><body>\(hostile.fragment)</body></html>"
        let second = ReaderWebController()
        try await second.load(bare, images: [:])
        try await Task.sleep(for: .milliseconds(1500))
        let bareTitle = try await js("return document.title", in: second, as: String.self)
        XCTAssertEqual(bareTitle, "Reader test")
        XCTAssertEqual(listener.connections, 0, "\(listener.requestLines)")

        // A tapped link opens outside the reader. WebKit preconnects to the link's host while it
        // asks the policy (checked: one TCP connection), but no request is sent from the reader.
        _ = try await js("document.getElementById('link').click(); return 1", in: reader, as: Int.self)
        try await eventually { !opened.isEmpty }
        XCTAssertEqual(opened.map(\.absoluteString), ["\(base)/link"])
        try await Task.sleep(for: .milliseconds(500))
        XCTAssertEqual(listener.requestLines, [], "no request reached the server")

        // Control: a default web view runs the same page's script and requests from the listener.
        let plain = WKWebView()
        try await PageLoader.load(bare, in: plain)
        try await eventually { !listener.requestLines.isEmpty }
        let plainTitle = try await AdapterBridge.call("return document.title", in: plain, world: .defaultClient, as: String.self)
        XCTAssertTrue(plainTitle?.hasPrefix("pwned") == true, "the page is hostile without the reader's configuration")
    }

    func testHandlerServesOnlyImagesOfTheOpenArticle() async throws {
        let other = try await seedArticle(body: "<p>Other.</p>{0}", images: [Self.png(width: 7, height: 7)])
        let svgID = EntityID()
        let article = try await seedArticle(
            body: "<p>Mine.</p>{0}<img src=\"saver-asset://\(other.images[0].string)\"><img src=\"saver-asset://\(svgID.string)\">",
            images: [Self.png(width: 1, height: 2)])
        try await addAsset(
            id: svgID, item: article.item, role: .articleImage, mime: "image/svg+xml",
            data: Data("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>".utf8))
        await engine.setOnline(true)
        try await engine.downloadArticle(itemID: other.item)
        try await engine.downloadArticle(itemID: article.item)
        await engine.setOnline(false)

        let state = try await engine.readerState(itemID: article.item)
        let content = try XCTUnwrap(state.article)
        XCTAssertEqual(Set(content.images.keys), [article.images[0]])
        XCTAssertEqual(content.missingImages, [other.images[0], svgID], "another item's image and an SVG are not served")
        let reader = ReaderWebController()
        try await reader.load(ReaderPage.html(article: content, title: "Mine", style: .mac), images: content.images)
        let sizes = try await js("return Array.from(document.images).map(i => i.naturalWidth)", in: reader, as: [Int].self)
        XCTAssertEqual(sizes, [1, 0, 0])
        XCTAssertEqual(reader.assets.served, [article.images[0]])
    }

    func testPageHasAStrictContentSecurityPolicy() throws {
        let article = ReaderArticle(
            htmlAssetID: EntityID(), fragment: "<p>x</p>", images: [:], missingImages: [], byline: "<b>me</b>",
            wordCount: 1)
        for style in [ReaderPage.Style.mac, .dynamicType] {
            let page = ReaderPage.html(article: article, title: "A <title> & \"quotes\"", style: style)
            let css = ReaderPage.stylesheet(style)
            let hash = Data(SHA256.hash(data: Data(css.utf8))).base64EncodedString()
            let policy = ReaderPage.contentSecurityPolicy(style: style)
            XCTAssertEqual(
                policy,
                "default-src 'none'; img-src saver-asset:; style-src 'sha256-\(hash)'; script-src 'none'; base-uri 'none'; form-action 'none'")
            XCTAssertTrue(page.contains("<meta http-equiv=\"Content-Security-Policy\" content=\"\(policy)\">"))
            XCTAssertTrue(page.contains("<style>\(css)</style>"))
            XCTAssertTrue(page.contains("<h1 class=\"reader-title\">A &lt;title&gt; &amp; &quot;quotes&quot;</h1>"))
            XCTAssertTrue(page.contains("<p class=\"reader-byline\">&lt;b&gt;me&lt;/b&gt;</p>"))
        }
    }

    // MARK: - The model follows the store

    func testModelTurnsPreparingIntoTheArticleAndDownloadsIt() async throws {
        let image = Self.png(width: 5, height: 4)
        let article = try await seedArticle(state: "preparing", body: nil, images: [])
        await engine.setOnline(true)
        let model = ReaderModel(itemID: article.item, engine: engine)
        model.start()
        defer { model.stop() }
        try await eventually { model.label == .preparing }
        XCTAssertNil(model.article)

        // The archive job finishes on the server; a pull brings the rows.
        let html = EntityID()
        let imageID = EntityID()
        let fragment = "<p>Ready now.</p><img src=\"saver-asset://\(imageID.string)\" alt=\"\">"
        try await addAsset(id: imageID, item: article.item, role: .articleImage, mime: "image/png", data: image)
        try await addAsset(id: html, item: article.item, role: .articleHtml, mime: "text/html", data: Data(fragment.utf8))
        try await save([
            (.readingContent, Self.text(["id": article.item.string, "state": "available", "html_asset_id": html.string]))
        ])
        try await eventually { model.label == .availableOffline }
        XCTAssertEqual(model.article?.images.keys.first, imageID)
        XCTAssertFalse(model.downloading)
    }

    // MARK: - Seeding

    private struct Seeded {
        var item: EntityID
        var images: [EntityID]
    }

    /// An archived article as a pull writes it: the item, `article_image` and `article_html` assets
    /// (made by the worker, `uploaded`) and `reading_content`. `{n}` in `body` is image n. The
    /// server has the bytes of each image whose `serve` entry is true, and of the HTML.
    private func seedArticle(
        type: String = "article", state: String = "available", body: String?, images: [Data], serve: [Bool]? = nil,
        error: String? = nil
    ) async throws -> Seeded {
        let item = EntityID()
        try await save([
            (.items, Self.text([
                "id": item.string, "type": type, "title": "All about lamps", "captured_by": "extension",
                "source_url": "https://news.example/lamps",
            ]))
        ])
        var ids: [EntityID] = []
        for (index, data) in images.enumerated() {
            let id = EntityID()
            try await addAsset(id: id, item: item, role: .articleImage, mime: "image/png", data: data, serve: serve?[index] ?? true)
            ids.append(id)
        }
        var reading = ["id": item.string, "state": state, "byline": "A. Writer"]
        if let error { reading["error"] = error }
        if let body {
            var fragment = body
            for (index, id) in ids.enumerated() {
                fragment = fragment.replacingOccurrences(of: "{\(index)}", with: "<img src=\"saver-asset://\(id.string)\" alt=\"\">")
            }
            let html = EntityID()
            try await addAsset(id: html, item: item, role: .articleHtml, mime: "text/html", data: Data(fragment.utf8))
            reading["html_asset_id"] = html.string
        }
        try await save([(.readingContent, Self.text(reading).merging(["word_count": .number(4)]) { $1 })])
        return Seeded(item: item, images: ids)
    }

    private func addAsset(
        id: EntityID, item: EntityID, role: AssetRole, mime: String, data: Data, serve: Bool = true
    ) async throws {
        let hash = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        if serve { served.put(data) }
        let row = Self.text([
            "id": id.string, "item_id": item.string, "role": role.rawValue, "acquisition": "worker", "mime": mime,
            "sha256": hash, "bucket": role.bucket.rawValue, "storage_path": "\(store.userID.string)/\(hash)",
            "state": "uploaded",
        ]).merging(["bytes": .number(Double(data.count))]) { $1 }
        try await save([(.assets, row)])
    }

    private func save(_ rows: [(SyncEntity, JSONMap)]) async throws {
        try await store.pool.write { db in
            for (entity, row) in rows { try RowCodec.save(entity, row: row, in: db, now: Date()) }
        }
    }

    private static func text(_ fields: [String: String]) -> JSONMap { fields.mapValues { .string($0) } }

    /// A solid PNG of the given size.
    static func png(width: Int, height: Int) -> Data {
        let context = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        context.setFillColor(red: 0.8, green: 0.4, blue: 0.1, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let data = NSMutableData()
        let destination = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil)!
        CGImageDestinationAddImage(destination, context.makeImage()!, nil)
        CGImageDestinationFinalize(destination)
        return data as Data
    }

    // MARK: - Helpers

    /// Runs `body` as an async function in the host's own world (page scripts are off).
    private func js<T: Sendable>(_ body: String, in reader: ReaderWebController, as type: T.Type) async throws -> T? {
        try await AdapterBridge.call(body, in: reader.webView, world: .defaultClient, as: type)
    }

    private func eventually(
        timeout: Duration = .seconds(10), file: StaticString = #filePath, line: UInt = #line,
        _ condition: () -> Bool
    ) async throws {
        let deadline = ContinuousClock.now + timeout
        while !condition() {
            guard ContinuousClock.now < deadline else {
                XCTFail("condition not met in time", file: file, line: line)
                return
            }
            try await Task.sleep(for: .milliseconds(50))
        }
    }
}

/// A TCP listener on 127.0.0.1 that counts connections and answers none.
final class ConnectionCounter: @unchecked Sendable {
    private let listener: NWListener
    private let lock = NSLock()
    private var count = 0
    private var requests: [String] = []
    private(set) var port: UInt16 = 0

    private init() throws {
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: parameters)
    }

    var connections: Int { lock.withLock { count } }
    /// The first line of each request received.
    var requestLines: [String] { lock.withLock { requests } }

    static func start() async throws -> ConnectionCounter {
        let counter = try ConnectionCounter()
        let listener = counter.listener
        listener.newConnectionHandler = { [weak counter] connection in
            guard let counter else { return connection.cancel() }
            counter.lock.withLock { counter.count += 1 }
            connection.start(queue: DispatchQueue(label: "reader-tests.connection"))
            connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { data, _, _, _ in
                if let data, !data.isEmpty {
                    let line = String(decoding: data, as: UTF8.self).split(separator: "\r\n").first.map(String.init)
                    counter.lock.withLock { counter.requests.append(line ?? "") }
                }
                connection.cancel()
            }
        }
        counter.port = try await withCheckedThrowingContinuation { continuation in
            let once = Once()
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready: once.run { continuation.resume(returning: listener.port?.rawValue ?? 0) }
                case let .failed(error): once.run { continuation.resume(throwing: error) }
                default: break
                }
            }
            listener.start(queue: DispatchQueue(label: "reader-tests.listener"))
        }
        return counter
    }

    func stop() { listener.cancel() }
}

private final class Once: @unchecked Sendable {
    private let lock = NSLock()
    private var done = false

    func run(_ body: () -> Void) {
        let first = lock.withLock { () -> Bool in
            defer { done = true }
            return !done
        }
        if first { body() }
    }
}
