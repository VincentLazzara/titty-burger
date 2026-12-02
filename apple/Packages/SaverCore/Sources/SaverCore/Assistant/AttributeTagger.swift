import Foundation
import GRDB
import ImageIO
import UniformTypeIdentifiers

/// Downloads an image on this device (listing images are read device-side only, ADR-0004).
public protocol ImageLoading: Sendable {
    func data(from url: URL) async throws -> Data
}

public struct URLSessionImageLoader: ImageLoading {
    public init() {}

    public func data(from url: URL) async throws -> Data {
        var request = URLRequest(url: url)
        request.timeoutInterval = 20
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode, (200..<300).contains(status) else {
            throw URLError(.badServerResponse)
        }
        return data
    }
}

/// Suggests attributes for tracked lots and library items (WP-6.4, LIB-10) through
/// `assistant-tag`: up to two images per lot, downloaded here and made at most 512 px, and the
/// text. It writes only `auction_lots.attributes` and `item_attributes.attributes`: never tags,
/// overrides or listing values (TEST-22, TEST-32). A failure leaves the attributes empty; the lot
/// shows "Not categorized" and can be suggested again.
public actor AttributeTagger {
    public static let concurrency = 4
    public static let maxImages = 2
    public static let maxPixels = 512

    let engine: SyncEngine
    let client: AssistantClient
    let images: any ImageLoading
    /// Set when the month's cap is reached: later requests in this run are skipped.
    public private(set) var budgetExhausted = false

    public init(engine: SyncEngine, client: AssistantClient, images: any ImageLoading = URLSessionImageLoader()) {
        self.engine = engine
        self.client = client
        self.images = images
    }

    /// Suggests attributes for the lots that have none (every lot with `force`, "Suggest Again").
    /// Returns the count tagged.
    @discardableResult
    public func tagLots(_ ids: [EntityID], force: Bool = false) async -> Int {
        budgetExhausted = false
        let lots = (try? await engine.store.pool.read { db in try AuctionLot.filter(keys: ids).fetchAll(db) }) ?? []
        let due = lots.filter { force || $0.attributes?["tagged_at"] == nil }
        let wishes = await wishList()
        var tagged = 0
        var index = 0
        await withTaskGroup(of: Bool.self) { group in
            while index < min(Self.concurrency, due.count) {
                let lot = due[index]
                group.addTask { await self.tagLot(lot, wishes: wishes) }
                index += 1
            }
            while let done = await group.next() {
                if done { tagged += 1 }
                if !budgetExhausted && index < due.count {
                    let lot = due[index]
                    group.addTask { await self.tagLot(lot, wishes: wishes) }
                    index += 1
                }
            }
        }
        return tagged
    }

    /// Suggests attributes for one library item from its title, category and cover.
    @discardableResult
    public func tagItem(_ itemID: EntityID) async throws -> JSONMap {
        let (item, product, cover) = try await engine.store.pool.read { db in
            (try Item.fetchOne(db, key: itemID), try ProductDetails.fetchOne(db, key: itemID),
             try Item.fetchOne(db, key: itemID)?.coverAssetId.flatMap { try LocalAssetCacheEntry.fetchOne(db, key: $0) })
        }
        guard let item else { throw TrackerError.lotNotFound }
        var imageList: [AssistantImage] = []
        if let cover, let data = try? Data(contentsOf: engine.store.directoryURL.appendingPathComponent(cover.path)),
            let small = Self.downscale(data)
        {
            imageList.append(small)
        }
        let attributes = try await client.tag(
            TagRequest(
                target: .item, id: itemID, title: item.title, description: item.bodyMd, siteCategory: product?.category,
                price: product?.price, currency: product?.currency, wishList: await wishList(), images: imageList))
        try await engine.write(.itemAttributes, id: itemID, fields: ["attributes": .object(Self.replacing(attributes))])
        return attributes
    }

    private func tagLot(_ lot: AuctionLot, wishes: [String]) async -> Bool {
        guard !budgetExhausted else { return false }
        var imageList: [AssistantImage] = []
        for raw in (lot.imageUrls ?? []).prefix(Self.maxImages) {
            guard let url = URL(string: raw), let data = try? await images.data(from: url),
                let small = Self.downscale(data)
            else { continue }
            imageList.append(small)
        }
        do {
            let attributes = try await client.tag(
                TagRequest(
                    target: .lot, id: lot.id, title: lot.title, description: lot.description,
                    siteCategory: lot.siteCategory, price: lot.observedCurrentBid, currency: lot.currency,
                    wishList: wishes, images: imageList))
            try await engine.write(.auctionLots, id: lot.id, fields: ["attributes": .object(Self.replacing(attributes))])
            return true
        } catch AssistantError.budgetExhausted {
            budgetExhausted = true
            SaverLog.log(.info, .capture, "assistant_budget_exhausted", [:])
            return false
        } catch {
            SaverLog.failure(.capture, "attribute_tag_failed", error, ["lot": .string(lot.id.string)])
            return false
        }
    }

    /// A new suggestion replaces the old one key by key: keys it does not have are removed, so an
    /// old rug size does not stay on a lot that is no longer a rug. Overrides are not touched.
    static func replacing(_ attributes: JSONMap) -> JSONMap {
        var out = attributes
        for key in AttributeKey.editable + [AttributeKey.wishSuggested, AttributeKey.confidence] where out[key] == nil {
            out[key] = .null
        }
        return out
    }

    /// The household's wish list, for `wish_suggested` (WP-8.3 fills it; empty before).
    func wishList() async -> [String] { [] }

    /// A JPEG at most `maxPixels` on its long side; nil when the bytes are not an image.
    public static func downscale(_ data: Data) -> AssistantImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: maxPixels,
            kCGImageSourceCreateThumbnailWithTransform: true,
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        let out = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return AssistantImage(mediaType: "image/jpeg", data: out as Data)
    }
}
