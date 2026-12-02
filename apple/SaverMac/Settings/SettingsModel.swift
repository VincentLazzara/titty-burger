import Foundation
import GRDB
import Observation
import SaverCore

/// The synced `user_settings` fields with their defaults (`02`), as the settings screens show them.
struct SettingsValues: Equatable, Sendable {
    static let minImageChoices = [100, 150, 200, 300, 400, 600]
    /// The reminder presets of DEC-07, in seconds before the end.
    static let reminderLeadChoices = [3600, 1800, 600]

    var homeLabel = ""
    var defaultCollectionID: EntityID?
    var minImagePx = 200
    var hoverSaveSites: [String: Bool] = [:]
    var reminderLeadSeconds = 1800
    /// Nil means every Apple device.
    var reminderDevices: [EntityID]?
    var refreshEnabled = true

    init() {}

    init(_ row: UserSettings?) {
        guard let row else { return }
        homeLabel = row.homeLabel ?? ""
        defaultCollectionID = row.defaultCollectionId
        minImagePx = row.minImagePx ?? 200
        hoverSaveSites = row.hoverSaveSites ?? [:]
        reminderLeadSeconds = row.reminderDefaultLeadSeconds ?? 1800
        reminderDevices = row.reminderDefaultDevices
        refreshEnabled = row.refreshEnabled ?? true
    }
}

struct CollectionChoice: Identifiable, Equatable, Sendable {
    let id: EntityID
    let name: String
}

struct DeviceChoice: Identifiable, Equatable, Sendable {
    let id: EntityID
    let name: String
    let platform: DevicePlatform
}

/// The open account's settings. Synced fields are written through `SyncEngine.write` (one
/// outbox op per change, merged per field with last-writer-wins); `cacheBudget` stays on this Mac
/// (`LocalSettingsStore`). The model reloads when the store changes, so a change that another
/// device made shows here.
@MainActor
@Observable
final class SettingsModel {
    let engine: SyncEngine
    private let local: LocalSettingsStore
    private(set) var values = SettingsValues()
    private(set) var collections: [CollectionChoice] = []
    private(set) var devices: [DeviceChoice] = []
    private(set) var cache: CacheUsage?
    private(set) var cacheBudget: Int64
    private(set) var loaded = false
    private(set) var failureMessage: String?

    private let observer = SettingsObserver()
    private var reloading = false
    private var reloadAgain = false
    private var waiters: [CheckedContinuation<Void, Never>] = []
    private var stopped = false

    init(engine: SyncEngine, local: LocalSettingsStore) {
        self.engine = engine
        self.local = local
        cacheBudget = local.load().cacheBudget
    }

    func start() async {
        await engine.setCacheBudget(cacheBudget)
        observer.start(in: engine.store.pool) { [weak self] in Task { await self?.reload() } }
        await reload()
    }

    /// Stops observing. Call before the engine's store closes.
    func stop() {
        stopped = true
        observer.stop()
    }

    /// One reload at a time. A call during a reload waits for a further pass, so the values that
    /// it returns to include every write that finished before the call.
    func reload() async {
        guard !stopped else { return }
        guard !reloading else {
            reloadAgain = true
            await withCheckedContinuation { waiters.append($0) }
            return
        }
        reloading = true
        defer {
            reloading = false
            let finished = waiters
            waiters = []
            for waiter in finished { waiter.resume() }
        }
        repeat {
            reloadAgain = false
            let userID = engine.userID
            do {
                let snapshot = try await engine.store.pool.read { db in
                    (
                        try UserSettings.fetchOne(db, key: userID),
                        try LibraryCollection.filter(Column("deleted_at") == nil).order(Column("name")).fetchAll(db),
                        try Device.filter(Column("deleted_at") == nil).order(Column("created_at")).fetchAll(db)
                    )
                }
                values = SettingsValues(snapshot.0)
                collections = snapshot.1.map { CollectionChoice(id: $0.id, name: $0.name) }
                devices = snapshot.2.filter { [.mac, .ios, .ipad].contains($0.platform) }
                    .map { DeviceChoice(id: $0.id, name: $0.name ?? $0.platform.rawValue, platform: $0.platform) }
                cache = try await engine.cacheUsage()
                loaded = true
            } catch {
                SaverLog.failure(.store, "settings_reload_failed", error)
            }
        } while reloadAgain && !stopped
    }

    // MARK: - Synced fields

    func setDefaultCollection(_ id: EntityID?) async {
        await write(["default_collection_id": id.map { .string($0.string) } ?? .null])
    }

    /// Changing the address clears the coordinates: they no longer match it. The lookup runs on this Mac (WP-3.8).
    func setHomeLocation(_ text: String) async {
        let label = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard label != values.homeLabel else { return }
        await write([
            "home_label": label.isEmpty ? .null : .string(label), "home_lat": .null, "home_lng": .null,
        ])
        guard !label.isEmpty else { return }
        do {
            try await engine.geocodeHome(using: GeocodingQueues.queue(for: engine))
        } catch {
            SaverLog.failure(.store, "home_lookup_failed", error)
        }
    }

    func setMinImagePx(_ pixels: Int) async {
        guard pixels != values.minImagePx else { return }
        await write(["min_image_px": .number(Double(pixels))])
    }

    func setHoverSave(host: String, enabled: Bool) async {
        await write(["hover_save_sites": .object([host: .bool(enabled)])])
    }

    func removeHoverSave(host: String) async {
        await write(["hover_save_sites": .object([host: .null])])
    }

    func setReminderLead(seconds: Int) async {
        guard seconds != values.reminderLeadSeconds else { return }
        await write(["reminder_default_lead_seconds": .number(Double(seconds))])
    }

    /// Nil: every Apple device.
    func setReminderDevices(_ ids: [EntityID]?) async {
        await write([
            "reminder_default_devices": ids.map { .array($0.map { .string($0.string) }) } ?? .null
        ])
    }

    func setRefreshEnabled(_ enabled: Bool) async {
        guard enabled != values.refreshEnabled else { return }
        await write(["refresh_enabled": .bool(enabled)])
    }

    private func write(_ fields: JSONMap) async {
        do {
            try await engine.write(.userSettings, id: engine.userID, fields: fields)
            failureMessage = nil
        } catch {
            SaverLog.failure(.store, "settings_write_failed", error)
            failureMessage = String(localized: .settings("Saver could not save this setting. Try again."))
        }
        await reload()
    }

    // MARK: - This Mac

    func setCacheBudget(_ bytes: Int64) async {
        cacheBudget = bytes
        local.update { $0.cacheBudget = bytes }
        await engine.setCacheBudget(bytes)
        _ = try? await engine.evict(toFit: bytes)
        await reload()
    }
}

/// Calls `onChange` after each commit that touches what the settings show.
final class SettingsObserver: @unchecked Sendable {
    static let tables = ["user_settings", "collections", "devices", "local_asset_cache"]
    private let lock = NSLock()
    private var cancellable: AnyDatabaseCancellable?

    func start(in pool: DatabasePool, onChange: @escaping @Sendable () -> Void) {
        let observation = DatabaseRegionObservation(tracking: Self.tables.map { Table($0) })
        let cancellable = observation.start(
            in: pool, onError: { error in SaverLog.failure(.store, "settings_observation_failed", error) },
            onChange: { _ in onChange() })
        lock.withLock { self.cancellable = cancellable }
    }

    func stop() {
        let cancellable = lock.withLock {
            defer { self.cancellable = nil }
            return self.cancellable
        }
        cancellable?.cancel()
    }
}
