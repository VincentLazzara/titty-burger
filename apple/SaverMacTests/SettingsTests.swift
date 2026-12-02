import Foundation
import SaverCore
import XCTest

@testable import SaverMac

/// WP-2.11 (SYS-02, SYS-05): settings persist; the synced ones reach another device and come
/// back; the ones for this Mac stay on this Mac. Local stack.
@MainActor
final class SettingsTests: XCTestCase {
    private var harness: MacHarness!

    override func setUp() async throws {
        harness = try MacHarness()
    }

    override func tearDown() async throws {
        harness?.cleanUp()
    }

    func testSyncedSettingsReachAnotherDeviceAndComeBack() async throws {
        let user = try await harness.stack.createUser()
        let app = await harness.signedInApp(user)
        let settings = try XCTUnwrap(app.settings)
        let engine = try XCTUnwrap(app.library).engine
        // WP-3.8 looks the home address up on this Mac. A fake geocoder keeps the test off the network.
        let home = Coordinate(latitude: 39.8, longitude: -89.65)
        GeocodingQueues.set(GeocodingQueue(geocoder: FixedGeocoder(place: home), sleep: { _ in }), for: user.id)
        defer { GeocodingQueues.set(nil, for: user.id) }
        XCTAssertEqual(settings.values, SettingsValues(), "a new account shows the documented defaults")
        XCTAssertEqual(settings.values.reminderLeadSeconds, 1800)
        XCTAssertEqual(settings.values.minImagePx, 200)
        XCTAssertTrue(settings.values.refreshEnabled)

        let collection = EntityID()
        try await engine.write(
            .collections, id: collection, fields: ["name": .string("Lamps"), "sort_key": .string("a0")])
        try await engine.write(.userSettings, id: user.id, fields: ["home_lat": .number(1.5), "home_lng": .number(2.5)])
        let first = try await engine.sync()
        XCTAssertEqual(first, .completed)
        try await waitUntil("the collection in the picker") { settings.collections.map(\.id) == [collection] }

        await settings.setDefaultCollection(collection)
        await settings.setHomeLocation("  12 Main Street, Springfield ")
        await settings.setMinImagePx(300)
        await settings.setHoverSave(host: "example.com", enabled: true)
        await settings.setHoverSave(host: "shop.example.org", enabled: false)
        await settings.setReminderLead(seconds: 600)
        await settings.setReminderDevices([engine.deviceID])
        await settings.setRefreshEnabled(false)
        XCTAssertNil(settings.failureMessage)

        var expected = SettingsValues()
        expected.defaultCollectionID = collection
        expected.homeLabel = "12 Main Street, Springfield"
        expected.minImagePx = 300
        expected.hoverSaveSites = ["example.com": true, "shop.example.org": false]
        expected.reminderLeadSeconds = 600
        expected.reminderDevices = [engine.deviceID]
        expected.refreshEnabled = false
        XCTAssertEqual(settings.values, expected)

        // Another device of the account receives every field. The old coordinates went with the old
        // address; the new ones come from the lookup on this Mac (WP-3.8).
        let local = try await engine.row(.userSettings, id: user.id)
        XCTAssertEqual(local?["home_lat"], .number(home.latitude), "setHomeLocation waits for the lookup")
        let synced = try await engine.sync()
        XCTAssertEqual(synced, .completed)
        let peer = try await PeerDevice.signIn(harness.stack, user: user, name: "Studio Firefox")
        try await peer.pushRows()
        let peerRow = try await peer.engine.row(.userSettings, id: user.id)
        let row = try XCTUnwrap(peerRow)
        XCTAssertEqual(row["default_collection_id"], .string(collection.string))
        XCTAssertEqual(row["home_label"], .string("12 Main Street, Springfield"))
        XCTAssertEqual(row["home_lat"], .number(home.latitude))
        XCTAssertEqual(row["home_lng"], .number(home.longitude))
        XCTAssertEqual(row["min_image_px"], .number(300))
        XCTAssertEqual(row["hover_save_sites"], .object(["example.com": .bool(true), "shop.example.org": .bool(false)]))
        XCTAssertEqual(row["reminder_default_lead_seconds"], .number(600))
        XCTAssertEqual(row["reminder_default_devices"], .array([.string(engine.deviceID.string)]))
        XCTAssertEqual(row["refresh_enabled"], .bool(false))
        XCTAssertNotEqual(row["server_refresh"], .bool(true), "server refresh is not available and is never turned on")

        // A change on the other device shows here without a restart: one map key removed.
        try await peer.engine.write(
            .userSettings, id: user.id,
            fields: ["min_image_px": .number(150), "hover_save_sites": .object(["example.com": .null])])
        try await peer.pushRows()
        let pulled = try await engine.sync()
        XCTAssertEqual(pulled, .completed)
        try await waitUntil("the other device's change") {
            settings.values.minImagePx == 150 && settings.values.hoverSaveSites == ["shop.example.org": false]
        }
        XCTAssertEqual(settings.values.homeLabel, "12 Main Street, Springfield", "fields it did not touch stay")

        await peer.close()
        await app.shutDown()
    }

    func testSettingsPersistAcrossLaunchesAndTheStorageLimitStaysOnThisMac() async throws {
        let user = try await harness.stack.createUser()
        let app = await harness.signedInApp(user)
        let settings = try XCTUnwrap(app.settings)
        let engine = try XCTUnwrap(app.library).engine
        await settings.setCacheBudget(5 << 30)
        await settings.setHomeLocation("Studio")
        await settings.setReminderLead(seconds: 3600)
        XCTAssertEqual(app.localSettings?.load().cacheBudget, 5 << 30)
        let usage = try await engine.cacheUsage()
        XCTAssertEqual(usage.budget, 5 << 30)
        await app.shutDown()

        // The same store root: the account opens with its session expired (sessions were in memory).
        let relaunched = harness.makeApp()
        await relaunched.start()
        XCTAssertEqual(relaunched.phase, .signedIn)
        let again = try XCTUnwrap(relaunched.settings)
        XCTAssertEqual(again.cacheBudget, 5 << 30)
        XCTAssertEqual(again.values.homeLabel, "Studio")
        XCTAssertEqual(again.values.reminderLeadSeconds, 3600)
        let budget = try await XCTUnwrap(relaunched.library).engine.cacheUsage().budget
        XCTAssertEqual(budget, 5 << 30, "the engine gets the stored limit when the account opens")
        await relaunched.shutDown()
    }

    func testTheStorageLimitDoesNotSyncAndIsNotPerAccount() async throws {
        let first = try await harness.stack.createUser()
        let second = try await harness.stack.createUser()
        let app = await harness.signedInApp(first)
        await app.settings?.setCacheBudget(10 << 30)
        await app.signIn(email: second.email, password: second.password)
        let other = try XCTUnwrap(app.settings)
        XCTAssertEqual(other.cacheBudget, 10 << 30, "the limit is a setting of this Mac")
        let row = try await XCTUnwrap(app.library).engine.row(.userSettings, id: second.id)
        XCTAssertNil(row?["cache_budget"])
        await app.shutDown()
    }

    func testHomeLocationAndOtherEditsThatChangeNothingWriteNothing() async throws {
        let user = try await harness.stack.createUser()
        let app = await harness.signedInApp(user)
        let settings = try XCTUnwrap(app.settings)
        let engine = try XCTUnwrap(app.library).engine
        await engine.setOnline(false)
        await settings.setHomeLocation("   ")
        await settings.setMinImagePx(200)
        await settings.setReminderLead(seconds: 1800)
        await settings.setRefreshEnabled(true)
        let pending = try await engine.outbox()
        XCTAssertTrue(pending.isEmpty, "unchanged values add no outbox op")
        await settings.setHomeLocation("Studio")
        let after = try await engine.outbox()
        XCTAssertEqual(after.count, 1)
        await app.shutDown()
    }
}

/// A geocoder that finds the same place for every address.
private struct FixedGeocoder: AddressGeocoder {
    let place: Coordinate

    func coordinate(of address: String) async throws -> Coordinate? { place }
}
