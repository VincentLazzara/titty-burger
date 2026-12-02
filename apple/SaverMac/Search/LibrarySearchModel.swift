import Foundation
import Observation
import SaverCore

/// One library window's search (WP-2.7, LIB-07): the words and filters, the merged text results,
/// and the `narrowing` it gives the window's browser. Words go to the local FTS and, when online,
/// to the `search` RPC; filters run in memory over the library. Both apply to the sidebar choice.
@MainActor
@Observable
final class LibrarySearchModel {
    @ObservationIgnored private(set) weak var browser: LibraryBrowser?
    let library: LibraryModel
    @ObservationIgnored let server: (any ServerSearching)?
    @ObservationIgnored private weak var app: AppModel?
    @ObservationIgnored var now: @Sendable () -> Date = { Date() }
    /// The pause after a keystroke before the search runs.
    @ObservationIgnored var typingDelay: Duration = .milliseconds(250)

    /// The filter popover's choices (and the words of callers that set them directly).
    var criteria = SearchCriteria() {
        didSet {
            guard criteria != oldValue else { return }
            apply()
            schedule(delay: criteria.text != oldValue.text ? typingDelay : .zero, askServer: true)
        }
    }
    /// The search bar's chips and the text still being typed (WP-9.3). They narrow together with
    /// `criteria` (`ChipSearch.resolve`).
    var chips = ChipSearch() {
        didSet {
            guard chips != oldValue else { return }
            apply()
            let typed = chips.chips == oldValue.chips
            schedule(delay: typed ? typingDelay : .zero, askServer: true)
        }
    }

    /// Everything the search asks for now: the filters and the chips, resolved for today.
    var resolved: ChipSearch.Resolved { chips.resolve(now: now(), base: criteria) }
    /// The text results of the current words; nil without words or before the first run.
    private(set) var results: TextSearchResults?
    private(set) var searching = false
    /// Changes when Command-F asks the search field to take focus.
    var focusRequests = 0

    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var cached: (request: ServerSearchRequest, outcome: LibrarySearch.ServerOutcome)?

    init(browser: LibraryBrowser, library: LibraryModel, server: (any ServerSearching)?, app: AppModel?) {
        self.browser = browser
        self.library = library
        self.server = server
        self.app = app
        observe()
    }

    /// Words, a chip or a filter are set.
    var active: Bool { !criteria.isEmpty || !chips.isEmpty }

    /// Matching items the window shows (the sidebar choice applies too).
    var count: Int { browser?.visibleItems.count ?? 0 }

    /// Shown matches whose matching text is not here (`TextSearchResults.needsConnection`).
    var needsConnection: [EntityID] {
        guard let results, resolved.criteria.hasText, !results.needsConnection.isEmpty else { return [] }
        return browser?.visibleIDs.filter(results.needsConnection.contains) ?? []
    }

    /// The scope of word matches: nil without words or while the first run is pending.
    var coverage: SearchCoverage? { resolved.criteria.hasText ? results?.coverage : nil }

    func clear() {
        criteria = SearchCriteria()
        chips = ChipSearch()
    }

    /// Runs the search now, server included, and waits for it (Retry; tests).
    func refresh() async {
        task?.cancel()
        guard resolved.criteria.hasText else {
            finishWithoutText()
            return
        }
        generation += 1
        searching = true
        await run(generation, askServer: true)
    }

    // MARK: - Running

    private func schedule(delay: Duration, askServer: Bool) {
        task?.cancel()
        guard resolved.criteria.hasText else {
            finishWithoutText()
            return
        }
        generation += 1
        let generation = generation
        searching = true
        task = Task { [weak self] in
            if delay > .zero {
                try? await Task.sleep(for: delay)
                guard !Task.isCancelled else { return }
            }
            await self?.run(generation, askServer: askServer)
        }
    }

    private func finishWithoutText() {
        generation += 1
        results = nil
        cached = nil
        searching = false
        apply()
    }

    /// Local matches, then the server's, merged by item id. When only the library changed, the last
    /// server answer to the same request is used again; a request that failed is sent again.
    private func run(_ generation: Int, askServer: Bool) async {
        guard let browser else { return }
        let criteria = resolved.criteria
        let engine = library.engine
        let request = criteria.serverRequest(trash: browser.destination == .trash, now: now())
        let merged: TextSearchResults
        let outcome: LibrarySearch.ServerOutcome
        do {
            let local = try await LibrarySearch.local(criteria.trimmedText, store: engine.store, now: now())
            if !askServer, let cached, cached.request == request, case .response = cached.outcome {
                outcome = cached.outcome
            } else {
                outcome = await LibrarySearch.ask(server, request, online: await engine.online)
            }
            merged = try await LibrarySearch.merge(local: local, outcome, store: engine.store)
        } catch {
            guard !(error is CancellationError) else { return }
            SaverLog.failure(.store, "search_failed", error)
            guard generation == self.generation else { return }
            searching = false
            return
        }
        guard generation == self.generation else { return }
        cached = (request, outcome)
        results = merged
        searching = false
        apply()
    }

    /// Sets the browser's `narrowing`: word matches (when there are words) that pass the filters.
    func apply() {
        guard let browser else { return }
        guard active else {
            if browser.narrowing != nil { browser.narrowing = nil }
            return
        }
        let resolved = resolved
        let criteria = resolved.criteria
        let matches = criteria.hasText ? results?.matches : nil
        // Keep what shows until the first word results arrive.
        if criteria.hasText, matches == nil, !resolved.impossible { return }
        let contents = library.contents
        let family = criteria.collectionID.map(contents.collectionFamily) ?? []
        let now = now()
        var ids = Set<EntityID>()
        for snapshot in contents.items where !resolved.impossible {
            if let matches, !matches.contains(snapshot.id) { continue }
            let inCollection = !(contents.collectionsByItem[snapshot.id]?.isDisjoint(with: family) ?? true)
            guard criteria.passes(snapshot.item, inCollection: inCollection, now: now) else { continue }
            if resolved.hasLocalFilters,
                !resolved.passesLocal(snapshot.item, tags: contents.tagsByItem[snapshot.id] ?? [])
            {
                continue
            }
            ids.insert(snapshot.id)
        }
        if browser.narrowing != ids { browser.narrowing = ids }
    }

    /// Library changes re-run the local part (new items, downloaded articles); the sidebar choice
    /// can switch between live items and Trash; coming online adds the server.
    private func observe() {
        withObservationTracking {
            _ = library.contents
            _ = browser?.destination
            _ = app?.online
        } onChange: { [weak self] in
            Task { @MainActor in
                guard let self else { return }
                self.apply()
                if self.resolved.criteria.hasText { self.schedule(delay: .milliseconds(150), askServer: false) }
                self.observe()
            }
        }
    }
}

/// One search model per library window, kept while its browser exists.
@MainActor
enum LibrarySearchModels {
    private static let models = NSMapTable<LibraryBrowser, LibrarySearchModel>.weakToStrongObjects()

    static func model(for context: LibraryContext) -> LibrarySearchModel {
        if let model = models.object(forKey: context.browser) { return model }
        let model = LibrarySearchModel(
            browser: context.browser, library: context.library, server: context.library.remote, app: context.app)
        models.setObject(model, forKey: context.browser)
        return model
    }
}
