import Foundation
import GRDB

/// A text enumeration (`02`: enumerations are `text` with a check constraint) that keeps values
/// it does not know. A newer server or peer can add a value without breaking local decoding.
public protocol OpenEnum: RawRepresentable, Hashable, Sendable, Codable, DatabaseValueConvertible,
    ExpressibleByStringLiteral, CustomStringConvertible where RawValue == String, StringLiteralType == String
{
    init(rawValue: String)
}

extension OpenEnum {
    public init(stringLiteral value: String) { self.init(rawValue: value) }
    public var description: String { rawValue }
}

// MARK: - Library

public struct ItemType: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let image: Self = "image"
    public static let snip: Self = "snip"
    public static let bookmark: Self = "bookmark"
    public static let link: Self = "link"
    public static let note: Self = "note"
    public static let text: Self = "text"
    public static let file: Self = "file"
    public static let product: Self = "product"
    public static let auction: Self = "auction"
    public static let article: Self = "article"
    public static let video: Self = "video"
}

public struct CapturedBy: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let `extension`: Self = "extension"
    public static let mac: Self = "mac"
    public static let ios: Self = "ios"
    public static let share: Self = "share"
    public static let `import`: Self = "import"
    /// The web library (WP-10.1, ADR-0012).
    public static let web: Self = "web"
}

public struct AssetRole: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let original: Self = "original"
    public static let screenshot: Self = "screenshot"
    public static let thumbnail: Self = "thumbnail"
    public static let polished: Self = "polished"
    public static let articleImage: Self = "article_image"
    public static let articleHtml: Self = "article_html"
    public static let transcript: Self = "transcript"
    public static let snapshot: Self = "snapshot"

    /// `02`: `original`, `screenshot` and `snapshot` go to `originals`; the rest to `derived`.
    public var bucket: StorageBucket {
        [.original, .screenshot, .snapshot].contains(self) ? .originals : .derived
    }
}

public struct Acquisition: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let pageLocal: Self = "page_local"
    public static let pageLocalReencoded: Self = "page_local_reencoded"
    public static let backgroundFetch: Self = "background_fetch"
    public static let serverFetch: Self = "server_fetch"
    public static let screenshot: Self = "screenshot"
    public static let share: Self = "share"
    public static let `import`: Self = "import"
    public static let worker: Self = "worker"
}

public struct StorageBucket: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let originals: Self = "originals"
    public static let derived: Self = "derived"
}

public struct AssetState: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let pendingUpload: Self = "pending_upload"
    public static let uploaded: Self = "uploaded"
    public static let failed: Self = "failed"
}

public struct TagSource: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let user: Self = "user"
    public static let rule: Self = "rule"
}

public struct TagRuleMatch: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let domain: Self = "domain"
    public static let type: Self = "type"
    public static let collection: Self = "collection"
}

public struct LinkRelation: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let sameVariant: Self = "same_variant"
    public static let alternative: Self = "alternative"
    public static let comparable: Self = "comparable"
}

// MARK: - Listings

public struct ListingSite: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let amazon: Self = "amazon"
    public static let hibid: Self = "hibid"
    public static let liveauctioneers: Self = "liveauctioneers"
    public static let proxibid: Self = "proxibid"
    public static let bidsquare: Self = "bidsquare"
    public static let bidwrangler: Self = "bidwrangler"
    public static let generic: Self = "generic"
}

public struct PolishState: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let none: Self = "none"
    public static let waitingForInput: Self = "waiting_for_input"
    public static let pending: Self = "pending"
    public static let ready: Self = "ready"
    public static let failed: Self = "failed"
    public static let disabled: Self = "disabled"
}

public struct AuctionKind: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let timed: Self = "timed"
    public static let live: Self = "live"
}

public struct AuctionStatus: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let open: Self = "open"
    public static let closing: Self = "closing"
    public static let closed: Self = "closed"
    /// A tracked lot that vanished from a complete catalog read (WP-6.1); it can come back.
    public static let removed: Self = "removed"
    public static let unknown: Self = "unknown"
}

public struct ObservedBy: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let capture: Self = "capture"
    public static let refresh: Self = "refresh"
    public static let visit: Self = "visit"
}

public struct RefreshCapability: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let unattended: Self = "unattended"
    public static let openPageOnly: Self = "open_page_only"
    public static let visitOnly: Self = "visit_only"
}

public struct RefreshState: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let ok: Self = "ok"
    public static let blocked: Self = "blocked"
    public static let challenge: Self = "challenge"
    public static let failed: Self = "failed"
    public static let disabled: Self = "disabled"
}

public struct PriceObservationKind: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let ownRefresh: Self = "own_refresh"
    public static let visit: Self = "visit"
    public static let external: Self = "external"
}

// MARK: - Reminders

public struct ReminderKind: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let relative: Self = "relative"
    public static let absolute: Self = "absolute"
}

public struct ReminderAnchor: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let endsAt: Self = "ends_at"
    public static let startsAt: Self = "starts_at"
}

public struct DeliveryChannel: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let localExpected: Self = "local_expected"
    public static let apnsAlert: Self = "apns_alert"
    public static let apnsWake: Self = "apns_wake"
}

public struct DeliveryState: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let queued: Self = "queued"
    public static let accepted: Self = "accepted"
    public static let failed: Self = "failed"
    public static let expired: Self = "expired"
    public static let skippedDenied: Self = "skipped_denied"
    public static let skippedNoToken: Self = "skipped_no_token"
}

// MARK: - Reading and transcripts

public struct ReadingState: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let linkSaved: Self = "link_saved"
    public static let preparing: Self = "preparing"
    public static let available: Self = "available"
    public static let failed: Self = "failed"
    public static let unsupported: Self = "unsupported"
}

public struct ExtractedBy: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let extensionDom: Self = "extension_dom"
    public static let serverFetch: Self = "server_fetch"
}

public struct TranscriptState: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let queued: Self = "queued"
    public static let preparing: Self = "preparing"
    public static let available: Self = "available"
    public static let failed: Self = "failed"
    public static let unsupported: Self = "unsupported"
}

public struct TranscriptSource: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let captions: Self = "captions"
    public static let asr: Self = "asr"
}

// MARK: - Devices

public struct DevicePlatform: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let mac: Self = "mac"
    public static let ios: Self = "ios"
    public static let ipad: Self = "ipad"
    public static let firefox: Self = "firefox"
    /// The web library (WP-10.1, ADR-0012).
    public static let web: Self = "web"
}

public struct APNsEnvironment: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let development: Self = "development"
    public static let production: Self = "production"
}

public struct NotificationPermission: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let unknown: Self = "unknown"
    public static let allowed: Self = "allowed"
    public static let denied: Self = "denied"
}

// MARK: - Client-only

/// `sync_push` entity names: the 26 synced tables, plus `jobs` for `rerun`.
public struct SyncEntity: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let items: Self = "items"
    public static let assets: Self = "assets"
    public static let collections: Self = "collections"
    public static let itemCollections: Self = "item_collections"
    public static let itemTags: Self = "item_tags"
    public static let tagRules: Self = "tag_rules"
    public static let noteRevisions: Self = "note_revisions"
    public static let itemLinks: Self = "item_links"
    public static let productDetails: Self = "product_details"
    public static let auctionDetails: Self = "auction_details"
    public static let priceObservations: Self = "price_observations"
    public static let reminders: Self = "reminders"
    public static let reminderDeliveries: Self = "reminder_deliveries"
    public static let readingContent: Self = "reading_content"
    public static let transcripts: Self = "transcripts"
    public static let devices: Self = "devices"
    public static let userSettings: Self = "user_settings"
    public static let reminderScheduleState: Self = "reminder_schedule_state"
    // WP-6.1 (protocol 2): the auction tracker.
    public static let auctions: Self = "auctions"
    public static let auctionLots: Self = "auction_lots"
    public static let itemAttributes: Self = "item_attributes"
    public static let assistantCalls: Self = "assistant_calls"
    // WP-7.1: research, the priority list, the profile and past purchases.
    public static let researchReports: Self = "research_reports"
    public static let planEntries: Self = "plan_entries"
    public static let assistantProfile: Self = "assistant_profile"
    public static let pastPurchases: Self = "past_purchases"
    public static let jobs: Self = "jobs"
}

public struct OutboxOp: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let upsert: Self = "upsert"
    public static let delete: Self = "delete"
    public static let restore: Self = "restore"
    public static let purge: Self = "purge"
    public static let report: Self = "report"
    public static let rerun: Self = "rerun"
}

public struct DraftKind: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let note: Self = "note"
    public static let snip: Self = "snip"
    public static let quickCapture: Self = "quick_capture"
}

public struct DownloadState: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let queued: Self = "queued"
    public static let downloading: Self = "downloading"
    public static let failed: Self = "failed"
}

public struct PinTarget: OpenEnum {
    public let rawValue: String
    public init(rawValue: String) { self.rawValue = rawValue }
    public static let item: Self = "item"
    public static let collection: Self = "collection"
    public static let library: Self = "library"
}
