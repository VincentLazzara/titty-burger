import Foundation

/// Ids that every device computes the same way for one tracked catalog and its lots
/// (`tools/fixtures/uuid-namespaces.json`, `02` "Tracker tables"), so two Macs that read one
/// auction write one row per lot.
public enum TrackerIDs {
    /// `NS_AUCTION`: `<site>:<site_auction_id>`.
    public static let auctionNamespace = UUID(uuidString: "4f3d2e1c-6b5a-4c8d-9e7f-0a1b2c3d4e5f")!
    /// `NS_AUCTION_LOT`: `<auction_id>:<site_lot_id, else lot_number>`.
    public static let lotNamespace = UUID(uuidString: "8e9f0a1b-2c3d-4e5f-8a6b-7c8d9e0f1a2b")!

    public static func auctionID(site: ListingSite, siteAuctionID: String) -> EntityID {
        EntityID(TagRules.uuidV5(namespace: auctionNamespace, name: "\(site.rawValue):\(siteAuctionID)"))
    }

    public static func lotID(auctionID: EntityID, key: String) -> EntityID {
        EntityID(TagRules.uuidV5(namespace: lotNamespace, name: "\(auctionID.string):\(key)"))
    }

    /// The HiBid auction id of a catalog URL (`/catalog/<id>`), on hibid.com or a house's own domain.
    public static func catalogAuctionID(_ url: URL) -> String? {
        let parts = url.path.split(separator: "/")
        guard parts.count >= 2, parts[0] == "catalog", parts[1].allSatisfy(\.isNumber) else { return nil }
        return String(parts[1])
    }
}
