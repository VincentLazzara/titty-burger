import Foundation
import GRDB

/// `listing_fills` (client-only, WP-3.10): reading a tracked listing on this device. It never
/// syncs. Only the device that saved the item has a row, so only that device fills the item.
public struct ListingFill: SaverRecord, PersistableRecord {
    public static let databaseTableName = "listing_fills"
    public var itemId: EntityID
    public var url: String
    public var state: ListingFillState
    /// Reads that ended in a failure since the last success or Retry.
    public var attempts: Int
    /// `ListingReadFailure.code` of the last failure; `cover_failed` on a done fill without a cover.
    public var lastError: String?
    public var lastAttemptAt: Date?
    public var filledAt: Date?
    public var updatedAt: Date

    public init(
        itemId: EntityID, url: String, state: ListingFillState, attempts: Int = 0, lastError: String? = nil,
        lastAttemptAt: Date? = nil, filledAt: Date? = nil, updatedAt: Date
    ) {
        self.itemId = itemId
        self.url = url
        self.state = state
        self.attempts = attempts
        self.lastError = lastError
        self.lastAttemptAt = lastAttemptAt
        self.filledAt = filledAt
        self.updatedAt = updatedAt
    }

    /// Migration `listing_fills` in `Schema`.
    static let schema = [
        """
        CREATE TABLE listing_fills (
            item_id TEXT PRIMARY KEY NOT NULL,
            url TEXT NOT NULL,
            state TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            last_attempt_at TEXT,
            filled_at TEXT,
            updated_at TEXT NOT NULL
        ) STRICT
        """,
        "CREATE INDEX listing_fills_state_idx ON listing_fills (state)",
    ]
}

public struct ListingFillState: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    /// Saved; waiting for a read.
    public static let pending: Self = "pending"
    /// A read runs now. A row left in this state by a process that ended is pending again.
    public static let reading: Self = "reading"
    public static let failed: Self = "failed"
    public static let done: Self = "done"
    /// A shared URL that the registry does not match (iPhone): not a listing, left as it is.
    public static let notListing: Self = "not_listing"
}
