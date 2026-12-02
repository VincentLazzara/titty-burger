import Foundation
import GRDB

/// Base of every local record. Columns use the server's snake_case names; write acronyms as words
/// (`sourceUrl`) so the snake_case conversion round-trips. Ids: `EntityID` text. Dates: `StoreDate`.
/// `numeric`: `Decimal` text (cast to REAL to sort). `uuid[]`, `jsonb`: JSON text.
public protocol SaverRecord: Codable, Sendable, Equatable, FetchableRecord, MutablePersistableRecord {}

extension SaverRecord {
    public static var databaseColumnDecodingStrategy: DatabaseColumnDecodingStrategy { .convertFromSnakeCase }
    public static var databaseColumnEncodingStrategy: DatabaseColumnEncodingStrategy { .convertToSnakeCase }

    public static func databaseDateDecodingStrategy(for column: String) -> DatabaseDateDecodingStrategy {
        .custom(StoreDate.date)
    }

    public static func databaseDateEncodingStrategy(for column: String) -> DatabaseDateEncodingStrategy {
        .custom(StoreDate.text)
    }
}

/// A row of a synced table in `02`, minus `user_id` (one database per user) and server-only columns.
public protocol SyncedRecord: SaverRecord, PersistableRecord, Identifiable where ID == EntityID {
    static var entity: SyncEntity { get }
    var id: EntityID { get }
    /// Server times; local times until the first pull.
    var createdAt: Date { get set }
    var updatedAt: Date { get set }
    var deletedAt: Date? { get set }
    /// `{"<field>": "<hlc>"}`; map fields use `"<field>.<key>"`.
    var fieldVersions: [String: String] { get set }
    /// Nil until the server has applied the row.
    var seq: Int64? { get set }
}

extension SyncedRecord {
    public static var databaseTableName: String { entity.rawValue }
}

public enum SyncedTables {
    public static let all: [any SyncedRecord.Type] = [
        Item.self, Asset.self, LibraryCollection.self, CollectionMembership.self, ItemTag.self, TagRule.self,
        NoteRevision.self, ItemLink.self, ProductDetails.self, AuctionDetails.self, PriceObservation.self,
        Reminder.self, ReminderDelivery.self, ReadingContent.self, Transcript.self, Device.self,
        UserSettings.self, ReminderScheduleState.self, Auction.self, AuctionLot.self, ItemAttributes.self,
        AssistantCall.self, ResearchReport.self, PlanEntry.self, AssistantProfile.self, PastPurchase.self,
    ]

    public static func type(for entity: SyncEntity) -> (any SyncedRecord.Type)? {
        all.first { $0.entity == entity }
    }
}
