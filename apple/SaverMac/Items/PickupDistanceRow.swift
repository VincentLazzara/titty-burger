import SaverCore
import SwiftUI

/// "Pickup distance ~12 mi" (WP-3.8, SHOP-02): a straight line from the home location, found on
/// this device. Nothing shows while the home or the pickup position is unknown.
struct PickupDistanceRow: View {
    let record: ListingRecord
    @State private var distance: PickupDistanceModel
    private let engine: SyncEngine

    init(record: ListingRecord, engine: SyncEngine) {
        self.record = record
        self.engine = engine
        _distance = State(initialValue: PickupDistanceModel(engine: engine))
    }

    var body: some View {
        // A stack, not a Group: a Group with no content is no view, so its task never ran.
        VStack(alignment: .leading, spacing: 0) {
            if let text = distance.text {
                VStack(alignment: .leading, spacing: 2) {
                    HStack {
                        Text(ItemsText.pickupDistance).foregroundStyle(.secondary)
                        Text(text).accessibilityIdentifier("record.distance")
                    }
                    Text(ItemsText.pickupDistanceNote).font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .task(id: Trigger(record)) { await distance.update(itemID: record.item.id) }
    }

    private struct Trigger: Hashable {
        let address: String?
        let lat: Double?
        let lng: Double?

        init(_ record: ListingRecord) {
            if case let .text(text)? = record.field(.pickupLocation)?.value { address = text } else { address = nil }
            lat = record.pickupLat
            lng = record.pickupLng
        }
    }
}
