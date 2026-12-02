# Phase 6 — Auction tracker

User direction 2026-10-16 (spec Rev 06, chapter 05A). Goal: paste a HiBid catalog link on the Mac and see every lot of every tracked auction in one view, grouped by house, with suggested categories, junk hidden but recoverable, seen marks, pickup date, distance, end times and how fresh each read is. Ended auctions move to an archive.

Exit: `checklist:TRACKER-*` recorded.

Design: `docs/adr/0011-assistant.md`. Tracked lots are rows of `auction_lots`, not library items; a lot becomes an item only when the user saves it. Listing reads stay on the device (ADR-0004). Claude calls run in Edge Functions with the user's JWT; the key never reaches a device.

---

### WP-6.0 — Spec Rev 06, exclusions check, ADR-0011, phase docs

**Goal:** The spec, plan and CI checks allow the Rev 06 features and still block what stays excluded.

**Spec refs:** TEST-22, DEC-11, LIB-03, LIB-07

**Depends on:** —

**In scope:**
- Spec Rev 06: chapter 05A (SHOP-10..14, LIB-10, LIB-11), DEC-11, TEST-22 rewrite, TEST-27..32; LIB-03, LIB-07, SHOP-03 and the "do not build" list rewritten.
- `docs/agent-brief.md`, `00-overview.md`, `AGENTS.md`: the new rule for AI output.
- `tools/exclusions_check.py`: drop `summar`, `assistant`, `chat`, `generated tag`, `generate tags`, `generated title`, `AI `, `artificial intelligence`; keep `Pinterest`, `ask your library`, `semantic`. Tests updated.
- ADR-0011; `16`, `17`, `18` phase docs; `progress.md` rows; matrix sections TEST-27..32; `21` register entries C-9, C-10, risks, limitations, costs.

**Out of scope:** code.

**Design notes:** The brief ranks the user's latest instruction above the spec, so the spec changes instead of the request being refused. The allow-list header now says which terms Rev 06 removed.

**Files:** `capture-extension-product-notes.md`, `docs/agent-brief.md`, `docs/dev-plan/00-overview.md`, `AGENTS.md`, `tools/exclusions_check.py`, `tools/tests/test_exclusions_check.py`, `tools/fixtures/exclusions-allowlist.txt`, `docs/adr/0011-assistant.md`, `docs/dev-plan/16-phase-6.md`, `17-phase-7.md`, `18-phase-8.md`, `20-acceptance-matrix.md`, `21-decisions-and-risks.md`, `progress.md`.

**Acceptance:**
- `doc:docs/adr/0011-assistant.md` — runtime, lots-are-not-items, write rules for AI output.
- `pytest:tools/tests/test_exclusions_check.py` — planted "Import from Pinterest" and "Semantic search" fail; "Open chat" passes.

**Done when:** `make coverage` and `make exclusions` pass and both evidence items exist.

---

### WP-6.1 — Schema: tracked auctions, lots, attributes and AI call log

**Goal:** Synced tables for tracked auctions and their lots, suggested attributes for items, and a log of Claude calls with a monthly cap.

**Spec refs:** SHOP-10, LIB-10, DEC-11

**Depends on:** WP-6.0

**In scope:**
- `supabase/migrations/0018_tracker.sql`: tables `auctions`, `auction_lots`, `item_attributes`, `assistant_calls`; `auction_details.pickup_text`; RLS and `_select_own` policies; `change_log` entity check; `entity_spec` and `pull_entities` entries; map fields (`auction_lots.attributes`, `auction_lots.user_flags`, `item_attributes.user_overrides`); purge rules (`purge_item` nulls `auction_lots.item_id` and purges `item_attributes`; account purge children first); `protocol_range` becomes [1, 2].
- Client RPC `assistant_log` (peek or write one `assistant_calls` row, returns the month's spend).
- Cron functions `archive_auctions(p_now)` (hourly) and `prune_archived_lots(p_now)` (nightly), registered with `pg_cron` and `test_run_cron`.
- Every hard-coded entity list: pgTAP suites, `tools/fixtures/sync-scenarios/schema.json`, `tools/syncsim/client.py`, `extension/src/sync/merge.ts`, SaverCore `Enumerations.swift`, `Record.swift`, `RowMerge.swift`, `Schema.swift`, `LocalStoreTests`.
- `02` text: tables, client-writable fields, merge rules, snapshot order, retention.

**Out of scope:** `assistant` actor (7.1), report and plan tables (7.1), chat (8.1).

**Design notes:**
- `auction_lots` has no `item` key in `entity_spec`, so the purged-item gate never binds a lot to the item it was promoted to.
- Deleting an auction is a plain tombstone; its lots stay until `prune_archived_lots` hard-deletes them 30 days later. Clients show a lot only when its auction is live and not hidden.
- `auctions.state` and `auction_lots.final_bid` are server-maintained.
- `assistant_calls` is written by `assistant_log` through `apply_change` as actor `system`; clients cannot write it.
- Old clients (protocol 1) keep working and ignore the new entities.

**Files:** `supabase/migrations/0018_tracker.sql`, `supabase/tests/tracker.test.sql`, `supabase/tests/protocol.test.sql`, `supabase/tests/schema_rls.test.sql`, `supabase/tests/snapshot.test.sql`, `supabase/tests/authz_rpc.test.sql`, `supabase/seed.sql`, `tools/fixtures/sync-scenarios/tracker_two_devices.json`, `tools/fixtures/sync-scenarios/schema.json`, `tools/syncsim/client.py`, `extension/src/sync/merge.ts`, `apple/Packages/SaverCore/Sources/SaverCore/{Models,Sync,Store}/`, `docs/dev-plan/02-data-model-and-sync.md`.

**Acceptance:**
- `pgtap:tracker` — create; LWW on observed fields; map merge of `user_flags` and `attributes`; a deleted auction keeps its lots until the prune; `archive_auctions` sets `state` and `final_bid`; `prune_archived_lots`; `assistant_log` peek and write; a purged promoted item nulls `item_id`; clients cannot write `state`, `final_bid` or `assistant_calls`.
- `scenario:tracker_two_devices` — two devices pull one auction; seen marks and junk flags merge per key.

**Done when:** `pgtap:tracker` and `scenario:tracker_two_devices` pass in the Python, TypeScript and Swift drivers, and `pgtap:schema_rls`, `pgtap:snapshot`, `pgtap:authz_core`, `pgtap:authz_rpc` and `pgtap:protocol` stay green.

---

### WP-6.2 — HiBid catalog adapter

**Goal:** The adapter bundle lists every lot of a HiBid auction catalog from the page the device loaded.

**Spec refs:** SHOP-10, DEC-06

**Depends on:** WP-3.2

**In scope:**
- `SiteAdapter.catalog` (`accepts(url)`, `listLots(doc, url, fetcher, page)`); registry `matchCatalog` and `listLots`; host methods `host.listLots` and `host.detectCatalog`. `FORMAT` stays 1 (only host methods are added).
- `tools/fixtures/auction-catalog-schema.json` and validation against it; `validate.ts` takes a schema root.
- HiBid: page 1 reads `Auction:<id>` from the catalog page's Apollo cache (title, house, dates, lot count, pickup text, address); every page POSTs `LotSearchLotOnly` (100 lots per page, at most 25 pages).
- Swift: `AdapterBridge.listLots(page:in:)` and `AuctionCatalogPage`.

**Out of scope:** other platforms; the pull runner (6.3).

**Design notes:**
- **Verify at build time:** the catalog page's exact `LotSearchLotOnly` variables (`auctionId` vs `eventItemIds`) and whether `lotOnly.pictures` holds every picture. Record in `docs/spikes/S5-auction-access.md`.
- Fixture recording needs the user's own browser session (`tools/record-fixture.ts`). Until it exists, the tests use a catalog fixture built from the recorded `closing_state` operation shape and the `no_bids_from_catalog` page cache, marked as synthetic.
- Challenge and 403/429 map to `challenge` and `blocked` as in `hibid.ts`.

**Files:** `extension/src/adapters/site.ts`, `index.ts`, `hibid.ts`, `hibid_query.ts`, `validate.ts`, `extension/src/adapters/fixtures/hibid/catalog_*/`, `extension/src/adapters/adapter_hibid_catalog.test.ts`, `tools/fixtures/auction-catalog-schema.json`, `apple/Packages/SaverCore/Sources/SaverCore/Adapters/`, `apple/Packages/SaverCore/Tests/SaverCoreTests/CatalogBridgeTests.swift`.

**Acceptance:**
- `vitest:adapter_hibid_catalog` — 3 pages give 250 lots; auction facts and pickup text from the cache; challenge and 403 mapping; schema-valid output; bundle under the size limit.
- `xctest:CatalogBridgeTests` — the Swift bridge decodes a catalog page from the bundle.

**Done when:** both pass and a fixture recorded from the user's session replaces the synthetic one (blocked: waiting for user until then).

---

### WP-6.3 — Mac: track an auction, pull, cadence, save a lot

**Goal:** "Track Auction…" on the Mac adds a catalog, reads it on the device on a schedule, and saves a chosen lot to the library.

**Spec refs:** SHOP-10

**Depends on:** WP-6.1, WP-6.2, WP-3.10

**In scope:**
- SaverCore `Auctions/`: `trackAuction(url:)` (save first: the `auctions` row exists before the first page), `CatalogPuller` (hidden WKWebView on the account's data store, one local transaction per page, only changed lots are written, vanished lots are tombstoned only after a complete pull), `CatalogCadence` with `tools/fixtures/catalog-cadence-cases.json`, `promoteLot(lotID:)`.
- Mac: File › Track Auction…; paste or drop of a catalog URL goes to tracking before Track Listing; `CatalogRefreshService` next to `RefreshService`.
- Failure: HTTP ≥ 400, challenge, or no lots after 25 s sets `last_pull_error`; the view offers Retry.

**Out of scope:** the board view (6.5); tagging (6.4); iPhone pulls.

**Design notes:**
- Cadence: more than 24 h before the end every 6 h; 1–24 h hourly; last hour every 10 min; after the end every 10 min for 1 h. Only Macs pull. Two Macs may both pull; LWW merges.
- Save to library writes `items` (type `auction`), `product_details`, `auction_details` (observed values from the lot, `pickup_text`), `item_attributes` copied from the lot, and sets `auction_lots.item_id`.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Auctions/`, `apple/Packages/SaverCore/Tests/SaverCoreTests/{CatalogPullTests,CatalogCadenceTests}.swift`, `apple/SaverMac/Auctions/`, `apple/SaverMacTests/TrackAuctionTests.swift`, `tools/fixtures/catalog-cadence-cases.json`.

**Acceptance:**
- `xctest:CatalogPullTests` — the auction row exists before the first page; 250 lots in 3 pages; a re-pull writes only changed lots; 403 and a challenge set the error; save to library creates the item rows, copies attributes and sets `item_id`.
- `xctest:CatalogCadenceTests` — every case in `catalog-cadence-cases.json`.
- `xctest:TrackAuctionTests` — catalog URLs from the field, paste and drop go to tracking; lot URLs still go to Track Listing.

**Done when:** the three classes pass.

---

### WP-6.4 — Edge Function assistant-tag and suggested attributes

**Goal:** Lots and items get suggested attributes from Claude, shown as labeled suggestions the user can override.

**Spec refs:** LIB-10, DEC-11, TEST-32

**Depends on:** WP-6.1

**In scope:**
- `supabase/functions/_shared/assistant/` (auth check against GoTrue, Claude interface, budget guard, PostgREST client with the caller's JWT, SSE helpers, denied hosts).
- `supabase/functions/assistant-tag/` (Haiku, structured output against `schema.json`, one lot or item per call; images arrive as base64 from the device; http(s) image URLs on the denied hosts are refused).
- `config.toml` `[functions.assistant-tag] verify_jwt = true`; `ANTHROPIC_API_KEY` in `docs/ops/supabase-setup.md`.
- SaverCore `Assistant/AssistantClient.swift` and `AttributeTagger.swift` (image download and downscale to ≤ 512 px on the device; concurrency 4; failures leave attributes empty).
- Mac: chips view with per-key override; "Suggest Attributes" on items.

**Out of scope:** research (7.2), chat (8.2).

**Design notes:** The function never reads the service role key. It forwards the caller's JWT, so reads and writes are scoped by `auth.uid()`. Over the monthly cap it answers 402 `budget_exhausted`. Tagging never writes `item_tags` or `user_overrides`.

**Files:** `supabase/functions/_shared/assistant/`, `supabase/functions/assistant-tag/`, `supabase/config.toml`, `docs/ops/supabase-setup.md`, `apple/Packages/SaverCore/Sources/SaverCore/Assistant/`, `apple/Packages/SaverCore/Tests/SaverCoreTests/AttributeTaggingTests.swift`, `apple/SaverMac/Items/AttributeChips.swift`.

**Acceptance:**
- `deno:assistant-tag` — 401 without a JWT; 402 over the cap; an image URL on a denied host is refused; output validated against the schema with a fake Claude; malformed model output gives an error.
- `xctest:AttributeTaggingTests` — writes `attributes` and `item_attributes`, never `item_tags`; an override wins; a re-pull keeps the suggestions.

**Done when:** both pass and `pgtap:authz_rpc` stays green.

---

### WP-6.5 — Mac Auctions view

**Goal:** One simple view of every tracked auction and lot.

**Spec refs:** SHOP-10, LIB-10

**Depends on:** WP-6.3, WP-6.4

**In scope:**
- `LibraryScope.auctions` and its sidebar row; `AuctionsFeature` (destination view and commands: Save to Library, Hide, Star, Mark Junk, Open Lot Page).
- `AuctionsBoardView`: house → auction → lot grid; countdown; pickup date; distance; "Read 12 min ago"; filters by category and room; junk hidden by default with "Show hidden (n)"; seen on open; archive section.
- SaverCore `AuctionsModel` (GRDB observation, grouping, filters; lots of deleted or hidden auctions excluded); a category filter that also lists library items with the same category.
- Strings in `Auctions.xcstrings`.

**Out of scope:** research badges (7.3), plan (7.3).

**Design notes:** Freshness follows the brief: never show stale values as fresh.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Auctions/AuctionsModel.swift`, `apple/Packages/SaverCore/Tests/SaverCoreTests/AuctionsModelTests.swift`, `apple/SaverMac/Auctions/`, `apple/SaverMacUITests/AuctionsUITests.swift`.

**Acceptance:**
- `xctest:AuctionsModelTests` — grouping; filters; hidden count; seen on open; archive; a deleted auction hides its lots; freshness text; library items join by category.
- `xctest:AuctionsUITests` — the view opens, a lot shows its countdown and pickup date (runs when Automation Mode is on).

**Done when:** `AuctionsModelTests` passes and `AuctionsUITests` compiles.

---

### WP-6.6 — iPhone Auctions list

**Goal:** Read tracked auctions on the iPhone.

**Spec refs:** SHOP-10

**Depends on:** WP-6.5, WP-2.24

**In scope:** a read-only list from the "More" sheet reusing `AuctionsModel` and the auction badge; seen, star and hide toggles write `user_flags`.

**Out of scope:** pulling catalogs on the iPhone.

**Design notes:** Same rules as the Mac view.

**Files:** `apple/SaveriOS/Auctions/`, `apple/SaveriOSTests/IOSAuctionsTests.swift`.

**Acceptance:**
- `xctest:IOSAuctionsTests` — the list groups by house and the toggles write `user_flags`.

**Done when:** it passes on the iOS simulator.

---

### WP-6.7 — Tracker acceptance (human-run)

**Goal:** The tracker works on the user's real auctions.

**Spec refs:** TEST-27, SHOP-10

**Depends on:** WP-6.3, WP-6.4, WP-6.5, WP-6.6

**In scope:**

| ID | Step | Expected |
| --- | --- | --- |
| TRACKER-01 | Track the Laughlin, Big Red and Green Valley catalogs | each auction shows with its lots, end time and pickup date |
| TRACKER-02 | Wait for one scheduled read | "Read n min ago" changes; changed bids show |
| TRACKER-03 | Check the suggested categories on 20 random lots | most are sensible; wrong ones can be overridden |
| TRACKER-04 | Hide junk, then show it again | linens and similar are hidden by default and one click shows them |
| TRACKER-05 | Mark lots seen on the Mac, open the iPhone | the same lots show as seen |
| TRACKER-06 | After an auction ends | it moves to the archive |

**Out of scope:** research.

**Design notes:** Record the catalog URLs used.

**Files:** `docs/dev-plan/progress.md`.

**Acceptance:**
- `checklist:TRACKER-*` — each step recorded with date, devices and result.

**Done when:** every step passed or has a fix recorded.
