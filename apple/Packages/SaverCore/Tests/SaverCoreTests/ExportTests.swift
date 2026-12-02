import CryptoKit
import Foundation
import GRDB
import XCTest

@testable import SaverCore

/// Export to a folder (WP-2.10, TEST-23): item folders with source files, `item.json`, `note.md`
/// and `index.md`; download first; the export report; names; cancel. No server: a transport
/// serves the bytes of "uploaded" assets.
final class ExportTests: XCTestCase {
    private var root: URL!
    private var output: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var served: ServedBlobs!
    private let clock = TestClock()
    /// 2026-09-30 10:00 UTC.
    private let now = Date(timeIntervalSince1970: 1_790_762_400)
    private var utc: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        return calendar
    }

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("export-\(UUID().uuidString)")
        output = root.appendingPathComponent("out", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        store = try LocalStore.open(container: StoreContainer(rootURL: root.appendingPathComponent("container")), userID: EntityID())
        served = ServedBlobs()
        clock.set(now)
        let clock = clock
        engine = try SyncEngine(
            store: store, transport: ServingTransport(blobs: served), platform: .mac, deviceName: "Test Mac",
            clock: { clock.now })
    }

    override func tearDown() async throws {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    private var exporter: LibraryExporter {
        let clock = clock
        return LibraryExporter(engine: engine, calendar: utc, now: { clock.now })
    }

    // MARK: - TEST-23

    func testCollectionExportHasOriginalsNotesSourcesTagsAndCollectionsButNoThumbnails() async throws {
        let apartment = try await engine.createCollection(name: "Apartment")
        let lighting = try await engine.createCollection(name: "Lighting", parentID: apartment)

        let snipShot = Data("snip screenshot bytes".utf8)
        let snipThumb = Data("snip thumbnail".utf8)
        let snip = try await capture(
            text(["type": "snip", "title": "Lamp detail", "source_url": "https://shop.example/lamp",
             "source_title": "Brass lamp - Shop", "source_domain": "shop.example"]),
            assets: [(.screenshot, .screenshot, "image/png", snipShot), (.thumbnail, .screenshot, "image/jpeg", snipThumb)],
            note: "Matches the hallway.")

        let pdf = Data("%PDF-1.7 floor plan".utf8)
        let file = try await capture(
            text(["type": "file", "title": "floor-plan.pdf", "captured_by": "import"]),
            assets: [(.original, .import, "application/pdf", pdf)])

        let original = Data("full size jpeg bytes".utf8)
        let thumb = Data("image thumbnail".utf8)
        let polished = Data("polished card png".utf8)
        let image = try await capture(
            text(["type": "image", "title": "Red lamp", "source_url": "https://blog.example/post",
             "source_title": "Lamps I like", "source_domain": "blog.example"]),
            assets: [
                (.original, .pageLocal, "image/jpeg", original), (.thumbnail, .pageLocal, "image/jpeg", thumb),
                (.polished, .worker, "image/png", polished),
            ],
            note: "# Red lamp\n\nAsk about the *brass* version.")
        try await engine.updateTags(itemIDs: [image], add: ["Lamp", "Brass"], remove: [])

        let outside = try await capture(text(["type": "image", "title": "Not in the collection"]), assets: [])
        try await engine.updateCollections(itemID: snip, add: [apartment], remove: [])
        try await engine.updateCollections(itemID: file, add: [apartment], remove: [])
        try await engine.updateCollections(itemID: image, add: [lighting], remove: [])

        let report = try await exporter.export(.collection(apartment), into: output)

        XCTAssertTrue(report.isComplete)
        XCTAssertEqual(report.folder.lastPathComponent, "Saver Export 2026-09-30")
        XCTAssertEqual(Set(report.items.map(\.itemID)), [snip, file, image], "the subcollection's items are included")
        XCTAssertFalse(report.items.contains { $0.itemID == outside })

        let index = try text(report.folder, "index.md")
        XCTAssertTrue(index.contains("Collection \"Apartment\" and its subcollections"))
        XCTAssertTrue(index.contains("Every file was exported."))
        XCTAssertTrue(index.contains("Polished images: not included."))

        // Snip: the screenshot, labeled by its name and its role.
        let snipFolder = try folder(report, snip)
        XCTAssertEqual(snipFolder.lastPathComponent, "2026-09-30-lamp-detail")
        XCTAssertEqual(try Data(contentsOf: snipFolder.appendingPathComponent("screenshot.png")), snipShot)
        XCTAssertEqual(try text(snipFolder, "note.md"), "Matches the hallway.\n")
        let snipJSON = try manifest(snipFolder)
        XCTAssertEqual(snipJSON["schema_version"] as? Int, 1)
        XCTAssertEqual(snipJSON["type"] as? String, "snip")
        let source = try XCTUnwrap(snipJSON["source"] as? [String: Any])
        XCTAssertEqual(source["url"] as? String, "https://shop.example/lamp")
        XCTAssertEqual(source["title"] as? String, "Brass lamp - Shop")
        XCTAssertEqual(source["domain"] as? String, "shop.example")
        XCTAssertEqual(try assets(snipJSON).map { $0["role"] as? String }, ["screenshot"], "no thumbnail entry")
        XCTAssertEqual(try assets(snipJSON).first?["file"] as? String, "screenshot.png")
        XCTAssertEqual(try assets(snipJSON).first?["acquisition"] as? String, "screenshot")
        XCTAssertEqual((snipJSON["collections"] as? [[String: Any]])?.map { $0["name"] as? String }, ["Apartment"])

        // Imported file: keeps its own name.
        let fileFolder = try folder(report, file)
        XCTAssertEqual(try Data(contentsOf: fileFolder.appendingPathComponent("floor-plan.pdf")), pdf)
        XCTAssertFalse(FileManager.default.fileExists(atPath: fileFolder.appendingPathComponent("note.md").path))
        XCTAssertEqual(try manifest(fileFolder)["captured_by"] as? String, "import")

        // Image original with tags, collection context and note.
        let imageFolder = try folder(report, image)
        XCTAssertEqual(try Data(contentsOf: imageFolder.appendingPathComponent("original.jpg")), original)
        XCTAssertEqual(try text(imageFolder, "note.md"), "# Red lamp\n\nAsk about the *brass* version.\n")
        let imageJSON = try manifest(imageFolder)
        XCTAssertEqual(imageJSON["tags"] as? [String], ["Lamp", "Brass"])
        let collection = try XCTUnwrap((imageJSON["collections"] as? [[String: Any]])?.first)
        XCTAssertEqual(collection["name"] as? String, "Lighting")
        XCTAssertEqual(collection["parent_name"] as? String, "Apartment")
        XCTAssertEqual(collection["parent_id"] as? String, apartment.string)
        let note = try XCTUnwrap(imageJSON["note"] as? [String: Any])
        XCTAssertEqual(note["file"] as? String, "note.md")
        XCTAssertEqual(note["conflict"] as? Bool, false)
        let originalEntry = try XCTUnwrap(try assets(imageJSON).first)
        XCTAssertEqual(originalEntry["role"] as? String, "original")
        XCTAssertEqual(originalEntry["acquisition"] as? String, "page_local")
        XCTAssertEqual(originalEntry["sha256"] as? String, sha(original))
        XCTAssertEqual(try assets(imageJSON).count, 1, "polished only when chosen; never a thumbnail")

        XCTAssertFalse(FileManager.default.fileExists(atPath: imageFolder.appendingPathComponent("polished").path))
        try assertNoFile(in: report.folder, matching: [snipThumb, thumb, polished])

        // Polished when chosen: in `polished/`, labeled, beside the original that it does not replace.
        let withPolished = try await exporter.export(
            .collection(apartment), into: output, options: ExportOptions(includePolished: true))
        XCTAssertEqual(withPolished.folder.lastPathComponent, "Saver Export 2026-09-30 2")
        let polishedFolder = try folder(withPolished, image)
        XCTAssertEqual(try Data(contentsOf: polishedFolder.appendingPathComponent("polished/polished.png")), polished)
        XCTAssertEqual(try Data(contentsOf: polishedFolder.appendingPathComponent("original.jpg")), original)
        let roles = try assets(try manifest(polishedFolder)).map { "\($0["role"] as? String ?? "")=\($0["file"] as? String ?? "")" }
        XCTAssertEqual(roles, ["original=original.jpg", "polished=polished/polished.png"])
        XCTAssertTrue(try text(withPolished.folder, "index.md").contains("Polished images: included"))
        try assertNoFile(in: withPolished.folder, matching: [snipThumb, thumb])
    }

    // MARK: - Download first and the report

    func testMissingOriginalsDownloadFirstAndUnavailableFilesAreReported() async throws {
        let phone = EntityID()
        try await save([(.devices, text(["id": phone.string, "platform": "ios", "name": "Vince's iPhone"]))])
        let remoteBytes = Data(repeating: 7, count: 300_000)
        let remote = try await peerItem("Remote photo", bytes: remoteBytes, state: .uploaded, device: phone)
        served.put(remoteBytes)
        let waiting = try await peerItem("Still on the phone", bytes: Data("w".utf8), state: .pendingUpload, device: phone)
        let lost = try await peerItem("Lost upload", bytes: Data("l".utf8), state: .failed, device: phone)
        let gone = try await peerItem("Gone from server", bytes: Data("g".utf8), state: .uploaded, device: phone)

        let updates = ProgressLog()
        let report = try await exporter.export(
            .items([remote.item, waiting.item, lost.item, gone.item]), into: output, name: "Phone things",
            progress: { updates.append($0) })

        XCTAssertEqual(report.folder.lastPathComponent, "Phone things")
        XCTAssertEqual(report.items.map(\.itemID), [remote.item, waiting.item, lost.item, gone.item], "selection order")
        let remoteFolder = try folder(report, remote.item)
        XCTAssertEqual(try Data(contentsOf: remoteFolder.appendingPathComponent("original.jpg")), remoteBytes)
        let localAfter = try await engine.hasLocalBytes(assetID: remote.asset)
        XCTAssertTrue(localAfter, "the export downloaded the original into the cache first")
        XCTAssertTrue(
            updates.all.contains { $0.downloadingAsset == remote.asset && $0.bytesReceived == Int64(remoteBytes.count / 2) },
            "download progress is reported while the bytes arrive, not only at the end")
        XCTAssertTrue(
            updates.all.contains { $0.downloadingAsset == remote.asset && $0.bytesReceived == Int64(remoteBytes.count) },
            "download progress is reported")
        XCTAssertEqual(updates.all.last, ExportProgress(itemsTotal: 4, itemsDone: 4))
        XCTAssertEqual(updates.all.last?.fractionCompleted, 1)

        let missing = Dictionary(uniqueKeysWithValues: report.unavailable.map { ($0.itemID, $0) })
        XCTAssertEqual(missing.count, 3)
        XCTAssertEqual(missing[waiting.item]?.reason, .notUploadedYet)
        XCTAssertEqual(missing[waiting.item]?.deviceName, "Vince's iPhone")
        XCTAssertEqual(missing[lost.item]?.reason, .uploadFailed)
        XCTAssertEqual(missing[gone.item]?.reason, .downloadFailed)
        XCTAssertEqual(missing[gone.item]?.role, .original)
        XCTAssertFalse(report.isComplete)

        let waitingJSON = try manifest(try folder(report, waiting.item))
        XCTAssertEqual(try assets(waitingJSON).first?["unavailable"] as? String, "not_uploaded_yet")
        XCTAssertNil(try assets(waitingJSON).first?["file"])
        XCTAssertEqual(try assets(waitingJSON).first?["origin_device"] as? String, "Vince's iPhone")

        let index = try text(report.folder, "index.md")
        XCTAssertTrue(index.contains("3 files were not exported"))
        XCTAssertTrue(index.contains("Not uploaded yet from \"Vince's iPhone\""))
        XCTAssertTrue(index.contains("Could not be uploaded from \"Vince's iPhone\""))
        XCTAssertTrue(index.contains("The download failed."))

        // Offline: nothing downloads, the export still finishes and says why.
        let offlineBytes = Data("offline".utf8)
        let offline = try await peerItem("Needs network", bytes: offlineBytes, state: .uploaded, device: phone)
        served.put(offlineBytes)
        await engine.setOnline(false)
        let offlineReport = try await exporter.export(.items([offline.item]), into: output)
        XCTAssertEqual(offlineReport.unavailable.map(\.reason), [.offline])
        XCTAssertTrue(try text(offlineReport.folder, "index.md").contains("no network connection"))
    }

    // MARK: - Article and transcript

    func testArticleWithImagesAndTranscriptAsTextAndVTT() async throws {
        let first = EntityID()
        let second = EntityID()
        let orphan = EntityID()
        let html = EntityID()
        let fragment = """
            <h1>Lamps</h1><p>Intro &amp; more</p>\
            <img src="saver-asset://\(first.string)" alt="one"><p>Text</p>\
            <img src="saver-asset://\(second.string)" alt="two"><img src="saver-asset://\(first.string)" alt="again">
            """
        let firstBytes = Data("first jpeg".utf8)
        let secondBytes = Data("second png".utf8)
        let orphanBytes = Data("orphan from an earlier archive".utf8)
        let article = try await capture(
            text(["type": "article", "title": "All about lamps", "source_url": "https://news.example/lamps"]),
            withIDs: [
                (.articleImage, .worker, "image/jpeg", firstBytes, first), (.articleImage, .worker, "image/png", secondBytes, second),
                (.articleImage, .worker, "image/jpeg", orphanBytes, orphan),
                (.articleHtml, .worker, "text/html", Data(fragment.utf8), html),
            ])
        try await engine.write(
            .readingContent, id: article,
            fields: text(["state": "available", "html_asset_id": html.string, "byline": "A. Writer"]).merging(["word_count": .number(3)]) { $1 })

        let segments = EntityID()
        let transcriptJSON = """
            {"version": 1, "source": "captions", "language": "en", "segments": [
              {"start": 1.2, "end": 3.36, "text": "All right, so here we are"},
              {"start": 3.4, "end": 3725.5, "text": "A long --> pause"},
              {"start": 3725.5, "end": 3726, "text": "Fish & chips <3 them"}]}
            """
        let video = try await capture(
            text(["type": "video", "title": "Lamp repair", "source_url": "https://video.example/watch?v=1"]),
            withIDs: [(.transcript, .worker, "application/json", Data(transcriptJSON.utf8), segments)])
        try await engine.write(
            .transcripts, id: video,
            fields: text(["state": "available", "segments_asset_id": segments.string, "source": "captions", "language": "en"]))

        let report = try await exporter.export(.library, into: output)
        XCTAssertTrue(report.isComplete)

        let articleFolder = try folder(report, article)
        let page = try text(articleFolder, "article.html")
        XCTAssertTrue(page.hasPrefix("<!DOCTYPE html>"))
        XCTAssertTrue(page.contains("<title>All about lamps</title>"))
        XCTAssertTrue(page.contains(#"<img src="images/001.jpg" alt="one">"#))
        XCTAssertTrue(page.contains(#"<img src="images/002.png" alt="two">"#))
        XCTAssertTrue(page.contains(#"<img src="images/001.jpg" alt="again">"#))
        XCTAssertFalse(page.contains("saver-asset:"))
        XCTAssertEqual(try Data(contentsOf: articleFolder.appendingPathComponent("images/001.jpg")), firstBytes)
        XCTAssertEqual(try Data(contentsOf: articleFolder.appendingPathComponent("images/002.png")), secondBytes)
        try assertNoFile(in: report.folder, matching: [orphanBytes])
        let articleJSON = try manifest(articleFolder)
        let reading = try XCTUnwrap(articleJSON["reading"] as? [String: Any])
        XCTAssertEqual(reading["file"] as? String, "article.html")
        XCTAssertEqual(reading["byline"] as? String, "A. Writer")
        XCTAssertEqual(
            try assets(articleJSON).map { $0["role"] as? String ?? "" },
            ["article_html", "article_image", "article_image"], "only the images the current HTML names")

        let videoFolder = try folder(report, video)
        XCTAssertEqual(
            try text(videoFolder, "transcript.txt"), "All right, so here we are\nA long --> pause\nFish & chips <3 them\n")
        // WebVTT cue text: `<` starts a tag and `&` a character reference, so both are escaped.
        XCTAssertEqual(
            try text(videoFolder, "transcript.vtt"),
            "WEBVTT\n\n00:00:01.200 --> 00:00:03.360\nAll right, so here we are\n\n00:00:03.400 --> 01:02:05.500\n"
                + "A long --&gt; pause\n\n01:02:05.500 --> 01:02:06.000\nFish &amp; chips &lt;3 them\n")
        let videoJSON = try manifest(videoFolder)
        XCTAssertEqual((videoJSON["transcript"] as? [String: Any])?["files"] as? [String], ["transcript.txt", "transcript.vtt"])
        XCTAssertEqual((videoJSON["transcript"] as? [String: Any])?["language"] as? String, "en")
    }

    func testArticlePageIsSanitizedAgainBeforeItIsWritten() async throws {
        let shown = EntityID()
        let hidden = EntityID()
        let html = EntityID()
        // `03`: clients sanitize again before they render. A browser renders the exported page.
        let fragment = """
            <p onclick="steal()">Text</p><img src="saver-asset://\(shown.string)" onerror="steal()" alt="one">\
            <script>new Image().src = "saver-asset://\(hidden.string)"; steal()</script>\
            <a href="javascript:steal()">link</a>
            """
        let article = try await capture(
            text(["type": "article", "title": "Unsafe page"]),
            withIDs: [
                (.articleImage, .worker, "image/jpeg", Data("shown".utf8), shown),
                (.articleImage, .worker, "image/jpeg", Data("hidden".utf8), hidden),
                (.articleHtml, .worker, "text/html", Data(fragment.utf8), html),
            ])
        try await engine.write(.readingContent, id: article, fields: text(["state": "available", "html_asset_id": html.string]))

        let report = try await exporter.export(.items([article]), into: output)
        let articleFolder = try folder(report, article)
        let page = try text(articleFolder, "article.html")
        XCTAssertTrue(page.contains(#"<img src="images/001.jpg" alt="one">"#))
        for unsafe in ["<script", "steal()", "onclick", "onerror", "javascript:"] {
            XCTAssertFalse(page.contains(unsafe), "\(unsafe) must not reach the exported page")
        }
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: articleFolder.appendingPathComponent("images").path), ["001.jpg"])
        XCTAssertEqual(
            try assets(try manifest(articleFolder)).map { $0["id"] as? String ?? "" }, [html.string, shown.string],
            "an image that only removed markup names is not exported")
    }

    // MARK: - Names, conflicts, Trash, cancel

    func testNamesAreSanitizedAndDeduplicated() async throws {
        let first = try await capture(text(["type": "image", "title": "Red lamp / brass: v2"]), assets: [])
        let second = try await capture(text(["type": "image", "title": "RED LAMP — brass v2"]), assets: [])
        let unnamed = try await capture(text(["type": "bookmark"]), assets: [])
        let japanese = try await capture(text(["type": "note", "title": "照明 メモ"]), assets: [], note: "メモ")
        let pdf = Data("pdf".utf8)
        let escape = try await capture(
            text(["type": "file", "title": "../../.hidden:evil.pdf", "captured_by": "import"]),
            assets: [(.original, .import, "application/pdf", pdf)])

        let report = try await exporter.export(.items([first, second, unnamed, japanese, escape]), into: output)
        XCTAssertEqual(
            report.items.map(\.folder),
            ["2026-09-30-red-lamp-brass-v2", "2026-09-30-red-lamp-brass-v2-2", "2026-09-30-bookmark",
             "2026-09-30-照明-メモ", "2026-09-30-hidden-evil-pdf"])
        let escaped = try folder(report, escape)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: escaped.path).sorted(), ["-..-.hidden-evil.pdf", "item.json"])

        XCTAssertEqual(ExportNames.slug("Café Ñandú, 2nd edition!"), "cafe-nandu-2nd-edition")
        XCTAssertEqual(ExportNames.sanitized("  ..a/b:c\nd.  "), "a-b-c d")
        XCTAssertEqual(ExportNames.sanitized(String(repeating: "x", count: 150) + ".jpeg").count, ExportNames.maxFileName)
        XCTAssertTrue(ExportNames.sanitized(String(repeating: "x", count: 150) + ".jpeg").hasSuffix("x.jpeg"))
        var used = Set<String>()
        XCTAssertEqual(ExportNames.unique("Original.jpg", in: &used), "Original.jpg")
        XCTAssertEqual(ExportNames.unique("original.JPG", in: &used), "original-2.JPG", "case does not make a name unique")
        XCTAssertEqual(ExportNames.unique("Cafe\u{301}", in: &used), "Cafe\u{301}")
        XCTAssertEqual(ExportNames.unique("Caf\u{e9}", in: &used), "Caf\u{e9}-2", "Unicode normalization does not either")
    }

    func testConflictKeepsEveryVersionAndSelectedTrashItemsExport() async throws {
        let item = try await capture(text(["type": "note", "title": "Plan"]), assets: [], note: "Version from this Mac")
        let other = EntityID()
        let versionsBefore = try await engine.noteVersions(itemID: item)
        let head = try XCTUnwrap(versionsBefore.first)
        let revision = text([
            "id": EntityID().string, "item_id": item.string, "device_id": other.string, "body_md": "Version from the phone",
        ]).merging([
            "parent_rev_id": .null, "resolves": .array([]),
            "field_versions": .object(["body_md": .string(HybridLogicalClock.format(ms: 1, counter: 0, device: other.string))]),
        ]) { $1 }
        try await save(
            [(.devices, text(["id": other.string, "platform": "ios", "name": "Phone"])), (.noteRevisions, revision)],
            then: "UPDATE items SET conflict = 1 WHERE id = '\(item.string)'")
        try await engine.moveToTrash(itemIDs: [item])

        let report = try await exporter.export(.items([item]), into: output)
        let folder = try folder(report, item)
        let note = try text(folder, "note.md")
        XCTAssertTrue(note.hasPrefix(head.body))
        XCTAssertTrue(note.contains("## Other version (from Phone)\n\nVersion from the phone"))
        let json = try manifest(folder)
        XCTAssertNotNil(json["deleted_at"], "a selected item in Trash is exported and says so")
        let versions = try XCTUnwrap((json["note"] as? [String: Any])?["versions"] as? [[String: Any]])
        XCTAssertEqual(versions.count, 2)
        XCTAssertEqual((json["note"] as? [String: Any])?["conflict"] as? Bool, true)

        do {
            _ = try await exporter.export(.library, into: output)
            XCTFail("the library has no live item")
        } catch let error as ExportError {
            XCTAssertEqual(error, .nothingToExport)
        }
    }

    func testConflictWithAnEmptyVersionKeepsBothVersions() async throws {
        let item = try await capture(text(["type": "note", "title": "Plan"]), assets: [], note: "Version from this Mac")
        let other = EntityID()
        // The phone cleared the note while this Mac edited it: the empty leaf is a version too.
        let revision = text(["id": EntityID().string, "item_id": item.string, "device_id": other.string, "body_md": ""])
            .merging([
                "parent_rev_id": .null, "resolves": .array([]),
                "field_versions": .object(["body_md": .string(HybridLogicalClock.format(ms: 1, counter: 0, device: other.string))]),
            ]) { $1 }
        try await save(
            [(.devices, text(["id": other.string, "platform": "ios", "name": "Phone"])), (.noteRevisions, revision)],
            then: "UPDATE items SET conflict = 1 WHERE id = '\(item.string)'")
        let leaves = try await engine.noteVersions(itemID: item)
        XCTAssertEqual(leaves.count, 2)

        let report = try await exporter.export(.items([item]), into: output)
        let folder = try folder(report, item)
        let json = try manifest(folder)
        let note = try XCTUnwrap(json["note"] as? [String: Any])
        XCTAssertEqual(note["conflict"] as? Bool, true)
        XCTAssertEqual(
            (note["versions"] as? [[String: Any]])?.compactMap { $0["body_md"] as? String }.sorted(), ["", "Version from this Mac"])
        let noteText = try text(folder, "note.md")
        XCTAssertTrue(noteText.hasPrefix("Version from this Mac"))
        XCTAssertTrue(noteText.contains("## Other version (from Phone)"))
    }

    func testCancelStopsTheExportAndRemovesWhatItWrote() async throws {
        var ids: [EntityID] = []
        for number in 0..<5 {
            ids.append(
                try await capture(
                    text(["type": "image", "title": "Item \(number)"]),
                    assets: [(.original, .pageLocal, "image/png", Data("\(number)".utf8))]))
        }
        let updates = ProgressLog()
        let (exporter, selection, output) = (exporter, ids, output!)
        let task = Task {
            try await exporter.export(.items(selection), into: output) { progress in
                updates.append(progress)
                // The export calls back on its own task: cancel it after the first item.
                if progress.itemsDone == 1, progress.downloadingAsset == nil { withUnsafeCurrentTask { $0?.cancel() } }
            }
        }
        do {
            _ = try await task.value
            XCTFail("cancelled")
        } catch is CancellationError {}
        XCTAssertEqual(updates.all.map(\.itemsDone), [0, 1])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: output.path), [], "no partial export is left")
    }

    // MARK: - Helpers

    private func text(_ fields: [String: String]) -> JSONMap {
        fields.mapValues { .string($0) }
    }

    @discardableResult
    private func capture(
        _ item: JSONMap, assets: [(AssetRole, Acquisition, String, Data)], note: String? = nil
    ) async throws -> EntityID {
        try await capture(item, withIDs: assets.map { ($0.0, $0.1, $0.2, $0.3, EntityID()) }, note: note)
    }

    private func capture(
        _ item: JSONMap, withIDs assets: [(AssetRole, Acquisition, String, Data, EntityID)], note: String? = nil
    ) async throws -> EntityID {
        var staged: [CaptureAsset] = []
        for (role, acquisition, mime, data, id) in assets {
            staged.append(
                CaptureAsset(
                    id: id, role: role, acquisition: acquisition, mime: mime, file: try store.stage(data: data),
                    cover: role == .original || role == .screenshot))
        }
        let capture = Capture(item: item, assets: staged, note: note)
        try await engine.saveCapture(capture)
        return capture.itemID
    }

    /// An item another device saved: the asset row arrived, the bytes did not.
    private func peerItem(_ title: String, bytes: Data, state: AssetState, device: EntityID) async throws
        -> (item: EntityID, asset: EntityID)
    {
        let item = EntityID()
        let asset = EntityID()
        let hash = sha(bytes)
        let assetRow = text([
            "id": asset.string, "item_id": item.string, "role": "original", "acquisition": "share",
            "mime": "image/jpeg", "sha256": hash, "bucket": "originals", "storage_path": "\(store.userID.string)/\(hash)",
            "state": state.rawValue, "origin_device_id": device.string,
        ]).merging(["bytes": .number(Double(bytes.count))]) { $1 }
        try await save([
            (.items, text(["id": item.string, "type": "image", "title": title, "captured_by": "ios"])), (.assets, assetRow),
        ])
        return (item, asset)
    }

    /// Rows as a pull would write them: no outbox ops.
    private func save(_ rows: [(SyncEntity, JSONMap)], then sql: String? = nil) async throws {
        let now = now
        try await store.pool.write { db in
            for (entity, row) in rows { try RowCodec.save(entity, row: row, in: db, now: now) }
            if let sql { try db.execute(sql: sql) }
        }
    }

    private func folder(_ report: ExportReport, _ item: EntityID) throws -> URL {
        let entry = try XCTUnwrap(report.items.first { $0.itemID == item })
        return report.folder.appendingPathComponent(entry.folder, isDirectory: true)
    }

    private func text(_ folder: URL, _ name: String) throws -> String {
        try String(contentsOf: folder.appendingPathComponent(name), encoding: .utf8)
    }

    private func manifest(_ folder: URL) throws -> [String: Any] {
        let data = try Data(contentsOf: folder.appendingPathComponent("item.json"))
        return try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func assets(_ manifest: [String: Any]) throws -> [[String: Any]] {
        try XCTUnwrap(manifest["assets"] as? [[String: Any]])
    }

    private func sha(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    /// No file under `folder` has the bytes of any of `forbidden`.
    private func assertNoFile(in folder: URL, matching forbidden: [Data], line: UInt = #line) throws {
        let hashes = Set(forbidden.map(sha))
        let files = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: [.isRegularFileKey])!
        for case let file as URL in files where (try? file.resourceValues(forKeys: [.isRegularFileKey]))?.isRegularFile == true {
            XCTAssertFalse(hashes.contains(sha(try Data(contentsOf: file))), "\(file.lastPathComponent) must not be exported", line: line)
        }
    }
}

/// Objects "on the server", by sha256.
final class ServedBlobs: @unchecked Sendable {
    private let lock = NSLock()
    private var blobs: [String: Data] = [:]

    func put(_ data: Data) {
        let hash = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        lock.withLock { blobs[hash] = data }
    }

    func get(_ sha256: String) -> Data? { lock.withLock { blobs[sha256] } }
}

/// Serves downloads from `ServedBlobs` in two parts, so progress has a step; sends nothing else.
struct ServingTransport: SyncTransport {
    let blobs: ServedBlobs

    func registerDevice(_ request: RegisterDeviceRequest) async throws -> RegisterDeviceResponse { throw offline }
    func push(_ request: PushRequest) async throws -> PushResponse { throw offline }
    func pull(_ request: PullRequest) async throws -> PullResponse { throw offline }
    func snapshot(_ request: SnapshotRequest) async throws -> SnapshotResponse { throw offline }
    func markUploaded(assetID: EntityID) async throws -> MarkUploadedResponse { throw offline }
    func upload(fileURL: URL, bucket: StorageBucket, sha256: String, mime: String) async throws { throw offline }
    func download(bucket: StorageBucket, sha256: String) async throws -> Data {
        guard let data = blobs.get(sha256) else { throw SyncTransferError.downloadFailed(statusCode: 404) }
        return data
    }
    func download(bucket: StorageBucket, sha256: String, to destination: URL, progress: TransferProgressHandler?)
        async throws
    {
        let data = try await download(bucket: bucket, sha256: sha256)
        progress?(Int64(data.count / 2), Int64(data.count))
        try data.write(to: destination, options: .atomic)
        progress?(Int64(data.count), Int64(data.count))
    }
    func subscribeToChanges() async throws -> any ChangeSubscription { throw offline }
    func sessionState() -> SessionState { .valid }
    private var offline: URLError { URLError(.notConnectedToInternet) }
}

final class ProgressLog: @unchecked Sendable {
    private let lock = NSLock()
    private var entries: [ExportProgress] = []

    func append(_ progress: ExportProgress) { lock.withLock { entries.append(progress) } }

    var all: [ExportProgress] { lock.withLock { entries } }
}
