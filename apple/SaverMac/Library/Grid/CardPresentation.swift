import CoreGraphics
import Foundation
import SaverCore

/// The five card widths of the density control (WP-9.4). The setting is the width itself
/// (`library.thumbnailSize`), so an older free value snaps to the nearest step.
enum CardDensity {
    static let widths: [Double] = [180, 240, 300, 400, 520]
    static let defaultWidth = 300.0

    static func step(nearest width: Double) -> Int {
        widths.indices.min { abs(widths[$0] - width) < abs(widths[$1] - width) } ?? 2
    }

    static func width(_ step: Int) -> Double {
        widths[min(max(step, 0), widths.count - 1)]
    }
}

/// How a grid card shows its item (WP-9.4, LIB-05 Rev 07): media first, then only the details
/// that matter for the type.
enum CardStyle: Equatable {
    /// Images and snips: the image only; the state sits on the image.
    case media
    /// Bookmarks, links, articles, videos and files: a cover or a placeholder, the title and the site.
    case link
    /// Notes and ideas: the text on a paper card.
    case text(TextCard)
    /// Products and auctions: the catalog card (WP-3.6).
    case catalog

    init(_ snapshot: ItemSnapshot) {
        if snapshot.catalog != nil {
            self = .catalog
            return
        }
        switch snapshot.item.type {
        case .image, .snip: self = .media
        case .note, .text: self = .text(TextCard(snapshot.item.bodyMd ?? snapshot.item.title ?? ""))
        default: self = .link
        }
    }

    /// The height under the image box. It depends on the type only, so a state change never
    /// moves cards.
    var captionHeight: CGFloat {
        switch self {
        case .media, .text: 0
        case .link: 46
        case .catalog: 40
        }
    }

    /// `captionHeight` of the snapshot's style, without reading a note's text.
    static func captionHeight(_ snapshot: ItemSnapshot) -> CGFloat {
        if snapshot.catalog != nil { return CardStyle.catalog.captionHeight }
        switch snapshot.item.type {
        case .image, .snip, .note, .text: return 0
        default: return CardStyle.link.captionHeight
        }
    }
}

/// The text of a note or idea card: plain, a quotation with its attribution, or a palette.
enum TextCard: Equatable {
    case plain(String)
    case quote(text: String, attribution: String?)
    /// Two or more `#rrggbb` colors and nothing else.
    case palette([String])

    static let excerptLength = 400

    init(_ raw: String) {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let colors = Self.palette(text) {
            self = .palette(colors)
        } else if let quote = Self.quote(text) {
            self = .quote(text: quote.text, attribution: quote.attribution)
        } else {
            self = .plain(String(text.prefix(Self.excerptLength)))
        }
    }

    /// Width over height of the card: short texts are wide, long ones tall.
    var aspect: Double {
        switch self {
        case let .palette(colors): colors.count <= 4 ? 2 : 1.4
        case let .quote(text, _): Self.aspect(length: text.count + 40)
        case let .plain(text): Self.aspect(length: text.count)
        }
    }

    private static func aspect(length: Int) -> Double {
        switch length {
        case ..<60: 1.8
        case ..<140: 1.3
        case ..<260: 1
        default: 0.75
        }
    }

    private static let openers: Set<Character> = ["\"", "“", "„", "«", "'", "‘"]
    private static let closers: Set<Character> = ["\"", "”", "“", "»", "'", "’"]

    /// `"Words." — Someone` or `“Words.” - Someone` or a text in quotation marks.
    private static func quote(_ text: String) -> (text: String, attribution: String?)? {
        guard let first = text.first, openers.contains(first) else { return nil }
        let body = text.dropFirst()
        guard let close = body.lastIndex(where: { closers.contains($0) }), close > body.startIndex else { return nil }
        let quoted = body[..<close].trimmingCharacters(in: .whitespacesAndNewlines)
        var rest = body[body.index(after: close)...].trimmingCharacters(in: .whitespacesAndNewlines)
        guard !quoted.isEmpty else { return nil }
        if rest.isEmpty { return (quoted, nil) }
        guard let dash = rest.first, ["—", "–", "-", "~"].contains(dash) else { return nil }
        rest = String(rest.drop { ["—", "–", "-", "~", " "].contains($0) })
        guard !rest.isEmpty, !rest.contains("\n"), rest.count <= 80 else { return nil }
        return (quoted, rest)
    }

    private static func palette(_ text: String) -> [String]? {
        let tokens = text.split(whereSeparator: { $0.isWhitespace || $0 == "," || $0 == ";" })
        guard tokens.count >= 2, tokens.count <= 12 else { return nil }
        var colors: [String] = []
        for token in tokens {
            let value = token.hasPrefix("#") ? String(token.dropFirst()) : String(token)
            guard value.count == 6, UInt32(value, radix: 16) != nil else { return nil }
            colors.append("#" + value.lowercased())
        }
        return colors
    }
}

/// What the small state label of a card says. Synced items show a glyph only; every other state
/// also shows its words (TEST-26: an arriving image says so).
struct CardStateLabel: Equatable {
    let symbol: String
    let text: String
    let showsText: Bool
    let attention: Bool

    init(_ status: ItemStatusPresentation) {
        text = status.cardText
        attention = status.sync == .needsAttention
        switch status.content {
        case .arriving:
            symbol = "hourglass"
            showsText = true
            return
        case .missing:
            symbol = "exclamationmark.triangle"
            showsText = true
            return
        case .notDownloaded where !status.online:
            symbol = "wifi.slash"
            showsText = true
            return
        default: break
        }
        switch status.sync {
        case .needsAttention: symbol = "exclamationmark.circle"
        case .waiting: symbol = "pause.circle"
        case .syncing: symbol = "arrow.triangle.2.circlepath"
        case .savedHere: symbol = "internaldrive"
        case .synced: symbol = "checkmark.icloud"
        }
        showsText = status.sync != .synced
    }
}

extension ItemSnapshot {
    var cardStyle: CardStyle { CardStyle(self) }
}
