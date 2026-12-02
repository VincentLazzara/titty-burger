import SaverCore
import SwiftUI

/// The full record of a product or auction item (WP-3.6, SHOP-08, DEC-09), opened from the grid:
/// the shown image and the gallery of originals, the badge and freshness, the seller or house,
/// the source, every value with "Unknown" and inline edit, the catalog image controls, the read
/// state on this device (WP-3.10), the sync state and the note.
struct ItemRecordView: View {
    @State private var detail: ItemDetailModel
    @State private var model: ListingRecordModel
    /// An original the user picked in the gallery; nil shows the card's image.
    @State private var picked: EntityID?
    var close: (() -> Void)?
    /// Opens a related item of a comparison in place of this one (WP-3.7).
    var open: ((EntityID) -> Void)?

    init(itemID: EntityID, engine: SyncEngine, close: (() -> Void)? = nil, open: ((EntityID) -> Void)? = nil) {
        _detail = State(initialValue: ItemDetailModel(itemID: itemID, engine: engine))
        _model = State(initialValue: ListingRecordModel(itemID: itemID, engine: engine))
        self.close = close
        self.open = open
    }

    var body: some View {
        ScrollView {
            if let record = model.record, let snapshot = detail.snapshot {
                VStack(alignment: .leading, spacing: 16) {
                    hero(record)
                    gallery(record)
                    header(record, snapshot)
                    source(record)
                    ListingReadState(record: record, engine: model.engine)
                    fields(record)
                    ResearchButton(target: .item(record.item.id), engine: model.engine)  // WP-7.3
                    BudgetRow(item: record.item, engine: model.engine)  // WP-7.3
                    ItemAttributesSection(itemID: record.item.id, engine: model.engine)  // WP-6.4
                    if record.card.isAuction { PickupDistanceRow(record: record, engine: model.engine) }
                    if record.card.isAuction { ReminderSection(itemID: record.item.id, engine: model.engine) }  // WP-3.4
                    ObservationsSection(
                        itemID: record.item.id, engine: model.engine, opener: ComparisonOpener(openItem: { open?($0) }))
                    CatalogImageControls(record: record, model: model)
                    Label(snapshot.status.syncText, systemImage: "checkmark.icloud")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("record.sync")
                    NoteSection(itemID: record.item.id, engine: model.engine)
                }
                .padding(20)
                .frame(maxWidth: 760, alignment: .leading)
                .frame(maxWidth: .infinity)
            } else if model.loaded && detail.loaded {
                ContentUnavailableView(String(localized: "This item is no longer in the library"), systemImage: "trash")
            }
        }
        .accessibilityIdentifier("record")
        .task {
            model.start()
            await detail.start()
        }
        .onDisappear {
            model.stop()
            detail.stop()
        }
        .onExitCommand { close?() }
    }

    // MARK: - Images

    private func heroFile(_ record: ListingRecord) -> URL? {
        if let picked { return record.files[picked] }
        return record.shownImage ?? detail.snapshot?.primaryFile
    }

    @ViewBuilder private func hero(_ record: ListingRecord) -> some View {
        let showsPolished = picked == nil && record.card.polished.flatMap { record.files[$0.id] } != nil
        ZStack {
            CatalogCard.backdrop
            if let file = heroFile(record) {
                FileImage(url: file)
                    .padding(showsPolished ? 0 : 24)
                    .accessibilityIdentifier(showsPolished ? "record.polished" : "record.image")
            } else if let progress = detail.progress {
                ProgressView(value: progress) { Text(ItemsText.originalNotHere) }
                    .frame(maxWidth: 240)
            } else {
                Image(systemName: "tag").font(.largeTitle).foregroundStyle(.secondary)
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .frame(maxWidth: 440)
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }

    @ViewBuilder private func gallery(_ record: ListingRecord) -> some View {
        if !record.originals.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text(ItemsText.originals).font(.caption).foregroundStyle(.secondary)
                ScrollView(.horizontal) {
                    HStack(spacing: 8) {
                        ForEach(record.originals, id: \.id) { asset in
                            Button {
                                picked = picked == asset.id ? nil : asset.id
                            } label: {
                                Group {
                                    if let file = record.files[asset.id] {
                                        GalleryThumb(url: file)
                                    } else {
                                        Image(systemName: "arrow.down.circle")
                                            .foregroundStyle(.secondary)
                                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                                            .background(.quaternary, in: RoundedRectangle(cornerRadius: 3))
                                            .help(ItemsText.originalNotHere)
                                    }
                                }
                                .frame(width: 64, height: 64)
                                .overlay {
                                    RoundedRectangle(cornerRadius: 4)
                                        .strokeBorder(picked == asset.id ? Color.accentColor : .clear, lineWidth: 2)
                                }
                            }
                            .buttonStyle(.plain)
                            .accessibilityIdentifier("record.original.\(asset.id)")
                        }
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("record.gallery")
        }
    }

    // MARK: - Header and source

    @ViewBuilder private func header(_ record: ListingRecord, _ snapshot: ItemSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(snapshot.title)
                .font(.title2.bold())
                .textSelection(.enabled)
                .accessibilityIdentifier("record.title")
            if let seller = record.card.seller {
                Text(seller)
                    .font(.title3)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("record.seller")
            }
            if let auction = record.card.auction {
                TimelineView(BadgeSchedule(anchor: auction.anchor)) { context in
                    AuctionBadgeLabel(badge: AuctionBadge(auction, now: context.date), font: .title3.weight(.semibold))
                }
                .accessibilityIdentifier("record.badge")
            } else if let price = record.card.price {
                Text(ListingFormat.money(price))
                    .font(.title3.weight(.semibold))
                    .accessibilityIdentifier("record.price")
            }
            if let freshness = ItemsText.freshness(record) {
                Text(freshness)
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .accessibilityIdentifier("record.freshness")
            }
            Text(ItemsText.saved(record.item.createdAt))
                .font(.callout)
                .foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private func source(_ record: ListingRecord) -> some View {
        if let raw = record.item.sourceUrl, let url = URL(string: raw) {
            VStack(alignment: .leading, spacing: 2) {
                Text(ItemsText.source).font(.caption).foregroundStyle(.secondary)
                Link(record.item.sourceTitle ?? record.item.sourceDomain ?? url.host() ?? raw, destination: url)
                    .accessibilityIdentifier("record.source")
                Text(raw)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .textSelection(.enabled)
                    .lineLimit(1)
                if let parent = record.parentURL {
                    Link(ItemsText.auctionPage, destination: parent).font(.callout)
                }
            }
        }
    }

    // MARK: - Values

    private func fields(_ record: ListingRecord) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Grid(alignment: .leadingFirstTextBaseline, horizontalSpacing: 14, verticalSpacing: 8) {
                ForEach(record.fields) { field in
                    ListingFieldRow(
                        field: field, isAuction: record.card.isAuction, currency: record.currency,
                        editable: record.isEditable,
                        note: field.key == .endsAt && record.timeZoneAssumed ? ItemsText.timeZoneNotStated : nil,
                        model: model)
                }
            }
            .font(.callout)
            if !record.isEditable && record.item.deletedAt == nil {
                Text(ItemsText.notEditableWhileReading).font(.caption).foregroundStyle(.secondary)
            }
            if model.writeError != nil {
                Text(ItemsText.notSaved).font(.caption).foregroundStyle(.orange)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("record.fields")
    }
}

/// Use original, padding, shadow and Re-run (DEC-09, `03` polish parameters).
struct CatalogImageControls: View {
    let record: ListingRecord
    let model: ListingRecordModel
    @State private var padding: Double = 12

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(ItemsText.catalogImage).font(.caption).foregroundStyle(.secondary)
            if let text = ItemsText.polishState(record.card.polishState, useOriginal: record.card.useOriginal) {
                Text(text)
                    .font(.callout)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("record.polishState")
            }
            Toggle(
                ItemsText.useOriginal,
                isOn: Binding(
                    get: { record.card.useOriginal }, set: { on in Task { await model.setUseOriginal(on) } })
            )
            .accessibilityIdentifier("record.useOriginal")
            if !record.card.useOriginal {
                HStack(spacing: 10) {
                    Text(ItemsText.padding)
                    Slider(value: $padding, in: 0...30, step: 1) { editing in
                        if !editing { Task { await model.setPolish(paddingPct: padding) } }
                    }
                    .frame(maxWidth: 200)
                    Text(verbatim: "\(Int(padding))%").monospacedDigit().foregroundStyle(.secondary)
                }
                Picker(
                    ItemsText.shadow,
                    selection: Binding(
                        get: { record.shadow ?? "soft" }, set: { value in Task { await model.setPolish(shadow: value) } })
                ) {
                    ForEach(["none", "soft", "strong"], id: \.self) { Text(ItemsText.shadowName($0)).tag($0) }
                }
                .pickerStyle(.segmented)
                .frame(maxWidth: 280)
                HStack {
                    Button(ItemsText.rerun) { Task { await model.rerunPolish() } }
                        .disabled(record.rerunPending || ![.ready, .failed].contains(record.card.polishState))
                        .accessibilityIdentifier("record.rerun")
                    if record.rerunPending { Text(ItemsText.rerunWaiting).font(.caption).foregroundStyle(.secondary) }
                }
            }
        }
        .onAppear { padding = record.paddingPct ?? 12 }
        .onChange(of: record.paddingPct) { padding = record.paddingPct ?? 12 }
    }
}

/// The read of the listing on this device (WP-3.10): reading, or "Could not read listing" with
/// Retry and Open in Window.
struct ListingReadState: View {
    let record: ListingRecord
    let engine: SyncEngine

    var body: some View {
        switch record.fill {
        case .pending, .reading:
            HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text(TrackListingText.reading)
            }
            .accessibilityIdentifier("listing.reading")
        case let .failed(failure):
            VStack(alignment: .leading, spacing: 6) {
                Label(TrackListingText.couldNotRead, systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.orange)
                    .accessibilityIdentifier("listing.failed")
                Text(TrackListingText.reason(failure))
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack {
                    Button(TrackListingText.retry) {
                        Task { await TrackListingService.shared.filler(for: engine)?.retry(record.item.id) }
                    }
                    .accessibilityIdentifier("listing.retry")
                    if let url = record.fillURL {
                        Button(TrackListingText.openInWindow) {
                            guard let filler = TrackListingService.shared.filler(for: engine) else { return }
                            ListingWebWindow.open(url: url, itemID: record.item.id, filler: filler)
                        }
                        .accessibilityIdentifier("listing.openInWindow")
                    }
                }
            }
        case .done, .none:
            EmptyView()
        }
    }
}
