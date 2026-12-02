# Phase 3 — One auction workflow and one polished item

Goal: a HiBid lot saved in Firefox refreshes unattended from the extension and from a Mac with Firefox closed, reminds on schedule after an end-time change, and shows a polished card. Failures are visible, not silent. Other adapters wait until this workflow and its limits are known.

Exit: every `checklist:P3-*` step passed and recorded.

---

### WP-3.1 — Adapter bundle and harness

**Goal:** One adapter bundle that runs in Firefox and in the Apple apps.

**Spec refs:** SHOP-01, SHOP-02, DEC-06

**Depends on:** WP-2.13

**In scope:**
- Adapter registry and contract from `05` (`match`, `parse`, `refresh`).
- Build `adapters.bundle.js` (IIFE exposing `SaverAdapters`) for content scripts, the event page (`DOMParser`) and WKWebView (`WKUserScript`).
- Xcode build phase copying the bundle into the Mac and iOS apps; Swift bridge in SaverCore returning schema-valid results.
- `tools/record-fixture.ts`: saves a page's HTML and JSON responses with personal data scrubbed.
- Debug-build fixture-host aliases.

**Out of scope:** site adapters (3.2, 4.5–4.7).

**Design notes:** The bundle uses no extension APIs; hosts inject `fetcher` and `now`. Keep it under 200 KB so WKWebView injection stays fast.

**Files:** `extension/src/adapters/index.ts`, `extension/vite.adapters.config.ts`, `apple/Packages/SaverCore/Sources/SaverCore/Adapters/`, `tools/record-fixture.ts`.

**Acceptance:**
- `vitest:adapter_registry` — host matching; generic fallback; schema validation.
- `xctest:AdapterBundleTests` — a WKWebView loads fixture HTML, runs the bundle and returns the expected result.

**Done when:** both are green.

---

### WP-3.2 — HiBid adapter

**Goal:** Full HiBid capture and unattended refresh.

**Spec refs:** SHOP-01, SHOP-02, SHOP-03, SHOP-04, DEC-06, TEST-06

**Depends on:** WP-3.1, WP-0.2

**In scope:** capture from the DOM and the page's GraphQL; unattended refresh through GraphQL from the event page (as S5 found); lot number, current bid, bid count, timed close and soft-close extensions, house, auction title, location, buyer's premium, pickup text; parent auction page for missing fields; recorded fixtures.

**Out of scope:** —

**Design notes:** GraphQL field names are recorded from live pages into fixtures before coding; re-record when HiBid changes. S5 (2026-10-05): the lot page has a 15 KB `script#hibid-state` JSON block (contents not inspected) and sends GraphQL `GetLotDetails` with `{ lotId, countAsView: false }`. Refresh sends `countAsView: false` too. Fields: `lot.lotNumber`, `lot.lead`, `lotState.{highBid, bidCount, minBid, status, isClosed, timeLeftSeconds, softCloseMinutes, biddingExtended, priceRealized}`, `auction.{eventName, bidType, buyerPremium, buyerPremiumRate, eventCity, eventState, shippingAndPickupInfo, auctioneer.name}`. Take `ends_at` from `timeLeftSeconds` and the observation time: `auction.bidCloseDateTime` has no offset, and the zone label in `timeLeftTitle` ("EST" in October) is not reliable. Cloudflare returns 403 `{}` to non-browser user agents. S5 (2026-10-06): the event-page `POST /graphql` returned 200 and every field above, with `Origin: moz-extension://…`, with and without site cookies (`docs/spikes/S5-auction-access.md`).

**Files:** `extension/src/adapters/hibid.ts`, `extension/src/adapters/fixtures/hibid/`.

**Acceptance:**
- `vitest:adapter_hibid` — timed lot, closing lot, closed lot, soft-close extension, missing fields reported as missing.

**Done when:** green.

---

### WP-3.3 — Device-side refresh engine

**Goal:** Bids and times refresh where the site and device state allow it, with honest freshness everywhere else.

**Spec refs:** SHOP-03, SHOP-04, SHOP-09, TEST-07

**Depends on:** WP-3.2, WP-2.1, WP-2.24

**In scope:**
- Server: `refresh_claim` and `refresh_leases`; `report` op handling (observations, `observed_*`, `last_*`, `refresh_state`, `next_refresh_at` from the cadence table, effective end-time change → `ends_at_changed_at` and reminder recomputation).
- Extension runner on `alarms` (every minute while anything is due within the hour, otherwise hourly).
- Mac runner in a hidden WKWebView with a per-account `WKWebsiteDataStore(forIdentifier:)` and the visible challenge window.
- iPhone "Refresh now" in the foreground.
- Freshness strings and the observed-versus-override UI from `05`.

**Out of scope:** reminders (3.4).

**Design notes:** A runner skips items with `refresh_enabled = false` and items whose capability does not allow that runner. Requests go out as the normal browser or WKWebView would send them; no header spoofing. S5 (2026-10-05): a WKWebView in a window that is never shown (`visibilityState` hidden), with a new `WKWebsiteDataStore(forIdentifier:)` and the default user agent, loaded HiBid, LiveAuctioneers and Proxibid lot pages with no challenge; `didFinish` came in 2–4 s and the lot data was in the page about 10 s later. `WKWebsiteDataStore.remove(forIdentifier:)` fails with "Data store is in use" while a web view still uses the store: remove a store only after its web views are released. S5 (2026-10-06): an event-page `fetch` (Firefox 157, Total Cookie Protection on) got 200 and the refresh fields from all three auction sites, so all three are `unattended` in the extension. It uses the site's first-party cookie jar and sends every cookie of the site, including a signed-in session; send it as Firefox does, with no cookie or header changes. Firefox granted MV3 host permissions at temporary install; check `permissions.contains` for the site before each run and skip the site when the permission is missing.

**Files:** `supabase/migrations/0015_refresh.sql`, `supabase/tests/refresh_lease.test.sql`, `refresh_report.test.sql`, `extension/src/background/refresh.ts`, `apple/Packages/SaverCore/Sources/SaverCore/Refresh/`.

**Acceptance:**
- `pgtap:refresh_lease` — two devices claiming together get disjoint items; an expired lease is re-claimable.
- `pgtap:refresh_report` — newer observations update `observed_*`, older ones only append; a failed check never moves `last_refreshed_at`; overrides untouched; end-time change sets `ends_at_changed_at`.
- `vitest:refresh_engine` — cadence; jitter; 24 h pause after blocked or challenge; items whose capability is not `unattended` are never refreshed unattended.
- `xctest:RefreshRunnerTests` — Mac runner with Firefox closed refreshes a fixture lot; a challenge page sets `challenge` and offers the window.

**Done when:** all four are green, and `refresh_claim` is in `pgtap:authz_rpc`.

---

### WP-3.4 — Reminders

**Goal:** Reminders that follow the user's settings with bounded, documented duplicates.

**Spec refs:** SHOP-05, DEC-07, TEST-07, TEST-25

**Depends on:** WP-3.3, WP-2.27, WP-2.28

**In scope:**
- Reminder UI on Mac and iPhone: presets, absolute time, target devices, per-device delivery state.
- Server: `fire_at` and `occurrence_rev` in `apply_change`; `dispatch_due_reminders` with alert, wake, retry and expiry; `send-apns` wiring through `pg_net`.
- Clients: scheduling with replace-by-identifier and the 60-request cap; `reminder_schedule_state` reports; presented and opened reports; denied-permission handling; account-switch cleanup.

**Out of scope:** —

**Design notes:** Notification identifiers include the account id, so an account switch removes exactly the old account's requests. Apply the 60-request cap after sorting by `fire_at`.

**Files:** `supabase/migrations/0016_reminders.sql`, `supabase/tests/reminder_fire_at.test.sql`, `reminder_dispatch.test.sql`, `apple/Packages/SaverCore/Sources/SaverCore/Reminders/`, `apple/SaverMac/Reminders/`, `apple/SaveriOS/Reminders/`.

**Acceptance:**
- `pgtap:reminder_fire_at` — relative reminders move with the effective end time; absolute ones do not; live auctions anchor to the start; revisions bump only on moves over 60 s.
- `pgtap:reminder_dispatch` — devices with the current revision get no push; others get one; denied and tokenless devices are skipped and recorded; retries stop after the window.
- `xctest:ReminderSchedulingTests` — replace-by-identifier; cap of 60; removal on delete; stale text when the last pull is old.
- `checklist:REMINDERS-*` — every row of the expected-alerts table in `04`, run on a Mac and an iPhone, with observed counts and text.

**Done when:** all automated evidence is green and every REMINDERS row matches.

---

### WP-3.5 — Curated treatment pipeline

**Goal:** Catalog-style cut-outs that keep the original and never alter the item.

**Spec refs:** SHOP-07, DEC-09, TEST-09

**Depends on:** WP-0.7, WP-0.2

**In scope:**
- Worker `polish` handler: download the cover original; rembg with an explicit `model_name` from the `POLISH_MODEL` setting (S6: default `birefnet-general-lite`; low-memory fallback `isnet-general-use`; never the default `bria-rmbg`, which is non-commercial); matte cleanup (small-hole fill, edge feather up to 2 px); crop to the subject; place on a neutral light backdrop with 12% padding on a square canvas; soft grounded shadow; encode and upload to `derived`; `job_complete`.
- Per-item parameters (padding, shadow, use original); Re-run.
- Mask guard: subject area under 5% or over 95% of the image → `failed` with "Couldn't isolate the item"; the card keeps the original.

**Out of scope:** on-device Vision (`VNGenerateForegroundInstanceMaskRequest`), evaluated after v1.

**Design notes:** no color grading, retouching or shape changes (SHOP-07). Subject pixels keep their original values except along the feathered edge.

S6 results (`docs/spikes/S6-cutout-benchmark.md`, 20 photos, M4 Max as a stand-in for the home box):
- **Memory.** `birefnet-general-lite` peaks at 13.7 GB RSS (11.1 GB with `enable_cpu_mem_arena=False` and `enable_mem_pattern=False`, 21% slower); `isnet-general-use` peaks at 3.2 GB (2.5 GB lean). The peak does not depend on the photo size. Size the worker container at 16 GB (13 GB lean) for the default and 4 GB (3 GB lean) for the fallback. Run one `polish` job at a time. Use the lean settings when the box has under 16 GB for the container.
- **Time.** 2.0 to 2.3 s per image for `birefnet-general-lite` and 0.4 s for `isnet-general-use`. Threads change little (4 threads cost 12%). Absolute times on the real box are not measured.
- **Quality.** `birefnet-general-lite` graded better on 8 of 20 photos, `isnet-general-use` on 1. `isnet-general-use` keeps background pieces and haze that feathering and hole fill do not remove.
- **Cleanup.** Add a filter that drops connected parts smaller than a fraction of the largest part. Do not keep only the largest part: that deletes one shoe of a separated pair.
- **Mask guard.** The area rule did not fire on any of 40 real results (subject area 14.5% to 66.9%). It also does not fire on a flat image: rembg scales the predicted mask to 0 to 1, so a blank white image gave 9.4% (`birefnet-general-lite`) and 5.9% (`isnet-general-use`). Add a check on the source image (for example a minimum standard deviation of pixel values) so the blank-image test passes.
- **Known failures.** Both models keep a mannequin or stand, and both lose a black strap on a dark background. "Use original" (DEC-09) is the answer in both cases.

**Files:** `worker/saver_worker/handlers/polish.py`, `worker/tests/polish/` (golden images).

**Acceptance:**
- `pytest:worker/polish` — golden outputs: canvas size, padding within ±1%, shadow present, sampled subject pixels unchanged (ΔE < 1), original asset untouched, mask guard triggers on a blank image.

**Done when:** green, with time and memory per image on the home box recorded.

---

### WP-3.6 — Item cards, detail and auction badge

**Goal:** A curated catalog look with the faithful record one click away.

**Spec refs:** SHOP-02, SHOP-08, SHOP-09, DEC-09, TEST-06, TEST-07, TEST-09

**Depends on:** WP-2.1, WP-2.24, WP-3.2

**In scope:**
- Catalog grid style for product and auction items: polished image on neutral, title, price.
- Hover (Mac) and tap or long-press (iPhone) reveal shop, date saved and gallery; keyboard alternative on Mac (Space).
- Detail: gallery of originals, seller or house, source link, every field with "Unknown" markers and inline edit (stored as overrides), "Edited by you" and "Use site value".
- Auction badge `2d 1h · $100` with countdown and freshness dot; closed state.

**Out of scope:** observations chart (3.7).

**Design notes:** Show the polished image only when `polish_state = ready`; otherwise the original thumbnail. Every hover reveal has a keyboard path (Space) and a touch path (info button).

**Files:** `apple/SaverMac/Items/`, `apple/SaveriOS/Items/`, shared view models in SaverCore.

**Acceptance:**
- `xctest:ItemCardTests` — polished image when ready, original otherwise and when "Use original" is set.
- `xctest:ItemDetailTests` — unknown values marked; a correction is stored as an override and survives a refresh.
- `xctest:AuctionBadgeTests` — countdown formatting; freshness states; closed.

**Done when:** all three are green.

---

### WP-3.7 — Observations and comparables

**Goal:** Price information that never pretends to be a complete history.

**Spec refs:** SHOP-06, DEC-08, TEST-08

**Depends on:** WP-3.6

**In scope:** chart of `price_observations` (refresh and visit markers) labeled "Observed by this app since <date>", gaps shown; external panel (Keepa chart image when online, labeled); "No price history available" explanation; `item_links` UI ("Compare with…" a saved item or URL, typed same variant, alternative or comparable); "Search <site> for similar".

**Out of scope:** automated matching.

**Design notes:** Connect two observations only when they are less than twice the cadence interval apart; larger gaps stay empty.

**Files:** `apple/SaverMac/Items/Observations/`, `apple/SaveriOS/Items/Observations/`.

**Acceptance:**
- `xctest:ObservationsTests` — labels, gaps, the empty-history explanation, external panel offline behavior.
- `xctest:ComparablesTests` — links of each relation type; related items open.

**Done when:** both are green.

---

### WP-3.8 — Distance

**Goal:** Pickup distance from the user's home, computed on the device.

**Spec refs:** SHOP-02, DEC-07

**Depends on:** WP-3.6

**In scope:** home location in settings (address geocoded on the device); pickup geocoded with `CLGeocoder` when a pickup location exists (coordinates stored on the item); straight-line distance shown as "~12 mi" or km by locale; blank when unknown; one geocoding request at a time, cached.

**Out of scope:** routing or travel time.

**Design notes:** Apple rate-limits `CLGeocoder`: queue requests, cache results by normalized address, and never geocode on the server.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Distance/`.

**Acceptance:**
- `xctest:DistanceTests` — haversine values; units by locale; blank without coordinates.

**Done when:** green.

---

### WP-3.9 — Workflow acceptance (human-run)

**Goal:** The user confirms the auction and polished-item workflow on real devices.

**Spec refs:** SHOP-01, SHOP-04, SHOP-05, SHOP-07, TEST-07, TEST-09, TEST-25

**Depends on:** WP-3.3, WP-3.4, WP-3.5, WP-3.6

**In scope:** the agent prepares builds and this checklist; the user runs it; results go in `progress.md` and `20-acceptance-matrix.md`.

| ID | Step | Expected |
| --- | --- | --- |
| P3-01 | Save a live HiBid timed lot from Firefox with "Save item" into a remembered collection | title, images, current bid, end time, house and location shown, or "Unknown" with edit |
| P3-02 | Leave Firefox open, then quit it | values refresh on cadence with "Updated n min ago"; with Firefox closed the Mac app refreshes and is shown as the source |
| P3-03 | Change the end time (soft close on a closing lot, or an override, or a fixture alias with a modified time) | "End time changed"; relative reminders move on the Mac and the iPhone; absolute ones do not |
| P3-04 | Wait for the polished card | the cut-out card appears on the Mac and the iPhone; "Use original" switches back; original photo and source are in the detail |
| P3-05 | Block the site (hosts file or firewall) | "check failed" shown; values keep their last update time; nothing is labeled fresh |
| P3-06 | Let a reminder fire, then repeat after an end-time change | one alert per targeted device each time (REMINDERS-01 and REMINDERS-03) |
| P3-07 | Quit Firefox, put every Mac to sleep, open the iPhone | values show their last update time; reminder text says "as of <time>" |

**Out of scope:** other sites.

**Design notes:** Use lots that end inside the test window, or fixture-host aliases for steps that need a controlled end time; record which was used.

**Files:** `docs/dev-plan/progress.md`, `docs/dev-plan/20-acceptance-matrix.md`.

**Acceptance:**
- `checklist:P3-*` — every step recorded with date, devices and result.

**Done when:** every step passed, or each failure has a fix recorded and re-run.

---

### WP-3.10 — Track a listing by URL

User-requested on 2026-10-12 (proposed). The user must track many auction lots in one week. This path needs no browser extension.

**Goal:** On the Mac and the iPhone, a listing URL becomes a shopping or auction item with its listing values, read on the device.

**Spec refs:** SHOP-01, SHOP-02, SHOP-03, DEC-06

**Depends on:** WP-3.1, WP-2.13, WP-2.25, WP-1.2, WP-1.3

**In scope:**
- Mac: "Track Listing…" (File menu and menu bar) with a URL field (one or more URLs). Paste in the library window and a drop of a URL or a `.webloc` file: a URL that the adapter registry matches is tracked; other URLs go to Import as before.
- Save first: one transaction writes the `items` row (source URL and domain), the `product_details` row and a local fill row. Then the fill starts.
- Fill: the SaverCore adapter host loads the URL in a hidden WKWebView with a per-account `WKWebsiteDataStore(forIdentifier:)` (`05`), runs `SaverAdapters` from `adapters.bundle.js`, downloads the cover image bytes into the blob store (`06`), and writes the values in one transaction: title (only while the item has no title), `product_details`, and an `auction_details` create with `observed_*` and `observed_by = capture`.
- Failure: the item stays; the detail view shows "Could not read listing" with Retry and "Open in Window" (a visible web view on the same data store, with "Read Listing").
- iPhone: on foreground, the app fills URL items that the share extension saved on this device when the registry matches the URL, with the same SaverCore code.
- Detail views on the Mac and the iPhone show the values, "Unknown" for missing values, and the time of the read.

**Out of scope:** refresh scheduling and leases (3.3), reminders (3.4), cards and the auction badge (3.6), the `report` op on the server (3.3), inline edit of values (3.6), site adapters (3.2, 4.5–4.7).

**Design notes:**
- Adapters come only from the registry in `adapters.bundle.js`. A new site adapter in `SITE_ADAPTERS` works here with no change.
- `items.type` can be written only at create. A URL that the registry matches to HiBid, LiveAuctioneers or Proxibid is `auction`; any other URL is `product`. The fill still writes `auction_details` when the parser finds an auction.
- The server does not accept `report` until WP-3.3. A capture writes `observed_*` in the `auction_details` create, which `02` allows. So a done item is not read again until WP-3.3; no `price_observations` row is written at capture.
- The fill never writes `user_overrides`, `raw_snapshot`, `last_*`, `refresh_state` or `next_refresh_at`.
- Only the device that saved the item fills it, so two devices never create one `auction_details` row with different values.
- Failure: HTTP status 400 or more on the main frame, a bot challenge, no usable value after 25 s, or a network error. A cover image that does not download or decode is a missing value, not a failure. A screenshot is never used.
- Automatic attempts: pending fills at launch and on foreground; a failed fill is tried again at most 3 times, 10 min apart. The user can always Retry.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/ListingCapture/`, `apple/SaverMac/TrackListing/`, `apple/SaveriOS/TrackListing/`, `apple/Packages/SaverCore/Tests/SaverCoreTests/ListingCaptureTests.swift`, `apple/SaverMacTests/TrackListingTests.swift`, `apple/SaveriOSTests/IOSListingFillTests.swift`.

**Acceptance:**
- `xctest:ListingCaptureTests` — fixture pages from a local server: the item and its outbox rows exist before the fill; the fill writes title, cover bytes (sha256 of the served bytes), price or bid, currency, end time, lot number, house and pickup location; missing values stay empty; HTTP 403 and a challenge page keep the item with "failed"; Retry fills it; a title set by the user and `user_overrides` stay; a done item is not filled again.
- `xctest:TrackListingTests` — Mac: URLs from the field, paste and `.webloc` drop; registry matches go to tracking and other URLs to Import; the listing section shows values, "Unknown" and the failure actions.
- `xctest:IOSListingFillTests` — iPhone: a shared URL item of this device gets its listing values on foreground; a non-listing URL is left as it is.
- `checklist:TRACK-*` — TRACK-01: on the Mac, track a live HiBid, LiveAuctioneers and Proxibid lot; values show. TRACK-02: share a lot from Safari on the iPhone, open the app; values show. TRACK-03: block the site; "Could not read listing" shows, and Retry works after unblock.

**Done when:** the three XCTest classes are green and TRACK-01 is recorded.
