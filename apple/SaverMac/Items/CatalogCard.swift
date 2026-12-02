import Observation
import SaverCore
import SwiftUI

/// The catalog values of a product or auction item in the library (WP-3.6), read with the item.
struct CatalogInfo: Equatable, Sendable {
    let card: CardListing
    /// The polished image when the card shows it and its bytes are here.
    let polishedFile: URL?
    /// Gallery originals that are here, in gallery order.
    let galleryFiles: [URL]

    init(card: CardListing, assets: [Asset], file: (Asset?) -> URL?) {
        self.card = card
        polishedFile = file(card.polished)
        let byID = Dictionary(assets.map { ($0.id, $0) }) { first, _ in first }
        galleryFiles = card.gallery.compactMap { file(byID[$0]) }
    }
}

extension ItemSnapshot {
    /// The file a grid card decodes: the polished image when shown and here, else the thumbnail,
    /// else the original. An item never shows an empty card while its polished image downloads.
    var cardFile: URL? { catalog?.polishedFile ?? thumbnailFile ?? primaryFile }
}

/// The card whose details Space shows, the keyboard path of the hover reveal (WP-3.6 design
/// notes). The card shows them while it stays selected.
@MainActor
@Observable
final class ItemCardReveal {
    static let shared = ItemCardReveal()
    private(set) var revealed: EntityID?

    func toggle(_ id: EntityID) {
        revealed = revealed == id ? nil : id
    }
}

/// A grid card for a product or auction (DEC-09): the polished image (else the original) on a
/// neutral backdrop with consistent framing, the title, and the price or the auction badge. Hover,
/// or Space on the selected card, shows the seller, the date saved and the gallery.
struct CatalogCard: View {
    let model: CardModel
    let catalog: CatalogInfo
    private var snapshot: ItemSnapshot { model.snapshot }

    static let backdrop = Color(red: 0xF4 / 255, green: 0xF4 / 255, blue: 0xF4 / 255)

    private var revealed: Bool {
        model.hovered || (model.selected && ItemCardReveal.shared.revealed == snapshot.id)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            image
                .frame(height: model.imageHeight)
                .frame(maxWidth: .infinity)
                .background(Self.backdrop)
                .clipShape(RoundedRectangle(cornerRadius: 8))
                .overlay(alignment: .bottomLeading) {
                    if revealed { CatalogReveal(snapshot: snapshot, catalog: catalog) }
                }
                .overlay {
                    RoundedRectangle(cornerRadius: 8)
                        .strokeBorder(model.selected ? Color.accentColor : .clear, lineWidth: 3)
                }
            Text(snapshot.title)
                .font(.callout.weight(.medium))
                .lineLimit(1)
            HStack(spacing: 6) {
                CatalogPrice(id: snapshot.id, card: catalog.card)
                ResearchCardBadge(itemID: snapshot.id)  // WP-7.3
                Spacer(minLength: 4)
                Text(snapshot.status.cardText)
                    .font(.caption)
                    .foregroundStyle(snapshot.status.sync == .needsAttention ? .orange : .secondary)
                    .lineLimit(1)
                    .accessibilityIdentifier("card-status-\(snapshot.id)")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("card-\(snapshot.id)")
        .accessibilityAddTraits(model.selected ? [.isButton, .isSelected] : .isButton)
    }

    @ViewBuilder private var image: some View {
        if let image = model.image {
            let polished = catalog.polishedFile != nil
            Image(decorative: image, scale: 1)
                .resizable()
                .interpolation(.medium)
                .aspectRatio(contentMode: .fit)
                // The polished canvas has its own padding; an original gets the same margin.
                .padding(polished ? 0 : 12)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityIdentifier(polished ? "card-polished-\(snapshot.id)" : "card-image-\(snapshot.id)")
        } else if snapshot.status.isArriving {
            placeholder("hourglass", snapshot.status.cardText)
                .accessibilityIdentifier("card-arriving-\(snapshot.id)")
        } else if snapshot.cardFile == nil, snapshot.primary != nil || snapshot.thumbnail != nil {
            placeholder("arrow.down.circle", snapshot.status.cardText)
        } else {
            placeholder("tag", nil)
        }
    }

    private func placeholder(_ symbol: String, _ text: String?) -> some View {
        VStack(spacing: 6) {
            Image(systemName: symbol).font(.title)
            if let text {
                Text(text).font(.caption).multilineTextAlignment(.center)
            }
        }
        .foregroundStyle(.secondary)
        .padding(8)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// The price of a product, or the auction badge `2d 1h · $100` with its freshness dot.
struct CatalogPrice: View {
    let id: EntityID
    let card: CardListing

    var body: some View {
        if let auction = card.auction {
            TimelineView(BadgeSchedule(anchor: auction.anchor)) { context in
                AuctionBadgeLabel(badge: AuctionBadge(auction, now: context.date))
            }
            .accessibilityIdentifier("card-badge-\(id)")
        } else if let price = card.price {
            Text(ListingFormat.money(price))
                .font(.callout.weight(.semibold))
                .lineLimit(1)
                .accessibilityIdentifier("card-price-\(id)")
        }
    }
}

/// The badge text with its dot (green when fresh, gray when stale, none when never refreshed).
struct AuctionBadgeLabel: View {
    let badge: AuctionBadge
    var font: Font = .callout.weight(.semibold)

    var body: some View {
        HStack(spacing: 5) {
            switch badge.freshness {
            case .fresh:
                Circle().fill(.green).frame(width: 7, height: 7).accessibilityLabel(ItemsText.freshDot)
            case .stale:
                Circle().strokeBorder(.secondary, lineWidth: 1.5).frame(width: 7, height: 7)
                    .accessibilityLabel(ItemsText.staleDot)
            case .none:
                EmptyView()
            }
            Text(badge.text(ItemsText.badgeWords))
                .font(font)
                .monospacedDigit()
                .lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Seller, date saved and gallery over the bottom of the image (SHOP-08 hover preview).
private struct CatalogReveal: View {
    let snapshot: ItemSnapshot
    let catalog: CatalogInfo

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let seller = catalog.card.seller {
                Text(seller).fontWeight(.semibold).lineLimit(1)
            }
            Text(ItemsText.saved(snapshot.item.createdAt))
            if !catalog.card.gallery.isEmpty {
                HStack(spacing: 4) {
                    ForEach(catalog.galleryFiles.prefix(4), id: \.self) { file in
                        GalleryThumb(url: file).frame(width: 26, height: 26)
                    }
                    Text(ItemsText.photos(catalog.card.gallery.count)).foregroundStyle(.secondary)
                }
            }
        }
        .font(.caption)
        .padding(.horizontal, 7)
        .padding(.vertical, 5)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 6))
        .padding(6)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("card-hover-\(snapshot.id)")
    }
}

/// A small square image from the thumbnail cache, decoded off the main thread.
struct GalleryThumb: View {
    let url: URL
    @State private var image: CGImage?

    var body: some View {
        Group {
            if let image {
                Image(decorative: image, scale: 1).resizable().aspectRatio(contentMode: .fill)
            } else {
                Color.secondary.opacity(0.15)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 3))
        .task(id: url) {
            if let cached = ThumbnailCache.shared.image(for: url, pixels: 128) {
                image = cached
                return
            }
            ThumbnailCache.shared.load(url, pixels: 128) { image = $0 }
        }
    }
}

/// Redraw times of a badge: every 30 s, and every second in the last two minutes of the countdown.
struct BadgeSchedule: TimelineSchedule {
    let anchor: Date?

    func entries(from startDate: Date, mode: TimelineScheduleMode) -> AnyIterator<Date> {
        var next = startDate
        return AnyIterator {
            let current = next
            next = current.addingTimeInterval(AuctionBadge.tick(anchor: anchor, at: current))
            return current
        }
    }
}
