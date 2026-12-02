import Foundation
import Observation
import WebKit

/// The device runner of `05` for one account. The Mac app runs it on a timer while it runs (also
/// from the menu bar), with Firefox open or closed; the iPhone app runs it in the foreground only.
/// It claims the due items (`refresh_claim` leases), loads each lot page in a web view that is
/// never shown, on the account's data store and with the default user agent (no header changes),
/// runs the adapter bundle and queues one `report` per item. A bot check is reported as
/// `challenge` and offered in a visible window (`challenges`), where the user passes it once; the
/// cookies stay in the data store. After `blocked` or `challenge` the site pauses 24 h here.
@MainActor
@Observable
public final class RefreshRunner {
    public let engine: SyncEngine
    public let bridge: AdapterBridge
    /// The same per-account store as Track Listing (`ListingFiller.dataStore(for:)`).
    public let dataStore: WKWebsiteDataStore
    @ObservationIgnored public var options: AdapterOptions
    @ObservationIgnored let claimer: any RefreshClaiming
    @ObservationIgnored let timing: ListingPageReader.Timing
    @ObservationIgnored let now: @Sendable () -> Date
    @ObservationIgnored let random: @Sendable () -> Double
    /// The item read now.
    public private(set) var reading: EntityID?
    /// Items whose last check here met a bot check, with the URL to open in a visible window.
    public private(set) var challenges: [EntityID: URL] = [:]
    @ObservationIgnored private var tail: Task<Void, Never>?
    @ObservationIgnored private var automatic = false
    #if DEBUG
        /// Tests: content rules for every page load.
        @ObservationIgnored public var testRules: WKContentRuleList?
    #endif

    public init(
        engine: SyncEngine, bridge: AdapterBridge, claimer: any RefreshClaiming, dataStore: WKWebsiteDataStore? = nil,
        options: AdapterOptions = AdapterOptions(), timing: ListingPageReader.Timing = .standard,
        now: @escaping @Sendable () -> Date = { Date() },
        random: @escaping @Sendable () -> Double = { Double.random(in: 0..<1) }
    ) {
        self.engine = engine
        self.bridge = bridge
        self.claimer = claimer
        self.dataStore = dataStore ?? ListingFiller.dataStore(for: engine.userID)
        self.options = options
        self.timing = timing
        self.now = now
        self.random = random
    }

    /// The automatic run: items due on this device that are not paused, claimed and read one at a
    /// time. `horizon` also takes items due within that time, claimed with `force` (iPhone
    /// foreground: 1 h). A run that starts while another runs does nothing. Returns the reported
    /// statuses.
    @discardableResult
    public func runDue(horizon: TimeInterval = 0) async -> [RefreshState: Int] {
        guard !automatic else { return [:] }
        automatic = true
        defer { automatic = false }
        return await serial { [self] in
            let date = now()
            let pauses = (try? await engine.refreshPauses(now: date)) ?? [:]
            let candidates = (try? await engine.refreshCandidates(now: date, random: random)) ?? []
            let due = candidates.filter {
                !$0.checkedSinceDue && $0.checkAt <= date + horizon && pauses[$0.siteKey] == nil
            }
            var counts: [RefreshState: Int] = [:]
            var paused = Set<String>()
            // One claim per item, just before its read: a read can take `timing.limit` + `timing.check`, so the
            // leases of one batch claim would end before the last items are read, and another device would read
            // them too.
            for candidate in due where !paused.contains(candidate.siteKey) {
                let request = RefreshClaimRequest(
                    deviceID: engine.deviceID, itemIDs: [candidate.itemID], force: horizon > 0, limit: 1)
                let lease: RefreshLease
                do {
                    let claim = try await claimer.claimRefresh(request)
                    guard let leased = claim.items.first(where: { $0.itemID == candidate.itemID }) else { continue }
                    lease = leased
                } catch {
                    SaverLog.failure(.sync, "refresh_claim_failed", error)
                    break
                }
                let status = await check(lease.itemID, url: lease.url, site: candidate.siteKey, lease: lease.leaseToken)
                counts[status, default: 0] += 1
                if status == .blocked || status == .challenge { paused.insert(candidate.siteKey) }
            }
            return counts
        }
    }

    /// "Refresh now" in the detail view: the item whatever its schedule. Nil when the server did not
    /// lease it (another device checks it now, or its capability does not allow device reads).
    @discardableResult
    public func refreshNow(_ itemID: EntityID) async -> RefreshState? {
        await serial { [self] in
            let request = RefreshClaimRequest(deviceID: engine.deviceID, itemIDs: [itemID], force: true)
            guard let lease = try? await claimer.claimRefresh(request).items.first(where: { $0.itemID == itemID })
            else { return nil }
            let site = lease.site?.rawValue ?? lease.url.host() ?? ""
            return await check(itemID, url: lease.url, site: site, lease: lease.leaseToken)
        }
    }

    /// "Read Listing" in the visible window, after the user passed the check: reads the page they
    /// see, reports it, and lets automatic checks of the site run again.
    @discardableResult
    public func readOpenPage(_ webView: WKWebView, itemID: EntityID, site: String) async -> RefreshState {
        await serial { [self] in
            var observation: RefreshObservation
            do {
                let outcome = try await bridge.parse(in: webView, options: options)
                observation = RefreshObservation.from(outcome.result, at: now())
            } catch {
                observation = RefreshObservation.from(Self.failure(error), site: site, at: now())
            }
            await record(observation, itemID: itemID, url: webView.url, site: site)
            if observation.status == .ok { try? await engine.resumeRefresh(site: site) }
            return observation.status
        }
    }

    /// Resolves when no run or read is in progress (tests).
    public func waitUntilIdle() async {
        while let current = tail {
            await current.value
            if tail == current { break }
        }
    }

    // MARK: - One check

    private func check(_ itemID: EntityID, url: URL, site: String, lease: String) async -> RefreshState {
        reading = itemID
        defer { reading = nil }
        #if DEBUG
            let rules = testRules
        #else
            let rules: WKContentRuleList? = nil
        #endif
        let reader = ListingPageReader(bridge: bridge, dataStore: dataStore, options: options, timing: timing, rules: rules)
        defer { reader.close() }
        var observation: RefreshObservation
        do {
            let outcome = try await reader.read(url)
            observation = RefreshObservation.from(outcome.result, at: now())
        } catch {
            var failure = Self.failure(error)
            // A bot check often answers 403 or 503; the reader reports the status first.
            if case .http = failure, (try? await Self.isBotCheck(reader.webView)) == true { failure = .challenge }
            observation = RefreshObservation.from(failure, site: site, at: now())
        }
        observation.leaseToken = lease
        await record(observation, itemID: itemID, url: url, site: site)
        return observation.status
    }

    private func record(_ observation: RefreshObservation, itemID: EntityID, url: URL?, site: String) async {
        do {
            try await engine.report(itemID: itemID, observation: observation)
        } catch {
            SaverLog.failure(.sync, "refresh_report_failed", error, ["item": .string(itemID.string)])
        }
        if observation.status == .challenge, let url {
            challenges[itemID] = url
        } else {
            challenges[itemID] = nil
        }
        if observation.status == .blocked || observation.status == .challenge {
            try? await engine.pauseRefresh(site: site, until: now() + RefreshCadence.pause)
        }
        SaverLog.log(
            .info, .sync, "refresh_checked",
            ["item": .string(itemID.string), "site": .string(site), "status": .string(observation.status.rawValue)])
    }

    private func serial<T: Sendable>(_ work: @escaping @MainActor () async -> T) async -> T {
        let previous = tail
        let task = Task { @MainActor in
            await previous?.value
            return await work()
        }
        tail = Task { _ = await task.value }
        return await task.value
    }

    /// A bot check a person can pass (Cloudflare, Imperva, PerimeterX, DataDome); block pages such
    /// as "Access denied" are not.
    static func isBotCheck(_ webView: WKWebView) async throws -> Bool {
        let probe = """
            const title = (document.title || '').toLowerCase();
            if (title.includes('just a moment') || title.includes('pardon our interruption')) return true;
            return document.querySelector('#challenge-form, #challenge-stage, #challenge-running, '
              + '#cf-challenge-running, .cf-browser-verification, iframe[src*="_Incapsula_Resource"], '
              + '#px-captcha, iframe[src*="captcha-delivery.com"]') !== null;
            """
        return try await AdapterBridge.call(probe, in: webView, as: Bool.self) ?? false
    }

    static func failure(_ error: any Error) -> ListingReadFailure {
        switch error {
        case let failure as ListingReadFailure: failure
        case let AdapterBridgeError.adapter(failure): .adapter(failure.code)
        case AdapterBridgeError.bundleMissing, AdapterBridgeError.bundleFormat: .adapter("bundle")
        default: .network
        }
    }
}
