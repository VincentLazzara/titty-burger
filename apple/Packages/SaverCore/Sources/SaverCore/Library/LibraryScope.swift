import Foundation

/// The part of the library a view shows: the iPhone collection switcher (WP-2.24) and the Mac
/// sidebar (WP-2.1) use the same list.
public enum LibraryScope: Hashable, Sendable, Codable {
    /// Not deleted, not archived and no live `item_collections` row of a live collection (`02`, items).
    case inbox
    /// Every item that is not in Trash, archived items included.
    case all
    case favorites
    case category(LibraryCategory)
    /// The collection and its subcollections (one level).
    case collection(EntityID)
    /// Items with a live tag row whose `tag_norm` is this value.
    case tag(String)
    /// Deleted and not purged.
    case trash
    /// The auction tracker (WP-6.5): tracked auctions and their lots, not library items.
    case auctions
    /// The priority list (WP-7.3): tiers of items and lots.
    case plan
}

/// The type views of the sidebar. "Ideas" are saved text snippets (P-13).
public enum LibraryCategory: String, CaseIterable, Hashable, Sendable, Codable {
    case quickNotes, bookmarks, links, images, ideas, items, reading, files

    public var types: [ItemType] {
        switch self {
        case .quickNotes: [.note]
        case .bookmarks: [.bookmark]
        case .links: [.link]
        case .images: [.image, .snip]
        case .ideas: [.text]
        case .items: [.product, .auction]
        case .reading: [.article, .video]
        case .files: [.file]
        }
    }

    /// Reading also holds bookmarks made available for reading (a `reading_content` row, DEC-10).
    public var includesReadingRows: Bool { self == .reading }
}

/// Filters on top of a scope. Every set filter must match (they combine with AND).
public struct LibraryFilter: Hashable, Sendable, Codable {
    /// Words matched as prefixes in titles, sources, notes, tags, article text and transcripts on
    /// this device (`LocalStore` FTS).
    public var text = ""
    /// Empty means every type.
    public var types: Set<ItemType> = []
    public var collectionID: EntityID?
    public var dates: DatePreset?
    /// Empty means every color. An item without `dominant_color` matches no color.
    public var colors: Set<ColorBucket> = []

    public init(
        text: String = "", types: Set<ItemType> = [], collectionID: EntityID? = nil, dates: DatePreset? = nil,
        colors: Set<ColorBucket> = []
    ) {
        self.text = text
        self.types = types
        self.collectionID = collectionID
        self.dates = dates
        self.colors = colors
    }

    public var trimmedText: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// True when only the scope decides what shows.
    public var isEmpty: Bool { trimmedText.isEmpty && !hasRefinements }

    /// A type, collection, date or color filter is set.
    public var hasRefinements: Bool { !types.isEmpty || collectionID != nil || dates != nil || !colors.isEmpty }
}

/// Date filters on `items.created_at`, in the device's calendar.
public enum DatePreset: String, CaseIterable, Hashable, Sendable, Codable {
    case today, pastWeek, pastMonth, pastYear

    /// The earliest `created_at` that matches.
    public func start(now: Date, calendar: Calendar = .current) -> Date {
        let today = calendar.startOfDay(for: now)
        let days =
            switch self {
            case .today: 0
            case .pastWeek: 7
            case .pastMonth: 30
            case .pastYear: 365
            }
        return calendar.date(byAdding: .day, value: -days, to: today) ?? today
    }
}

/// Color filter buckets from `items.dominant_color`: twelve hues in 30° steps for saturated colors;
/// low saturation maps to white, grey or black by lightness (WP-2.7 design note).
public enum ColorBucket: String, CaseIterable, Hashable, Sendable, Codable {
    case red, orange, yellow, chartreuse, green, spring, cyan, azure, blue, violet, magenta, rose
    case white, grey, black

    public static let hues: [ColorBucket] = [
        .red, .orange, .yellow, .chartreuse, .green, .spring, .cyan, .azure, .blue, .violet, .magenta, .rose,
    ]

    /// A representative `#rrggbb` for the bucket's swatch.
    public var swatch: String {
        switch self {
        case .white: "#f4f4f4"
        case .grey: "#8e8e8e"
        case .black: "#1c1c1c"
        default:
            Self.hex(hue: Double(Self.hues.firstIndex(of: self) ?? 0) * 30, saturation: 0.75, lightness: 0.5)
        }
    }

    /// The bucket of a `#rrggbb` value, or nil when the value is not one.
    public static func of(hex: String?) -> ColorBucket? {
        guard let hex, hex.count == 7, hex.hasPrefix("#"), let value = UInt32(hex.dropFirst(), radix: 16) else {
            return nil
        }
        let r = Double((value >> 16) & 0xff) / 255
        let g = Double((value >> 8) & 0xff) / 255
        let b = Double(value & 0xff) / 255
        let high = max(r, g, b)
        let low = min(r, g, b)
        let chroma = high - low
        let lightness = (high + low) / 2
        let saturation = chroma == 0 ? 0 : chroma / (1 - abs(2 * lightness - 1))
        if lightness <= 0.1 { return .black }
        if lightness >= 0.94 { return .white }
        if saturation < 0.15 || chroma < 0.08 {
            return lightness < 0.25 ? .black : lightness > 0.85 ? .white : .grey
        }
        var hue: Double
        if high == r {
            hue = 60 * ((g - b) / chroma).truncatingRemainder(dividingBy: 6)
        } else if high == g {
            hue = 60 * ((b - r) / chroma + 2)
        } else {
            hue = 60 * ((r - g) / chroma + 4)
        }
        if hue < 0 { hue += 360 }
        return hues[Int((hue + 15) / 30) % 12]
    }

    static func hex(hue: Double, saturation: Double, lightness: Double) -> String {
        let chroma = (1 - abs(2 * lightness - 1)) * saturation
        let x = chroma * (1 - abs((hue / 60).truncatingRemainder(dividingBy: 2) - 1))
        let m = lightness - chroma / 2
        let (r, g, b): (Double, Double, Double) =
            switch Int(hue / 60) % 6 {
            case 0: (chroma, x, 0)
            case 1: (x, chroma, 0)
            case 2: (0, chroma, x)
            case 3: (0, x, chroma)
            case 4: (x, 0, chroma)
            default: (chroma, 0, x)
            }
        func byte(_ value: Double) -> Int { Int(((value + m) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", byte(r), byte(g), byte(b))
    }
}
