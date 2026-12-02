import Foundation
import SaverCore

/// The device whose upload the item waits for: its `devices` row, if this Mac pulled it.
/// `last_seen_at` is a silent field (`02`), so the value is the one of the row's last pull.
struct DeviceInfo: Equatable, Sendable {
    var name: String?
    var lastSeen: Date?
}

/// What an item's card and detail say about its sync and content state (`02` §12 strings).
/// Built from the derivation output, so the UI never presents an arriving or missing image as
/// complete (TEST-26).
struct ItemStatusPresentation: Equatable, Sendable {
    enum Content: Equatable, Sendable {
        /// Every required file is on this Mac.
        case complete
        /// On the server, not on this Mac.
        case notDownloaded
        /// Another device has not uploaded it yet.
        case arriving(DeviceInfo?)
        /// A required file failed (`asset_failed`).
        case missing
    }

    let type: ItemType
    let sync: StatusDerivation.Sync
    let content: Content
    let availableOffline: Bool
    let online: Bool

    init(type: ItemType, output: StatusDerivation.Output, online: Bool, arrivingFrom: DeviceInfo?) {
        self.type = type
        sync = output.sync
        availableOffline = output.availableOffline
        self.online = online
        content =
            switch output.content {
            case .completeHere: .complete
            case .notDownloaded: .notDownloaded
            case .arriving: .arriving(arrivingFrom)
            case .missing: .missing
            }
    }

    var syncText: String {
        switch sync {
        case .needsAttention: String(localized: "Needs attention")
        case .waiting: String(localized: "Waiting to sync")
        case .syncing: String(localized: "Syncing")
        case .savedHere: String(localized: "Saved on this device")
        case .synced: String(localized: "Synced")
        }
    }

    /// The content line of the detail view; nil when there is nothing to say.
    func contentText(now: Date = Date()) -> String? {
        switch content {
        case .complete:
            availableOffline ? String(localized: "Available offline here") : nil
        case .notDownloaded:
            online ? String(localized: "Downloading…") : String(localized: "Needs a connection")
        case let .arriving(device):
            arrivingText(device, now: now)
        case .missing:
            showsImage ? String(localized: "Image missing") : String(localized: "File missing")
        }
    }

    /// The one state line of a grid card: the content problem if there is one, else the sync state.
    var cardText: String {
        switch content {
        case .arriving:
            showsImage ? String(localized: "Image still arriving") : String(localized: "File still arriving")
        case .missing, .notDownloaded where !online:
            contentText() ?? syncText
        default:
            syncText
        }
    }

    var isArriving: Bool {
        if case .arriving = content { return true }
        return false
    }

    /// Image-led types say "Image"; files, articles and transcripts say "File".
    var showsImage: Bool {
        [.image, .snip, .product, .auction].contains(type)
    }

    private func arrivingText(_ device: DeviceInfo?, now: Date) -> String {
        let name = device?.name.flatMap { $0.isEmpty ? nil : $0 }
        let seen = device?.lastSeen.map { Self.relative().localizedString(for: $0, relativeTo: now) }
        switch (showsImage, name, seen) {
        case let (true, name?, seen?): return String(localized: "Image still arriving from \(name), last seen \(seen)")
        case let (true, name?, nil): return String(localized: "Image still arriving from \(name)")
        case (true, nil, _): return String(localized: "Image still arriving")
        case let (false, name?, seen?): return String(localized: "File still arriving from \(name), last seen \(seen)")
        case let (false, name?, nil): return String(localized: "File still arriving from \(name)")
        case (false, nil, _): return String(localized: "File still arriving")
        }
    }

    private static func relative() -> RelativeDateTimeFormatter {
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .full
        return formatter
    }
}
