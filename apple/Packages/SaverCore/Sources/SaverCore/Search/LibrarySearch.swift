import Foundation
import GRDB

/// The date filter of a search: a preset, or a range of whole days in the device's calendar.
public enum SearchDates: Hashable, Sendable {
    case preset(DatePreset)
    /// From the start of `from` to the end of `to`; either end may be open.
    case range(from: Date?, to: Date?)

    /// `created_at` must be at or after `start` and before `end`.
    public func interval(now: Date, calendar: Calendar = .current) -> (start: Date?, end: Date?) {
        switch self {
        case let .preset(preset):
            return (preset.start(now: now, calendar: calendar), nil)
        case let .range(from, to):
            let start = from.map { calendar.startOfDay(for: $0) }
            let end = to.flatMap { calendar.date(byAdding: .day, value: 1, to: calendar.startOfDay(for: $0)) }
            return (start, end)
        }
    }
}

/// What the user asks for (LIB-07): words, plus type, collection, date and color filters. Every set
/// part must match (AND); within types and within colors, any value matches (OR).
public struct SearchCriteria: Hashable, Sendable {
    public var text: String
    /// Empty means every type.
    public var types: Set<ItemType>
    /// The collection or one of its subcollections.
    public var collectionID: EntityID?
    public var dates: SearchDates?
    /// Empty means every color. An item without `dominant_color` matches no color.
    public var colors: Set<ColorBucket>

    public init(
        text: String = "", types: Set<ItemType> = [], collectionID: EntityID? = nil, dates: SearchDates? = nil,
        colors: Set<ColorBucket> = []
    ) {
        self.text = text
        self.types = types
        self.collectionID = collectionID
        self.dates = dates
        self.colors = colors
    }

    public var trimmedText: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    public var hasText: Bool { !trimmedText.isEmpty }

    public var hasFilters: Bool { !types.isEmpty || collectionID != nil || dates != nil || !colors.isEmpty }

    public var isEmpty: Bool { !hasText && !hasFilters }

    /// The type, date and color filters for `item`. `inCollection` is whether the item has a live
    /// membership in the chosen collection or a subcollection (ignored without a collection filter).
    public func passes(_ item: Item, inCollection: Bool, now: Date = Date(), calendar: Calendar = .current) -> Bool {
        if !types.isEmpty, !types.contains(item.type) { return false }
        if collectionID != nil, !inCollection { return false }
        if let dates {
            let (start, end) = dates.interval(now: now, calendar: calendar)
            if let start, item.createdAt < start { return false }
            if let end, item.createdAt >= end { return false }
        }
        if !colors.isEmpty {
            guard let bucket = ColorBucket.of(hex: item.dominantColor), colors.contains(bucket) else { return false }
        }
        return true
    }

    /// The `search` request for the text and the filters the server knows (colors stay local).
    public func serverRequest(trash: Bool, now: Date = Date(), calendar: Calendar = .current) -> ServerSearchRequest {
        let (start, end) = dates?.interval(now: now, calendar: calendar) ?? (nil, nil)
        return ServerSearchRequest(
            query: trimmedText, trash: trash, types: types, collectionID: collectionID, createdFrom: start,
            createdTo: end)
    }
}

/// Whose content the results cover (LIB-07: "make clear whether results cover only content
/// available on that device").
public enum SearchCoverage: Hashable, Sendable {
    /// Local matches merged with the server's.
    case deviceAndServer
    /// Local matches only.
    case deviceOnly(DeviceOnlyReason)

    public enum DeviceOnlyReason: Hashable, Sendable {
        case offline
        /// Not signed in, or the request failed.
        case serverUnavailable
    }

    public var deviceOnly: Bool {
        if case .deviceOnly = self { return true }
        return false
    }
}

/// The text part of a search, merged by item id.
public struct TextSearchResults: Sendable, Equatable {
    /// Local matches, plus server matches whose item is on this device.
    public var matches: Set<EntityID>
    /// Server matches that matched only through article or transcript text that is not on this
    /// device: opening that content needs a connection.
    public var needsConnection: Set<EntityID>
    public var coverage: SearchCoverage
    /// Server matches whose item has not reached this device yet (the next pull brings them).
    public var notHereYet: Int
    /// The server had more matches than it returned.
    public var truncated: Bool

    public init(
        matches: Set<EntityID>, needsConnection: Set<EntityID> = [], coverage: SearchCoverage, notHereYet: Int = 0,
        truncated: Bool = false
    ) {
        self.matches = matches
        self.needsConnection = needsConnection
        self.coverage = coverage
        self.notHereYet = notHereYet
        self.truncated = truncated
    }
}

/// Text search on a device: the local FTS (`item_search`) over the content here, and, when online,
/// the `search` RPC over the content on the server (WP-2.7).
public enum LibrarySearch {
    /// Item ids (live, in Trash or purged) whose fields here contain every word of `text` as a prefix.
    public static func localMatches(_ db: Database, text: String) throws -> Set<EntityID> {
        guard let pattern = FTS5Pattern(matchingAllPrefixesIn: text) else { return [] }
        return Set(
            try EntityID.fetchAll(
                db,
                sql: """
                    SELECT d.item_id FROM item_search JOIN search_docs d ON d.doc = item_search.rowid
                    WHERE item_search MATCH ?
                    """,
                arguments: [pattern]))
    }

    /// Merges server hits into the local matches. A server hit whose item is not here is counted,
    /// not shown. A server-only hit needs a connection when it matched article or transcript text
    /// that is not in `search_text` here.
    public static func merge(
        local: Set<EntityID>, server: [ServerSearchHit], known: Set<EntityID>, textHere: [EntityID: Set<SearchField>]
    ) -> (matches: Set<EntityID>, needsConnection: Set<EntityID>, notHereYet: Int) {
        var matches = local
        var needsConnection = Set<EntityID>()
        var notHereYet = 0
        for hit in server where !local.contains(hit.itemID) {
            guard known.contains(hit.itemID) else {
                notHereYet += 1
                continue
            }
            matches.insert(hit.itemID)
            let missing = hit.matched.intersection(SearchField.downloaded).subtracting(textHere[hit.itemID] ?? [])
            if !missing.isEmpty { needsConnection.insert(hit.itemID) }
        }
        return (matches, needsConnection, notHereYet)
    }

    /// What the server said about one request.
    public enum ServerOutcome: Sendable, Equatable {
        case response(ServerSearchResponse)
        case unavailable(SearchCoverage.DeviceOnlyReason)
    }

    /// Runs the text part of `criteria`: the local matches, then the server when `online` and
    /// `server` is set, merged.
    public static func run(
        _ criteria: SearchCriteria, trash: Bool, store: LocalStore, server: (any ServerSearching)?, online: Bool,
        now: Date = Date(), calendar: Calendar = .current
    ) async throws -> TextSearchResults {
        let local = try await local(criteria.trimmedText, store: store, now: now)
        let outcome = await ask(server, criteria.serverRequest(trash: trash, now: now, calendar: calendar), online: online)
        return try await merge(local: local, outcome, store: store)
    }

    /// Brings `search_text` up to date, then reads the local matches of `text`.
    public static func local(_ text: String, store: LocalStore, now: Date = Date()) async throws -> Set<EntityID> {
        try SearchTextIndex.update(store, now: now)
        return try await store.pool.read { db in try localMatches(db, text: text) }
    }

    /// Sends `request` when `online` and `server` is set. A failed request is `unavailable`.
    public static func ask(_ server: (any ServerSearching)?, _ request: ServerSearchRequest, online: Bool) async
        -> ServerOutcome
    {
        guard online else { return .unavailable(.offline) }
        guard let server else { return .unavailable(.serverUnavailable) }
        do {
            return .response(try await server.search(request))
        } catch {
            if !(error is CancellationError) { SaverLog.failure(.sync, "search_failed", error) }
            return .unavailable(.serverUnavailable)
        }
    }

    /// The local matches with the server's, by item id (`merge(local:server:known:textHere:)`).
    public static func merge(local: Set<EntityID>, _ outcome: ServerOutcome, store: LocalStore) async throws
        -> TextSearchResults
    {
        let response: ServerSearchResponse
        switch outcome {
        case let .unavailable(reason): return TextSearchResults(matches: local, coverage: .deviceOnly(reason))
        case let .response(value): response = value
        }
        let ids = Set(response.results.map(\.itemID)).subtracting(local)
        let (known, here) = try await store.pool.read { db in
            let known = try EntityID.fetchSet(
                db, sql: "SELECT id FROM items WHERE purged_at IS NULL AND id IN (SELECT value FROM json_each(?))",
                arguments: [String(decoding: try JSONEncoder().encode(ids.map(\.string)), as: UTF8.self)])
            return (known, try SearchTextIndex.fieldsHere(db, items: ids))
        }
        let merged = merge(local: local, server: response.results, known: known, textHere: here)
        return TextSearchResults(
            matches: merged.matches, needsConnection: merged.needsConnection, coverage: .deviceAndServer,
            notHereYet: merged.notHereYet, truncated: response.truncated)
    }
}
