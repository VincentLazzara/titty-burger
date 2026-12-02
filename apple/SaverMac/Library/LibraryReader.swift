import Foundation
import GRDB
import SaverCore

/// One item as the grid and the detail view show it.
struct ItemSnapshot: Identifiable, Equatable, Sendable {
    /// `fieldVersions` is empty: the reader skips it. Write through `SyncEngine`, never this value.
    let item: Item
    /// The file the detail view shows: the original (or screenshot), a snip's screenshot, a
    /// file's original, or a product's or auction's cover. Nil for types with no such file.
    let primary: Asset?
    let primaryFile: URL?
    let thumbnail: Asset?
    let thumbnailFile: URL?
    let status: ItemStatusPresentation
    /// Catalog card values of a product or auction item (WP-3.6).
    var catalog: CatalogInfo?

    var id: EntityID { item.id }

    var title: String {
        for text in [item.title, item.sourceTitle, item.sourceDomain] {
            if let text, !text.isEmpty { return text }
        }
        return String(localized: "Untitled")
    }

    /// Width over height of the image, so the grid keeps proportions.
    var aspectRatio: Double? {
        for asset in [thumbnail, primary] {
            if let asset, let width = asset.width, let height = asset.height, width > 0, height > 0 {
                return Double(width) / Double(height)
            }
        }
        return nil
    }

    var inTrash: Bool { item.deletedAt != nil }
}

/// A live collection for the sidebar. `sortKey` compares bytewise (`02`).
struct CollectionEntry: Identifiable, Hashable, Sendable {
    let id: EntityID
    let name: String
    let parentID: EntityID?
    let sortKey: String
}

/// A tag for the sidebar: one per `tag_norm`, shown with its most recent spelling (`02`).
struct TagEntry: Identifiable, Hashable, Sendable {
    let norm: String
    let display: String
    var id: String { norm }
}

/// Everything the library window shows, from one read of the account's store.
struct LibraryContents: Sendable {
    /// Newest first: live items and items in Trash; purged items are left out.
    var items: [ItemSnapshot] = []
    /// Live `item_collections` rows of live collections, by item.
    var collectionsByItem: [EntityID: Set<EntityID>] = [:]
    /// Live `item_tags` rows (`tag_norm`), by item.
    var tagsByItem: [EntityID: Set<String>] = [:]
    /// Items with a `reading_content` row (DEC-10: a bookmark made available for reading).
    var readable: Set<EntityID> = []
    /// Live collections: each parent, then its subcollections, in `sort_key` order.
    var collections: [CollectionEntry] = []
    var tags: [TagEntry] = []

    static let empty = LibraryContents()
}

/// Reads items with their files and status from the account's store and engine. One read
/// transaction with plain row decoding plus one batched status call, so 10,000 items load
/// within the grid's first-paint budget (WP-2.1).
enum LibraryReader {
    static func contents(engine: SyncEngine) async throws -> LibraryContents {
        let store = engine.store
        // The statuses read runs on the engine while this one runs on a pool reader.
        async let statuses = engine.statuses()
        let (items, assets, rest, listings) = try await store.pool.read { db in
            (
                try readItems(db, itemID: nil), try readAssets(db, itemID: nil, store: store), try readMemberships(db),
                try CardListingRows.fetch(db)
            )
        }
        let rows = join(items, assets, deviceID: engine.deviceID, store: store, listings: listings)
        var contents = rest.contents
        contents.tags = rest.tags(live: Set(rows.lazy.filter { $0.item.deletedAt == nil }.map(\.item.id)))
        return try await finish(rows, contents, engine: engine, statuses: statuses)
    }

    /// Live items, newest first, or only `itemID` (live or in Trash).
    static func snapshots(engine: SyncEngine, itemID: EntityID? = nil) async throws -> [ItemSnapshot] {
        guard let itemID else { return try await contents(engine: engine).items.filter { !$0.inTrash } }
        let store = engine.store
        let (items, assets, listings) = try await store.pool.read { db in
            (
                try readItems(db, itemID: itemID), try readAssets(db, itemID: itemID, store: store),
                try CardListingRows.fetch(db, itemIDs: [itemID])
            )
        }
        let rows = join(items, assets, deviceID: engine.deviceID, store: store, listings: listings)
        return try await finish(rows, LibraryContents(), engine: engine, statuses: engine.statuses(of: [itemID])).items
    }

    /// An item row with its files, before its status is known.
    private struct ItemRow: Sendable {
        var item: Item
        var primary: Asset?
        var primaryFile: URL?
        var thumbnail: Asset?
        var thumbnailFile: URL?
        var arrivingFrom: DeviceInfo?
        var catalog: CatalogInfo?
    }

    private static func finish(
        _ rows: [ItemRow], _ contents: LibraryContents, engine: SyncEngine,
        statuses: [EntityID: StatusDerivation.Output]
    ) async throws -> LibraryContents {
        let online = await engine.online
        var contents = contents
        contents.items.reserveCapacity(rows.count)
        for row in rows {
            // Every item row read above is in `statuses` (item rows stay as tombstones); the
            // single call covers a row that arrived between the reads.
            var output = statuses[row.item.id]
            if output == nil { output = try await engine.status(of: row.item.id) }
            contents.items.append(
                ItemSnapshot(
                    item: row.item, primary: row.primary, primaryFile: row.primaryFile, thumbnail: row.thumbnail,
                    thumbnailFile: row.thumbnailFile,
                    status: ItemStatusPresentation(
                        type: row.item.type, output: output!, online: online, arrivingFrom: row.arrivingFrom),
                    catalog: row.catalog))
        }
        return contents
    }

    // MARK: - Rows

    private struct AssetRows: Sendable {
        var byItem: [EntityID: [Asset]] = [:]
        var devices: [EntityID: DeviceInfo] = [:]
        var cached: Set<EntityID> = []
        var blobs: Set<String> = []
    }

    private static func readAssets(_ db: Database, itemID: EntityID?, store: LocalStore) throws -> AssetRows {
        var result = AssetRows()
        let only = itemID == nil ? "" : " AND item_id = ?"
        try RawRow.forEach(
            db, "SELECT \(assetColumns) FROM assets WHERE deleted_at IS NULL\(only) ORDER BY created_at, id",
            arguments: itemID.map { [$0] } ?? []
        ) { row in
            guard let asset = decodeAsset(row) else { return }
            result.byItem[asset.itemId, default: []].append(asset)
        }
        let rows2 = try Row.fetchCursor(db, sql: "SELECT id, name, last_seen_at FROM devices")
        while let row = try rows2.next() {
            result.devices[row["id"]] = DeviceInfo(name: row["name"], lastSeen: StoreDate.date(row["last_seen_at"]))
        }
        result.cached = Set(try EntityID.fetchAll(db, sql: "SELECT asset_id FROM local_asset_cache"))
        // One directory listing instead of one `fileExists` per asset.
        result.blobs = Set((try? FileManager.default.contentsOfDirectory(atPath: store.blobsDirectory.path)) ?? [])
        return result
    }

    private static func readItems(_ db: Database, itemID: EntityID?) throws -> [Item] {
        let sql = """
            SELECT \(itemColumns) FROM items WHERE purged_at IS NULL\(itemID == nil ? "" : " AND id = ?") \
            ORDER BY created_at DESC, id DESC
            """
        var items: [Item] = []
        try RawRow.forEach(db, sql, arguments: itemID.map { [$0] } ?? []) { row in
            if let item = decodeItem(row) { items.append(item) }
        }
        return items
    }

    private static func join(
        _ items: [Item], _ assets: AssetRows, deviceID: EntityID, store: LocalStore, listings: CardListingRows.Rows
    ) -> [ItemRow] {
        let folder = store.blobsDirectory
        func file(_ asset: Asset?) -> URL? {
            guard let asset, assets.cached.contains(asset.id), assets.blobs.contains(asset.sha256) else { return nil }
            return folder.appendingPathComponent(asset.sha256, isDirectory: false)
        }
        return items.map { item in
            let list = assets.byItem[item.id] ?? []
            let arriving = list.first { $0.state == .pendingUpload && $0.originDeviceId != deviceID }
            let origin = arriving?.originDeviceId.flatMap { assets.devices[$0] }
            let primary = primary(of: item, list)
            let thumbnail = list.first { $0.role == .thumbnail }
            let card = CardListing(
                item: item, product: listings.products[item.id], auction: listings.auctions[item.id], assets: list)
            return ItemRow(
                item: item, primary: primary, primaryFile: file(primary), thumbnail: thumbnail,
                thumbnailFile: file(thumbnail), arrivingFrom: arriving.map { _ in origin ?? DeviceInfo() },
                catalog: card.map { CatalogInfo(card: $0, assets: list, file: file) })
        }
    }

    private struct MembershipRows: Sendable {
        var contents = LibraryContents()
        var tagRows: [(item: EntityID, tag: String, norm: String, added: String)] = []

        /// The sidebar lists tags of live items, each with its most recent spelling (`02`).
        func tags(live: Set<EntityID>) -> [TagEntry] {
            var spellings: [String: (display: String, added: String)] = [:]
            for row in tagRows where live.contains(row.item) {
                if spellings[row.norm].map({ row.added >= $0.added }) ?? true {
                    spellings[row.norm] = (row.tag, row.added)
                }
            }
            return spellings.map { TagEntry(norm: $0.key, display: $0.value.display) }
                .sorted { $0.display.localizedStandardCompare($1.display) == .orderedAscending }
        }
    }

    private static func readMemberships(_ db: Database) throws -> MembershipRows {
        var result = MembershipRows()
        let rows1 = try Row.fetchCursor(
            db,
            sql: """
                SELECT m.item_id, m.collection_id FROM item_collections m JOIN collections c ON c.id = m.collection_id
                WHERE m.deleted_at IS NULL AND c.deleted_at IS NULL
                """)
        while let row = try rows1.next() {
            result.contents.collectionsByItem[row["item_id"], default: []].insert(row["collection_id"])
        }
        let rows2 = try Row.fetchCursor(
            db, sql: "SELECT item_id, tag, tag_norm, added_at FROM item_tags WHERE deleted_at IS NULL")
        while let row = try rows2.next() {
            let item: EntityID = row["item_id"]
            let norm: String = row["tag_norm"]
            result.contents.tagsByItem[item, default: []].insert(norm)
            result.tagRows.append((item, row["tag"], norm, row["added_at"] ?? ""))
        }
        result.contents.readable = Set(
            try EntityID.fetchAll(db, sql: "SELECT id FROM reading_content WHERE deleted_at IS NULL"))
        let collections = try Row.fetchAll(
            db, sql: "SELECT id, name, parent_id, sort_key FROM collections WHERE deleted_at IS NULL"
        ).map { CollectionEntry(id: $0["id"], name: $0["name"], parentID: $0["parent_id"], sortKey: $0["sort_key"]) }
        result.contents.collections = ordered(collections)
        return result
    }

    /// Top-level collections in `sort_key` order (bytewise), each followed by its subcollections.
    /// A subcollection whose parent is missing shows at the top level.
    static func ordered(_ collections: [CollectionEntry]) -> [CollectionEntry] {
        let ids = Set(collections.map(\.id))
        let sorted = collections.sorted { Array($0.sortKey.utf8).lexicographicallyPrecedes(Array($1.sortKey.utf8)) }
        let children = Dictionary(grouping: sorted.filter { $0.parentID.map(ids.contains) ?? false }) { $0.parentID! }
        return sorted.filter { !($0.parentID.map(ids.contains) ?? false) }.flatMap { [$0] + (children[$0.id] ?? []) }
    }

    /// The first required file of `02` §12 for the item's type.
    static func primary(of item: Item, _ assets: [Asset]) -> Asset? {
        func role(_ role: AssetRole) -> Asset? { assets.first { $0.role == role } }
        switch item.type {
        case .image: return role(.original) ?? role(.screenshot)
        case .snip: return role(.screenshot)
        case .file: return role(.original)
        case .product, .auction: return assets.first { $0.id == item.coverAssetId }
        default: return nil
        }
    }

    // MARK: - Decoding

    private static let itemColumns = """
        id, created_at, updated_at, deleted_at, seq, type, title, body_md, source_url, source_title, \
        source_domain, captured_by, dominant_color, favorite, archived, cover_asset_id, conflict, pin_key
        """

    private static func decodeItem(_ row: RawRow) -> Item? {
        guard let id = row.id(0), let type = row.value(5, as: ItemType.self) else { return nil }
        return Item(
            id: id, createdAt: row.date(1) ?? .distantPast, updatedAt: row.date(2) ?? .distantPast,
            deletedAt: row.date(3), seq: row.int64(4), type: type, title: row.string(6), bodyMd: row.string(7),
            sourceUrl: row.string(8), sourceTitle: row.string(9), sourceDomain: row.string(10),
            capturedBy: row.value(11) ?? .mac, dominantColor: row.string(12), favorite: row.bool(13),
            archived: row.bool(14), coverAssetId: row.id(15), conflict: row.bool(16), pinKey: row.string(17))
    }

    private static let assetColumns = """
        id, created_at, updated_at, seq, item_id, role, acquisition, source_image_url, mime, width, height, \
        bytes, sha256, bucket, storage_path, state, origin_device_id, job_id
        """

    private static func decodeAsset(_ row: RawRow) -> Asset? {
        guard let id = row.id(0), let item = row.id(4), let role = row.value(5, as: AssetRole.self) else { return nil }
        return Asset(
            id: id, createdAt: row.date(1) ?? .distantPast, updatedAt: row.date(2) ?? .distantPast,
            seq: row.int64(3), itemId: item, role: role, acquisition: row.value(6) ?? .import,
            sourceImageUrl: row.string(7), mime: row.string(8) ?? "", width: row.int(9), height: row.int(10),
            bytes: row.int64(11) ?? 0, sha256: row.string(12) ?? "", bucket: row.value(13) ?? role.bucket,
            storagePath: row.string(14) ?? "", state: row.value(15) ?? .pendingUpload, originDeviceId: row.id(16),
            jobId: row.id(17))
    }
}
