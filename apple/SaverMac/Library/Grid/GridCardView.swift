import SaverCore
import SwiftUI

/// What one grid cell shows. The cell rebuilds it on reuse, selection, hover and image arrival.
struct CardModel {
    let snapshot: ItemSnapshot
    let mode: GridLayout.Mode
    /// The decoded thumbnail, once it is in memory.
    let image: CGImage?
    let selected: Bool
    let hovered: Bool
    /// The image box height in grid mode.
    let imageHeight: CGFloat
}

/// A cell of the library grid or list.
struct CardCell: View {
    let model: CardModel

    var body: some View {
        switch model.mode {
        case .grid:
            if let catalog = model.snapshot.catalog {
                CatalogCard(model: model, catalog: catalog)  // WP-3.6
            } else {
                GridCard(model: model)
            }
        case .list: ListRow(model: model)
        }
    }
}

/// A grid card (WP-9.4): media first, then only the details its type needs (`CardStyle`). Images
/// keep their proportions (or show an honest placeholder); type, date and source show over the
/// card on hover (LIB-05). An arriving image never shows as an empty complete card (TEST-26).
struct GridCard: View {
    let model: CardModel
    private var snapshot: ItemSnapshot { model.snapshot }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            switch snapshot.cardStyle {
            case .media:
                CardImage(model: model)
                    .frame(height: model.imageHeight)
                    .frame(maxWidth: .infinity)
                    .overlay(alignment: .bottomTrailing) { CardState(snapshot: snapshot, onImage: true).padding(6) }
            case let .text(card):
                TextCardView(card: card, snapshot: snapshot)
                    .frame(height: model.imageHeight)
                    .frame(maxWidth: .infinity)
            case .link, .catalog:
                CardImage(model: model)
                    .frame(height: model.imageHeight)
                    .frame(maxWidth: .infinity)
                LinkCaption(snapshot: snapshot)
            }
        }
        .background(CardChrome.surface(snapshot.cardStyle))
        .cardChrome(selected: model.selected, hovered: model.hovered)
        .overlay(alignment: .topLeading) {
            if model.hovered { HoverDetails(snapshot: snapshot).padding(6) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("card-\(snapshot.id)")
        .accessibilityAddTraits(model.selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// The corners, soft shadow, hover lift and selection ring every grid card shares.
enum CardChrome {
    static let corner: CGFloat = 10

    static func surface(_ style: CardStyle) -> Color {
        switch style {
        case .text: Color(nsColor: .textBackgroundColor)
        default: Color(nsColor: .controlBackgroundColor)
        }
    }
}

extension View {
    func cardChrome(selected: Bool, hovered: Bool) -> some View {
        clipShape(RoundedRectangle(cornerRadius: CardChrome.corner, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: CardChrome.corner, style: .continuous)
                    .strokeBorder(
                        selected ? Color.accentColor : Color.primary.opacity(0.08), lineWidth: selected ? 3 : 0.5)
            }
            .shadow(color: .black.opacity(hovered ? 0.18 : 0.08), radius: hovered ? 10 : 4, y: hovered ? 5 : 1.5)
            .offset(y: hovered ? -2 : 0)
            .animation(.easeOut(duration: 0.18), value: hovered)
    }
}

/// Title and site under the cover of a bookmark, link, article, video or file, with the state.
private struct LinkCaption: View {
    let snapshot: ItemSnapshot

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(snapshot.title)
                .font(.callout.weight(.medium))
                .lineLimit(1)
            HStack(spacing: 4) {
                if let source = CardText.source(snapshot.item) {
                    Text(source)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer(minLength: 4)
                CardState(snapshot: snapshot, onImage: false)
            }
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// A note or idea on paper: the text in the system serif, a quotation with its attribution, or
/// color swatches.
struct TextCardView: View {
    let card: TextCard
    let snapshot: ItemSnapshot

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            switch card {
            case let .plain(text):
                Text(text)
                    .font(.system(.body, design: .serif))
                    .foregroundStyle(.primary)
            case let .quote(text, attribution):
                Text(text)
                    .font(.system(.title3, design: .serif).italic())
                    .foregroundStyle(.primary)
                if let attribution {
                    Text("— \(attribution)")
                        .font(.system(.callout, design: .serif))
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("quote-attribution-\(snapshot.id)")
                }
            case let .palette(colors):
                PaletteSwatches(colors: colors)
                    .accessibilityIdentifier("palette-\(snapshot.id)")
            }
            Spacer(minLength: 0)
            HStack {
                Spacer()
                CardState(snapshot: snapshot, onImage: false)
            }
        }
        .lineLimit(nil)
        .padding(12)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .clipped()
    }
}

private struct PaletteSwatches: View {
    let colors: [String]

    var body: some View {
        let columns = colors.count <= 4 ? colors.count : (colors.count + 1) / 2
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: max(1, columns)), spacing: 4) {
            ForEach(Array(colors.enumerated()), id: \.offset) { _, hex in
                VStack(spacing: 3) {
                    RoundedRectangle(cornerRadius: 5)
                        .fill(Color(hex: hex) ?? .gray)
                        .aspectRatio(1, contentMode: .fit)
                        .overlay { RoundedRectangle(cornerRadius: 5).strokeBorder(.primary.opacity(0.1)) }
                    Text(hex.uppercased())
                        .font(.caption2.monospaced())
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                }
            }
        }
    }
}

extension Color {
    /// `#rrggbb`, or nil when the text is not one.
    init?(hex: String) {
        guard hex.count == 7, hex.hasPrefix("#"), let value = UInt32(hex.dropFirst(), radix: 16) else { return nil }
        self.init(
            red: Double((value >> 16) & 0xff) / 255, green: Double((value >> 8) & 0xff) / 255,
            blue: Double(value & 0xff) / 255)
    }
}

/// A list row: thumbnail, title and source, type, date and state.
struct ListRow: View {
    let model: CardModel
    private var snapshot: ItemSnapshot { model.snapshot }

    var body: some View {
        HStack(spacing: 12) {
            CardImage(model: model, compact: true)
                .frame(width: 40, height: 40)
                .background(.quaternary.opacity(0.5))
                .clipShape(RoundedRectangle(cornerRadius: 5))
            VStack(alignment: .leading, spacing: 2) {
                Text(snapshot.title)
                    .lineLimit(1)
                if let source = CardText.source(snapshot.item) {
                    Text(source)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Text(CardText.type(snapshot.item.type))
                .frame(width: 80, alignment: .leading)
                .foregroundStyle(.secondary)
            Text(snapshot.item.createdAt, format: .dateTime.year().month(.abbreviated).day())
                .frame(width: 100, alignment: .leading)
                .foregroundStyle(.secondary)
            CardStatus(snapshot: snapshot)
                .frame(width: 170, alignment: .leading)
        }
        .font(.callout)
        .padding(.horizontal, 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(
            model.selected ? Color.accentColor.opacity(0.18) : model.hovered ? Color.primary.opacity(0.05) : .clear,
            in: RoundedRectangle(cornerRadius: 6)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("card-\(snapshot.id)")
        .accessibilityAddTraits(model.selected ? [.isButton, .isSelected] : .isButton)
    }
}

/// The one state line of a list row (`ItemStatusPresentation.cardText`).
private struct CardStatus: View {
    let snapshot: ItemSnapshot

    var body: some View {
        Text(snapshot.status.cardText)
            .font(.caption)
            .foregroundStyle(snapshot.status.sync == .needsAttention ? .orange : .secondary)
            .lineLimit(1)
            .accessibilityIdentifier("card-status-\(snapshot.id)")
    }
}

/// The state of a grid card: a glyph, with its words unless the item is synced (`CardStateLabel`).
/// On an image it sits on a small material capsule.
struct CardState: View {
    let snapshot: ItemSnapshot
    let onImage: Bool

    var body: some View {
        let label = CardStateLabel(snapshot.status)
        HStack(spacing: 3) {
            Image(systemName: label.symbol)
            if label.showsText {
                Text(label.text)
                    .lineLimit(1)
            }
        }
        .font(.caption)
        .foregroundStyle(label.attention ? .orange : .secondary)
        .padding(.horizontal, onImage ? 6 : 0)
        .padding(.vertical, onImage ? 3 : 0)
        .background {
            if onImage { Capsule().fill(.regularMaterial) }
        }
        .help(label.text)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label.text)
        .accessibilityIdentifier("card-status-\(snapshot.id)")
    }
}

/// The image, fitted into its box so its proportions hold, or a placeholder that says why there
/// is no image yet. Notes, ideas and links show their text instead.
private struct CardImage: View {
    let model: CardModel
    var compact = false
    private var snapshot: ItemSnapshot { model.snapshot }

    var body: some View {
        if snapshot.thumbnailFile ?? snapshot.primaryFile != nil {
            Group {
                if let image = model.image {
                    Image(decorative: image, scale: 1)
                        .resizable()
                        .interpolation(.medium)
                        .aspectRatio(contentMode: .fit)
                } else {
                    Color.clear
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(.quaternary.opacity(0.35))
            // The image is decorative to SwiftUI; one element names it for VoiceOver and the UI tests.
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(snapshot.title)
            .accessibilityAddTraits(.isImage)
            .accessibilityIdentifier("card-image-\(snapshot.id)")
        } else if snapshot.status.isArriving {
            placeholder("hourglass", snapshot.status.cardText)
                .accessibilityIdentifier("card-arriving-\(snapshot.id)")
        } else if snapshot.primary != nil || snapshot.thumbnail != nil {
            placeholder("arrow.down.circle", snapshot.status.cardText)
        } else {
            // A link without a cover: its type and site, large (WP-9.4).
            placeholder(LibraryScope.symbol(for: snapshot.item.type), compact ? nil : CardText.source(snapshot.item))
                .background(.quaternary.opacity(0.35))
        }
    }

    private func placeholder(_ symbol: String, _ text: String?) -> some View {
        VStack(spacing: 6) {
            Image(systemName: symbol)
                .font(compact ? .body : .title)
                .symbolRenderingMode(.hierarchical)
            if let text, !compact {
                Text(text)
                    .font(.caption)
                    .multilineTextAlignment(.center)
            }
        }
        .foregroundStyle(.secondary)
        .padding(compact ? 0 : 8)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Type, date saved and source, over the bottom of the image while the pointer is on the card.
private struct HoverDetails: View {
    let snapshot: ItemSnapshot

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 6) {
                Text(CardText.type(snapshot.item.type))
                    .fontWeight(.semibold)
                Text(snapshot.item.createdAt, format: .dateTime.year().month(.abbreviated).day())
            }
            if let source = CardText.source(snapshot.item) {
                Text(source)
                    .lineLimit(1)
            }
        }
        .font(.caption)
        .padding(.horizontal, 7)
        .padding(.vertical, 4)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 6))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("card-hover-\(snapshot.id)")
    }
}

/// Card texts that come from the item's fields.
enum CardText {
    static func type(_ type: ItemType) -> String {
        switch type {
        case .image: String(localized: "Image", table: "Library")
        case .snip: String(localized: "Snip", table: "Library")
        case .bookmark: String(localized: "Bookmark", table: "Library")
        case .link: String(localized: "Link", table: "Library")
        case .note: String(localized: "Quick note", table: "Library")
        case .text: String(localized: "Idea", table: "Library")
        case .file: String(localized: "File", table: "Library")
        case .product: String(localized: "Product", table: "Library")
        case .auction: String(localized: "Auction", table: "Library")
        case .article: String(localized: "Article", table: "Library")
        case .video: String(localized: "Video", table: "Library")
        default: String(localized: "Item", table: "Library")
        }
    }

    /// The source site, else the source link.
    static func source(_ item: Item) -> String? {
        for text in [item.sourceDomain, item.sourceUrl.flatMap { URL(string: $0)?.host() }, item.sourceUrl] {
            if let text, !text.isEmpty { return text }
        }
        return nil
    }

    /// The text a card without an image shows: the note, else the link.
    static func excerpt(_ item: Item) -> String? {
        if let body = item.bodyMd, !body.isEmpty { return String(body.prefix(280)) }
        return item.sourceUrl
    }
}

extension ItemSnapshot {
    /// Width over height of the grid card's image box: the image's, else a shape for the type.
    var gridAspect: Double {
        if catalog != nil { return 1 }  // WP-3.6: catalog cards share one square frame
        if case let .text(card) = cardStyle { return card.aspect }  // WP-9.4: a paper card sized to its text
        if let aspectRatio { return aspectRatio }
        switch item.type {
        case .bookmark, .link, .article, .video: return 1.6
        case .file: return 0.8
        default: return 1
        }
    }
}
