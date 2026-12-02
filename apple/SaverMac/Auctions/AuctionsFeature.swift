import AppKit
import SaverCore
import SwiftUI

/// The auction tracker in the library window (WP-6.5): the Auctions sidebar entry shows every
/// tracked auction grouped by house, with its lots, in place of the grid. Paste and drop of a
/// catalog address are routed by Track Listing (`TrackListingService.route`).
@MainActor
final class AuctionsFeature: LibraryFeature {
    func destinationView(_ destination: LibraryScope, context: LibraryContext) -> AnyView? {
        guard destination == .auctions else { return nil }
        return AnyView(AuctionsBoardView(context: context).id(ObjectIdentifier(context.library)))
    }

    func commands(_ context: LibraryContext) -> [LibraryCommand] {
        [
            LibraryCommand(
                id: "auctions.track", title: AuctionsText.menuTitle, systemImage: "hammer", needsSelection: false,
                perform: { _ in TrackAuctionWindowOpener.open() })
        ]
    }

    func accessory(_ context: LibraryContext) -> AnyView? { AnyView(CatalogReadStrip()) }
}

/// Opens the Track Auction window from AppKit code; SwiftUI menus use `openWindow` directly.
@MainActor
enum TrackAuctionWindowOpener {
    static var action: OpenWindowAction?

    static func open() {
        action?(id: TrackAuctionWindow.windowID)
        NSApp.activate()
    }
}

/// Under the grid while a catalog is read: the lots read so far.
struct CatalogReadStrip: View {
    private let service = CatalogRefreshService.shared
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        VStack(spacing: 0) {
            Color.clear.frame(height: 0)
            if let puller = service.puller, puller.current != nil {
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text(AuctionsText.reading(puller.lotsRead))
                        .accessibilityIdentifier("auctions.reading")
                    Spacer()
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(.bar)
            }
        }
        .onAppear { TrackAuctionWindowOpener.action = openWindow }
    }
}

/// Every tracked auction, by house (soonest end first), with its lots. Junk and hidden lots are
/// tucked away with a count; "Show hidden" brings them back. Ended auctions are in the archive.
struct AuctionsBoardView: View {
    let context: LibraryContext
    @State private var model: AuctionsModel
    @State private var libraryMatches: [Item] = []
    @State private var showMatches = false

    init(context: LibraryContext) {
        self.context = context
        _model = State(initialValue: AuctionsModel(engine: context.engine))
    }

    var body: some View {
        VStack(spacing: 0) {
            filterBar
            Divider()
            if model.houses.isEmpty {
                ContentUnavailableView {
                    Label(model.filter.archive ? AuctionsText.archive(0) : AuctionsText.emptyTitle, systemImage: "hammer")
                } description: {
                    Text(model.filter.archive ? AuctionsText.emptyArchive : AuctionsText.emptyHint)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityIdentifier("auctions.empty")
            } else {
                board
            }
        }
        // A container element: on macOS 27 an identifier on a plain stack replaces its children's.
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("auctions.view")
        .onAppear { model.start() }
        .onDisappear { model.stop() }
        .task(id: model.filter.category) {
            if let category = model.filter.category {
                libraryMatches = await model.libraryItems(category: category)
            } else {
                libraryMatches = []
            }
        }
    }

    private var filterBar: some View {
        HStack(spacing: 10) {
            Picker(AuctionsText.category, selection: $model.filter.category) {
                Text(AuctionsText.allCategories).tag(String?.none)
                ForEach(model.categories, id: \.self) { Text($0.capitalized).tag(String?.some($0)) }
            }
            .frame(maxWidth: 200)
            .accessibilityIdentifier("auctions.category")
            Picker(AuctionsText.room, selection: $model.filter.room) {
                Text(AuctionsText.allRooms).tag(String?.none)
                ForEach(model.rooms, id: \.self) { Text($0.capitalized).tag(String?.some($0)) }
            }
            .frame(maxWidth: 180)
            Toggle(AuctionsText.starredOnly, isOn: $model.filter.starredOnly)
            Toggle(AuctionsText.unseenOnly, isOn: $model.filter.unseenOnly)
            Toggle(
                model.filter.showTucked ? AuctionsText.hideHidden : AuctionsText.showHidden(model.tuckedCount),
                isOn: $model.filter.showTucked
            )
            .toggleStyle(.button)
            .accessibilityIdentifier("auctions.showHidden")
            if !libraryMatches.isEmpty, let category = model.filter.category {
                Button(AuctionsText.inLibrary(libraryMatches.count, category: category)) { showMatches = true }
                    .buttonStyle(.link)
                    .popover(isPresented: $showMatches) {
                        List(libraryMatches) { Text($0.title ?? $0.sourceDomain ?? "") }.frame(width: 320, height: 260)
                    }
            }
            Spacer()
            TextField(AuctionsText.search, text: $model.filter.text)
                .textFieldStyle(.roundedBorder)
                .frame(maxWidth: 200)
            Picker("", selection: $model.filter.archive) {
                Text(AuctionsText.open).tag(false)
                Text(AuctionsText.archive(model.archivedCount)).tag(true)
            }
            .pickerStyle(.segmented)
            .fixedSize()
            .accessibilityIdentifier("auctions.archive")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
    }

    private var board: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 18, pinnedViews: [.sectionHeaders]) {
                ForEach(model.houses) { house in
                    Section {
                        ForEach(house.auctions) { group in
                            VStack(alignment: .leading, spacing: 10) {
                                AuctionHeader(group: group, engine: context.engine)
                                if group.lots.isEmpty {
                                    Text(AuctionsText.noMatches).foregroundStyle(.secondary).padding(.leading, 4)
                                } else {
                                    LazyVGrid(columns: [GridItem(.adaptive(minimum: 170, maximum: 230), spacing: 12)], spacing: 12) {
                                        ForEach(group.lots) { row in
                                            LotCard(row: row, engine: context.engine) {
                                                Task { await model.markSeen([row.id]) }
                                            }
                                        }
                                    }
                                }
                            }
                            .padding(.horizontal, 12)
                        }
                    } header: {
                        Text(house.house ?? AuctionsText.unknownHouse)
                            .font(.title3.weight(.semibold))
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(.bar)
                    }
                }
            }
            .padding(.vertical, 8)
        }
    }
}

/// One auction: title, end, pickup, distance, how fresh the lots are, and its actions.
struct AuctionHeader: View {
    let group: AuctionGroup
    let engine: SyncEngine
    @State private var distance: String?

    private var auction: Auction { group.auction }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline) {
                Text(auction.title ?? auction.url).font(.headline)
                Text(AuctionsText.lotsCount(group.lots.count)).foregroundStyle(.secondary)
                if group.tuckedCount > 0 {
                    Text(AuctionsText.tuckedHere(group.tuckedCount)).foregroundStyle(.tertiary)
                }
                Spacer()
                Button(AuctionsText.readNow) { CatalogRefreshService.shared.puller?.pull(auction.id) }
                    .disabled(CatalogRefreshService.shared.puller == nil)
                Menu {
                    Button(AuctionsText.openCatalog) {
                        if let url = URL(string: auction.url) { NSWorkspace.shared.open(url) }
                    }
                    Button(AuctionsText.removeFromTracker, role: .destructive) {
                        Task { try? await engine.setAuctionHidden(auction.id, hidden: true) }
                    }
                } label: {
                    Image(systemName: "ellipsis.circle")
                }
                .menuStyle(.borderlessButton)
                .fixedSize()
            }
            HStack(spacing: 14) {
                TimelineView(.periodic(from: .now, by: 30)) { timeline in
                    Label(endText(now: timeline.date), systemImage: "clock")
                }
                Label(auction.pickupText.map(AuctionsText.pickup) ?? AuctionsText.pickupUnknown, systemImage: "shippingbox")
                if let distance { Label(AuctionsText.distance(distance), systemImage: "car") }
                freshness
            }
            .font(.callout)
            .foregroundStyle(.secondary)
        }
        .task(id: auction.pickupLocation) {
            let queue = GeocodingQueues.queue(for: engine)
            if (try? await engine.homeCoordinate()) == nil { _ = try? await engine.geocodeHome(using: queue) }
            _ = try? await engine.geocodeAuctionPickup(auction.id, using: queue)
            distance = try? await engine.auctionPickupDistance(auction.id)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("auctions.auction.\(auction.id)")
    }

    private func endText(now: Date) -> String {
        guard let ends = auction.observedEndsAt else { return AuctionsText.endUnknown }
        if ends <= now { return AuctionsText.ended }
        let text = "\(AuctionBadge.countdown(ends.timeIntervalSince(now))) · \(AuctionsText.ends(ends))"
        return auction.observedTzAssumed == true ? "\(text) (\(AuctionsText.timeZoneAssumed))" : text
    }

    @ViewBuilder private var freshness: some View {
        let state = AuctionFreshness(auction)
        TimelineView(.periodic(from: .now, by: 60)) { timeline in
            switch state {
            case .neverRead:
                Label(AuctionsText.neverRead, systemImage: "circle.dotted")
            case let .read(date, failed):
                HStack(spacing: 4) {
                    Image(systemName: "circle.fill")
                        .foregroundStyle(state.isStale(auction, now: timeline.date) || failed != nil ? .orange : .green)
                        .font(.system(size: 7))
                    Text(AuctionsText.readAgo(date, now: timeline.date))
                    if let failed { Text("· \(AuctionsText.failed(failed))").foregroundStyle(.orange) }
                    else if state.isStale(auction, now: timeline.date) { Text("· \(AuctionsText.stale)") }
                }
                .accessibilityIdentifier("auctions.freshness")
            case let .failed(code):
                Label(AuctionsText.failed(code), systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
            }
        }
    }
}

/// One lot: image, title, bid, countdown, suggested category and room, and the user's marks.
struct LotCard: View {
    let row: LotRow
    let engine: SyncEngine
    let opened: () -> Void

    private var lot: AuctionLot { row.lot }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            ZStack(alignment: .topTrailing) {
                AsyncImage(url: lot.imageUrls?.first.flatMap(URL.init(string:))) { phase in
                    if let image = phase.image {
                        image.resizable().scaledToFill()
                    } else {
                        Rectangle().fill(.quaternary)
                    }
                }
                .frame(height: 140)
                .frame(maxWidth: .infinity)
                .clipped()
                .clipShape(RoundedRectangle(cornerRadius: 6))
                HStack(spacing: 4) {
                    if row.starred { Image(systemName: "star.fill").foregroundStyle(.yellow) }
                    if row.saved { Image(systemName: "checkmark.circle.fill").foregroundStyle(.green).help(AuctionsText.saved) }
                    if !row.seen { Circle().fill(.blue).frame(width: 8, height: 8).accessibilityLabel(AuctionsText.unseenOnly) }
                }
                .padding(6)
            }
            Text(lot.title ?? AuctionsText.lot(lot.lotNumber))
                .font(.callout.weight(.medium))
                .lineLimit(2)
            HStack {
                Text(AuctionsText.lot(lot.lotNumber)).foregroundStyle(.secondary)
                Spacer()
                Text(bidText).monospacedDigit()
            }
            .font(.caption)
            TimelineView(.periodic(from: .now, by: 30)) { timeline in
                Text(timeText(timeline.date)).font(.caption).foregroundStyle(.secondary)
            }
            HStack {
                AttributeChipRow(attributes: row.attributes, junk: row.junk, wish: row.wishSuggested)
                Spacer(minLength: 2)
                ResearchBadgeView(target: .lot(lot.id), engine: engine)  // WP-7.3
            }
        }
        .padding(8)
        .background(RoundedRectangle(cornerRadius: 8).fill(.background).shadow(radius: 1))
        .opacity(row.tucked ? 0.55 : 1)
        .contentShape(Rectangle())
        .onTapGesture(count: 2) {
            opened()
            if let url = lot.url.flatMap(URL.init(string:)) { NSWorkspace.shared.open(url) }
        }
        .onTapGesture { opened() }
        .contextMenu { menu }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("auctions.lot.\(lot.lotNumber)")
    }

    private var bidText: String {
        guard let bid = lot.observedCurrentBid, (lot.observedBidCount ?? 1) > 0 else { return AuctionsText.noBids }
        let money = ListingFormat.money(CardListing.Money(amount: bid, currency: lot.currency))
        return lot.observedBidCount.map { "\(money) · \(AuctionsText.bids($0))" } ?? money
    }

    private func timeText(_ now: Date) -> String {
        if lot.observedStatus == .removed { return AuctionsText.removed }
        guard let ends = lot.observedEndsAt else { return AuctionsText.endUnknown }
        return ends > now ? AuctionBadge.countdown(ends.timeIntervalSince(now)) : AuctionsText.ended
    }

    @ViewBuilder private var menu: some View {
        Button(row.saved ? AuctionsText.saved : AuctionsText.saveToLibrary) {
            opened()
            Task { _ = try? await engine.promoteLot(lot.id) }
        }
        .disabled(row.saved)
        Button(row.starred ? AuctionsText.unstar : AuctionsText.star) {
            Task { try? await engine.setLotFlags(lot.id, ["starred": row.starred ? .null : .bool(true)]) }
        }
        Button(row.junk ? AuctionsText.notJunk : AuctionsText.markJunk) {
            Task { try? await engine.setLotFlags(lot.id, ["junk": .bool(!row.junk)]) }
        }
        Button(row.hidden ? AuctionsText.unhide : AuctionsText.hide) {
            Task { try? await engine.setLotFlags(lot.id, ["hidden": row.hidden ? .null : .bool(true)]) }
        }
        Divider()
        Button(ResearchText.research) { ResearchService.shared.start(.lot(lot.id), engine: engine) }
            .disabled(!ResearchService.shared.available(for: engine))
        Menu(PlanText.title) {
            ForEach(PlanIDs.tiers, id: \.self) { tier in
                Button(PlanText.addTo(tier)) {
                    Task { try? await engine.setPlanTier(.lot(lot.id), tier: tier, index: Int.max, order: []) }
                }
            }
        }
        Divider()
        Button(AuctionsText.suggestAgain) {
            Task { await AttributeService.shared.suggest(lots: [lot.id], engine: engine, force: true) }
        }
        Button(AuctionsText.openLotPage) {
            opened()
            if let url = lot.url.flatMap(URL.init(string:)) { NSWorkspace.shared.open(url) }
        }
    }
}
