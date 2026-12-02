import GRDB
import SaverCore
import XCTest

@testable import SaverMac

/// WP-9.7 (LIB-12, CAP-05): the first keystroke in the quick-note cell keeps a draft on this Mac;
/// Command-Return saves one note item; Escape on an empty draft discards it; an unfinished draft
/// comes back with the cell; the note windows leave the cell's draft alone.
@MainActor
final class ComposerCellTests: XCTestCase {
    private var seed: LibrarySeed!

    override func setUp() async throws {
        seed = try LibrarySeed()
    }

    override func tearDown() async throws {
        await seed.close()
    }

    private var drafts: NoteDrafts { NoteDrafts(engine: seed.engine) }

    private func notes() throws -> [Item] {
        try seed.store.pool.read { db in
            try Item.filter(Column("type") == ItemType.note.rawValue).fetchAll(db)
        }
    }

    /// An empty library shows the cell, in place of "No items yet".
    func testEmptyLibraryShowsTheCell() async throws {
        await seed.library.reload()
        let host = GridHost(seed: seed, showsComposer: true)
        defer { host.close() }
        host.display()
        let collection = try XCTUnwrap(host.collection)
        XCTAssertEqual(collection.numberOfItems(inSection: 0), 0)
        XCTAssertEqual(
            collection.visibleSupplementaryViews(ofKind: LibraryCollectionLayout.composerKind).count, 1,
            "the cell is on screen with no items")
    }

    func testTypingKeepsADraftAndSaveMakesOneNote() async throws {
        let model = ComposerModel(engine: seed.engine, writeDelay: .zero)
        await model.settle()
        XCTAssertFalse(model.canSave)

        model.edit("Call the framer")
        await model.settle()
        XCTAssertNotNil(model.editor, "the first keystroke makes the draft")
        model.edit("Call the framer about the oak")
        model.flushNow()
        let draft = try await drafts.composerDraft()
        XCTAssertEqual(draft?.body, "Call the framer about the oak")
        XCTAssertTrue(draft?.context?.isLibraryComposer ?? false)
        let pending = try await drafts.pending()
        XCTAssertEqual(
            pending.filter { $0.context?.isLibraryComposer != true }.map(\.id), [],
            "the note windows skip the cell's draft when they reopen drafts")

        let saved = await model.save()
        XCTAssertTrue(saved)
        XCTAssertEqual(model.text, "")
        XCTAssertNil(model.editor)
        XCTAssertEqual(try notes().compactMap(\.bodyMd), ["Call the framer about the oak"])
        let after = try await drafts.composerDraft()
        XCTAssertNil(after, "the draft is gone once saved")
    }

    func testEscapeDiscardsOnlyAnEmptyDraft() async throws {
        let model = ComposerModel(engine: seed.engine, writeDelay: .zero)
        await model.settle()
        model.edit("x")
        await model.settle()
        await model.escape()
        XCTAssertNotNil(model.editor, "a draft with text stays")

        model.edit("")
        await model.escape()
        XCTAssertNil(model.editor)
        let draft = try await drafts.composerDraft()
        XCTAssertNil(draft)
        XCTAssertEqual(try notes(), [])
    }

    func testUnfinishedDraftComesBack() async throws {
        let first = ComposerModel(engine: seed.engine, writeDelay: .zero)
        await first.settle()
        first.edit("Half a thought")
        await first.settle()
        first.flushNow()

        let second = ComposerModel(engine: seed.engine, writeDelay: .zero)
        await second.settle()
        XCTAssertEqual(second.text, "Half a thought")
        XCTAssertTrue(second.canSave)
    }

    /// Typing before the restore comes back keeps the typed text in the cell, and the restored
    /// draft becomes an unfinished note, so neither text is lost.
    func testTypingDuringRestoreKeepsBothTexts() async throws {
        let first = ComposerModel(engine: seed.engine, writeDelay: .zero)
        await first.settle()
        first.edit("Half a thought")
        await first.settle()
        first.flushNow()

        let second = ComposerModel(engine: seed.engine, writeDelay: .zero)
        second.edit("New idea")  // before the restore task runs
        await second.settle()
        XCTAssertEqual(second.text, "New idea")
        second.flushNow()
        let pending = try await drafts.pending()
        XCTAssertEqual(Set(pending.compactMap(\.body)), ["Half a thought", "New idea"])
        XCTAssertEqual(
            pending.filter { $0.context?.isLibraryComposer == true }.compactMap(\.body), ["New idea"],
            "one draft belongs to the cell; the other reopens with the note windows")
    }

    func testSharedPerAccount() {
        XCTAssertTrue(ComposerModel.shared(for: seed.engine) === ComposerModel.shared(for: seed.engine))
    }
}
