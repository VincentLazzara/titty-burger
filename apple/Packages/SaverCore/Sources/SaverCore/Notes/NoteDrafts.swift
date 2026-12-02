import Foundation
import GRDB

/// The note drafts of one account (`02` drafts, CAP-05): a new note is a draft until Save. The
/// `drafts` row holds the text, so a draft survives a restart. Drafts never sync. The draft id is
/// also the id of the item that Save creates.
public struct NoteDrafts: Sendable {
    public let engine: SyncEngine

    public init(engine: SyncEngine) {
        self.engine = engine
    }

    private var pool: DatabasePool { engine.store.pool }

    /// Persists a new draft at once, before the user types.
    public func create(context: DraftContext? = nil, body: String = "") async throws -> Draft {
        let draft = Draft(kind: .note, context: context, body: body)
        try await pool.write { db in try draft.insert(db) }
        SaverLog.log(.info, .capture, "note_draft_created", ["draft": .string(draft.id.string)])
        return draft
    }

    /// Writes the text of an open draft. A draft that is gone (saved or cancelled) stays gone.
    public func update(_ id: EntityID, body: String) async throws {
        try await pool.write { db in try Self.write(id, body: body, db: db) }
    }

    /// The same write, blocking, for the moment the app quits.
    public func updateNow(_ id: EntityID, body: String) throws {
        try pool.write { db in try Self.write(id, body: body, db: db) }
    }

    /// Cancel: the draft goes and no item is made.
    public func discard(_ id: EntityID) async throws {
        _ = try await pool.write { db in try Draft.deleteOne(db, key: id) }
        SaverLog.log(.info, .capture, "note_draft_discarded", ["draft": .string(id.string)])
    }

    /// The unfinished note drafts, oldest first. A draft whose item exists is removed: its Save
    /// committed.
    public func pending() async throws -> [Draft] {
        try await pool.write { db in
            let drafts = try Draft.filter(Column("kind") == DraftKind.note.rawValue).order(Column("created_at"))
                .fetchAll(db)
            var open: [Draft] = []
            for draft in drafts {
                if try Item.exists(db, key: draft.id) {
                    _ = try Draft.deleteOne(db, key: draft.id)
                } else {
                    open.append(draft)
                }
            }
            return open
        }
    }

    /// The draft of the library's quick-note cell (WP-9.7), if one is unfinished. It is a note draft
    /// like any other; its context tells the note windows to leave it to the cell.
    public func composerDraft() async throws -> Draft? {
        try await pending().last { $0.context?.isLibraryComposer == true }
    }

    /// Hands the cell's draft to a note window: the draft keeps its text and loses the cell's mark.
    public func release(_ id: EntityID) async throws {
        try await pool.write { db in
            guard var draft = try Draft.fetchOne(db, key: id) else { return }
            draft.context = nil
            draft.updatedAt = .storeNow
            try draft.update(db)
        }
    }

    public func draft(_ id: EntityID) async throws -> Draft? {
        try await pool.read { db in try Draft.fetchOne(db, key: id) }
    }

    /// Save: the draft becomes a `note` item in one transaction (`SyncEngine.saveNoteDraft`).
    /// `itemFields` are item columns from the caller, such as the source of a quick note.
    @discardableResult
    public func save(_ id: EntityID, body: String, itemFields: JSONMap = [:]) async throws -> Bool {
        try await engine.saveNoteDraft(id, body: body, itemFields: itemFields)
    }

    private static func write(_ id: EntityID, body: String, db: Database) throws {
        guard var draft = try Draft.fetchOne(db, key: id), draft.body != body else { return }
        draft.body = body
        draft.updatedAt = .storeNow
        try draft.update(db)
    }
}

extension DraftContext {
    /// The mark of the library's quick-note cell (WP-9.7). Drafts never sync, so the value is local.
    public static let libraryComposer = DraftContext(tab: "library-composer")

    public var isLibraryComposer: Bool { tab == Self.libraryComposer.tab && url == nil && title == nil }
}
