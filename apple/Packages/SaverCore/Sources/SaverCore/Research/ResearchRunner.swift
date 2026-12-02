import Foundation
import GRDB

/// Starts a research report on this device (WP-7.3, SHOP-11): the `research_reports` row is saved
/// first (`running`), the report streams from `assistant-research`, and its result goes into the
/// same row (`done`, or `failed` with the reason). A report whose device quit mid-stream stays
/// `running`; after 10 minutes it shows as failed and Research Again starts a new one.
public actor ResearchRunner {
    let engine: SyncEngine
    let client: AssistantClient
    let images: any ImageLoading

    public init(engine: SyncEngine, client: AssistantClient, images: any ImageLoading = URLSessionImageLoader()) {
        self.engine = engine
        self.client = client
        self.images = images
    }

    public enum Target: Sendable, Equatable {
        case item(EntityID)
        case lot(EntityID)

        public var id: EntityID {
            switch self {
            case let .item(id), let .lot(id): id
            }
        }
    }

    /// The new report's id. `kind`: used | new | essential, nil for the default of the target.
    /// `effort`: quick | deep, nil to match the price.
    /// `DEEP_FROM` of assistant-research.
    public static let deepFrom: Decimal = 40

    @discardableResult
    public func start(
        _ target: Target, kind: String? = nil, effort: String? = nil, progress: @Sendable @escaping (JSONMap) -> Void = { _ in }
    ) async throws -> EntityID {
        let (defaultKind, budget, price, imageURLs, cover) = try await describe(target)
        // The same rule as assistant-research: deep research only when the price or budget is worth it.
        let effort = effort ?? ((budget ?? price ?? 0) >= Self.deepFrom ? "deep" : "quick")
        let reportID = EntityID()
        var fields: JSONMap = [
            "kind": .string(kind ?? defaultKind), "effort": .string(effort), "status": .string("running"),
        ]
        switch target {
        case let .item(id):
            fields["target_kind"] = .string("item")
            fields["item_id"] = .string(id.string)
        case let .lot(id):
            fields["target_kind"] = .string("lot")
            fields["lot_id"] = .string(id.string)
        }
        try await engine.write(.researchReports, id: reportID, fields: fields)
        var pictures: [AssistantImage] = []
        if let cover, let small = AttributeTagger.downscale(cover) { pictures.append(small) }
        for raw in imageURLs.prefix(2 - pictures.count) {
            if let url = URL(string: raw), let data = try? await images.data(from: url),
                let small = AttributeTagger.downscale(data)
            {
                pictures.append(small)
            }
        }
        do {
            let report = try await client.research(
                target: target.isLot ? .lot : .item, id: target.id, kind: kind ?? defaultKind, effort: effort,
                budget: budget, images: pictures, progress: progress)
            try await engine.write(.researchReports, id: reportID, fields: Self.resultFields(report))
        } catch {
            let code =
                switch error {
                case AssistantError.budgetExhausted: "budget_exhausted"
                case AssistantError.refused: "refused"
                case AssistantError.invalidOutput: "model_output_invalid"
                case let AssistantError.rejected(code): code
                default: "unavailable"
                }
            try await engine.write(
                .researchReports, id: reportID, fields: ["status": .string("failed"), "error": .string(code)])
            throw error
        }
        return reportID
    }

    /// The report fields `research_reports` keeps, from the function's `report` event.
    static func resultFields(_ report: JSONMap) -> JSONMap {
        var fields: JSONMap = ["status": .string("done")]
        for key in [
            "label", "scores", "summary", "body_md", "est_value_low", "est_value_high", "suggested_max_bid", "currency",
            "sources", "model", "input_tokens", "output_tokens", "cost_usd", "effort",
        ] {
            if let value = report[key], value != .null, key != "effort" { fields[key] = value }
        }
        return fields
    }

    /// The target's default kind, its budget and price, and its images.
    private func describe(_ target: Target) async throws -> (String, Decimal?, Decimal?, [String], Data?) {
        let store = engine.store
        return try await store.pool.read { db in
            switch target {
            case let .lot(id):
                guard let lot = try AuctionLot.fetchOne(db, key: id) else { throw TrackerError.lotNotFound }
                let entry = try PlanEntry.fetchOne(db, key: PlanIDs.entryID(.lot(id)))
                return ("used", entry?.maxBid, lot.observedCurrentBid ?? lot.estimateHigh, lot.imageUrls ?? [], nil)
            case let .item(id):
                guard let item = try Item.fetchOne(db, key: id) else { throw TrackerError.lotNotFound }
                let cover = try item.coverAssetId.flatMap { try LocalAssetCacheEntry.fetchOne(db, key: $0) }
                let data = cover.flatMap { try? Data(contentsOf: store.directoryURL.appendingPathComponent($0.path)) }
                let price = try ProductDetails.fetchOne(db, key: id)?.price
                return (item.type == .auction ? "used" : "new", item.budget, price, [], data)
            }
        }
    }
}

extension ResearchRunner.Target {
    var isLot: Bool { if case .lot = self { true } else { false } }
}
