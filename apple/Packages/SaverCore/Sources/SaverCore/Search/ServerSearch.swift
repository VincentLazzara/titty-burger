import Foundation

/// The parts of an item that a search word can match (`search` RPC `matched`).
public struct SearchField: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let title: Self = "title"
    public static let notes: Self = "notes"
    public static let source: Self = "source"
    public static let tags: Self = "tags"
    public static let article: Self = "article"
    public static let transcript: Self = "transcript"

    /// Text that is on a device only after its asset downloads (`search_text`).
    public static let downloaded: Set<SearchField> = [.article, .transcript]
}

/// `search` (WP-2.7, `0014_search.sql`): server full-text search over the caller's items. Every word
/// must match the start of a word in some field; words may match in different fields.
public struct ServerSearchRequest: Encodable, Sendable, Equatable {
    public var query: String
    /// Search Trash instead of live items.
    public var trash: Bool
    /// Empty means every type.
    public var types: Set<ItemType>
    /// The collection or one of its subcollections.
    public var collectionID: EntityID?
    /// Inclusive.
    public var createdFrom: Date?
    /// Exclusive.
    public var createdTo: Date?
    /// The server allows at most 1,000.
    public var limit: Int

    public init(
        query: String, trash: Bool = false, types: Set<ItemType> = [], collectionID: EntityID? = nil,
        createdFrom: Date? = nil, createdTo: Date? = nil, limit: Int = 500
    ) {
        self.query = query
        self.trash = trash
        self.types = types
        self.collectionID = collectionID
        self.createdFrom = createdFrom
        self.createdTo = createdTo
        self.limit = limit
    }

    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol_version", query, trash, types, collectionID = "collection_id"
        case createdFrom = "created_from", createdTo = "created_to", limit
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(SyncProtocol.version, forKey: .protocolVersion)
        try container.encode(query, forKey: .query)
        try container.encode(trash, forKey: .trash)
        if !types.isEmpty { try container.encode(types.map(\.rawValue).sorted(), forKey: .types) }
        try container.encodeIfPresent(collectionID, forKey: .collectionID)
        try container.encodeIfPresent(createdFrom.map(WireDate.string), forKey: .createdFrom)
        try container.encodeIfPresent(createdTo.map(WireDate.string), forKey: .createdTo)
        try container.encode(limit, forKey: .limit)
    }
}

public struct ServerSearchHit: Decodable, Sendable, Hashable {
    public var itemID: EntityID
    public var matched: Set<SearchField>

    public init(itemID: EntityID, matched: Set<SearchField>) {
        self.itemID = itemID
        self.matched = matched
    }

    enum CodingKeys: String, CodingKey {
        case itemID = "item_id", matched
    }
}

public struct ServerSearchResponse: Decodable, Sendable, Equatable {
    /// Newest item first.
    public var results: [ServerSearchHit]
    /// More items matched than `limit`.
    public var truncated: Bool
    public var serverTime: Date?

    public init(results: [ServerSearchHit], truncated: Bool = false, serverTime: Date? = nil) {
        self.results = results
        self.truncated = truncated
        self.serverTime = serverTime
    }

    enum CodingKeys: String, CodingKey {
        case results, truncated, serverTime = "server_time"
    }
}

/// Sends `search`. `RemoteAccount` is the real one; tests pass a fake.
public protocol ServerSearching: Sendable {
    func search(_ request: ServerSearchRequest) async throws -> ServerSearchResponse
}

extension SyncRPC {
    public func search(_ request: ServerSearchRequest) async throws -> ServerSearchResponse {
        try await invoke("search", request)
    }
}

extension RemoteAccount: ServerSearching {
    public func search(_ request: ServerSearchRequest) async throws -> ServerSearchResponse {
        try await rpc.search(request)
    }
}
