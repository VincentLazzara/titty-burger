import Foundation
import GRDB
import Observation

/// The note of one saved item in an editor (LIB-09, `02` note_revisions). Typing autosaves into
/// a revision shortly after it stops; the revision is pushed at most every `pushInterval` and
/// when the editor closes. A pulled version never replaces typed text: pending text is written
/// first, as a revision of the leaf it was typed over, so a concurrent edit becomes a conflict
/// and both versions stay. With several leaves, `versions` holds all of them and the user keeps
/// one or combines them; nothing merges text automatically.
@MainActor
@Observable
public final class NoteEditor {
    public let itemID: EntityID
    public let engine: SyncEngine
    /// What the editor shows. Change it through `edit(_:)`.
    public private(set) var text = ""
    /// Every leaf, the head first. More than one is a conflict.
    public private(set) var versions: [NoteVersion] = []
    public private(set) var loaded = false
    /// The last write failed. The text stays here and the next edit or flush writes it again.
    public private(set) var saveFailed = false
    /// The leaf the shown text is based on.
    public private(set) var base: EntityID?

    public var isConflicted: Bool { versions.count > 1 }
    public var hasUnsavedText: Bool { generation != writtenGeneration }

    @ObservationIgnored private let writeDelay: Duration
    @ObservationIgnored private let pushInterval: Duration
    @ObservationIgnored private let push: @Sendable (SyncEngine) async -> Void
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var writtenGeneration = 0
    @ObservationIgnored private var writeTask: Task<Void, Never>?
    @ObservationIgnored private var pushTask: Task<Void, Never>?
    @ObservationIgnored private var unpushed = false
    @ObservationIgnored private var tail: Task<Void, Never>?
    @ObservationIgnored private var observation: AnyDatabaseCancellable?
    /// Leaves that a resolution of this editor replaced. A second Keep on the same banner (a
    /// double click) names them again and is ignored, so it cannot fork the note again.
    @ObservationIgnored private var replaced: Set<EntityID> = []

    /// The editors that are open, so the app can write their text when it quits.
    private static let open = NSHashTable<NoteEditor>.weakObjects()

    public init(
        itemID: EntityID, engine: SyncEngine, writeDelay: Duration = .milliseconds(500),
        pushInterval: Duration = .seconds(30),
        push: @escaping @Sendable (SyncEngine) async -> Void = { engine in engine.pushNoteEdits() }
    ) {
        self.itemID = itemID
        self.engine = engine
        self.writeDelay = writeDelay
        self.pushInterval = pushInterval
        self.push = push
    }

    /// Reads the leaves and follows later changes (pulls, other editors).
    public func start() async {
        Self.open.add(self)
        if observation == nil {
            let tables = ["note_revisions", "devices"].map { Table($0) }
            observation = DatabaseRegionObservation(tracking: tables).start(
                in: engine.store.pool, onError: { error in SaverLog.failure(.store, "note_observation_failed", error) },
                onChange: { [weak self] _ in Task { @MainActor in await self?.reload() } })
        }
        await reload()
    }

    /// The editor's text changed. It is written after `writeDelay` without more typing.
    public func edit(_ newText: String) {
        guard newText != text else { return }
        text = newText
        generation += 1
        writeTask?.cancel()
        writeTask = Task { [weak self, writeDelay] in
            try? await Task.sleep(for: writeDelay)
            guard !Task.isCancelled else { return }
            await self?.flush()
        }
    }

    /// Writes pending text now.
    public func flush() async {
        await serial { await self.write() }
    }

    /// Reads the leaves again. Pending text is written first.
    public func reload() async {
        await serial { await self.load() }
    }

    /// Writes pending text and pushes. Call when the editor goes away.
    public func close() async {
        writeTask?.cancel()
        await flush()
        pushNow()
        observation?.cancel()
        observation = nil
        Self.open.remove(self)
    }

    /// Keep one version: `shown` are the leaves the user saw; a leaf that arrived later stays.
    public func keep(_ version: EntityID, shown: [EntityID]) async throws {
        try await resolve(shown: shown, once: true) { [itemID] engine in
            _ = try await engine.resolveNote(itemID: itemID, keep: version, shown: shown)
        }
    }

    /// Combine: `body` is what the user wrote with every shown leaf side by side.
    public func combine(_ body: String, shown: [EntityID]) async throws {
        try await resolve(shown: shown, once: false) { [itemID] engine in
            _ = try await engine.resolveNote(itemID: itemID, combined: body, shown: shown)
        }
    }

    /// Blocks until the pending text of every open editor is written: the app is quitting and
    /// will not run the delayed writes.
    public static func flushAllBeforeExit(timeout: TimeInterval = 3) {
        for editor in open.allObjects where editor.hasUnsavedText {
            let (engine, itemID, body, base) = (editor.engine, editor.itemID, editor.text, editor.base)
            let done = DispatchSemaphore(value: 0)
            Task.detached {
                do {
                    try await engine.saveNoteText(itemID: itemID, body: body, displayed: base)
                } catch {
                    SaverLog.failure(.store, "note_exit_write_failed", error)
                }
                done.signal()
            }
            _ = done.wait(timeout: .now() + timeout)
        }
    }

    // MARK: - Internal

    private func write() async {
        guard hasUnsavedText else { return }
        let target = generation
        let body = text
        do {
            base = try await engine.saveNoteText(itemID: itemID, body: body, displayed: base)
            writtenGeneration = target
            saveFailed = false
            schedulePush()
        } catch {
            saveFailed = true
            SaverLog.failure(.store, "note_autosave_failed", error, ["item": .string(itemID.string)])
        }
    }

    private func load() async {
        if hasUnsavedText { await write() }
        let read: [NoteVersion]
        do {
            read = try await engine.noteVersions(itemID: itemID)
        } catch {
            SaverLog.failure(.store, "note_read_failed", error)
            return
        }
        versions = read
        loaded = true
        // Typed text that could not be written stays on screen.
        guard !hasUnsavedText, let head = read.first else { return }
        if head.id != base || head.body != text {
            text = head.body
            base = head.id
        }
    }

    /// `once`: skip when this editor already resolved every leaf in `shown`.
    private func resolve(
        shown: [EntityID], once: Bool, _ body: @escaping @MainActor (SyncEngine) async throws -> Void
    ) async throws {
        let result = await serial { () -> Result<Void, any Error> in
            if once, !shown.isEmpty, Set(shown).isSubset(of: self.replaced) { return .success(()) }
            if self.hasUnsavedText { await self.write() }
            let result: Result<Void, any Error>
            do {
                try await body(self.engine)
                self.replaced.formUnion(shown)
                result = .success(())
            } catch {
                result = .failure(error)
            }
            await self.load()
            return result
        }
        try result.get()
    }

    private func schedulePush() {
        unpushed = true
        guard pushTask == nil else { return }
        pushTask = Task { [weak self, pushInterval] in
            try? await Task.sleep(for: pushInterval)
            guard !Task.isCancelled else { return }
            self?.pushNow()
        }
    }

    private func pushNow() {
        pushTask?.cancel()
        pushTask = nil
        guard unpushed else { return }
        unpushed = false
        let (engine, push) = (engine, push)
        Task { await push(engine) }
    }

    /// Engine calls run one at a time, in call order.
    @discardableResult
    private func serial<T: Sendable>(_ operation: @escaping @MainActor () async -> T) async -> T {
        let previous = tail
        let task = Task { @MainActor () -> T in
            await previous?.value
            return await operation()
        }
        tail = Task { _ = await task.value }
        return await task.value
    }
}
