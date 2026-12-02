import CryptoKit
import Foundation
import XCTest

@testable import SaverCore

/// WP-4.4 (READ-03, LIB-07, TEST-11): reading the transcript file, paragraphs, links to the
/// source, search inside a transcript, and the states of a video's text version.
final class TranscriptTests: XCTestCase {
    private func segment(_ start: Double, _ end: Double, _ text: String) -> TranscriptDocument.Segment {
        .init(start: start, end: end, text: text)
    }

    // MARK: - File

    func testDecodeReadsADR0008File() throws {
        let json = """
            {"version": 1, "source": "captions", "language": "en", "segments": [
              {"start": 5.5, "end": 7, "text": "Second  line"}, {"start": 1.2, "end": 3.36, "text": "First\\nline"},
              {"start": 8, "end": 9, "text": "   "}, {"start": -1, "end": 2, "text": "bad time"}]}
            """
        let document = try TranscriptDocument.decode(Data(json.utf8))
        XCTAssertEqual(document.source, .captions)
        XCTAssertEqual(document.language, "en")
        XCTAssertEqual(document.segments.map(\.text), ["First line", "Second line"])
    }

    func testDecodeRefusesANewerVersionAndOtherFiles() {
        XCTAssertThrowsError(try TranscriptDocument.decode(Data(#"{"version":2,"segments":[]}"#.utf8))) {
            XCTAssertEqual($0 as? TranscriptDocument.DecodeError, .newerVersion(2))
        }
        XCTAssertThrowsError(try TranscriptDocument.decode(Data("<html>".utf8))) {
            XCTAssertEqual($0 as? TranscriptDocument.DecodeError, .notATranscript)
        }
    }

    // MARK: - Paragraphs

    func testPauseLongerThanTwoSecondsStartsAParagraph() {
        let paragraphs = TranscriptParagraphs.group([
            segment(0, 2, "One."), segment(3.9, 5, "Two."), segment(7.1, 8, "Three."),
        ])
        XCTAssertEqual(paragraphs.map(\.text), ["One. Two.", "Three."])
        XCTAssertEqual(paragraphs.map(\.start), [0, 7.1])
        XCTAssertEqual(paragraphs.map(\.end), [5, 8])
    }

    func testPauseOfExactlyTwoSecondsDoesNotBreak() {
        XCTAssertEqual(TranscriptParagraphs.group([segment(0, 2, "A"), segment(4, 5, "B")]).count, 1)
    }

    func testNonStopSpeechBreaksAboutEverySixtySeconds() {
        let segments = (0..<130).map { segment(Double($0) * 2, Double($0) * 2 + 2, "s\($0)") }
        let paragraphs = TranscriptParagraphs.group(segments)
        XCTAssertEqual(paragraphs.map(\.start), [0, 60, 120, 180, 240])
        XCTAssertEqual(paragraphs.map(\.id), [0, 1, 2, 3, 4])
        XCTAssertEqual(paragraphs.map(\.text.isEmpty), Array(repeating: false, count: 5))
    }

    func testNoSegmentsGiveNoParagraphs() {
        XCTAssertEqual(TranscriptParagraphs.group([]), [])
    }

    func testTimestampLabels() {
        XCTAssertEqual(TranscriptTime.label(0), "0:00")
        XCTAssertEqual(TranscriptTime.label(65.9), "1:05")
        XCTAssertEqual(TranscriptTime.label(3723), "1:02:03")
    }

    // MARK: - Links

    private func link(_ source: String, _ seconds: Double) -> String? {
        TranscriptSourceLink.url(source: URL(string: source)!, seconds: seconds)?.absoluteString
    }

    func testYouTubeLinksUseTInSeconds() {
        XCTAssertEqual(link("https://www.youtube.com/watch?v=abc123", 123.9), "https://www.youtube.com/watch?v=abc123&t=123s")
        XCTAssertEqual(link("https://youtube.com/watch?v=abc&t=5s&list=x", 60), "https://youtube.com/watch?v=abc&list=x&t=60s")
        XCTAssertEqual(link("https://m.youtube.com/watch?v=abc", 0), "https://m.youtube.com/watch?v=abc&t=0s")
        XCTAssertEqual(link("https://youtu.be/abc123", 90), "https://youtu.be/abc123?t=90s")
        XCTAssertNil(link("https://www.youtube.com/shorts/abc", 10))
    }

    func testVimeoLinksUseTheFragment() {
        XCTAssertEqual(link("https://vimeo.com/123456", 123), "https://vimeo.com/123456#t=123s")
        XCTAssertEqual(link("https://vimeo.com/123456#t=5s", 7), "https://vimeo.com/123456#t=7s")
        XCTAssertEqual(link("https://player.vimeo.com/video/123456", 1), "https://player.vimeo.com/video/123456#t=1s")
    }

    func testOtherSitesGetNoTimeLink() {
        XCTAssertNil(link("https://example.com/video/1", 5))
        XCTAssertNil(link("https://notyoutube.com/watch?v=1", 5))
    }

    // MARK: - Search

    private var paragraphs: [TranscriptParagraph] {
        TranscriptParagraphs.group([
            segment(0, 3, "The café opens at nine."), segment(10, 12, "Bring walnut boards."),
            segment(20, 22, "Nine walnut boards, please."),
        ])
    }

    private func marked(_ hit: TranscriptSearch.Hit) -> [String] { hit.ranges.map { String(hit.paragraph.text[$0]) } }

    func testWordsMatchPrefixesIgnoringCaseAndAccents() {
        let hits = TranscriptSearch.hits(paragraphs, query: "CAFE")
        XCTAssertEqual(hits.map(\.id), [0])
        XCTAssertEqual(marked(hits[0]), ["café"])
        XCTAssertEqual(marked(TranscriptSearch.hits(paragraphs, query: "wal")[0]), ["walnut"])
    }

    func testEveryWordMustMatchWhenAParagraphHasThemAll() {
        let hits = TranscriptSearch.hits(paragraphs, query: "nine walnut")
        XCTAssertEqual(hits.map(\.id), [2])
        XCTAssertEqual(marked(hits[0]), ["Nine", "walnut"])
    }

    func testAnyWordMatchesWhenNoParagraphHasThemAll() {
        XCTAssertEqual(TranscriptSearch.hits(paragraphs, query: "café boards").map(\.id), [0, 1, 2])
    }

    func testPunctuationSplitsWordsAndEmptyQueryFindsNothing() {
        XCTAssertEqual(TranscriptSearch.words("walnut, boards!"), ["walnut", "boards"])
        XCTAssertEqual(TranscriptSearch.hits(paragraphs, query: " ,. "), [])
        XCTAssertEqual(TranscriptSearch.hits(paragraphs, query: "zebra"), [])
    }

    func testHighlightMarksOnlyTheMatchedRanges() throws {
        let hit = try XCTUnwrap(TranscriptSearch.hits(paragraphs, query: "walnut").first)
        var seen: [String] = []
        _ = hit.attributed { seen.append(String($0.characters)) }
        XCTAssertEqual(seen, ["walnut"])
    }

    func testSearchTextAgreesWithTheLibraryIndex() throws {
        let document = TranscriptDocument(segments: paragraphs.map { segment($0.start, $0.end, $0.text) })
        let data = try JSONSerialization.data(withJSONObject: [
            "version": 1, "segments": document.segments.map { ["start": $0.start, "end": $0.end, "text": $0.text] },
        ])
        XCTAssertEqual(
            SearchTextIndex.plainText(transcript: data), document.segments.map(\.text).joined(separator: " "))
    }
}

/// The states of a video's text version, read from the account's store.
@MainActor
final class TranscriptLoadTests: XCTestCase {
    private var root: URL!
    private var store: LocalStore!
    private var engine: SyncEngine!
    private var served: ServedBlobs!
    private let now = Date(timeIntervalSince1970: 1_790_762_400)

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("transcript-\(UUID().uuidString)")
        store = try LocalStore.open(container: StoreContainer(rootURL: root), userID: EntityID())
        served = ServedBlobs()
        engine = try SyncEngine(
            store: store, transport: ServingTransport(blobs: served), platform: .mac, deviceName: "Test Mac")
    }

    override func tearDown() async throws {
        try? store.close()
        try? FileManager.default.removeItem(at: root)
    }

    private func video(
        state: String?, error: String? = nil, file: Data? = nil, local: Bool = false
    ) async throws -> EntityID {
        let item = EntityID()
        func text(_ fields: [String: String]) -> JSONMap { fields.mapValues { .string($0) } }
        var rows: [(SyncEntity, JSONMap)] = [
            (.items, text(["id": item.string, "type": "video", "title": "Talk", "captured_by": "mac"]))
        ]
        var asset: EntityID?
        if let file {
            let id = EntityID()
            asset = id
            let hash = SHA256.hash(data: file).map { String(format: "%02x", $0) }.joined()
            served.put(file)
            let fields = text([
                "id": id.string, "item_id": item.string, "role": "transcript", "acquisition": "worker",
                "mime": "application/json", "sha256": hash, "bucket": "derived", "storage_path": "u/\(hash)",
                "state": "uploaded",
            ])
            rows.append((.assets, fields.merging(["bytes": .number(Double(file.count))]) { $1 }))
        }
        if let state {
            var fields = ["id": item.string, "state": state, "source": "captions", "language": "en"]
            if let error { fields["error"] = error }
            if let asset { fields["segments_asset_id"] = asset.string }
            rows.append((.transcripts, text(fields)))
        }
        let now = now
        let saved = rows
        try await store.pool.write { db in
            for (entity, row) in saved { try RowCodec.save(entity, row: row, in: db, now: now) }
        }
        if local, let asset, let file { try placeLocally(file, asset: asset) }
        return item
    }

    private func placeLocally(_ data: Data, asset: EntityID) throws {
        let path = "blobs/\(asset.string)"
        let url = store.directoryURL.appendingPathComponent(path)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url)
        try store.pool.write { db in
            try db.execute(
                sql: "INSERT INTO local_asset_cache (asset_id, path, bytes, last_used_at) VALUES (?, ?, ?, ?)",
                arguments: [asset, path, data.count, StoreDate.text(Date())])
        }
    }

    private let file = Data(
        #"{"version":1,"source":"captions","language":"en","segments":[{"start":1,"end":2,"text":"Hello there"}]}"#.utf8)

    func testNoRowMeansNoTextVersion() async throws {
        let item = try await video(state: nil)
        let load = await engine.loadTranscript(itemID: item, download: true)
        XCTAssertEqual(load, .none)
    }

    func testQueuedAndPreparingShowAsPreparing() async throws {
        for state in ["queued", "preparing"] {
            let item = try await video(state: state)
            let load = await engine.loadTranscript(itemID: item, download: true)
            XCTAssertEqual(load, .preparing, state)
        }
    }

    func testUnsupportedAndFailedKeepTheServerReason() async throws {
        let unsupported = try await video(state: "unsupported", error: "This video is private.")
        let failed = try await video(state: "failed", error: "The video site did not answer.")
        let first = await engine.loadTranscript(itemID: unsupported, download: true)
        let second = await engine.loadTranscript(itemID: failed, download: true)
        XCTAssertEqual(first, .unsupported(reason: "This video is private."))
        XCTAssertEqual(second, .failed(reason: "The video site did not answer."))
    }

    func testReadyFileHereIsRead() async throws {
        let item = try await video(state: "available", file: file, local: true)
        let load = await engine.loadTranscript(itemID: item, download: false)
        guard case let .ready(document) = load else { return XCTFail("\(load)") }
        XCTAssertEqual(document.segments.map(\.text), ["Hello there"])
        XCTAssertEqual(document.source, .captions)
    }

    func testReadyOnTheServerOnlyArrivesThenDownloads() async throws {
        let item = try await video(state: "available", file: file)
        let waiting = await engine.loadTranscript(itemID: item, download: false)
        XCTAssertEqual(waiting, .arriving)
        let fetched = await engine.loadTranscript(itemID: item, download: true)
        guard case .ready = fetched else { return XCTFail("\(fetched)") }
    }

    func testUnreadableFileSaysSo() async throws {
        let item = try await video(state: "available", file: Data("not json".utf8), local: true)
        let load = await engine.loadTranscript(itemID: item, download: false)
        XCTAssertEqual(load, .unreadable)
    }

    func testModelGroupsAndSearches() async throws {
        let item = try await video(state: "available", file: file, local: true)
        let model = TranscriptModel(
            itemID: item, sourceURL: URL(string: "https://www.youtube.com/watch?v=abc"), engine: engine)
        model.reload()
        for _ in 0..<100 where model.load == nil { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertEqual(model.paragraphs.map(\.text), ["Hello there"])
        XCTAssertEqual(model.link(at: 1)?.absoluteString, "https://www.youtube.com/watch?v=abc&t=1s")
        model.query = "hel"
        XCTAssertEqual(model.hits.count, 1)
        XCTAssertTrue(model.isSearching)
    }
}
