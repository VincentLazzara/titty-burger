import Foundation

/// Status derivation (`02` §12): one pure function, the same in every layer. Cases:
/// `tools/fixtures/status-cases.json`.
public enum StatusDerivation {
    public enum Sync: String, Sendable, Codable {
        case needsAttention = "needs_attention", waiting, syncing, savedHere = "saved_here", synced
    }

    public enum Content: String, Sendable, Codable {
        case missing, arriving, notDownloaded = "not_downloaded", completeHere = "complete_here"
    }

    public enum Network: String, Sendable, Codable {
        case online, offline
    }

    public struct AssetInput: Sendable, Equatable {
        public var id: EntityID
        public var role: AssetRole
        public var serverState: AssetState
        public var originHere: Bool
        public var local: Bool
        public var uploading: Bool
        /// `assets.mime`: a stored video's file is `video/*` or `audio/*` (ADR-0020).
        public var mime: String?
        /// `assets.deleted_at` is set.
        public var deleted: Bool

        public init(
            id: EntityID, role: AssetRole, serverState: AssetState, originHere: Bool, local: Bool, uploading: Bool = false,
            mime: String? = nil, deleted: Bool = false
        ) {
            self.id = id
            self.role = role
            self.serverState = serverState
            self.originHere = originHere
            self.local = local
            self.uploading = uploading
            self.mime = mime
            self.deleted = deleted
        }
    }

    public struct Input: Sendable, Equatable {
        public var type: ItemType
        public var coverAssetId: EntityID?
        public var pending: Int
        public var inFlight: Int
        public var pausedError: String?
        public var network: Network
        public var session: SessionState
        /// Every asset row of the item this device holds.
        public var assets: [AssetInput]
        /// `reading_content.state`, or `transcripts.state` for a video.
        public var reading: String?

        public init(
            type: ItemType, coverAssetId: EntityID? = nil, pending: Int = 0, inFlight: Int = 0,
            pausedError: String? = nil, network: Network = .online, session: SessionState = .valid,
            assets: [AssetInput] = [], reading: String? = nil
        ) {
            self.type = type
            self.coverAssetId = coverAssetId
            self.pending = pending
            self.inFlight = inFlight
            self.pausedError = pausedError
            self.network = network
            self.session = session
            self.assets = assets
            self.reading = reading
        }
    }

    public struct Output: Sendable, Equatable {
        public var sync: Sync
        public var content: Content
        public var availableOffline: Bool
    }

    public static func derive(_ item: Input) -> Output {
        let (required, missingSlots) = requiredAssets(item)
        let inFlight = item.inFlight > 0 || required.contains { $0.uploading }
        let ownUploads = required.contains { $0.serverState == .pendingUpload && $0.originHere }
        let pending = item.pending > 0 || inFlight || ownUploads
        let blocked = item.network == .offline || item.session != .valid
        let failed = required.contains { $0.serverState == .failed }

        let sync: Sync =
            if item.pausedError != nil || failed { .needsAttention }
            else if pending && blocked { .waiting }
            else if inFlight { .syncing }
            else if pending { .savedHere }
            else { .synced }

        let content: Content =
            if failed { .missing }
            else if missingSlots > 0 || required.contains(where: { $0.serverState == .pendingUpload && !$0.originHere }) {
                .arriving
            } else if required.contains(where: { $0.serverState == .uploaded && !$0.local }) { .notDownloaded }
            else { .completeHere }

        let offline = content == .completeHere && (storedVideo(item) || !reads(item) || item.reading == "available")
        return Output(sync: sync, content: content, availableOffline: offline)
    }

    /// Live originals with a `video/*` or `audio/*` mime: a stored video's file (ADR-0020).
    static func mediaOriginals(_ item: Input) -> [AssetInput] {
        item.assets.filter { asset in
            guard asset.role == .original, !asset.deleted, let mime = asset.mime else { return false }
            return mime.hasPrefix("video/") || mime.hasPrefix("audio/")
        }
    }

    /// A video whose file is stored (ADR-0020). A linked video has no such original.
    static func storedVideo(_ item: Input) -> Bool {
        item.type == .video && !mediaOriginals(item).isEmpty
    }

    /// Articles and videos, and a bookmark made available for reading (DEC-10).
    static func reads(_ item: Input) -> Bool {
        item.type == .article || item.type == .video || (item.type == .bookmark && item.reading != nil)
    }

    /// The required assets, and how many required roles have no asset row yet.
    static func requiredAssets(_ item: Input) -> ([AssetInput], Int) {
        let byRole = Dictionary(grouping: item.assets, by: \.role)
        func role(_ role: AssetRole) -> [AssetInput] { byRole[role] ?? [] }
        var slots: [[AssetInput]] = []
        switch item.type {
        case .image:
            slots = [role(.original).isEmpty ? role(.screenshot) : role(.original), role(.thumbnail)]
        case .snip:
            slots = [role(.screenshot), role(.thumbnail)]
        case .file:
            slots = [role(.original)]
        case .video where storedVideo(item):
            // The file, its poster when it has one (a thumbnail, else a fallback screenshot), plus the
            // transcript once available.
            let poster = role(.thumbnail).isEmpty ? role(.screenshot) : role(.thumbnail)
            slots = [mediaOriginals(item)]
            if !poster.isEmpty { slots.append(poster) }
            if item.reading == "available" { slots.append(role(.transcript)) }
        case .product, .auction:
            if let cover = item.coverAssetId {
                slots = [item.assets.filter { $0.id == cover }, role(.thumbnail)]
            }
        default:
            if reads(item) && item.reading == "available" {
                slots = item.type == .video ? [role(.transcript)] : [role(.articleHtml)] + role(.articleImage).map { [$0] }
            }
        }
        return (slots.flatMap { $0 }, slots.filter(\.isEmpty).count)
    }
}
