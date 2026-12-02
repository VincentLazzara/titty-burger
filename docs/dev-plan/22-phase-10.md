# Phase 10 — Web library

User direction 2026-10-26 (spec Rev 08, LIB-13). Goal: the library in a Firefox tab, on any computer, for people who do not have the app open or installed. It browses, searches and organizes like the Mac library (Phase 9) and adds personal options: themes and density, alternate views (list, film strip, timeline) and a style per collection. Capture stays in the extension and the apps.

Exit: `checklist:WEB-*` recorded.

Design (ADR-0012): a static Vite + React site in `web/` that imports the extension's TypeScript engine unchanged and registers as a `web` device. Library rules the Mac has only in Swift are ported to `web/src/core` and pinned by shared fixtures. Personalization stays in the browser. Nothing on the other clients changes except two open-enum constants and a display string.

Milestones: M-A (WP-10.0 to WP-10.4) is a usable library; M-B adds WP-10.5 and WP-10.6; M-C adds WP-10.7 and WP-10.8. WP-10.9 is a polish pass after release. Each milestone ends green on `make test`.

---

### WP-10.0 — Spec Rev 08, ADR-0012, phase doc

**Goal:** The spec, plan and decision record describe the web library before code changes.

**Spec refs:** LIB-13, TEST-34

**Depends on:** —

**In scope:**
- Spec Rev 08: LIB-13 and TEST-34.
- `docs/adr/0012-web-library.md`; `00-overview.md` no longer says there is no web app.
- This phase doc, `progress.md` rows, matrix section TEST-34, register entry C-12.
- `tools/coverage.py` reads every `*-phase-*.md`, so this file (`22-`) counts.

**Out of scope:** code.

**Design notes:** The evidence kinds `vitest:` and `e2e:` also name tests under `web/src` and `web/e2e` (agent brief).

**Files:** `capture-extension-product-notes.md`, `docs/adr/0012-web-library.md`, `docs/dev-plan/{00-overview,20-acceptance-matrix,21-decisions-and-risks,22-phase-10,progress}.md`, `docs/agent-brief.md`, `tools/coverage.py`.

**Acceptance:**
- `doc:docs/adr/0012-web-library.md` — hosting, stack, reuse of the engine, read-only parts, personalization, copied component.
- `doc:docs/dev-plan/22-phase-10.md` — this file.

**Done when:** `make coverage` and `make exclusions` pass.

---

### WP-10.1 — A `web` device on the server and in the engine

**Goal:** The server accepts a web device and items it creates, and every client reads them.

**Spec refs:** LIB-13, SYS-03

**Depends on:** WP-10.0

**In scope:**
- `supabase/migrations/0021_web_platform.sql`: `web` in the `devices.platform` and `items.captured_by` checks.
- The engine maps platform `web` to `captured_by = 'web'` (`extension/src/sync/engine.ts`, `tools/syncsim/client.py`).
- SaverCore: `CapturedBy.web`, `DevicePlatform.web`; a display string in the catalog for a web device.
- `supabase/config.toml`: the local web callback `http://localhost:5174/` in `additional_redirect_urls`.
- Scenario `web_device_organize`.

**Out of scope:** the web UI; reminders on the web (a web device is never a reminder target).

**Design notes:** Both Swift enums are `OpenEnum`, so Mac builds without the constant still decode `web`. `reminder_targets` lists only `mac`, `ios` and `ipad` (`0016_reminders.sql`), so a web device gets no reminder work; `pgtap:web_platform` asserts it. The web registers with `notifications = 'unknown'`. Deploy order: the hosted migration goes out before the site, or `register_device` fails its check and nothing syncs (WP-10.8 README).

**Files:** `supabase/migrations/0021_web_platform.sql`, `supabase/tests/web_platform.test.sql`, `supabase/config.toml`, `extension/src/sync/engine.ts`, `tools/syncsim/client.py`, `tools/fixtures/sync-scenarios/web_device_organize.json`, `apple/Packages/SaverCore/Sources/SaverCore/Models/Enumerations.swift`.

**Acceptance:**
- `pgtap:web_platform` — a web device registers; an item it creates has `captured_by = 'web'`; other platforms and values are still checked; a web device is not a reminder target.
- `scenario:web_device_organize` — a web device tags, pins, collects, trashes and edits a note; a Mac device sees each change; a note edited on both keeps both versions (Python and TypeScript drivers).

**Done when:** `make test-db`, `make test-sync` and `make test-apple` pass.

---

### WP-10.2 — Shared library rules (fixture-pinned ports)

**Goal:** The web decides what a scope, a chip, a sort key and an organize action mean exactly as the Mac does.

**Spec refs:** LIB-01, LIB-02, LIB-03, LIB-06, LIB-07, LIB-12, LIB-13

**Depends on:** WP-10.0

**In scope:**
- Fixtures in `tools/fixtures/`: `library-scope-cases.json` (scopes, filters, color buckets, ordering), `search-chip-cases.json` (chip meanings and resolved searches, with a pinned `now`, time zone and first weekday), `sort-key-cases.json` (between, sequence, spread), `organize-cases.json` (start state, one action, end state: tag rename, merge, delete, batch tags, collection create, move, nest, merge, delete, membership, pins).
- TypeScript ports in `web/src/core/`: `scope.ts`, `colors.ts`, `chips.ts`, `sortKey.ts`, `organize.ts` (writes through `Account.write`, `delete`, `restore` and `purge`).
- SaverCore: `WebFixtureTests` reads the four fixtures against `LibraryQuery`, `SearchChipParser`, `ChipSearch`, `SortKey` and the `SyncEngine` actions.

**Out of scope:** UI; changes to Swift behavior (Swift is the reference: a Swift case that fails means the fixture is wrong).

**Design notes:** Swift computes organize actions in GRDB transactions with new UUIDv7 ids, so the fixtures compare end states (tag names per item, collection names, parents, membership, pin order), not emitted rows. Date cases pin `now`, the time zone and the first weekday, because Swift uses `Calendar.current`. Local text search on the web matches every word as a prefix of a word in title, source, note, tags, article text or transcript, like the FTS index.

**Files:** `tools/fixtures/{library-scope,search-chip,sort-key,organize}-cases.json`, `web/src/core/*.ts`, `apple/Packages/SaverCore/Tests/SaverCoreTests/WebFixtureTests.swift`.

**Acceptance:**
- `vitest:library_scope` — every case in `library-scope-cases.json`.
- `vitest:search_chips` — every case in `search-chip-cases.json`.
- `vitest:sort_key` — every case in `sort-key-cases.json`.
- `vitest:organize` — every case in `organize-cases.json` through the engine.
- `xctest:WebFixtureTests` — the same four fixtures in SaverCore.

**Done when:** `make test-web` and `make test-apple` pass.

---

### WP-10.3 — Web shell: sign-in, sync, one active tab

**Goal:** A signed-in tab keeps the library in sync and never shows stale state as fresh.

**Spec refs:** LIB-13, SYS-02, SYS-04, SYS-05

**Depends on:** WP-10.1

**In scope:**
- `web/` package `@saver/web` (Vite 8, React 19, Tailwind v4, Radix through `radix-ui`, Motion, lucide-react, TanStack Virtual), in `pnpm-workspace.yaml`; `extension/package.json` exports the engine modules.
- Sign-in with Google (PKCE redirect through `Auth.oauthUrl` and `Auth.finishOAuth`); email and password against the local stack only.
- The sync loop (`web/src/data/sync.ts`): runs on start, every minute, on focus and when the browser goes online; one run at a time; Realtime pulls; token refresh; "Last synced" and offline state in the header.
- One active tab per browser (Web Locks); other tabs show "Saver is open in another tab" with "Use here".
- Sign Out: warns when changes have not synced, then deletes the account database and the display cache.
- "Keep library on this computer" setting: asks for persistent storage only when the user turns it on, says why, and says what happens when it is denied.
- String catalog `web/src/messages/en.json` and `t()`; a lint rule rejects literal JSX text and literal user-visible attributes; `tools/exclusions_check.py` scans the catalog.
- `make test-web` and `make test-web-e2e` in `SUITES`; strict CSP.

**Out of scope:** capture and upload; the extension's signed-out capture store.

**Design notes:** Each `Account` reads the HLC once (`engine.ts`), so a second engine on the same database could mint the same versions; the lock is required. The CSP is `script-src 'self'`, `connect-src` the Supabase origin and its `wss:` origin, `img-src 'self' blob: data:`, `frame-src blob:`, `object-src 'none'`. Tokens are in `localStorage`; the CSP is the main defense against script injection.

**Files:** `web/**`, `extension/package.json`, `pnpm-workspace.yaml`, `Makefile`, `.github/workflows/ci.yml`, `tools/exclusions_check.py`.

**Acceptance:**
- `vitest:web_session` — sign-in callback, sign out deletes the local library, the unsynced-work warning, the sync loop coalesces runs and records errors.
- `vitest:tab_lock` — a second tab waits; "Use here" takes over and the first tab stops its engine.
- `e2e:web_shell` — Firefox signs in against the local stack, the first sync finishes, a second tab is locked out.

**Done when:** `make test-web` and `make test-web-e2e` pass.

---

### WP-10.4 — Library browsing

**Goal:** Everything the Mac library shows is in the web library, with the same counts.

**Spec refs:** LIB-01, LIB-05, LIB-06, LIB-07, LIB-12, LIB-13, SYS-04

**Depends on:** WP-10.2, WP-10.3

**In scope:**
- Sidebar: Inbox, All, Favorites, the type entries (Ideas among them), Collections (one nesting level), Tags, Saved searches, Trash, with counts; Auctions and the Priority List read-only.
- Chip search bar with suggestions and filters; local matches, plus the `search` RPC when online; the note that says whether results cover only this browser.
- Virtualized masonry grid with five densities; cards by type with a sync state when it is not plain "Synced"; caption height fixed per type.
- Selection and keyboard: arrows, Shift, Space or Return to open, Escape, Ctrl/⌘-A.
- Item overlay with arrow-key paging: media, details column tinted by `dominant_color`, content, source, context and sync state.
- Pinned strip on All and Inbox; Needs attention with Retry, Discard and Show item.
- Display cache for thumbnails and originals (`web/src/blobs`).

**Out of scope:** editing (WP-10.5); reader and transcript views (WP-10.6).

**Design notes:** The cache fetches `/storage/v1/object/authenticated/{bucket}/{path}` with the session token, about six at a time, checks the sha256 and keeps an LRU size cap. It never calls the engine's `putBytes`, so the engine's content status stays honest ("not downloaded"). Scope reads are in memory over the local rows; a 20,000-item library filters in under 100 ms.

**Files:** `web/src/ui/**`, `web/src/data/library.ts`, `web/src/blobs/*.ts`.

**Acceptance:**
- `vitest:library_view` — the sidebar counts, the grid order and the cards for each type from a seeded store; 20,000 items filter in under 100 ms.
- `e2e:web_library` — a library seeded by a syncsim Mac device appears with the Mac's counts; search with a type chip; overlay paging.

**Done when:** `make test-web` and `make test-web-e2e` pass.

---

### WP-10.5 — Organize and notes

**Goal:** The user can organize and write notes on the web, and the Mac sees every change.

**Spec refs:** LIB-02, LIB-03, LIB-06, LIB-08, LIB-09, LIB-12, LIB-13, SYS-03

**Depends on:** WP-10.4

**In scope:**
- Favorite, archive; pin, unpin and drag to reorder pins.
- Tags: add, remove, rename, merge, delete. Collections: add and remove items, create, rename, reorder, nest, merge, delete.
- Batch edits for a selection.
- Trash, Restore and Delete now, with the days left.
- Note editor with the conflict view (Keep one, Combine).
- Quick-note cell: the draft stays in this browser and never syncs; Ctrl/⌘-Return saves; an unfinished draft comes back after a reload.
- Saved searches, local to this browser.

**Out of scope:** tag rules editing; capture.

**Design notes:** Every action goes through `web/src/core/organize.ts` (WP-10.2), one engine transaction per action. Delete now asks first.

**Files:** `web/src/ui/**`, `web/src/core/organize.ts`, `web/src/data/drafts.ts`.

**Acceptance:**
- `vitest:quick_note` — draft kept, restored, saved as a note, cleared on save.
- `e2e:web_organize` — tag, pin and add to a collection on the web; a syncsim Mac device sees them; a note edited on both keeps both versions and Keep resolves it.

**Done when:** `make test-web` and `make test-web-e2e` pass.

---

### WP-10.6 — Content views

**Goal:** Saved content opens on the web the way it does on the Mac, read-only where the spec says so.

**Spec refs:** READ-01, READ-02, READ-03, SHOP-04, SHOP-06, SHOP-10, SHOP-11, SHOP-12, LIB-13

**Depends on:** WP-10.4

**In scope:**
- Reader: `article_html` sanitized with DOMPurify and shown in a sandboxed frame (no scripts, no same origin); article images from the display cache.
- Transcript with search inside the text.
- Product and auction details with freshness, price history and comparables; the line "Refresh runs on your Mac or in Firefox" instead of a refresh control.
- Research reports, labeled as opinions; reminders; Auctions and the Priority List, read-only.

**Out of scope:** requesting research; editing reminders or the Priority List.

**Design notes:** The frame's `srcdoc` gets the sanitized HTML; image references are rewritten to `blob:` URLs, which the CSP allows in frames.

**Files:** `web/src/ui/content/**`.

**Acceptance:**
- `vitest:reader_frame` — scripts and event handlers are removed, the frame has no `allow-scripts` and no `allow-same-origin`, images point at cache URLs.
- `e2e:web_content` — an article, a transcript and a product open; the product shows its freshness and no refresh control.

**Done when:** `make test-web` and `make test-web-e2e` pass.

---

### WP-10.7 — Personalization

**Goal:** The user makes the web library their own, and it stays that way in that browser.

**Spec refs:** LIB-05, LIB-13

**Depends on:** WP-10.4

**In scope:**
- Themes: light, dark, system; accent colors; presets ("Darkroom", "Paper", "Studio"); font pairing; card style (rounded, flat, polaroid); default density.
- Views: masonry (default), list, film strip (the opensourceui.in `FilmStripCard`, MIT, one roll per collection or month), timeline (day, week or month).
- Per collection: cover item, default view, accent, roll label, density; shown in its header and the sidebar.
- Settings sheet with JSON export and import of these preferences.

**Out of scope:** syncing preferences.

**Design notes:** Preferences live in `saver-web-prefs-<uid>`, never in the account database. A missing or broken preferences record falls back to the defaults.

**Files:** `web/src/prefs/*.ts`, `web/src/ui/views/**`, `web/src/ui/settings/**`, `web/THIRD_PARTY_NOTICES.md`.

**Acceptance:**
- `vitest:prefs` — defaults, per-collection overrides, export and import round trip, a broken import is refused without changing anything.
- `e2e:web_personalize` — theme and view switch, a collection style, all kept after a reload.

**Done when:** `make test-web` and `make test-web-e2e` pass.

---

### WP-10.8 — Hosting and acceptance (human-run)

**Goal:** The web library is online and the user has checked it next to the Mac app.

**Spec refs:** LIB-13, SYS-02, SYS-03, TEST-34

**Depends on:** WP-10.5, WP-10.6, WP-10.7

**In scope:**
- `dist/_headers`, written by the build for its Supabase URL: the CSP, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`.
- `web/README.md`: deploy steps in order — hosted migration, redirect URL, site.
- `make release-dry-run` builds `web/dist`.
- Human-run: the Cloudflare Pages project; the site's URL in the hosted Supabase redirect URLs (`docs/ops/supabase-setup.md`).
- `checklist:WEB-01` … `WEB-08`.

**Out of scope:** a custom domain.

**Design notes:** The Supabase URL and anon key come from the build environment (`SAVER_SUPABASE_URL`, `SAVER_SUPABASE_ANON_KEY`, then `.env.local`); both are public values.

Checklist (run on the hosted site next to the Mac app; record date, browsers and result):
- WEB-01: sign in with Google in Firefox.
- WEB-02: the full library appears with the Mac's counts per sidebar entry.
- WEB-03: a tag and a pin made on the web appear on the Mac, and the reverse.
- WEB-04: a note edited on both keeps both versions; Keep resolves it on both.
- WEB-05: an edit made offline syncs after the connection comes back.
- WEB-06: a second tab is locked out and "Use here" moves the library to it.
- WEB-07: a product and an auction show their freshness and no refresh control.
- WEB-08: theme, view and a collection style survive a reload; export and import move them to another browser; Sign Out removes the library.

**Files:** `web/vite.config.ts` (writes `dist/_headers`), `web/README.md`, `web/THIRD_PARTY_NOTICES.md`, `Makefile`, `docs/ops/supabase-setup.md`.

**Acceptance:**
- `ci:web-build` — `pnpm --filter @saver/web build` in CI.
- `checklist:WEB-*` — recorded by the user.

**Done when:** `checklist:WEB-*` pass.

---

### WP-10.9 — Polish pass after mymind

**Goal:** The web library looks and feels as finished as mymind's app, without losing anything the earlier WPs built.

**Spec refs:** LIB-05, LIB-13

**Depends on:** WP-10.7

**In scope:**
- Look: the light table restated (cool grey, white prints, a safelight orange mark); Newsreader for the search, titles and quotations; quieter controls (pill segmented controls, thin slider, soft shadows); menus, popovers, dialogs and the sheet open with a short motion; one entrance for a new view's cards.
- Search: one large italic field on top of the grid, chips and suggestions under it; `/` focuses it, unless an item or a dialog is open.
- Cards: the item in a borderless frame, the words under it; a link without a picture is its title set as type; an idea is a quotation; a product's value is a tag on its picture, its freshness under it.
- Opening: a click opens an item; Ctrl/⌘-click, Shift-click or the card's check selects. Double click and Return still open. On a touch screen the check always shows; a right-click on it opens the menu, as anywhere on the card.
- Overlay: a light veil over the grid, the item on the left; on the right its title, when and where it came from, actions as icons, tags and collections as colored pills, the note, then its details.
- Pages: All collections (each collection a pile of its prints; the grid's keys do nothing there) and Serendipity (a hand of 60 from the library, a new hand each day or on Shuffle).
- Sidebar: colored rings for collections and tags, types with nothing in them left out, a light/dark switch; it folds to a rail of icons.
- Sign-in and "open in another tab": a headline over a soft glow.

**Out of scope:** new data, new sync behavior, anything that writes; mymind's AI features (spec Rev 06 rules stand).

**Design notes:** Colors for tags and collections without a chosen accent come from their name (`web/src/lib/hue.ts`), so they match everywhere. The rail choice is a per-browser convenience in `localStorage`, read and written in `try`; without storage the sidebar opens full. The grid now picks the column count nearest the card size instead of the largest that fits, so cards stay near the chosen width. Serendipity ranks each item by a hash of its id and the seed (`web/src/ui/library/shuffle.ts`), so an item that leaves takes only its own card and the rest keep their places. Each collection's members are found once per library index (`collectionMembers` in `counts.ts`) for the sidebar counts and All collections. Entrances follow reduced motion: the CSS rule also clears delays, and Motion runs under `MotionConfig reducedMotion="user"`; a card keeps its entrance until it has played out. The logo and a site's letter mark live in `marks.tsx`.

**Files:** `web/src/styles.css`, `web/src/lib/hue.ts`, `web/src/ui/**`, `web/src/messages/en.json`, `web/e2e/web_pages.spec.ts`, `web/e2e/web_shell.spec.ts`.

**Acceptance:**
- `vitest:library_pages` — page addresses; the seeded hand, which keeps its order when an item leaves; the column count; captions; an idea's source line; collection members shared with the sidebar.
- `e2e:web_pages` — click opens and Ctrl-click selects; `/` leaves an open item alone; the grid's keys do nothing on All collections; All collections opens a collection; Serendipity shuffles; the sidebar folds and unfolds.

**Done when:** `make test-web` and `make test-web-e2e` pass, and the site is deployed.

### WP-10.10 — BidWrangler lots, house badges and the priority list on the web

**Goal:** A lot saved from a BidWrangler house is an auction with its photos, bid, end time and house; cards name the house in its brand color; Auctions lists the saved lots; the priority list can be edited on the web (user 2026-11-07).

**Spec refs:** SHOP-01, SHOP-10, SHOP-12

**Depends on:** WP-10.9, WP-4.6

**In scope:**
- Extension adapter `bidwrangler` (shared bundle, so the Mac and iPhone get it too): lot pages on bidwrangler.com, the user's houses and any host with the path `/ui/auctions/<auction>/<lot>` (adapters may now `claims` a URL on a host outside their domains). Capture reads the server HTML: JSON-LD (title, picture, bid, end time), `window.bwCompany` (house, `branding_v2.primary`), the title (auction). The unattended check reads `/api/items/<lot>`. Refresh asks for the lot host's own permission when the host is not in the adapter's domains.
- Migration `0022_bidwrangler_site.sql`: site `bidwrangler`; `auction_details.house_color` (`#rrggbb`), client-writable.
- Cards: the house in its color replaces "as of"; a product without a house shows its shop. The price tag keeps its red dot when the value may be out of date.
- Auctions: the saved lots, grouped by house, open lots first by end time, each with a tier picker; tracked catalogs follow.
- Priority list: tiers S, A, B and C, as on the Mac (`setPlanTier`, `setPlanBids`): set a tier from Auctions, the list or the item's details; move up and down inside a tier; a max bid; a click on the current tier takes the lot off. Open lots without a tier are listed under "Not ranked".

**Out of scope:** catalog lots (tracked auctions) stay read-only on the web; listing refresh on the web; SaverCore writing `house_color` (the Mac ignores the column for now and keeps working).

**Design notes:** Lots saved before this WP have no color: `web/src/ui/library/house.ts` knows the user's five BidWrangler houses by domain, and any other house gets a steady color from its name. Ink on a badge is dark only on light colors. Plan entry ids are uuidv5 of `item:<id>` in NS_PLAN_ENTRY, so a tier set on the web and one set on the Mac are the same row. Capture reads the JSON-LD price as the current bid (it is the start amount while nobody has bid); the first unattended check corrects it.

**Files:** `extension/src/adapters/bidwrangler.ts`, `extension/src/adapters/{index,site,listing}.ts`, `extension/src/background/{listing_save,refresh}.ts`, `tools/fixtures/listing-schema.json`, `supabase/migrations/0022_bidwrangler_site.sql`, `apple/Packages/SaverCore/Sources/SaverCore/{Models/Enumerations,ListingCapture/ListingRows}.swift`, `web/src/core/plan.ts`, `web/src/ui/library/{house.ts,HouseBadge.tsx,Card.tsx}`, `web/src/ui/content/{ShoppingViews,TierPicker,ListingPanel}.tsx`, `web/e2e/{seed.ts,web_auctions.spec.ts}`.

**Acceptance:**
- `vitest:adapter_bidwrangler` — matching (known houses, claimed hosts, HiBid stays HiBid); capture of an open, a no-bid, a sold and a Watts lot with house and color; the gallery once per image; the API check (high bid, start amount, sold, bot check).
- `pgtap:bidwrangler_site` — the lot saves with site `bidwrangler` and a color; a later color wins; a bad color and an unknown site are refused.
- `vitest:plan` — entry ids match the shared uuidv5 case; tiers, moves, taking off and back, max bid.
- `vitest:house_badge` — saved color, known domains, steady fallback, ink.
- `e2e:web_auctions` — the card shows the house in its color and no "as of"; Auctions groups by house; a tier set there, a move and a max bid reach a simulated Mac.

**Done when:** `make test-ext`, `make test-db`, `make test-web` and `make test-web-e2e` pass, the hosted migration is applied and the site is deployed.


---

### WP-10.11 — The image note, and the review findings of WP-10.10

**Goal:** A note can be added after saving an image on any page, and reaches the other devices within seconds; the ten review findings on WP-10.10 are fixed (user 2026-11-07).

**Spec refs:** CAP-02, CAP-03, SHOP-12, SYS-03

**Depends on:** WP-10.10

**In scope:**
- HUD (`extension/src/content/hud/hud.ts`): keyboard, input and pointer events stay inside the card; page focus traps cannot pull focus out while the card holds it; inside an open modal `<dialog>` the card mounts in the dialog; an empty note says so.
- A note saved during an upload is pushed while the upload runs, also when the image goes up in one chunk, not after the whole upload.
- Review findings: Escape cancels a max bid; BidWrangler hosts in every server deny list (`fetch-url/policy.ts`, `_shared/assistant/policy.ts`, `worker/saver_worker/fetch_policy.py`, `tools/fixtures/fetch-policy-cases.json`); plan moves use the order shown and renumber tied keys; a never-checked listing value shows a dimmed price tag; SaverCore keeps `house_color` (GRDB column and model, full resync not needed: the column is new and empty); BidWrangler images keep the largest copy per key; a high bid without a bid count is kept; `lotTiming` uses `listingValues`; the small cleanups (one `new URL` in `refresh.ts`, unused `auctions.none`, `entity_spec_0021` naming noted in `02`).

**Out of scope:** new HUD features.

**Design notes:** Root cause (ADR-0013 §1): Amazon's image viewer traps focus and keys, and the HUD's shadow host sits outside it; the empty body was dropped silently. The second cause is `syncAgain`, which waits for the whole upload. Findings come from the `/code-review` of WP-10.10 (2026-11-07).

**Files:** `extension/src/content/hud/hud.ts`, `extension/src/background/service.ts`, `extension/src/sync/engine.ts`, `extension/src/adapters/bidwrangler.ts`, `extension/src/background/refresh.ts`, the four policy files, `web/src/core/plan.ts`, `web/src/ui/content/ShoppingViews.tsx`, `web/src/ui/library/Card.tsx`, `apple/Packages/SaverCore/Sources/SaverCore/{Store/Schema.swift,Models/*}`.

**Acceptance:**
- `vitest:hud` — keys typed in the note box do not reach page listeners; a page focus trap does not take focus from the box; the card mounts inside an open modal dialog; an empty note shows the message.
- `e2e:hud_note_focus_trap` — on a page with a modal image viewer that traps focus and keys, an image save then Add note reaches the server.
- `vitest:sync_engine` — a note written during a multi-blob upload is pushed before the next blob, and a note written during a one-chunk image upload is pushed while that chunk is still going up.
- `vitest:plan`, `vitest:adapter_bidwrangler`, `vitest:fetch_policy` (shared cases), `pytest:worker/tests/test_fetch_policy.py`, `deno:fetch-url`, `xctest:AuctionModelTests` — one case per finding, each failing first.

**Done when:** `make test-ext`, `make test-web`, `make test-deno`, `make test-worker` and `make test-apple` pass.

---

### WP-10.12 — Website previews

**Goal:** Saved websites show what they look like, with the site's logo, name and description (LIB-15, CAP-03; ADR-0013 §2).

**Spec refs:** LIB-15, CAP-03, LIB-05, LIB-13, TEST-36

**Depends on:** WP-10.11

**In scope:**
- Migration `0023_link_previews.sql`: `items.source_description`, `source_site_name`, `source_theme_color`, `preview_checked_at` (client-writable); asset roles `preview`, `icon`.
- Extension: page head reader (`extension/src/content/page_meta.ts`), icon choice and homepage fallback (`extension/src/background/link_preview.ts`), page screenshot (`captureVisibleTab`, option "Take a screenshot when I save a page"), assets `screenshot`, `preview`, `icon`; cover = screenshot, else preview. Popup bookmark, "Save for later", "Save for reading". "Save link for later" asks `link-preview`. Previews for saved links on hosts the extension may already read.
- Edge Function `supabase/functions/link-preview` under the fetch policy, CORS for the site and localhost.
- Web: `web/src/core/previews.ts` queue; "Refresh preview" in the overlay; link card (inset preview, logo, site, title, description) and overlay (browser frame, identity, description, label "Page screenshot"); `cardAsset`/`fullAsset` know `preview` and `icon`; the note is never the description.
- `02`: the columns, roles and write lists.

**Out of scope:** server screenshots; Mac and iPhone showing the new fields (they ignore them).

**Design notes:** ADR-0013 §2. The item is created first; head fields go in at once, images after. The homepage is fetched only when the page lacks a site name, description or icon. The web queue runs only in the tab that holds the lock and writes `preview_checked_at` after any outcome, so devices do not ask again; "Refresh preview" clears it. Refused domains come from `tools/fixtures/fetch-policy-cases.json`.

**Files:** `supabase/migrations/0023_link_previews.sql`, `supabase/tests/link_previews.test.sql`, `supabase/functions/link-preview/*`, `extension/src/content/page_meta.ts`, `extension/src/background/{link_preview,menu_saves}.ts`, `extension/src/popup/bookmark.ts`, `extension/src/content/reading/save.ts`, `extension/src/options/*`, `web/src/core/previews.ts`, `web/src/ui/library/{Card,media,format}.tsx`, `web/src/ui/content/MediaPane.tsx`, `web/src/ui/library/Overlay.tsx`.

**Acceptance:**
- `pgtap:link_previews` — the four fields save and merge last-writer-wins; bad color and long text refused; roles `preview` and `icon` accepted.
- `vitest:page_meta` — title, description, site name, theme color, canonical, images and icons from recorded heads; relative URLs; manifest icons; the best icon.
- `vitest:link_preview_save` — a page save writes the fields, the screenshot, preview and icon assets and the cover; the homepage fills what the page lacks; the option turns the screenshot off; a failure never blocks the save.
- `deno:link-preview` — metadata from a page and its homepage; listing sites and private addresses refused; size and time caps; CORS.
- `vitest:preview_queue` — two at a time, newest first, refused domains skipped, `preview_checked_at` written after success and failure, only in the active tab.
- `e2e:link_preview` (extension) — bookmarking a fixture page stores the fields and the three assets on the server.
- `e2e:web_link_preview` — a bookmark with a screenshot shows it on its card and in the overlay, labeled; one without gets its preview from a stubbed function.
- `vitest:attention_assets` (phase 8) — which failed asset rows Needs attention lists, against `tools/fixtures/attention-asset-cases.json`: a website's preview or icon is looked up again, never listed.
- `vitest:attention_panel` (phase 8) — the web library's Needs attention panel lists the same failed assets as `Account.attention()`.
- `pytest:tools/syncsim/tests/test_attention.py` (phase 8) — `tools/syncsim` follows `attention-asset-cases.json`; SaverCore's `xctest:SyncMergeTests` does too.

**Done when:** `make test-db`, `make test-ext`, `make test-deno`, `make test-web`, `make test-e2e` and `make test-web-e2e` pass.

**Phase 7 notes (2026-11-07):** review of the stale checkout's code review (cr #3, #4, #7, #8, #10), each checked against the live code first.
- cr #3: link-preview looks up the preview image and the icon at the same time, and the whole request ends by a 30 s deadline (`DEADLINE_MS`), Storage writes included; an upload cut off returns no asset, not a 502. Both callers wait 45 s; a client timeout leaves `preview_checked_at` empty for the web's preview queue (`deno:link-preview`, `vitest:link_preview_save`).
- cr #7: the extension writes link-preview's assets as rows only and does not download or upload them again; a preview that becomes the cover is read back for its thumbnail, also when the cover went between the check and the write (`vitest:link_preview_save`).
- cr #8: the head reader skips one oversized element and keeps reading (`vitest:page_meta`). cr #10: one set of asset-row helpers in `acquire/save.ts`; the engine uses `bucketForRole`.
- cr #4 (HUD focus guard, WP-10.11): added once at injection; a page's earlier window-capture listener still runs first (`vitest:hud`). Open: a full fix needs a `document_start` content script or an iframe HUD.
- Timing tests no longer read wall-clock bounds a loaded machine can miss: the parallel-lookup test counts open requests, the linear-parse test takes the best of three tries.

**Phase 8 notes (2026-11-07):** final review of phase 7 (R2) and its verifiers (V4, V5, Q5).
- R2: a website's preview or icon whose object is gone (link-preview stored it, no device holds its bytes, and Storage GC removed it while the row waited in the outbox more than a day) no longer stays stuck. On `bytes_missing` the uploading client marks it `failed`, and in the same transaction drops it as the item's cover and clears `preview_checked_at`, so the extension's backfill or the web's preview queue looks it up again; a failed preview or icon counts as missing there, and a new preview replaces a failed cover (extension `writeAsset`, web `previews.ts`). Clients cannot delete asset rows (`entity_spec` assets `delete:false`), so the failed row stays. Another role whose bytes are gone keeps the cover and stays in Needs attention (`vitest:sync_engine`, `vitest:link_preview_save`, `vitest:preview_queue`).
- Needs attention leaves out a failed `preview` or `icon` asset in every client: extension and web library (`assetNeedsAttention`, also used by the web's Needs attention panel, so the panel and the badge agree), `tools/syncsim` and SaverCore, pinned by `tools/fixtures/attention-asset-cases.json` (`vitest:attention_assets`, `vitest:attention_panel`, `pytest:tools/syncsim/tests/test_attention.py`, `xctest:SyncMergeTests`). 02 Acknowledgements and the scenario schema say so.
- V5: whether a preview becomes the cover is decided only inside `writeAsset`'s transaction; the preview is read back only when that write answers `needs_image`. V4: `Account.attachAsset` builds its row with `assetRow` and `putAsset`.
- Q5: the e2e context-menu helper closes a menu left open, waits up to 10 s for the item to be present, enabled and in an open popup, retries the click, and closes the menu when it finally fails (`extension/e2e/context_menu.ts`).
- Open: when a lost preview was the cover, its thumbnail stays and the new lookup adds a second one (the same picture in practice). Pre-existing: `storage_gc_done` can rearm an uploaded device asset to `pending_upload` in a race, and no client queues an upload again for a rearmed row it pulls.

---

### WP-10.13 — Living cards

**Goal:** Every item surface reacts to hover and press, cards follow Bleep's quality, and the grid animates its changes (ADR-0013 §4).

**Spec refs:** LIB-05, LIB-13

**Depends on:** WP-10.12

**In scope:** card hover (lift, shadow, image ease, hover bar: Open the source, Favorite, Add to collection, "•••"), press, focus ring for keyboard selection; film frames, list rows, pinned tiles, collection piles, sidebar entries; grid move/arrive/leave animation; per-type card polish (notes with heading and fade, ideas, images, listings, files); reduced motion.

**Out of scope:** new card data.

**Design notes:** ADR-0013 §4. Masonry positions cards with `translate`, so a transition on transform animates reflow. The hover bar's buttons stop propagation so they never open the item.

**Files:** `web/src/ui/library/{Card,Masonry,PinnedStrip,media}.tsx`, `web/src/ui/views/*`, `web/src/styles.css`.

**Acceptance:**
- `vitest:card_hover` — the hover bar's actions (open source, favorite, add to collection, menu) act on the card's item and never open it; touch shows them without hover.
- `e2e:web_living_cards` — hovering a card changes its transform and shows the bar; a film frame and a list row react; reduced motion turns movement off.

**Done when:** `make test-web` and `make test-web-e2e` pass and the visual check (desktop and phone width, light and dark) is recorded.

**Phase 6 notes (2026-11-07):** visual QA of the real app next to curated.supply/lists/audiophile.
- Collection page tiles (QA #1): products and lots use the library's catalog face on the plate, contained and never cropped, in all eight row layouts; with captions on, the caption sits inside the card (`vitest:catalog_tiles`).
- Whiteboards (QA #2): products and lots show their transparent cut-out unless they use the original; an element whose picture changes shape (the square cut-out arriving after a 4:3 photo was pinned) is re-fitted, centred, its long side kept, instead of being stretched, and records the shape it was fitted to (`customData.aspect`) so a size the user picks later is kept; an index card (a picture this browser could not load) never re-fits (`vitest:board_cutouts`).
- Freshness (QA #3): the "as of" time is the time in `field_versions.price` or a later visit's `seen_at` that saw the same price, else the capture time; polish changes no longer make a price look fresh (`vitest:listing_freshness`).
- "Add from collection" (QA #4) lists every member: the tab on show, then the other tabs' rows, then "Everything else" (`vitest:board_cutouts`).
- List rows (QA #7) show Brand · Category and the price (`vitest:list_view`).
- Captions (QA #8): meta line 13 px gray, name and price 14 px, whole prices ("$89") in captions, tags and list rows; the overlay's price panel keeps cents; a cut-off name shows in full on hover (`vitest:catalog_card`, `e2e:web_living_cards`).
- The cut-out panel no longer jumps when Re-run hides; the inspector overlays the page below 1200 px (QA #9, `vitest:catalog_card`, `vitest:page_rail`).
- Open: on 170 px phone cards long names still end in an ellipsis (as on curated.supply); wrapping them to two lines is a product call.

**Phase 5 notes (2026-11-07):** the cards are unchanged. They show the cut-out from either engine (the processor now completes jobs where WebGPU is missing), and a cover whose header is too large or unreadable fails its job, so its card keeps the original contained on the plate.

---

### WP-10.14 — Collection pages: storage and model

**Goal:** Collection pages are stored, synced and merged (ADR-0013 §3), and the web has a tested model and editor for them.

**Spec refs:** LIB-14, SYS-03, TEST-35

**Depends on:** WP-10.11

**In scope:**
- Migration `0024_collection_pages.sql`: `page_blocks` and `collection_places` with RLS, `entity_spec`, `pull_entities`, `map_fields` (`block_props`), `purge_item`, purge with a collection, `account_tables`, change-log entity check; namespaces `NS_COLLECTION_PAGE`, `NS_COLLECTION_PLACE` in `tools/fixtures/uuid-namespaces.json` with cases.
- Engine and drivers: `MAP_FIELDS` (`block_props`), child entities (`collection_places`), scenario schema entities; `web/src/data/library.ts` loads both tables.
- `web/src/core/page/`: `ids.ts`, `model.ts`, `editor.ts` (with undo), `style.ts` (presets and validation), `layouts.ts` (row geometry).
- `02`: both tables, merge rules, snapshot order.
- Review fix (2026-11-07): migration `0025_collection_places_purge.sql` — a purged item keeps its places (`purge_item` is 0023's again), so no pull sends a purge of `collection_places` or `page_blocks`, which a Mac build from before pages cannot apply.

**Out of scope:** UI (WP-10.15); the Mac (ignores the tables).

**Design notes:** ADR-0013 §3. The page block's id is uuidv5(`NS_COLLECTION_PAGE`, collection id) and a place's id is uuidv5(`NS_COLLECTION_PLACE`, `<collection>:<item>`), so two browsers write the same rows. `block_props` merges per key. A move's key comes from the order shown (lesson of the WP-10.10 review).

**Files:** `supabase/migrations/{0024_collection_pages,0025_collection_places_purge}.sql`, `supabase/tests/{collection_pages,schema_rls,snapshot}.test.sql`, `extension/src/sync/merge.ts`, `tools/syncsim/client.py`, `tools/fixtures/{uuid-namespaces.json,sync-scenarios/schema.json,sync-scenarios/collection_page_two_browsers.json}`, `web/src/core/page/*`, `web/src/data/library.ts`, `web/src/core/scope.ts`.

**Acceptance:**
- `pgtap:collection_pages` — create, move and props merge per key; places per item; foreign collection or item refused; props over 64 KiB refused (measured as jsonb text, `pgtap:page_props_size` with `vitest:jsonb_size` on `tools/fixtures/jsonb-text-cases.json`); a purged item keeps its places and no purge of either table is logged, also after the Trash sweep; a deleted collection keeps its page rows; select-own.
- `scenario:collection_page_two_browsers` (Python and TypeScript drivers) — two web devices: different item moves both survive; different props of one row both survive; a deleted row leaves its places, which then count as "Everything else".
- `vitest:page_model` — tree from blocks; order per container (keyed, unkeyed newest first, ties); places of gone rows and of items that left; smart rows; tabs; nodes under boards.
- `vitest:page_editor` — every operation's writes; keys from the order shown; renumbering on ties and long keys; undo and redo; first edit seeds the old local style.
- `vitest:uuid_namespaces` — the new cases.

**Done when:** `make test-db`, `make test-sync` and `make test-web` pass.

**Phase 7 notes (2026-11-07):** cr #6: a collection page reads its own rows in a query of its own (`usePageRows`); the library no longer carries page rows, and its query reads each entity with `equals`, because liveQuery watched the old `anyOf` as the range 'assets'…'user_settings', which took in `page_blocks` and rebuilt the library on every page edit (`vitest:page_rows`). The page shows nothing, not the plain grid, while its first read runs.

---

### WP-10.15 — Collection pages: the page

**Goal:** A collection opens as a page the user arranges and styles, with rows, drag and drop, text, dividers, tabs, subcollection links and the inspector (LIB-14).

**Spec refs:** LIB-14, LIB-13

**Depends on:** WP-10.13, WP-10.14

**In scope:** `web/src/ui/page/`: page shell (backdrop, document surface, cover, editable title, tabs), block list with handles, row block (header, hover toolbar, eight layouts, sideways scroll with snap, fades and arrows), "Everything else", drag and drop (dnd-kit; lift, slide, settle; multi-select; keyboard; touch), text blocks (Tiptap; slash menu; Markdown shortcuts; floating toolbar), dividers, subcollection links, inspector (Insert, Format, Style, Info), style gallery and pickers, undo and redo shortcuts; the library uses the page for a collection without a search; month rolls gone from collections.

**Out of scope:** whiteboard (WP-10.16).

**Design notes:** ADR-0013 §3. Tiptap runs one small editor per text block with `injectCSS: false` (styles in `styles.css`; the CSP allows inline styles, not scripts). dnd-kit's `DragOverlay` draws the lifted card; Masonry and grid layouts recompute positions from the live order during a drag.

**Files:** `web/src/ui/page/**`, `web/src/ui/library/{LibraryScreen,ScopeHeader}.tsx`, `web/src/ui/settings/CollectionStyle.tsx`, `web/src/messages/en.json`, `web/package.json`, `web/THIRD_PARTY_NOTICES.md`.

**Acceptance:**
- `vitest:page_view` — rows render in order with their layouts; "Everything else" holds the rest; a search shows results instead; text styles; the inspector's style changes reach the page block.
- `e2e:web_collection_page` — make a row, drag two items into it and reorder them, add a heading and a divider, pick a style, reload: all kept; a simulated second browser's move arrives; undo reverses a move.

**Done when:** `make test-web` and `make test-web-e2e` pass and the visual check is recorded.

**Phase 7 notes (2026-11-07):** cr #5: merged typing steps redo every key their forwards changed (newest value) and undo every key their inverses changed (oldest value); steps that differ stay separate (`vitest:page_editor`). cr #2 was already fixed (each edit has its own context and transaction; a call from inside the running edit is refused).

---

### WP-10.16 — Whiteboards

**Goal:** A page can hold whiteboards: saved items, sticky notes, text, shapes, arrows and drawing on a pannable, zoomable board (LIB-14).

**Spec refs:** LIB-14, TEST-35

**Depends on:** WP-10.15

**In scope:** `web/src/ui/page/board/`: board block (height, full screen) on Excalidraw 0.18.1, lazy-loaded, self-hosted fonts; each element a `node` block written when its version changes; remote changes merged into the scene; library items dragged in as linked image elements; theme follows the page.

**Out of scope:** collaboration cursors; export to image.

**Design notes:** ADR-0013 §3. Each element is a `node` block under its board, so two devices editing different elements both win. Craft uses Excalidraw for its whiteboards; matching it was the user's bar.

**Files:** `web/src/ui/page/board/**`, `web/src/core/page/board.ts`.

**Acceptance:**
- `vitest:board` — scene to node writes (only changed versions), node rows to scene, a remote element merged without losing a local one, item images resolved from the display cache.
- `e2e:web_board` — add a sticky note and a saved item, move one, draw a stroke, reload: all kept.

**Done when:** `make test-web` and `make test-web-e2e` pass.

**Phase 7 notes (2026-11-07):** cr #1 was already fixed (an element brought back by Excalidraw undo is written under the next node id that is not a tombstone); a regression test covers the path through `writeBoard` (`vitest:page_editor`). Review #2 and #3: an element re-fits only while still shaped as it was pinned, never when locked, cropped or bound to arrows, only to the item's current picture, and not when another browser fitted it to a picture this browser has no asset row for (`customData.fit`) (`vitest:board_cutouts`). Open: the board re-fit is not checked in a browser.

---

### WP-10.17 — Acceptance and release of collection pages, previews and cut-outs

**Goal:** The work of WP-10.11 to WP-10.16, WP-10.18 and WP-10.19 is reviewed, recorded and deployed.

**Spec refs:** LIB-14, LIB-15, SHOP-07, TEST-35, TEST-36, TEST-37

**Depends on:** WP-10.12, WP-10.13, WP-10.15, WP-10.16, WP-10.18, WP-10.19

**In scope:** whole-branch review and fixes; hosted migrations 0023, 0024, 0025 and 0026; Edge Function `link-preview` deployed; site deployed with its cut-out model chunks (`make cutout-model` before the build); extension built; checklists.
- `checklist:WEB-09` — TEST-35 on the hosted site in two browsers.
- `checklist:WEB-10` — TEST-36 with the new extension build.
- `checklist:WEB-11` — TEST-37 on the hosted site in the user's Firefox (WebGPU): products from three shops and one auction lot are cut out within a few minutes of opening the library; the cards look alike in light and dark; "Use original", Re-run, padding and shadow work; the Mac shows the same cut-outs after sync. Record the browser, GPU, model download time and time per photo.

**Out of scope:** new features.

**Design notes:** Deploy order: hosted migrations 0023–0026, then the Edge Function, then the site with its model chunks (the site writes the new columns and tables and calls `polish_*_mine`).

**Files:** `docs/dev-plan/progress.md`, `web/README.md`.

**Acceptance:** `checklist:WEB-09`, `checklist:WEB-10`, `checklist:WEB-11` (user-run); `make test`, `make lint`, `make exclusions`, `make coverage` pass.

**Done when:** deployed and the checklists recorded.

---

### WP-10.18 — Product cut-outs in the browser

**Goal:** The web library removes the background of product and auction photos in the browser and completes the server's polish jobs with the cut-out (SHOP-07 Rev 10, ADR-0014).

**Spec refs:** SHOP-07, LIB-13, TEST-37

**Depends on:** WP-10.11

**In scope:**
- Migration `0026_polish_mine.sql`: `polish_claim_mine`, `polish_heartbeat_mine`, `polish_complete_mine`, `polish_fail_mine` (authenticated, the caller's own polish jobs only; one polished asset under `derived/{uid}/{sha256}`), with cases in `authz_rpc`.
- `web/src/core/cutouts/`: the treatment (port of `polish.py`), the segmenter seam, the pipeline, the model loader (chunks, hashes, Cache Storage), the queue, the card state rule, the cover header check (`image_size.ts`); `web/src/workers/`: the cut-out Web Worker on ONNX Runtime Web, engine `auto` (WebGPU, else the processor, through a new worker); `web/src/data/cutouts.ts`; Settings (switch, download size, saved size, engine and status) and the progress pill.
- `make cutout-model` (`tools/cutout_model.py`): download and verify the pinned model, rewrite its graph (`tools/cutout_graph.py`) so it fits WebAssembly's 4 GB heap and runs on WebGPU in Chrome and Firefox, check the pinned size and sha256 of the result, and split it; the web build serves the chunks and ONNX Runtime's `.wasm` from `/cutout-model/`.
- `make cutout-bench` (`web/scripts/cutout-bench.mjs`): the real model on three CC0 photos (`tools/fixtures/cutout-bench/`) in Node, Chrome and Firefox, per engine.
- CSP: `'wasm-unsafe-eval'`, `worker-src 'self'`.

**Out of scope:** running the model in the extension or the Mac apps; threads on the processor path (they need COOP/COEP, ADR-0014 §6); an engine choice in Settings; new polish params.

**Design notes:** ADR-0014 §1–6 and §8. The treatment's constants and mask cleanup match the worker through `tools/fixtures/cutout-treatment-cases.json` (`tools/cutout_fixture.py` writes it from the worker). The output is a transparent square of at most 1024 px (smaller rather than upscale a small subject, phase 6), the subject sized by its area (phase 6), WebP when lossless for every opaque pixel, else PNG. `acquisition` stays `worker`. The e2e build uses the tiny test segmenter and starts with cut-outs off.

**Files:** `supabase/migrations/0026_polish_mine.sql`, `supabase/tests/{polish_mine,authz_rpc}.test.sql`, `web/src/core/cutouts/*`, `web/src/workers/*`, `web/src/data/{cutouts,forget}.ts`, `web/src/ui/settings/{CutoutSettings,CutoutStatus,SettingsSheet}.tsx`, `web/src/ui/app/{App,SignedIn}.tsx`, `web/src/lib/headers.ts`, `web/vite.config.ts`, `web/package.json`, `web/THIRD_PARTY_NOTICES.md`, `tools/{cutout_model,cutout_graph,cutout_fixture}.py`, `tools/tests/{test_cutout_model,test_cutout_graph}.py`, `tools/fixtures/cutout-treatment-cases.json`, `tools/fixtures/cutout-bench/`, `web/scripts/cutout-bench.mjs`, `web/scripts/cutout-bench/`, `Makefile`, `.gitignore`, `web/e2e/web_cutouts.spec.ts`.

**Acceptance:**
- `pgtap:polish_mine` — claim takes only the caller's polish jobs, newest first, with a visible message, hides it for the lease and fails a job at max attempts; heartbeat, complete and fail refuse another user's job as invalid; complete takes one polished asset (WebP or PNG) at `derived/{uid}/{sha256}` and sets `polish_state` ready; a superseded input is refused.
- `vitest:cutout_treatment` — mask cleanup and params match the worker's fixture; the composition is transparent, square, at most 1024 px and never upscales the subject past its source (at least 256 px); the subject is sized by its area (target, long-side cap, padding scale), keeps its colors and sits centred with the shadow under it; a mask that fails the guard fails the item.
- `vitest:cutout_masks` — masks are kept per account, compressed, keyed by segmenter (model sha256 and engine), cover sha256, Re-run count and working size, at most 200, the oldest dropped first; a store failure only means the model runs.
- `vitest:cutout_status` — the progress pill hides while a dialog is open and sits below dialog scrims.
- `vitest:forget_account` — Sign Out deletes the account's kept masks with its other caches.
- `vitest:cutout_battery` — the queue looks for work at once when the battery stops being low.
- `vitest:cutout_queue` — one job at a time; only with the setting on, the tab visible and online and the battery not low; the model loads on first need; item failures fail the job, service failures pause the queue with a backoff; heartbeats; `upgrade_required` stops it.
- `e2e:web_cutouts` — a product saved by another device is cut out by the web tab (tiny segmenter): one polished asset on the server, `polish_state` ready, the cut-out in the browser's display cache, the original still the cover.
- `pytest:tools/tests/test_cutout_model.py` — the model download is checked by size and sha256, rewritten to the pinned web file and split into chunks of at most 24 MiB.
- `vitest:cutout_rpc` (phase 8; phase 9) — the queue's RPCs end after 30 s and its uploads after 120 s plus their bytes' time at 32 KiB/s (`uploadTimeoutMs`), failing like a network error.
- `vitest:blob_timeout` (phase 8; phase 9) — a BlobStore download fails when no bytes arrive for 30 s (`DOWNLOAD_STALL_MS`, its headers included) and has no limit on the whole transfer, so a large file on a slow link finishes; its signing request ends after 30 s.
- `vitest:auth_timeout` (phase 8; phase 9) — an auth request that never answers fails as `AuthUnavailable` after 30 s and keeps the session; a refresh-token grant gets 5 min (`AUTH_REFRESH_TIMEOUT_MS`), so a slow refresh GoTrue already applied is not dropped.

**Done when:** `make test-db`, `make test-web`, `make test-tools`, `make test-web-e2e` and `make web-build` pass.

**Phase 5 notes (2026-11-07):**
- The processor path works. The published graph peaks at about 6.5 GB on the CPU (one 7 × 7 deformable convolution exported as four 784 MB GatherND products and a Sum), above WebAssembly's 4 GB heap; it also failed on WebGPU (Split into 10+ parts in Chrome, float16 Pad in Firefox, no float16 Sum). `tools/cutout_graph.py` rewrites the pinned fp16 file into one file both engines run (114,750,920 bytes, sha256 `fd66e1ab…`; heap peak about 2 GB; IoU 1.0 on the processor and 0.9996 on WebGPU against fp32). `pytest:tools/tests/test_cutout_graph.py` covers each rewrite.
- Engine `auto`: WebGPU when the warm-up passes there, else a new worker on the processor (`vitest:model_segmenter`, `vitest:cutout_client`). Measured per photo on an M2 Pro: Chrome WebGPU 1.9–2.1 s, Firefox 159 WebGPU 6.2 s (real window only), Chrome processor 23.6–24.5 s, Firefox processor 29.4–30.9 s, Node 22.4–24.3 s (ADR-0014 §1). The CSP is unchanged; both engines ran under the real `_headers` with no violation.
- Review fixes: Settings sums the stored chunk sizes (the manifest's for chunks cached before phase 5) instead of reading 140 MB (`vitest:cutout_loader`); covers are measured from their header and refused above `MAX_SOURCE_PIXELS` or when unreadable (`vitest:cutout_image_size`, `vitest:cutout_pipeline`); `polish_complete_mine` refuses an existing asset id and any role, bucket, path or key it does not allow; `polish_fail_mine` takes `release: true` (queued, visible at once, the attempt not counted), which the queue sends on stop, reset and a worker gone between jobs (`pgtap:polish_mine`, `pgtap:authz_rpc`).
- Final review fixes: a stop or reset during the model load ends that load (it waited forever before); work of an older generation no longer pauses the new one; a crash fails its job as passing the first time and for good on the same job's second crash, and crashes in a row pause the queue with its backoff, so they cannot dead-letter every cover (`vitest:cutout_queue`, `vitest:cutout_client`); the download progress counts only what is not cached yet.

**Phase 6 notes (2026-11-07):** visual QA of the real app next to curated.supply/lists/audiophile, and the final review of phase 5.
- Same visual size (QA #5): `compose()` sizes the subject by the fourth root of box area × filled area to 0.52 of the canvas, long side capped at 0.84 at the default padding; other paddings scale both, limit 0.90. Filled area across the 14 distinct QA cut-outs went from 11.8–39.8 % to 14.4–25.0 %. A deliberate difference from `polish.py`, which keeps the long-side rule on its backdrop (ADR-0014 §3, `treatment.ts` header) (`vitest:cutout_treatment`).
- No upscaling (QA #9): the canvas shrinks to the subject's own pixels, at least 256 px, rather than upscale (`vitest:cutout_treatment`, `e2e:web_cutouts`).
- Kept masks (QA #9): a padding or shadow change composes again from the account's kept mask without the model; the key names the model file's sha256, so a new model never reuses an old mask; Sign Out deletes them (`vitest:cutout_masks`, `vitest:cutout_client`, `vitest:model_segmenter`, `vitest:forget_account`).
- The progress pill hides while a dialog is open and sits at z-20 (QA #6, `vitest:cutout_status`).
- Review #1: a claim that returns after a stop or reset is released at once (its attempt not counted) and the status is set only for the current generation (`vitest:cutout_queue`). Review #2: the cached rewritten model is used only when its `.key` (a hash of `cutout_graph.py` and the source sha256) matches; otherwise the rewrite runs again and must match the pin (`pytest:tools/tests/test_cutout_model.py`).
- Queue gaps (QA): no queue defect found: all 25 QA jobs ran on their first attempt with no error, and a batch was claimed 4 s after it was created. The gaps match the queue waiting (the QA tool hid the tab while switching tabs, or the library lock moved between the QA page and its same-origin iframe and the new holder loaded the model, about 26 s on the processor). Fixed alongside: when the battery stops being low the queue looks for work at once (`vitest:cutout_battery`). Kept by design: only the visible tab that holds the library lock cuts out; a second tab shows "open here" and taking the lock stays the user's action.

**Phase 7 notes (2026-11-07):** code review of phase 6 (review #4–#6), visual QA (QA #1–#3) and the phase-6 open issues.
- Review #4: a hand-back of a stale claim is awaited before the next claim (at most 10 s), and the queue looks for work when it lands. Review #5: kept masks carry a format version (`mask-v1`). Review #6: Sign Out stops the queue first, while the session holds, and waits (at most 3 s) for a claim in hand or still on its way to be handed back; the masks are deleted twice, 100 ms apart (`vitest:cutout_queue`, `vitest:cutout_masks`, `vitest:cutout_signout`).
- QA #1: the queue reports the item it cuts out: the overlay says "Cutting out…" and the card shows a spinner on its plate (`vitest:cutout_running`, `vitest:catalog_card`). QA #2: a changed picture of the same item stays until the new one is ready; never another item's, nor one of no item (`vitest:asset_url`). QA #3: the pill's count starts again when idle, counts queued work at once, counts finished items as done until the pull brings them, keeps a job finished while a count is read, and marks an item with the input its job was claimed for (`vitest:cutout_queue`, `vitest:cutout_status`).
- Padding and shadow speed: the overlay pushes a polish change at once; the queue looks within 250 ms; a cover comes from the display cache or the last 4 downloaded (`vitest:cutout_latency`, `vitest:catalog_card`). No unsaved preview is shown (ADR-0014 §9).
- Kept masks are dropped least recently used first (`vitest:cutout_masks`).
- The Kong 404s on `rpc/polish_claim_mine` came from a build that ran before migration 0026 was applied; PostgREST has listed the four `*_mine` functions since.

**Phase 8 notes (2026-11-07):** final review of phase 7 (R1) and its verifiers (V1–V3).
- R1: the queue no longer waits inside its loop for the hand-back of an older generation's claim; it starts it, the next claim waits for it at most 10 s (`landed()`), and Sign Out still sees it (`settled()`). Every request of the queue has a time limit: RPCs 30 s, uploads 120 s (`data/cutouts.ts`), the cover's signing request 30 s and download 120 s (`BlobStore`), a token refresh 30 s per request (`Auth`, failing as `AuthUnavailable`; phase 9 replaced the download's and the refresh's limits and scales the upload's) (`vitest:cutout_queue`, `vitest:cutout_rpc`, `vitest:blob_timeout`, `vitest:auth_timeout`). ADR-0014 §10.
- V1: a count read before the queue went idle is not shown in the next run (a recount keeps its result only if no loop count started and no job finished meanwhile); the mark is taken at claim time and the pruning of finished entries keys on each entry (`vitest:cutout_queue`). V2 and V3 were already fixed in phase 7 (`vitest:cutout_signout`, `vitest:asset_url`).
- Open: if a loop count starts before a recount and ends after it, its older total replaces the newer one until the next pass or finished job.

**Phase 9 notes (2026-11-08):** final review of phase 8 (review #1, #2).
- Review #1: a 120 s cap on a whole download made large covers fail on slow links (and used up the job's attempts). A BlobStore download now reads its body as a stream and fails only after 30 s with no bytes, its headers included (`DOWNLOAD_STALL_MS`, a `TimeoutError` as before); the signing request keeps 30 s. A cut-out upload's limit grows with its size: 120 s plus its bytes at 32 KiB/s (`uploadTimeoutMs`) (`vitest:blob_timeout` 5, `vitest:cutout_rpc` 3). ADR-0014 §11.
- Review #2: a refresh-token grant gets 5 min (`AUTH_REFRESH_TIMEOUT_MS`), other auth calls keep 30 s: GoTrue rotates the refresh token when it applies the grant, and dropping a slow answer kept the old token, whose next use after the 10 s reuse interval signed the user out (`vitest:auth_timeout` 3).
- Rulings: the refresh keeps a long limit rather than none, so a refresh that never answers still ends (as `AuthUnavailable`, the session kept); supabase-js shares one pending refresh, so its callers (sync, the BlobStore's signing, the cut-out queue) wait with it. A slow but steady download now holds the sync engine's lock for its whole transfer. A cover download a stop or reset left running is not cut off; it ends when it finishes or stalls, and its result is thrown away.
- Scenario drivers: a worker claim stopped at the first read that handed out no job, though job_claim hands out nothing for a batch of stale messages (jobs superseded or cancelled, left by other test files on the shared stack) with the scenario's job behind them; `job_cover_changed` failed now and then in `make test-ext`. Both drivers now stop after 3 such reads in a row (`vitest:worker`, `pytest:tools/syncsim/tests/test_worker.py`).
- Open: SaverCore's token refresh (supabase-swift 2.55.3) uses URLSession's 60 s request timeout, which fires only while nothing arrives but covers waiting for GoTrue's answer; a refresh answered after more than 60 s would lose its rotated token. It predates phase 8 and is much less likely than the web's 30 s case. Giving it a longer limit needs a URLSession of its own for auth (supabase-swift's global session also carries the REST, Storage and Functions requests).

---

### WP-10.19 — Catalog cards

**Goal:** Products and auction lots appear as catalog cards on the web (the curated.supply look on Saver tokens), with the cut-out controls in the overlay (SHOP-07 Rev 10, SHOP-08, ADR-0014 §7).

**Spec refs:** SHOP-07, SHOP-08, LIB-13, TEST-37

**Depends on:** WP-10.13, WP-10.18

**In scope:** `web/src/ui/library/Card.tsx` (the catalog card: square plate, cut-out or original contained, Brand · Category, name and price; a lot's house, current bid and time left; the picture lifts, not the card), `media.tsx` (which picture a card shows), the overlay's cut-out panel (state, Use original, Re-run, padding, shadow as `polish_params` keys) and media switch (cut-out or original), the film strip, list and collection page tiles; the phase-3 card findings (article image, one control per corner, the hover bar never covers words, a page without a picture is a tinted panel of words).

**Out of scope:** the Mac's cards (SaverCore already follows the same rule).

**Design notes:** ADR-0014 §7. The card's picture follows SaverCore's `shownPolishedSQL`. Every catalog card has the same shape whatever its photo's, so the grid is unified before any cut-out exists.

**Files:** `web/src/ui/library/{Card,CardHoverBar,Overlay,media,LibraryScreen}.tsx`, `web/src/ui/content/MediaPane.tsx`, `web/src/ui/views/{FilmView,ListView,CollectionsView}.tsx`, `web/src/styles.css`, `web/src/messages/en.json`, `web/e2e/web_living_cards.spec.ts`.

**Acceptance:**
- `vitest:catalog_card` — a square plate and caption inside one card with a known height; the cut-out, else the original, contained on the plate; Brand · Category, name, price; a lot's house, bid and time left; one control per corner; the image lifts 3 px under a fine pointer and keeps still with reduced motion; light and dark plate tokens; the overlay's cut-out controls write `polish_params` keys; the original is one press away.
- `vitest:catalog_tiles` — products and lots on collection pages use the catalog face, plate and caption in all eight row layouts.
- `vitest:board_cutouts` — a product on a whiteboard shows its cut-out unless it uses its original; an element whose picture changes shape is re-fitted, not stretched; "Add from collection" lists every member.
- `vitest:listing_freshness` — a price's "as of" time comes from its own field version or a visit that saw it, never from `product_details.updated_at`.
- `vitest:list_view` — list rows show Brand · Category and the price for products and lots.
- `vitest:page_rail` — the inspector pushes the page aside only at 1200 px and wider.
- `vitest:shopping_prices` (phase 8) — the auctions list, the priority list and the research opinion show whole prices and keep real cents.
- `vitest:tile_fit` (phase 9) — cards are as tall as what they hold and nothing on a card or block covers its words: masonry notes and quotes, the library's quote card, bento captions and a phone's row header.

**Done when:** `make test-web` and `make test-web-e2e` pass and the visual check (desktop and phone width, light and dark) is recorded.

**Phase 7 notes (2026-11-07):**
- Review #1: a collection page's own colors set the catalog plate: a dark page gets the light neutral plate, a light page in a dark app its own light surface, on the page and in pop-ups (`vitest:catalog_plate`).
- QA #4: cards narrower than 200 px keep two lines for the name, so cards side by side keep one height (`vitest:catalog_narrow`). QA #5: the overlay's Product section and its price history show whole prices ("$115") as the cards do (`vitest:listing_panel`, `e2e:web_content`).
- Mixed rows (phase-6 open issue): in a captioned page row that holds products, the other items are cards of the same frame, inset picture and caption, with no words said twice (a link's site pill and a note's heading leave the picture; a note without a title is named by its date); their picture scales in place under the pointer (`vitest:catalog_tiles`).
- The blurred tile in the QA's bento row was the seed fixture "Linen curtain, oat", a generated gradient; product and lot fixtures now get a product photo (one object on a plain backdrop, `web/e2e/seed.ts` `productPhoto`).
- Open: the visual check (desktop and phone width, light and dark) is still not recorded.

**Phase 8 notes (2026-11-07):** visual findings Q1–Q4 on mixed page rows and the shopping views.
- Q1: next to catalog tiles a card's picture has its own ground (`--surface-2`); under a fine pointer a press settles the hover zoom back (1.03 × the press scale, never below full size); on a touch screen a press leaves the picture still; with reduced motion it never moves (`vitest:catalog_tiles`).
- Q2: a card in a page row says each thing once: a note with a title and no words (the title is on its picture), a link named only by its site, and an untitled picture named only "Image" are named by the date they were saved (`vitest:catalog_tiles`).
- Q3: the auctions list (lot rows, bids in tracked catalogs), the priority list's max bid and the overlay's research opinion (estimate, suggested max bid) show whole prices and keep real cents (`vitest:shopping_prices`).
- Q4: in a page row with products, when any tile is narrower than 200 px (`CATALOG.twoLinesBelow`, the library card's rule), every caption in the row gets room for two name lines (`CATALOG_TILE_CAPTION_TWO`); tile widths are unchanged and bottoms line up (`vitest:catalog_tiles`). Ruling: this follows the tile width, not the device, so rows2, film and row at small sizes, a row with a portrait photo at size 2, and grid or masonry columns under 200 px get the taller caption on a desktop too, and a grid can change caption height when the window is resized past that width.
- Open: bento tiles with the caption inside still cut long names to one line; the visual check (desktop and phone width, light and dark) is still not recorded.

**Phase 9 notes (2026-11-08):** visual QA of phase 8 on a collection page and the library (Q1–Q4 and two smaller findings), and the verifiers' notes.
- Q1: a bento caption is the tile's only label: the face under it drops its site pill and a note's heading, and a note without a title, or with only a title, gets no caption over its words (`vitest:catalog_tiles`). The same holds for a caption under a note's tile in a row without products: the note drops its heading, and an untitled or title-only note gets an empty caption (`vitest:catalog_tiles`).
- Q2: the library's quote card has room for every line it shows: `QUOTE.fixed` is the sum of its parts (102, was 90) and no part shrinks (`vitest:tile_fit`).
- Q3: a note or quote in a natural masonry row is as tall as the words its tile shows at the column's width (`tilePaperFrame`: the tile's padding, heading when it shows one, lines and 30 px for the hover bar), not a square, and keep full-size words however short their tile (only a tile narrower than 120 px is compact); in a 900 px page at size 2 a titled one-sentence quote is 118 px tall, where the library's paper gave 168 and the square 290 (`vitest:tile_fit`). Ruling: a box is never wider than four times its height (`layouts.ts`), so a short note in wide columns can be a little taller than its words.
- Q4: on a phone or touch screen a row's header keeps 66 px clear on its right for the block's handle and menu (`vitest:tile_fit`).
- Smaller: a note on a tile makes way for the select circle beside its first lines (a float in its top right corner); its heading is cut at two lines by height, without "…" (`vitest:catalog_tiles`). A bento tile gives a long product name a second line, with Brand · Category while the plate keeps half the tile, else in its place (`bentoCaption`; the fit is judged from the name's length) (`vitest:tile_fit`, `vitest:catalog_tiles`).
- The leftover patch under one cut-out vase and the other's saucer come from the cut-out model, not the layout.
- Open: the visual check (desktop and phone width, light and dark) is still not recorded.

**Phase 10 notes (2026-11-08):** final review of phase 9 (R1–R3) and visual QA of phase 9 (Q1, Q2).
- R1: only a note or quote whose tile was sized to its words (`fitsPaperToWords`: natural masonry rows of tiles, not "Everything else") keeps full-size words on a short tile; elsewhere a tile under 96 px tall is compact again, so a 164×75 bento slot on a phone has no hover bar over its words. The flag reaches the drag preview (`data-fitted`), so a note lifted out of such a row keeps its size (`vitest:tile_fit`, `vitest:drag_lift`).
- R2: in a natural masonry row with products, a note's height is that of the plate it is drawn on (12 px narrower, plus the 6 px top inset) (`vitest:tile_fit`).
- R3: the select circle's float narrows every line it reaches (two note lines, one quote line, a heading's lines), each by its own character width; a one-line heading counts as 20 px (`vitest:tile_fit`).
- Q1: the hover bar sits above a bento caption's words, inside the caption, and 34 px up on a link tile, above the site pill (now 22 px tall); a tile with nothing at its foot keeps the bar in the bottom-right corner (`vitest:tile_fit`).
- Q2: a narrow header whose folded toolbar drops under the title gets `data-wrapped` (not `data-fold`, so a header that widens is not left folded); on a phone the wrapped toolbar reaches the cards' edge (`margin-right: -56px`). Ruling: a narrow header on a desktop (with the inspector open) also wraps, and its toolbar then stays shown on its own line rather than only on hover, as WP-10.15 asks of a line that is never blank (`vitest:toolbar_fit`, `vitest:tile_fit`).
- Open: on a bento tile 96–113 px tall with a two-line caption (96–98 px with one line) or a link tile 96–100 px tall, the bar can touch the select circle by a few pixels; R2 assumes the 6 px inset where a column under 120 px uses 4 px. The phase 10 changes were checked by tests and arithmetic only, not on screen; the visual check (desktop and phone width, light and dark) is still not recorded.

---

## Round 11 — the web library first (feedback 2026-11-08)

User direction 2026-11-08 (spec Rev 11; ADR-0015, ADR-0016, ADR-0017; feedback `docs/feedback/2026-11-08-web-library.md` F1–F16; audit `docs/feedback/2026-11-08-web-library-audit.md`). The design contract is `07-web-library-design.md`: rulings R-01 to R-60, the visual system, screen specs, migrations 0027–0030, cross-track contracts C1–C16 and file ownership (§10). WP-10.21 to WP-10.29 are built in parallel by separate tracks with disjoint files; each lands its "You provide" contract exports in its first commit (`07` §8). Merge and review order follows F14's value order: WP-10.21, WP-10.25, WP-10.24, WP-10.26, WP-10.23, WP-10.27, then WP-10.22, WP-10.28 and WP-10.29 as their consumers need them. Desktop first (F16): every WP checks 390 px for horizontal scroll and unusable controls, nothing more.

---

### WP-10.20 — Spec Rev 11, ADR-0015 to ADR-0017, the design contract

**Goal:** The spec, plan, decisions and design contract describe round 11 before any code changes.

**Spec refs:** LIB-13, LIB-16, LIB-17, SHOP-15, CAP-11, TEST-38, TEST-39, TEST-40, TEST-41, TEST-42, TEST-43, TEST-44

**Depends on:** WP-10.19

**In scope:**
- Spec Rev 11: amendments to CAP-11, LIB-05, LIB-06, LIB-07, LIB-09, LIB-12, LIB-13, LIB-14, SHOP-12; new LIB-16, LIB-17, SHOP-15; TEST-38 to TEST-44.
- `docs/adr/0015-web-home-and-navigation.md`, `0016-stacks.md`, `0017-notes-as-notebooks.md`; ADR-0012 marked as amended.
- `07-web-library-design.md`; this round's WPs; `progress.md` rows; matrix sections TEST-38 to TEST-44; register C-15 to C-17, risks and open items in `21`; the DEC-07 answer in `00-overview.md` notes the web alert times.
- The audit and the reference research copied into `docs/feedback/` and `docs/research/web-visual-references/`.

**Out of scope:** code.

**Design notes:** The user's instruction wins over Rev 07's "Inbox stays" and LIB-12's "strip above All and Inbox" for the web only; the Mac's library is unchanged.

**Files:** `capture-extension-product-notes.md`, `docs/agent-brief.md`, `docs/adr/{0012-web-library,0015-web-home-and-navigation,0016-stacks,0017-notes-as-notebooks}.md`, `docs/dev-plan/{00-overview,07-web-library-design,20-acceptance-matrix,21-decisions-and-risks,22-phase-10,progress}.md`, `docs/feedback/2026-11-08-web-library-audit.md`, `docs/research/web-visual-references/README.md`.

**Acceptance:**
- `doc:docs/adr/0015-web-home-and-navigation.md` — navigation, Home, curated feed and customizable collections, alerts, web capture, synced preferences, the installable app.
- `doc:docs/adr/0016-stacks.md` — stacks' data, ids, display and Mac safety.
- `doc:docs/adr/0017-notes-as-notebooks.md` — Markdown round trip, assets, sketches.
- `doc:docs/dev-plan/07-web-library-design.md` — rulings, visual system, screens, contracts, ownership.

**Done when:** `make coverage` and `make exclusions` pass.

---

### WP-10.21 — Shell: Home, navigation and the sidebar search

**Goal:** The web library opens on Home, navigation is short, search lives in the sidebar, and old links keep working (F2, F3 placement, F4, F14; R-01 to R-12, R-49, R-50).

**Spec refs:** LIB-13, LIB-06, LIB-07, LIB-12, LIB-14, TEST-38

**Depends on:** WP-10.20

**In scope:**
- Routes (`07` §6, contract C7): Home at `#/`; legacy hashes as Home or Auctions variants without rewriting the URL or a preference; `filter`, `stack`, `view` query keys; `viewKey()`; document titles (R-11).
- Sidebar (R-05, `07` §4.1): order, the logo as a link Home (sidebar, rail, phone bar), the pinned search field, Home, Auctions with `useEndingSoon()`'s badge (C14), Collections above Types with "All collections" as its last row, Types, Tags, Saved searches, Trash; row states (hover, pressed, active); sections whose chevron shows while folded, a folded count and an animated open and close; collection dots and the selected row's wash from `useCollectionLook` and `ThemeSurface` (C10, R-48, R-49); drop targets from `useCollectionDropTarget` (C13); the rail (R-08) with tooltips; the phone drawer with one header.
- Search (R-06, R-07): the search state moves from `LibraryScreen` into a search context the sidebar drives; ⌘K and `/` (also when folded, R-08); chips under the field; the filters popover to the right; suggestions in a popover; results in the main area with the header of `07` §4.3, the scope chip and highlighted matches; the plain-text no-results copy (audit #22); muted filter swatches with a ring and zero-count types hidden (audit #25, `core/colors.ts`).
- Home (`07` §4.2): the collections strip in an `EdgeScroller` (C12) of `CollectionCard`s (R-50) on `ThemeSurface`, the All collections end card, a hovered card's live surface; pins (R-09); the feed bar with the `Segmented` set control (C2) and the chips (R-03); the `CaptureBar` mount (C15) and `useCaptureDrop` for every library view and collection page; the grid through `LibraryLayout` (C12) with entries from `collapseStacks` (C13) and the order from the Display sort (R-04, `#/serendipity`); the `DisplayBar` (C12) for views with a `viewKey`; the `StackSheet` (C13) for `?stack=`; empty states.
- All collections (`CollectionsView`) piles in each collection's look (audit #59); counts under R-12 (audit #21); Trash: "Empty trash…", the 30-day line under the title (audit #58).
- Remove the large search header, the Inbox / All / Favorites / Serendipity / Priority entries and the Serendipity page.
- e2e: update `web_library` (counts read from Home's segmented control and the collection rows; the search through the sidebar field, placeholder still starting "Search"), `web_shell` ("Home" after sign-in; `[data-quick-note]` on the empty library), `web_pages` (All collections from the sidebar's last collection row; Random sort replaces Serendipity; the rail's links), `web_organize` (the tag row still in the sidebar).

**Out of scope:** the card faces (WP-10.22), the layouts and Display panel (WP-10.23), stacks and drag internals (WP-10.24), the capture bar's own behaviour (WP-10.28), the collection page itself (WP-10.29).

**Design notes:** Home's sets are the Inbox and All scopes; filters are UI filters, so `core/scope.ts` and `core/chips.ts` (fixture-pinned with SaverCore) do not change (R-02). The overlay's previous and next follow `flattenEntries(entries)`. Keep `data-search` on the field. The Escape chain: suggestions, then typing, then chips, then the previous route.

**Files:** `web/src/ui/{route.ts,app/App.tsx}`, `web/src/ui/library/{LibraryScreen,Sidebar,SearchBar,ScopeHeader,PinnedStrip,body,counts,cover,shuffle,useServerSearch,useViewport}.ts(x)`, `web/src/ui/library/organize/{SidebarMenus,shortcuts}.ts(x)`, `web/src/ui/views/CollectionsView.tsx`, `web/src/ui/{home,search}/**`, `web/src/core/colors.ts`, `web/src/styles/home.css`, `web/src/messages/en.json` (own prefixes), `web/e2e/{harness,seed,web_home,web_library,web_shell,web_pages,web_organize}.ts`.

**Acceptance:**
- `vitest:home_route` — every hash of `07` §6 parses to its route and formats back; legacy hashes give their Home or Auctions variant and leave the stored `homeSet` alone; `viewKey` per route; document titles.
- `vitest:home_feed` — the unsorted set equals the Inbox scope and Everything the All scope; filters combine (Favorites with one type); chips show only types with items; the Random sort is stable for a seed; pins only on Home and hidden under a filter or search.
- `vitest:sidebar_nav` — the order of R-05; the logo links Home; a folded section shows its chevron and count; the selected collection row has the wash and the others none; the rail's entries and tooltips; the Auctions badge follows `useEndingSoon`.
- `vitest:sidebar_search` — ⌘K and `/` focus the field (⌘K unfolds a folded sidebar); not while a text field or dialog has focus (⌘K excepted); a search inside a collection is scoped with a removable chip; the results header; the plain-text and chip no-results copies; the Escape chain.
- `e2e:web_home` — sign in: Home shows the collections strip with themed cards and the All collections card, then the unsorted grid; Everything shows all items and is remembered after reload; `#/inbox`, `#/all`, `#/favorites` and `#/plan` open their variants; ⌘K search shows results in the main area; clicking Saver returns Home; at 390 px nothing scrolls sideways.

**Done when:** `make test-web` and `make test-web-e2e` pass (with the updated `web_library`, `web_shell`, `web_pages` and `web_organize`), `make exclusions` passes, and the visual check (desktop, light and dark) is recorded in progress notes.

---

### WP-10.22 — Card faces, note snippets and the saved date

**Goal:** One card anatomy with a fixed face per item type on Home, note snippets, the saved date on a long hover, placards that flip, and the faces collections can choose (F6, F7, F10, F14; R-18 to R-23, R-47).

**Spec refs:** LIB-05, LIB-13, LIB-14, LIB-15, TEST-38, TEST-43

**Depends on:** WP-10.20

**In scope:**
- `web/src/ui/faces/`: notepad, placard (front and back), glass caption, catalog, countdown (with `Countdown`, C14), polaroid, slow polaroid, postcard, editorial, sticky, journal, ticket, editorial product, file placard (`07` §4.5), each with a known height function, light and dark, reduced motion.
- `Card.tsx`: the anatomy (R-18, audit #8), `fit` (`natural`, `cell`, `fill`), `face`, `caption`, `names` (C11); `cardHeight` for every face, note snippet and caption before images load; the corner row; the select circle (audit #13); one hover bar at a time (R-23, audit #14); drag props spread on `CardHost` (C13); `useStackDropTarget` on cards (C13).
- Note snippets (R-20, audit #9) in the library and on page tiles (`Tile.tsx`), never styled as the description (LIB-15).
- The saved date (R-21): a 2000 ms timer per card under a fine pointer, the typewriter at `--dur-type`, the slide out, reduced motion, never on touch.
- The placard flip (R-22) with the hover bar's ⓘ and `I`; Restore in the hover bar for trashed items (audit #58).
- Collection page tiles (`Tile.tsx`) render the page's `cardFaces` and `captionStyle` (C9) and the text-tile footer without a photo scrim (audit #30).
- Copy the opensourceui recipes on Saver tokens; record any copied markup in `web/THIRD_PARTY_NOTICES.md` (MIT, © 2026 Bidyut Kundu; the licence text is already there).
- e2e: keep `web_living_cards`, `web_cutouts` and `web_link_preview` passing with the new faces.

**Out of scope:** grid layouts and stamps (WP-10.23); the Customize controls (WP-10.27); stacks' tile (WP-10.24).

**Design notes:** Heights before images (masonry depends on them); a face that cannot know its text height measures it with the existing paper layout helpers. The glass tint darkens on light `dominant_color` (luminance > 0.6). Sticky color and rotation come from a hash of the item id, so they are the same everywhere.

**Files:** `web/src/ui/library/{Card,CardHoverBar,media,marks,format}.ts(x)`, `web/src/ui/faces/**`, `web/src/ui/page/items/{Tile,handlers}.ts(x)`, the living-cards, catalog and hover-bar sections of `web/src/styles.css`, `web/src/messages/en.json` (own prefixes), `web/THIRD_PARTY_NOTICES.md` (its rows), `web/e2e/web_card_faces.spec.ts`.

**Acceptance:**
- `vitest:card_faces` — each kind gets its Home face (R-18); every face's height is known before images load and matches its rendered box within 1 px in jsdom measurements; words sit inside the card; light and dark tokens; collection faces render for their kinds and fall back to the Home face for a kind they do not support.
- `vitest:note_snippet` — items with `body_md` show the first words in their face's slot, two lines at most; link cards never show the note in the description's place or style; the card height includes it; notes and quotes do not repeat their own text.
- `vitest:saved_date_hover` — nothing before 2000 ms, then one character per 18 ms; leaving cancels and slides out; reduced motion fades; `(hover: none)` never shows it; the caption sits after the pin and favorite marks and stops 56 px before the right edge.
- `vitest:placard_flip` — ⓘ and `I` flip a placard, Esc and leaving flip it back, a click still opens the item, reduced motion crossfades, the back has the note, source and saved date.
- `e2e:web_card_faces` — on Home a product shows its plate, a note its notepad, a link its placard, an image with a note its glass snippet, a lot its countdown; holding the pointer on a card for 2.2 s shows "Saved …"; a collection with sticky-note notes shows them on its page.

**Done when:** `make test-web` and `make test-web-e2e` pass (with `web_living_cards`, `web_cutouts`, `web_link_preview`) and the visual check (desktop, light and dark) is recorded.

---

### WP-10.23 — Layouts, date stamps and the Display panel

**Goal:** Grid, Masonry, Justified, List and Film layouts with light date stamps, breathing room, per-view settings in a bottom Display panel, the shared side-scroller, and page row layout fixes (F5, F10 film strip, F12; R-13 to R-17, R-24, R-60).

**Spec refs:** LIB-05, LIB-13, LIB-14, TEST-38

**Depends on:** WP-10.20

**In scope:**
- `LibraryLayout` (C12) rendering entries (items and stacks, C13) in the chosen layout with the shared click handler (⌘ and Shift, R-24) and drag props on list rows and film frames.
- Grid (square cells, contained pictures on plates), Masonry (gap from settings), Justified (`07` §4.4), List (Compact and Comfortable, right-aligned prices and countdowns, hover actions over the right edge, relative dates, audit #17, #18), Film (rolls in an `EdgeScroller`, audit #20, and "group by"). Timeline retired (R-13; `timeline` reads as Masonry).
- Date stamps (R-14) in Masonry (a placed cell in `layout.ts`), Grid and Justified (row margin and label), List (sticky headers); arrow keys skip stamps; Masonry balances its last row (audit #16).
- Spacing (R-15) and Size (R-16): pinch, `+`/`−` with focus, the slider; a layout change morphs over `--dur-slow`.
- The Display bar and panel (`07` §4.4, C12, C8): Sort menu, Layout panel with the five tiles and iridescent selection, Sort and Options columns, Date stamps switch, "Use everywhere"; ⌘L; focus return; Esc.
- `EdgeScroller` (C12), used here by Film and page strips.
- Page rows: Bento below 520 px (audit #26), Pile (R-60, audit #33), justified Two rows and Gallery (audit #34), the compact `filmstrip` row layout (F10, `07` §4.4) added to `core/page/layouts.ts` (older builds drop an unknown layout to the default).
- e2e: update `web_personalize` ("List" is the Display panel's List tile).

**Out of scope:** card faces (WP-10.22); Home's sets and filters (WP-10.21); collection Customize (WP-10.27).

**Design notes:** Display settings are synced through WP-10.28's prefs (C8); until that lands, read them through `displayFor` with `DEFAULT_DISPLAY`. Justified needs each picture's aspect from its asset's width and height; an unknown aspect counts as 1. Stamps are entries of their own in the placement, never items, so selection and the overlay ignore them.

**Files:** `web/src/ui/library/{Masonry,layout}.ts(x)`, `web/src/ui/views/{ListView,FilmView,TimelineView,film-strip-card}.tsx`, `web/src/ui/{layout,display}/**`, `web/src/core/page/layouts.ts`, `web/src/ui/page/items/{ItemField,geometry,slide,viewport}.ts(x)`, the masonry, film, container, stack and strip sections of `web/src/styles.css`, `web/src/messages/en.json` (own prefixes), `web/e2e/{web_display,web_personalize}.spec.ts`, the column-count case of `web/src/ui/library/library_pages.test.ts`.

**Acceptance:**
- `vitest:date_stamps` — the groups of R-14 for a fixed clock and calendar (week start), by saved or updated date, none for Random; masonry stamp cells in the starting column; Grid and Justified margins on the right rows only; arrow navigation skips them.
- `vitest:justified_layout` — rows fill the width within 1 px, keep aspect, never scale past 1.25, and the last row keeps the target height.
- `vitest:grid_layout` — square cells at the size, the name line with names on, the gap.
- `vitest:display_panel` — settings per view with a default; "Use everywhere" appears only with an override and clears every override; ⌘L opens it; Esc closes and returns focus; size from pinch, keys and slider within 140–560; list density.
- `vitest:edge_scroller` — arrows only where the strip continues and only under a fine pointer; keyboard scrolling; snap.
- `vitest:page_row_fit` — Bento under 520 px has two columns and one hero; Pile shows three cards at ±4° with the count on the pile; Two rows and Gallery fill the row width; the filmstrip layout's frames and label.
- `e2e:web_display` — open the Display panel from the pill, choose Justified then Grid, change the size with `+`, reload: kept for that view only; "Use everywhere" applies it to another view; date stamps show on Home.

**Done when:** `make test-web` and `make test-web-e2e` pass (with the updated `web_personalize`) and the visual check (desktop, light and dark) is recorded.

---

### WP-10.24 — Selection, drag to collections and stacks

**Goal:** Selection works the same in every layout, items drag onto collections, and stacks sync, including post stacks from the extension, with the Mac unaffected (F11, F12; R-24 to R-28; ADR-0016).

**Spec refs:** LIB-16, LIB-06, LIB-14, SYS-03, TEST-40

**Depends on:** WP-10.20

**In scope:**
- First commit (shared sync layer, `07` §5): `web_prefs` in `MAP_FIELDS` and `tools/syncsim/client.py`; `stacks`, `items.stack_id`, `items.stack_key` and `user_settings.web_prefs` in `tools/fixtures/sync-scenarios/schema.json`; `NS_STACK` and `NS_POST_STACK` in `tools/fixtures/uuid-namespaces.json` with cases; the contract exports of C13.
- Migration `0028_stacks.sql` (`07` §5): table, item columns, RLS, `entity_spec`, `pull_entities`, `account_tables`, change-log entity check; no purge of `stacks` logged.
- Engine and drivers: the `stacks` entity in the extension's engine and the Python driver; the web library loads stacks (`data/stacks.ts`, `data/library.ts`).
- `core/stacks.ts`: `collapseStacks` (R-25), `flattenEntries`, the underfilled rule (R-26), member order by `stack_key`.
- UI: `StackCard` and `stackCardHeight` (`07` §4.6), `StackSheet` (rename, reorder, Promote to collection, Unstack, Delete stack and items with confirmation), create by drag-and-hold and from a selection, add by drop, remove from the menu; the context menu with icons, shortcut hints and Tag (audit #15, C4); the batch bar's Create stack.
- Drag to collections (R-28): native drag sources and collection drop targets with the theme highlight, the toast with Undo (C6).
- Selection: ⌘/Ctrl-click and Shift-click on collection page rows (`ui/page/dnd/`), matching the library.
- Post stacks (R-27): the extension's image capture sets `stack_id` and upserts the post stack for X, Instagram and Threads posts (the enclosing post's permalink, else a post page URL); the canonical URL drops query and fragment and lower-cases the host.

**Out of scope:** dragging from a collection page to the sidebar (R-28); stacks on the Mac.

**Design notes:** ADR-0016. Promote, unstack and delete run in one engine transaction. A stack row whose members are all gone stays soft-deleted. The page tile for a collapsed stack in "Everything else" uses `StackCard`. Never write the word for the excluded image site in UI strings (`make exclusions`).

**Files:** `supabase/migrations/0028_stacks.sql`, `supabase/tests/{stacks,schema_rls,authz_rpc}.test.sql` (stacks cases), `extension/src/sync/merge.ts` (MAP_FIELDS), the extension's entity list and image-capture files, `tools/syncsim/client.py`, `tools/fixtures/{uuid-namespaces.json,sync-scenarios/schema.json,sync-scenarios/stack_two_devices.json}`, `web/src/core/stacks.ts`, `web/src/data/{stacks,library}.ts`, `web/src/ui/library/{drag,stacks}/**`, `web/src/ui/library/organize/{ItemContextMenu,BatchBar}.tsx`, `web/src/ui/page/dnd/**`, the dragged-card section of `web/src/styles.css`, `web/src/messages/en.json` (own prefixes), `web/e2e/web_stacks.spec.ts`.

**Acceptance:**
- `pgtap:stacks` — create and edit a stack and members through `apply_change`; another user's stack or item refused; select-own; soft delete; no purge of `stacks` logged, also after the Trash sweep; a purged item leaves the stack row.
- `scenario:stack_two_devices` (Python, TypeScript and Swift drivers) — two web devices stack and reorder concurrently and converge; a post stack created on two devices is one row; a Mac device pulls stacks and stacked items without error, edits a stacked item's tags, and every item and its `stack_id` survive.
- `vitest:stacks` — collapse only with two live members in view and no search or filter; underfilled stacks hidden; member order; flatten order for the overlay; Promote, Unstack and Delete write the expected rows.
- `vitest:drag_to_collection` — dragging a selected card carries the selection; dropping adds only non-members; Undo removes only those; the target's highlight uses the collection's accent.
- `vitest:post_stack` — canonical post URLs and handles for X, Instagram and Threads (permalink and page URL forms), the uuidv5 id of `<user_id>:<canonical URL>` (one stack per account and post), other pages untouched.
- `e2e:web_stacks` — drag one card onto another and hold: a stack of two appears; drop a third; open, rename and reorder; reload: kept; a search shows the three items; Unstack restores three cards; ⌘-click and Shift-click select in Grid and List; dragging two selected cards onto a sidebar collection adds them with Undo.

**Done when:** `make test-db`, `make test-sync`, `make test-apple-scenarios` (the Swift scenario), `make test-ext`, `make test-web`, `make test-web-e2e` and `make exclusions` pass.

---

### WP-10.25 — Notes as notebooks

**Goal:** Notes open as notebooks with the page editor's formatting, pictures and sketches, kept as Markdown the Mac shows, with untouched text never rewritten (F13; R-29 to R-33; ADR-0017).

**Spec refs:** LIB-17, LIB-09, SYS-03, TEST-41, TEST-18

**Depends on:** WP-10.20

**In scope:**
- `core/notes/markdown.ts`: parse `body_md` into blocks with their source; serialize changed blocks with SaverCore's markers and copy untouched ones byte for byte; single newlines as line breaks; `saver-asset:` images and `saver-sketch:` sketches; anything unknown kept as text. Fixture `tools/fixtures/note-format-cases.json` (markers for bold, italic, strike, code, lists, to-dos, headings, links) read by the web tests and by a SaverCore test of `NoteFormatting`.
- `ui/notebook/`: the editor (one Tiptap document; the page editor's slash menu, floating toolbar, shortcuts and drag handles, limited to R-30), the paper sheet (`07` §4.7), Expand (⌘⇧F), image paste and drop (upload as `note_image`, show from the display cache, a labelled placeholder when missing), the sketch block (R-33), the save state line (audit #49).
- The overlay: notes, quick notes, ideas and quotes open as notebooks in the main pane; other items edit their note in a compact editor in the details column with "Open as notebook"; `]` folds the details column; phone controls of audit #48.
- Migration `0030_note_assets.sql` (`07` §5).
- Conflicts keep both versions with the existing Keep and Combine.
- Reuse the page editor (`ui/page/editor/`) without changing how page text blocks store or render.

**Out of scope:** colors, highlights, callouts and captions in notes; Excalidraw in notes; the Mac's note editor.

**Design notes:** ADR-0017. Writes go through `account.editNote` after the note saver's pause. Asset ids in Markdown are stable; a sketch edit uploads a new PNG and JSON and rewrites its line. Drag handles: `@tiptap/extension-drag-handle-react` at the same 3.32.0 as the other Tiptap packages if it was published at least 14 days ago (verify at build time), else a small handle of our own.

**Files:** `supabase/migrations/0030_note_assets.sql`, `supabase/tests/note_assets.test.sql`, `web/src/core/notes/**`, `web/src/ui/notebook/**`, `web/src/ui/library/Overlay.tsx`, `web/src/ui/content/MediaPane.tsx`, `web/src/ui/library/organize/{NoteEditor,note_saver}.ts(x)`, `web/src/ui/page/editor/**`, the page-text sections of `web/src/styles.css`, `web/src/messages/en.json` (own prefixes), `tools/fixtures/{note-format-cases.json,sync-scenarios/note_markdown_mac.json}`, `apple/Packages/SaverCore/Tests/SaverCoreTests/NoteFormatFixtureTests.swift`, `web/e2e/{web_notebook,web_content}.spec.ts`, `web/package.json` (if the drag handle package is added).

**Acceptance:**
- `vitest:note_markdown` — every fixture case round-trips; a no-op open writes nothing; editing one block leaves every other block byte-identical; Mac-style plain text with single newlines keeps its lines; images and sketches parse and serialize; unknown syntax survives as text.
- `vitest:notebook_editor` — the slash menu offers only Markdown-backed blocks; shortcuts make headings, lists and to-dos; a pasted image uploads as `note_image` and inserts its reference; the save state shows Saving then Saved; a conflict shows both versions.
- `vitest:sketch_block` — strokes record and undo; Done uploads a PNG (`sketch`) and JSON (`sketch_data`) and writes the reference; editing writes new assets and rewrites only its line.
- `pgtap:note_assets` — the three roles are accepted in their buckets; other roles still refused.
- `scenario:note_markdown_mac` (Python, TypeScript and Swift drivers) — a web device writes a note with an image and a sketch reference; a Mac device edits another line; both edits arrive and the references are intact; concurrent edits keep both versions.
- `xctest:NoteFormatFixtureTests` — SaverCore's `NoteFormatting` produces the fixture's markers.
- `e2e:web_notebook` — open a quick note: it opens as a notebook; add a heading and a to-do with shortcuts, paste an image, draw and save a sketch, Expand and back; reload: all kept, and the item's `body_md` holds the expected Markdown.

**Done when:** `make test-db`, `make test-sync`, `make test-apple`, `make test-apple-scenarios`, `make test-web` and `make test-web-e2e` pass (with `web_content`).

---

### WP-10.26 — Auctions, the priority filter, urgency and alerts

**Goal:** Auctions is a top-level view with the Priority list as a filter, lots grow more urgent as they close, and ending-soon alerts reach the user in the tab, from the browser and by Web Push (F1, F10 countdown card, F15 push; R-34 to R-41, R-54; ADR-0015 §3).

**Spec refs:** SHOP-15, SHOP-10, SHOP-12, SHOP-05, TEST-39, TEST-29, TEST-25

**Depends on:** WP-10.20

**In scope:**
- `core/urgency.ts` and `ui/auctions/{Countdown,useEndingSoon}` (C14): levels, thresholds, countdown text, the per-row tick.
- `AuctionsView` (`07` §4.8): header with `Segmented` (C2) All lots · Priority (`?view=priority`); sections; one `LotRow` with fixed columns, hover, press, chevron (audit #42, #43, #45, #46); ended lots (audit #47, `ListingPanel`); the Priority view's tiers, max bid, moves (Motion `layout`) through the shown order; tier chips (audit #44); house badges muted (audit #12); tracked catalogs below.
- Alerts in the browser (R-38 to R-41): `AuctionAlerts` (mounted in `SignedIn` by WP-10.28) scheduling in the lock-holding tab every 15 s; dedupe in WebLocalDB (Dexie version 2, table `alerts`, key `<item>:<threshold>:<endsAtMs>`, pruned after 7 days); coalescing; toasts with Open or Show (C6); system notifications when the tab is hidden and push is off; "as of" for stale end times.
- `AlertSettings` (mounted in Settings by WP-10.29): the switch with the permission flow and denial text, scope (all lots or priority), push subscription when allowed.
- Web Push: migration `0029_push_alerts.sql` (`07` §5), Edge Function `supabase/functions/auction-alerts` (service role; reads due alerts, sends with VAPID, records sent, disables dead subscriptions), `web/src/sw/push.ts` (shows the notification with its tag; click opens or focuses the library at the lot), `scripts/vapid-keys.sh` writing `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` to `.env.local` and the functions' local env file (never printed), `VITE_VAPID_PUBLIC_KEY` for the web build.
- Update `e2e:web_auctions` (`#/auctions?view=priority`; house names as row labels, not `main h2`).

**Out of scope:** reminders rows on the web; any listing refresh from the web or the server; hosted cron and secrets (WP-10.30).

**Design notes:** The effective end time is `listingValues(...).endsAt` on the web and the reminders' rule on the server. The web push library for Deno is chosen at build time: `jsr:@negrel/webpush` (WebCrypto) or `npm:web-push`, an exact version at least 14 days old, recorded in progress notes. Chrome may show a generic notification for a push that shows none, so the service worker always shows one, tagged per lot; a visible tab then shows no toast for that alert (it knows push is on in this browser).

**Files:** `supabase/migrations/0029_push_alerts.sql`, `supabase/tests/{push_alerts,authz_rpc}.test.sql`, `supabase/functions/auction-alerts/**`, `scripts/vapid-keys.sh`, `web/src/core/urgency.ts`, `web/src/ui/{auctions,alerts}/**`, `web/src/ui/content/{ShoppingViews,TierPicker,ListingPanel,OpinionPanels}.tsx`, `web/src/ui/library/{HouseBadge,house,listing}.ts(x)`, `web/src/prefs/db.ts`, `web/src/sw/push.ts`, `web/src/styles/auctions.css`, `web/src/messages/en.json` (own prefixes), `web/e2e/{web_alerts,web_auctions}.spec.ts`.

**Acceptance:**
- `vitest:urgency` — level boundaries at exactly 24 h, 1 h and 10 min; countdown text in each level; `unknown` without an end; ended; the tick interval per level.
- `vitest:auction_alerts` — each threshold fires once per (lot, threshold, end time) across reloads; a changed end time fires again; a missed window is skipped after 15 min; coalescing; only the lock-holding tab schedules; no system notification while push is on in this browser; the priority scope; stale end times say "as of".
- `vitest:auctions_view` — sections and order by end time; ended at the bottom with "Final bid" and no tiers; the Priority view's tiers and moves use the shown order; fixed columns do not move when a lot is ranked.
- `pgtap:push_alerts` — subscribe and unsubscribe own rows only; RPC grants and authz cases; `auction_alerts_due` thresholds, the 15-minute window, smallest-threshold-only, dedupe, priority scope, trashed and ended lots excluded, `as_of`.
- `deno:auction-alerts` — payload text and tag; VAPID-signed request to a mock push service with test keys; 404 and 410 disable the subscription; sent alerts recorded; no secrets logged.
- `e2e:web_alerts` — with a seeded lot ending in 9 minutes and the alert switch on (notification permission granted by the test profile), a toast "ends in 10 minutes" appears once and not again after reload; the Auctions row shows the `now` color and a ticking countdown; the sidebar badge counts it.

**Done when:** `make test-db`, `make test-deno`, `make test-web` and `make test-web-e2e` pass (with the updated `web_auctions`).

---

### WP-10.27 — Collection looks: backgrounds, shaders, textures and faces

**Goal:** Collections can be customized fully (live backgrounds, textures, card faces per type, caption style, spacing), and their look follows them to Home cards and the sidebar (F3, F4 look, F8, F10, F14; R-42 to R-50; ADR-0015 §2).

**Spec refs:** LIB-14, LIB-13, TEST-43

**Depends on:** WP-10.20

**In scope:**
- First commit: `core/page/faces.ts` and the `PageStyle` additions (C9); `ui/look/identity.ts` and `ThemeSurface` with CSS fallbacks (C10).
- `core/page/style.ts`: validation of `backdrop.live`, `texture`, `card_faces`, `caption_style`, `spacing`; the new backdrops of R-45 and the `fine_grain` pattern; the live preset map (R-43).
- `ui/look/ShaderCanvas.tsx` over `@paper-design/shaders` 0.0.82: WebGL2 probe, budget of two (R-44), pause offscreen and hidden (the library's own observers on top of Paper's), pixel caps, reduced motion, CSS fallback, still frames rendered once and cached (32).
- `PageBackdrop` with the live layer and texture; `look.ts` spacing and texture variables.
- The Style panel (`07` §4.9): Background with Live and motion, Texture, Cards per kind with thumbnails, Captions, Spacing; the gallery in an `EdgeScroller` (C12, audit #40) with still frames and one live swatch on hover.
- `data/page_styles.ts`: one live read of every collection's page block of kind `page`, memoised by row identity, without re-rendering the library index (the WP-10.14 lesson).
- `collectionLook` (R-48) and the wash (R-49) for every collection, from the page style or the legacy seed.
- Notices: Paper Shaders' Apache-2.0 text and NOTICE line; the opensourceui backdrop data rows (MIT, already in the file).

**Out of scope:** the faces themselves (WP-10.22); Home and sidebar layouts (WP-10.21).

**Design notes:** `live` is a flag on a `gradient` backdrop so older builds draw the gradient (ADR-0015). Keep the e2e labels Customize, Paper and Polaroid. The shader chunk is imported lazily.

**Files:** `web/src/core/page/{style,faces}.ts`, `web/src/ui/page/{PageBackdrop,look}.ts(x)`, `web/src/ui/page/style/**`, `web/src/ui/page/inspector/StylePanel.tsx`, `web/src/ui/look/**`, `web/src/data/page_styles.ts`, `web/src/ui/settings/CollectionStyle.tsx`, the page-styles sections of `web/src/styles.css`, `web/package.json`, `pnpm-lock.yaml`, `web/THIRD_PARTY_NOTICES.md`, `web/src/messages/en.json` (own prefixes), `web/e2e/web_themes.spec.ts`.

**Acceptance:**
- `vitest:page_style_faces` — valid keys kept and invalid ones dropped; `live` only on gradients with a preset; an old-build normalization keeps the gradient; a patch of one key leaves the others (map write); faces validated per kind.
- `vitest:shader_canvas` — no WebGL2 gives the CSS gradient; reduced motion mounts with speed 0 and draws one frame; a third live request gets a still frame; hidden and offscreen pause; still frames are cached and reused.
- `vitest:collection_look` — accent and wash per R-48 for each backdrop kind, the legacy seed and no style; light and dark.
- `e2e:web_themes` — set a live gradient, a texture, polaroid images and glass captions in Customize; reload: kept; the page shows a canvas (or the CSS gradient where the test browser lacks WebGL2); with reduced motion emulated the canvas is still; the collection's Home card and selected sidebar row show its accent.

**Done when:** `make test-web`, `make test-web-e2e` and `make web-build` pass; the Paper chunk is not in the entry bundle (checked in the build output); the visual check (desktop, light and dark) is recorded.

---

### WP-10.28 — Web capture, synced preferences and the installable app

**Goal:** The web saves notes, links and files where the user is; personal settings follow the user between browsers; the library installs as an app with a service worker for push (F15; R-10, R-51 to R-53; ADR-0015 §4–6).

**Spec refs:** CAP-11, LIB-13, LIB-12, SYS-03, TEST-42, TEST-44

**Depends on:** WP-10.20

**In scope:**
- First commit: C6 (`notify` options) and C8 (`Prefs.display`, `homeSet`, `displayFor`, `setDisplay`, `useEverywhere`), C15 exports.
- Capture (R-51, `07` §4.10): `CaptureBar` (replaces the quick-note cell and keeps `data-quick-note` and its draft), window-wide paste and drop with the overlay, `data/capture.ts` writing items, assets (BlobStore) and collection membership in one engine transaction with `captured_by = 'web'`; link items queued for previews; feedback after the local commit only; offline drops kept.
- Synced preferences (R-52): migration `0027_web_prefs.sql`; `prefs/synced.ts` reading `user_settings.web_prefs` and writing per-key map writes; creating the `user_settings` row when missing; local-only keys; prefs migration from `view` and `density` to `display.default`; export and import unchanged.
- Notification toasts with an action (C6) through `notify`; mount `AuctionAlerts` (C14) in `SignedIn`.
- App: `web/public/manifest.webmanifest`, icons (192, 512, maskable 512, from the logo), theme-color metas, `web/src/sw/sw.ts` built to `/sw.js` (skipWaiting, claim, `import './push'`, notification clicks; no fetch handler), registration in production builds only, `InstallItem` (C15).

**Out of scope:** product or auction items from a link; offline caching in the service worker; the alert logic (WP-10.26).

**Design notes:** ADR-0015 §4–6. The service worker file must be same-origin and unhashed at `/sw.js`; the CSP needs no change (`worker-src 'self'`, `default-src 'self'` covers the manifest). Drafts keep the two-tier rule. The dev server on port 5176 must not register a service worker.

**Files:** `supabase/migrations/0027_web_prefs.sql`, `supabase/tests/web_prefs.test.sql`, `web/src/prefs/{prefs,theme,synced}.ts`, `web/src/ui/app/{SignedIn,context,InstallItem}.tsx`, `web/src/ui/capture/**`, `web/src/data/{drafts,capture}.ts`, `web/src/ui/library/organize/QuickNote.tsx`, `web/src/sw/sw.ts`, `web/src/main.tsx`, `web/index.html`, `web/public/{manifest.webmanifest,icons/**}`, `web/vite.config.ts`, `web/src/styles/capture.css`, `web/src/messages/en.json` (own prefixes), `tools/fixtures/sync-scenarios/web_prefs_two_browsers.json`, `web/e2e/{web_capture,web_app_shell}.spec.ts`.

**Acceptance:**
- `pgtap:web_prefs` — `web_prefs` merges per key by HLC; values over 16 KiB refused; select-own; other `user_settings` fields unaffected by a `web_prefs` write.
- `scenario:web_prefs_two_browsers` (Python, TypeScript and Swift drivers) — two web devices change different keys and both survive; the same key resolves to the newer write; a Mac device writes `reminder_default_lead_seconds` meanwhile and keeps it, and pulls the row without error.
- `vitest:synced_prefs` — synced and local keys; per-key writes; a remote change applies without a reload; migration of `view` and `density`; export and import.
- `vitest:web_capture` — a URL alone saves a bookmark at once; text starts a draft that ⌘↵ saves; images and files save with their original assets; inside a collection items join it; nothing reports success before the local commit; offline items wait and sync; capture never makes a product or auction.
- `vitest:pwa_manifest` — the manifest's fields and icons; the service worker has no fetch handler and imports the push module; registration only in production builds.
- `e2e:web_capture` — paste a URL on Home and in a collection, drop two images and a PDF, write and save a quick note: each appears where it was made with `captured_by = 'web'` on the server; the link gets its preview.
- `e2e:web_app_shell` — `/manifest.webmanifest` and `/sw.js` are served with the CSP; the worker registers on a production build; changing the theme in one browser profile reaches a second profile after sync.

**Done when:** `make test-db`, `make test-sync`, `make test-apple-scenarios`, `make test-web`, `make test-web-e2e` and `make web-build` pass.

---

### WP-10.29 — Whole-app polish

**Goal:** Every surface presses, moves and reads the same way, and the audit's polish findings are fixed (F9; R-55 to R-60; audit dispositions of `07` §4.12).

**Spec refs:** LIB-13, LIB-14, LIB-05

**Depends on:** WP-10.20

**In scope:**
- First commit: the tokens of `07` §3 (C1) and the kit contracts C2 to C5.
- Motion (R-55, audit #54): every transition in the files this WP owns on the tokens; a test that finds raw durations in `web/src` and lists them by owner (other tracks fix their own).
- Pressable and keycap (R-56, audit #55); `Segmented` (R-58); `IconSwap`; `Tip` with shortcut hints and the `title=` sweep in owned files (R-57, audit #32); menu icons and shortcuts (C4); toasts with actions (C5); a View Transitions crossfade for the theme toggle (audit #56).
- Collection pages: Escape closes the inspector from anywhere and focus moves in and back (audit #28); the inspector overlays the right gutter at wide widths or animates the reflow (audit #29); the row toolbar on header hover or focus only, the reserved header height and one "Layout ▾" picker (audit #31); placeholders hidden at rest (audit #37); tab empty states and per-tab header stats (audit #35); the dots separator quieter (audit #36); the board's own undo hidden or labelled and its toolbar not clipped at 390 px (audit #27, #39); the page card edge to edge on phones (audit #41); the page title's dot from `collectionLook` (audit #3); `CaptureBar` mounted in `PageHeader` (C15).
- Settings (audit #50–#52): browser-neutral copy, one segmented style with swatch rings and a slider value, a header divider on scroll; mount `AlertSettings` (C14); account menu with collision padding and a truncated email, and `InstallItem` (audit #6); the lock screen follows the theme (audit #57).
- The Home and library grain (R-46) on the main pane.

**Out of scope:** the other tracks' files (they fix their own `title=`, pressed states and durations).

**Design notes:** The tokens carry fallbacks in other tracks until this lands, so it is safe to merge in any order. Keep the e2e labels of `web_collection_page` and `web_board`.

**Files:** `web/src/ui/kit/**`, `web/src/ui/app/{toasts,screens}.tsx`, `web/src/ui/settings/{SettingsSheet,CutoutSettings,CutoutStatus}.tsx`, `web/src/ui/library/{SyncStatus,ConfirmDialog,SignOutDialog,AttentionPanel}.tsx`, `web/src/ui/page/{CollectionPage,PageHeader,TabsBar,RestSection,BlockList,InlineText,InsertMenu,MoveToRow,nav,rules,context,controller}.ts(x)`, `web/src/ui/page/{blocks,board}/**`, `web/src/ui/page/inspector/**` (not `StylePanel.tsx`), `web/src/ui/page/items/{LookControls,toolbar_fit}.ts(x)`, `web/src/lib/**`, the token, base, menu and collection-page sections of `web/src/styles.css`, `web/src/messages/en.json` (own prefixes), `web/e2e/{web_polish,web_collection_page,web_board}.spec.ts`.

**Acceptance:**
- `vitest:motion_tokens` — the tokens exist in light and dark; the owned files use no raw durations; the report lists the rest by file.
- `vitest:segmented` — radio semantics, arrow keys, Home and End, the sliding pill, reduced motion.
- `vitest:kit_press` — `pressable` and the keycap variant press and release; no transform under reduced motion; `IconSwap` announces its change.
- `vitest:no_native_titles` — no `title=` on interactive elements in the owned files; the list of the rest by owner.
- `vitest:inspector_escape` — Escape closes the inspector from the page, not while a popover is open; focus moves into the panel and back to its trigger.
- `vitest:toast_action` — a toast's action runs once and closes it; a keyed toast replaces the earlier one.
- `e2e:web_polish` — keyboard paths: ⌘K to search, Esc chain, Tab through the sidebar, Home and the Display bar; Escape closes the inspector; Settings shows no browser name in its keep-offline copy.
- `checklist:WEB-12` — the visual check of the round on desktop (1280, 1440 and 1920 px) in light and dark, and 390 px for breakage only, recorded with screenshots.

**Done when:** `make test-web` and `make test-web-e2e` pass (with `web_collection_page` and `web_board`) and `checklist:WEB-12` is recorded.

---

### WP-10.30 — Acceptance and release of round 11

**Goal:** The round is reviewed as a whole, accepted on the local stack and deployed (F16 authority: the main session deploys after verification).

**Spec refs:** LIB-13, LIB-16, LIB-17, SHOP-15, CAP-11, TEST-38, TEST-39, TEST-40, TEST-41, TEST-42, TEST-43, TEST-44

**Depends on:** WP-10.21, WP-10.22, WP-10.23, WP-10.24, WP-10.25, WP-10.26, WP-10.27, WP-10.28, WP-10.29

**In scope:** integration of the tracks in the order of the round's introduction; a whole-round code review and its fixes; the remaining raw durations and `title=` from the WP-10.29 reports; the Swift scenarios; the deploy: hosted migrations 0027–0030, the Edge Function `auction-alerts` with its secrets and Vault entries, the cron job, VAPID keys as hosted secrets, then the site; checklists.
- `checklist:WEB-13` — TEST-38 to TEST-44 on the local stack in Chrome and Firefox (desktop), with the Mac app pulling the same account.
- `checklist:WEB-14` — the hosted site after deploy: Home, a live collection backdrop, a capture, an alert by Web Push with the tab closed.

**Out of scope:** new features.

**Design notes:** Deploy order: migrations, then the Edge Function and its secrets, then the cron job, then the site (the site writes `web_prefs`, stacks and the note asset roles). Hosted changes need the user's go-ahead as F16 records; the main session runs them.

**Files:** `docs/dev-plan/{progress,20-acceptance-matrix}.md`, `web/README.md`, `supabase/functions/README.md`.

**Acceptance:** `checklist:WEB-13`, `checklist:WEB-14`; `make test`, `make lint`, `make exclusions` and `make coverage` pass.

**Done when:** deployed and both checklists recorded.

**Where the build differs from this plan (integration, 2026-11-08):**

- WP-10.21: `HomeFilter` is `'favorites' | Category | 'lots'` (R-03's Lots chip; lots are not a `Category`), so C7 consumers handle `lots`. Search matches are marked with the CSS Custom Highlight API (`::highlight(saver-search)`), not `mark` elements. `useRoute()` keeps one route for the app: a `go()` from any component reaches every hook (`vitest:route_shared`), which the stack tile and sheet rely on. Home's set control uses the kit's `Segmented` (C2).
- WP-10.22: a collection page tile uses a card face only when the page chose one for that kind or set a caption style; otherwise it keeps the page's own tile (bento, film, list and small variants). An unknown choice falls back to the Home face (R-47 reading).
- WP-10.23: the collection page's row strips keep their own virtualised strip, which takes drops, rather than `EdgeScroller` (C12).
- WP-10.24: a post stack's `name` stays empty and every client shows the handle from `source_url`, so a capture never overwrites a name the user gave. A stack collapses into one tile in Grid, Masonry and Justified; List and Film show its members one by one (`collapsesStacks`, `vitest:stack_layouts`). On a collection page, a stack collapses in "Everything else" only, as its top member's cell with two prints behind it and the count; a plain click opens the sheet (`vitest:page_items`).
- WP-10.25: the notebook's drag handle is our own (`ui/notebook/DragHandle.tsx`); `@tiptap/extension-drag-handle-react` needs Yjs collaboration packages as peers.
- WP-10.26: Web Push is RFC 8291/8292 on WebCrypto with no dependency. The function `auction-alerts` is called by pg_net with a shared secret and no JWT, so `supabase/config.toml` needs `[functions.auction-alerts] verify_jwt = false` (the user's go-ahead is needed: this session was not allowed to make the change).
- WP-10.27: the Customize styles live in `web/src/styles/looks.css` (track WP-10.27).
- WP-10.28: notification clicks are handled in WP-10.26's `sw/push.ts`; `sw.ts` adds none.
- WP-10.30: the raw durations and easings left by the tracks are on the tokens (R-55), each mapped to the nearest token; so R-49's 160 ms and R-50's 240 ms are `--dur` (200 ms), and R-22's 500 ms flip is `calc(var(--dur) * 2.5)`. `vitest:motion_tokens` and `vitest:no_native_titles` now fail on a finding in any track's file.

## Round 12: nested collections (ADR-0018, spec Rev 12)

One coder builds WP-10.31 → WP-10.36 in order. Hosted Supabase and Cloudflare are not touched; migrations 0031 and 0032 run on the local stack only.

### WP-10.31 — One hierarchy, any depth; captions and counts

**Goal:** Collections nest to any depth through one pure module, on the web and the server, and cards never show machine file names (ADR-0018 §1, §8).

**Spec refs:** LIB-18, LIB-05, LIB-13

**Depends on:** WP-10.30

**In scope:**
- `web/src/core/hierarchy.ts`: `buildHierarchy(collections, memberships): Hierarchy` exactly as ADR-0018 §1 (`has`, `get`, `parentOf`, `children`, `ancestors`, `descendants`, `subtree`, `path`, `depth`, `isAncestor`, `canNest`, `ordered`, `visible`, `homeIn`); cycle and missing-parent guard by visited set; no depth limit.
- `LibraryIndex` (`core/scope.ts`) builds it once; `children`, `inCollection` (any descendant), the ordered collections and `ui/library/counts.ts` read through it. No other file walks `parent_id` (`vitest:lint` gains a rule: `parent_id` read outside `core/hierarchy.ts`, `core/organize.ts` and `data/` fails).
- `core/organize.ts`: any depth; `OrganizeError('nesting_cycle')` replaces `nesting_too_deep` (message "A collection can't go inside itself."; `en.json` key renamed).
- Migration `supabase/migrations/0031_nested_collections.sql`: (a) `app_private.collection_nesting_error(p_uid, p_id, p_parent_id)` replaced: cycle check up the parent chain, depth ≤ 32 counting `p_id`'s subtree; (b) `app_private.collection_subtree(p_uid uuid, p_id uuid) returns setof uuid` (recursive CTE with a path array, live collections), `public.search`'s collection filter uses it; (c) `page_blocks.kind` check adds `'collection'`; (d) `collection_places.featured boolean` added to the table and to the entity spec's `write` list. Header comment cites ADR-0018.
- `tools/fixtures/collection-tree-cases.json`: trees with depth 4, a cycle, a missing parent, a deleted middle level; each case lists `ordered`, `descendants`, `canNest` answers. Read by `vitest:hierarchy`, `pgtap:nested_collections` and later `xctest:collection_tree`.
- `core/text.ts` `isMachineName(s)` and `displayTitle(item)` (ADR-0018 §8); every caption, card label, `aria-label`, tile caption and the overlay title use `displayTitle`; `data/capture.ts` writes `title: null` for a machine-named file.
- Home's strip count (`ui/home/CollectionStrip.tsx`) equals the sidebar's (`collectionCount`); reproduce the "0 items" first.

**Out of scope:** the sidebar UI, pages, the Mac.

**Design notes:** Ordering ties: `sort_key` bytewise, then id. `homeIn(item, root)`: among the item's live memberships inside `root`'s subtree, `root` itself first, else the one with the smallest depth, ties by `ordered()` position; a link's tag is shown only when it is not `root`. The server bound 32 is not mirrored in web code; a refused write shows the server's reason in the usual "Needs attention" path.

**Files:** `web/src/core/{hierarchy,hierarchy.test,scope,organize,text}.ts`, `web/src/ui/library/{counts,Card}.ts(x)`, `web/src/ui/page/items/Tile.tsx`, `web/src/ui/home/CollectionStrip.tsx`, `web/src/data/capture.ts`, `web/src/messages/en.json`, `web/src/lint.test.ts`, `supabase/migrations/0031_nested_collections.sql`, `supabase/tests/nested_collections.test.sql`, `tools/fixtures/collection-tree-cases.json`.

**Acceptance:** `vitest:hierarchy` (fixture cases; 1 000-node chain, no stack overflow; cycle members are roots), `vitest:organize_nesting` (depth 3 create and move; cycle refused), `vitest:machine_names` (sha256 with and without extension, UUID, "IMG_1234.jpg" kept, "Bathroom sink" kept; capture writes null), `vitest:strip_counts` (strip count = sidebar count at depths 1–3), `pgtap:nested_collections` (fixture cases; cycle and depth 33 refused with their reasons; cross-nest A↔B from two devices: one applied, one refused; search inside a root finds a depth-3 item; `featured` round-trips; kind `collection` accepted).

**Done when:** the evidence passes and `make test-web`, `make test-db` and `make coverage` pass.

### WP-10.32 — Sidebar tree and breadcrumbs

**Goal:** The sidebar shows the tree and nests by drag with Undo; each page shows its path (ADR-0018 §2, §6).

**Spec refs:** LIB-18, LIB-13

**Depends on:** WP-10.31

**In scope:** `Sidebar.tsx` renders `hierarchy.ordered()` with a 12 px indent per level (visual cap 6), a chevron for collections with live children, expanded ids in `localStorage` `saver.sidebar.expanded` (try/catch; default expanded; opening a page expands its ancestors); drag a collection onto a row (nest), between rows (reorder, take that row's parent), onto the "Collections" header (un-nest); refused drops write nothing; toast with Undo restoring `parent_id` and `sort_key`; context menu "Move to…" (tree picker, self and descendants disabled), "Move out of <parent>", "New subcollection"; keyboard: ←/→ fold and unfold, Enter opens. `PageHeader.tsx` breadcrumbs from `hierarchy.path`, middle levels in a "…" menu past 3 links. `CollectionsView.tsx` lists the tree too.

**Out of scope:** page content; the Mac.

**Design notes:** Dragging an item (not a collection) onto a row keeps today's "add to collection". A collection drag and an item drag use different `dataTransfer` types (`application/x-saver-collection`, existing item type), so a drop target can tell them apart.

**Files:** `web/src/ui/library/{Sidebar,sidebar_tree.test}.tsx`, `web/src/ui/page/PageHeader.tsx`, `web/src/ui/views/CollectionsView.tsx`, `web/src/messages/en.json`, `web/e2e/web_nested_sidebar.spec.ts`.

**Acceptance:** `vitest:sidebar_tree` (indent by depth, chevron state remembered and survives storage throwing, refused drop writes nothing, Undo restores parent and order, breadcrumbs collapse), `e2e:web_nested_sidebar` (drag Bathroom into Apartment and Sink into Bathroom, fold, Undo, Redo, un-nest by the header, breadcrumbs open each level).

**Done when:** the evidence passes and `make test-web`, `make test-web-e2e` pass.

### WP-10.33 — The parent page: read down, collection cards

**Goal:** A parent's page reads its subcollections down, grouped by child, and holds cards of its children (ADR-0018 §3, §4).

**Spec refs:** LIB-18, LIB-14

**Depends on:** WP-10.31

**In scope:** page props `read_down: 'grouped' | 'off'` (absent = grouped) and `children_strip: boolean` (absent = true) in `core/page/style.ts` (or `model.ts` page props) with read validation; a pure `core/page/read_down.ts` `export function readDownSections(page: string, h: Hierarchy, index: LibraryIndex, places: PlaceIndex): { childId: string; items: { itemId: string; homeId: string }[] }[]` (direct children in sibling order, each child's subtree items in the child page's place order, each item once, items that are direct members of the page excluded); section headings link to the child; block kind `collection` in `core/page/model.ts` with props `{collection_id, size}` (unknown or non-descendant collection: draws nothing); `ui/page/blocks/CollectionBlock.tsx` reusing `CollectionStrip`'s card; the derived children strip; `/` menu and "+ Add" item "Collection card"; dropping a sidebar collection on the page inserts a block; Customize › Page switch "Show items from subcollections". The flat "items of children mixed in" view is removed from the page (library views keep descendants in their scope).

**Out of scope:** featured links (WP-10.34).

**Design notes:** Sections are read-only for arrangement: a card in a section can be opened, selected and dragged out (WP-10.34 turns a drop in a parent row into a featured link; until then the drop is refused).

**Files:** `web/src/core/page/{read_down,read_down.test,model,style}.ts`, `web/src/ui/page/{CollectionPage,PageHeader}.tsx`, `web/src/ui/page/blocks/CollectionBlock.tsx`, `web/src/ui/page/inspector/StylePanel.tsx`, `web/src/messages/en.json`, `web/e2e/web_nested_page.spec.ts`.

**Acceptance:** `vitest:read_down` (depth 3 grouping, order follows the child's page, an item in two children shows once under the first, direct members excluded, `off` shows none), `vitest:collection_block` (renders, opens, hides for a deleted or moved-out collection and returns), `e2e:web_nested_page` (Apartment shows Bathroom's card and its items under a Bathroom heading; turning read-down off hides them; Bathroom's own page is unchanged).

**Done when:** the evidence passes and `make test-web`, `make test-web-e2e` pass.

### WP-10.34 — Featured links

**Goal:** Any descendant's item can be featured on an ancestor's page as a link, never a copy or a membership (ADR-0018 §5).

**Spec refs:** LIB-18, LIB-14, SYS-03

**Depends on:** WP-10.33

**In scope:** `core/page/featured.ts`: `export function featuredOn(page: string, h: Hierarchy, index: LibraryIndex, places: PlaceIndex): { itemId: string; homeId: string; placeId: string }[]` (the show rule of ADR-0018 §5) and the writes `featureItems(pageId, itemIds, blockId?: string | null)` (place `uuid_v5(NS_COLLECTION_PLACE, '<page>:<item>')`, `featured: true`, `block_id`, `sort_key` after the row's last) and `unfeatureItems(pageId, itemIds)` (`featured: null`), each one undo step; "Remove from collection" also writes `featured: null`; links placed in rows and "Everything else" like members; the card's home tag (`ui/page/items/HomeTag.tsx`, opens the home page); context menu "Remove from page", "Open in <home>", the item's own actions; Delete/Backspace on a mixed selection: members leave the collection, links leave the page, nothing is trashed; selection bar and context menu on a child page "Feature on ▸ <each ancestor>"; "+ Add › Feature from subcollections…" picker; a drop from a read-down section into a parent row features the item there.

**Out of scope:** featuring items from outside the subtree; links on Home.

**Design notes:** A link is selected, dragged and opened as its item; drag onto a sidebar collection adds a membership as for any item. Old web builds and the Mac ignore `featured`.

**Files:** `web/src/core/page/{featured,featured.test}.ts`, `web/src/data/page_rows.ts`, `web/src/ui/page/{CollectionPage}.tsx`, `web/src/ui/page/items/{Tile,HomeTag}.tsx`, the page's context menu and selection bar, `web/src/messages/en.json`, `web/e2e/web_featured_links.spec.ts`, `tools/syncsim/` scenario `featured_link_mac`.

**Acceptance:** `vitest:featured_links` (show rule: dormant when the item leaves the subtree, the child moves out, or the item is trashed, and back when it returns; moves to another descendant retag; a direct member shows once; Remove from page and Delete never change memberships or trash; removing a member clears `featured`), `e2e:web_featured_links` (feature a Sink item into Apartment's "Purchase list" row, tag reads "Sink", drag it within the page, Remove from page leaves it in Sink, Trash and restore), `scenario:featured_link_mac` (a featured link and a depth-3 tree written by the web; the Swift driver pulls, edits the item and its membership on the Mac; no row lost, the web still shows the link).

**Done when:** the evidence passes and `make test-web`, `make test-web-e2e`, `make test-sync` pass.

### WP-10.35 — A cover without an item

**Goal:** A page cover can be uploaded from a file without making a save (ADR-0018 §7).

**Spec refs:** LIB-14, LIB-18, SYS-03

**Depends on:** WP-10.31

**In scope:** migration `supabase/migrations/0032_collection_media.sql`: table `collection_media` (ADR-0018 §7 shape), RLS select own, entity spec (create/write/refs/delete), `pull_entities` after `page_blocks`, `account_tables`, `storage_gc_candidates` skipping objects named by a live or < 30-day-deleted row, `storage_gc_done` setting such rows `pending_upload`; the extension engine's entity list gains `collection_media` (web only reads and writes it); page prop `cover_media` (uuid) with `cover`/`cover_media` mutually exclusive in one `block_props` write; `CoverPicker.tsx` tab "Upload" and a file drop or paste on the cover band (image MIME only, ≤ 50 MiB, else refused with its name); hash, write the row `pending_upload`, upload through the BlobStore to `originals/{user_id}/{sha256}`, write `uploaded`; `AssetImage` gains a `media` source (signed URL as for assets); replacing or removing soft-deletes the old row; Undo restores it.

**Out of scope:** media for other uses (the `role` set stays `cover`); Mac display.

**Design notes:** Not an `assets` row: SaverCore's `Asset.itemId` is required, so an item-less asset would break every Mac pull. The bytes are content-addressed, so a cover that is also an item's picture shares one object; GC keeps it while either row names it.

**Files:** `supabase/migrations/0032_collection_media.sql`, `supabase/tests/collection_media.test.sql`, `extension/src/sync/{engine,db}.ts`, `web/src/core/page/style.ts`, `web/src/ui/page/style/{CoverPicker,images}.tsx`, `web/src/ui/page/PageHeader.tsx`, `web/src/ui/library/media.tsx`, `web/src/messages/en.json`, `web/e2e/web_cover_upload.spec.ts`.

**Acceptance:** `pgtap:collection_media` (RLS; create-only fields; path and bucket checks; GC skips live and recently deleted rows, collects a 31-day-deleted row's object unless an asset names it; `storage_gc_done` re-arms; account purge removes rows), `vitest:cover_upload` (exclusive props, refused file types and sizes, one undo step, Undo restores the old cover), `e2e:web_cover_upload` (upload a file as Apartment's cover; no new item appears anywhere; a second browser shows the cover), `scenario:collection_media_mac` (the Swift driver pulls a page with a `collection_media` row and loses nothing).

**Done when:** the evidence passes and `make test-db`, `make test-web`, `make test-web-e2e`, `make test-sync` pass.

### WP-10.36 — The Mac reads the tree; acceptance of round 12

**Goal:** SaverCore lists and filters any depth with the web's rule; the round is accepted on the local stack (ADR-0018 §1).

**Spec refs:** LIB-18, SYS-03, TEST-45

**Depends on:** WP-10.32, WP-10.34, WP-10.35

**In scope:** SaverCore `LibraryQuery.orderedCollections` depth-first over the whole tree with a `depth` per entry and the same cycle guard; "in a collection" reads descendants; `LibraryExporter` keeps `parentId`/`parentName` (unchanged shape); SaverCore's creation guard unchanged (one level from the Mac); `checklist:WEB-15`.
- `checklist:WEB-15` — TEST-45 on the local stack in Chrome, with the Mac app pulling the same account.

**Out of scope:** new Mac screens; deploy (waits for the user's go-ahead).

**Design notes:** Data was already safe before this WP; it only stops old-style hiding of grandchildren in the Mac's lists.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Library/LibraryQuery.swift`, `apple/Packages/SaverCore/Tests/SaverCoreTests/CollectionTreeTests.swift`, `docs/dev-plan/{progress,20-acceptance-matrix}.md`.

**Acceptance:** `xctest:collection_tree` (reads `tools/fixtures/collection-tree-cases.json`; same `ordered` and `descendants` as the web), `scenario:nested_collections_mac` (a depth-3 tree from the web: the Mac lists all three levels and keeps every row after its own edits), `checklist:WEB-15`; `make test`, `make lint`, `make exclusions` and `make coverage` pass.

**Done when:** the evidence passes and the checklist is recorded.

## Feedback 2026-11-08 batch 3: Auctions, link pictures, pins (B1, B3, B4 first half)

### WP-10.37 — Auctions layouts and quick actions, link pictures and logos, pins only in collections

**Goal:** Auctions is always in priority order, has the library's layouts with big countdown cards, and a right-click menu of quick actions; saved pages show their preview image or their site's logo, and links saved before link-preview was deployed get their pictures; Pin leaves the feed and stays in collection pages (`docs/feedback/2026-11-08-batch-3.md` B1, B3, B4 first half).

**Spec refs:** SHOP-10, SHOP-12, LIB-12, LIB-15, LIB-13

**Depends on:** WP-10.12, WP-10.23, WP-10.26

**In scope:**
- Auctions (B1): no "All lots / Priority" switch; one order (`ui/auctions/groups.ts`): tiers S, A, B, C, then the open lots not ranked ("Ending soon" within a day, then "Later"), then "Ended" folded, then tracked catalogs. The Display bar with view key `auctions` (Grid, Masonry, Justified, List; no Sort, Film or date stamps); Auctions starts on a Grid of countdown cards (`VIEW_DEFAULTS.auctions` in `prefs.ts`) until it or the library default says otherwise. List is the table (`LotRow`, moves within a tier). Right-click or long press on a lot opens the library's item menu with Open the listing and Set priority (`LotMenu.tsx`); Move to Trash offers Undo everywhere that menu is used (`organize/trash.ts`).
- Link pictures (B3): a page without a preview image shows its site's icon in a tile on a panel in its theme color (`faces/Logo.tsx`, `logoOf` in `faces/layout.ts`); a placard of words only when neither is known. The preview queue (`core/previews.ts`) treats a 404 as the function missing (passing, service-wide), never runs two lookups of one site at once, asks at most 120 lookups an hour per tab, and asks once more for a link checked before `RECHECK_BEFORE` (2026-11-08T17:30Z, when link-preview reached the hosted project) that found nothing. The extension's link-for-later path no longer checks a link on a 404.
- Pins (B4): `organize/pins.ts` (`PinsContext`): Pin, Unpin, the P key and the pin mark show on a collection page only, with the page's pinned items above it (`PinnedStrip` with `collectionId`); Home has no pinned strip. Favorite is unchanged. Existing pins keep their data and order.

**Out of scope:** B2 (sidebar header), B4's collection tag on cards (WP-10.31–10.34), B5 (WP-10.38); server-side reads of listing sites (Amazon bookmarks still need the extension with access to the site).

**Design notes:** The user's instruction supersedes LIB-12 Rev 11 ("pins show on Home") and the WP-10.26 "All lots · Priority" switch. `#/auctions?view=priority` and `#/plan` still open Auctions.

**Files:** `web/src/ui/auctions/{AuctionsView,LotMenu}.tsx`, `web/src/ui/auctions/groups.ts`, `web/src/ui/display/{DisplayBar,DisplayPanel,LayoutTiles}.tsx`, `web/src/ui/display/settings.ts`, `web/src/prefs/prefs.ts`, `web/src/ui/route.ts`, `web/src/ui/faces/{Logo,Picture}.tsx`, `web/src/ui/faces/layout.ts`, `web/src/core/previews.ts`, `extension/src/background/link_preview.ts`, `web/src/ui/library/organize/{pins,trash}.ts`, the pin call sites (`Card`, `CardHoverBar`, `ItemContextMenu`, `ItemActions`, `BatchBar`, `shortcuts`, `ListView`, `PinnedStrip`, `LibraryScreen`, `home/feed.ts`), `web/src/styles/{faces,auctions,layout}.css`, `web/src/messages/en.json`.

**Acceptance:** `vitest:auction_groups`, `vitest:link_logo`; the suites this WP changes, owned by earlier WPs, pass again: auctions_view, display_panel, prefs, preview_queue, link_preview_save, card_hover, shortcuts, item_context_menu, home_route, home_feed (vitest) and web_auctions, web_home, web_organize (e2e); `make test-web`, `make lint`, `make coverage` pass.

**Done when:** the evidence passes on the local stack. Hosted: the site needs a new deploy for the web changes; link-preview itself is unchanged.

### WP-10.39 — Page metadata for product and auction links, no repeat lookups

**Goal:** Saved Amazon, auction and other product links get their pictures, logos and descriptions from their page metadata, and no lookup is ever made for what an item already has (user direction 2026-11-08: "yes. and any other seo it can find. Create a check if we already have it before to not have pointless api calls").

**Spec refs:** LIB-15, SHOP-01, DEC-06

**Depends on:** WP-10.37

**In scope:**
- `link-preview` reads listing hosts (`checkUrl(..., { listingHosts: true })`; `fetch-url` and the Claude functions keep refusing them) for the head's page metadata: Open Graph and Twitter image, title, description and site name; the icons; the theme color; the canonical URL; JSON-LD's name (before `<title>`), brand and image (after Open Graph and Twitter). Never a price, a bid, an offer, stock or an end time (`parse.ts readJsonLd` reads no offers; the head reader stops at `<body>`). The reply adds `brand`.
- With `item_id`, the function reads the caller's own `items` and `assets` rows: an item with a picture, an icon and a description fetches nothing (`skipped: true`); a picture or an icon it has is not fetched again.
- Web queue (`core/previews.ts`): listing links are no longer refused; an item with everything is checked without a call (`hasEverything`); one page answers its other items (this session's replies by `pageKey`, else a checked item of the same page with `server_fetch` assets); requests carry `item_id` (not "Refresh preview"); listing links checked with nothing before `LISTING_RECHECK_BEFORE` (2026-11-10) are asked once more, within the bounded queue (two at a time, one per site, 120 an hour).
- Extension (`background/link_preview.ts`): `saveLink` and the backfill skip an item with everything and mark it checked; server calls carry `item_id`.
- Docs: the product rule in `docs/agent-brief.md`, `05-listing-refresh.md`, the ADR-0013 amendment and LIB-15's text say what is and is not fetched.

**Out of scope:** listing values from the server (05 stays device-only); reading JSON-LD in the page body; a server-side cache table.

**Design notes:** The function never trusts the client's word for what the item has: it reads the rows itself with the caller's token, so a wrong `item_id` can only make it fetch more, never less than an honest one (an id that is not a UUID is ignored). Several items of one page share one lookup on the client, where the rows already are, rather than in a server cache. `LISTING_RECHECK_BEFORE` is a date, not a flag, so the once-more ask needs no schema change; a tab never asks one item twice whatever its clock says.

**Files:** `supabase/functions/fetch-url/{policy,handler}.ts`, `supabase/functions/link-preview/{handler,parse,test_pages,listing_test,index_test,parse_test}.ts`, `web/src/core/previews.ts`, `web/src/core/previews.test.ts`, `extension/src/background/link_preview.ts`, `extension/src/background/link_preview_save.test.ts`, `docs/agent-brief.md`, `docs/dev-plan/05-listing-refresh.md`, `docs/adr/0013-collection-pages-and-link-previews.md`, `capture-extension-product-notes.md` (LIB-15).

**Acceptance:** `doc:docs/dev-plan/05-listing-refresh.md#page-metadata` (what is and is not fetched); link-preview's Deno tests (`listing_test.ts`: product and auction fixtures, no listing values in the reply, the private-address redirect, the policy option, JSON-LD, the server skip); the queue's and the extension's skip tests in `previews.test.ts` and `link_preview_save.test.ts`; `make test-web`, `make test-deno`, `make coverage` pass.

**Done when:** the evidence passes locally. Deploy: the Edge Function `link-preview` (it imports `fetch-url/policy.ts` and `fetch-url/handler.ts`, unchanged for `fetch-url` itself), the web site, and a new extension build.

## Round 13: AI titles (ADR-0019, feedback 2026-11-08 batch 3 B5)

### WP-10.38 — AI titles and metadata for saved items

**Goal:** Each saved image, snip, product and auction item gets a short, fixed human title read from its picture and text ("Ink Poem", "Brass Restroom Sign", "Rainfall Shower System"), with sizes and similar facts moved into structured metadata, while the saved title stays as it was and a title the user types always wins (ADR-0019).

**Spec refs:** LIB-10, TEST-22, SYS-03

**Depends on:** WP-6.4, WP-10.18

**In scope:**
- Migration `supabase/migrations/0033_ai_titles.sql`: `item_attributes.ai_title`, `ai_facts`, `ai_basis`, `ai_model`, `ai_named_at` (server-written, not client-writable); `assistant_calls.mode` adds `title`; job kind and pgmq queue `title`; `app_private.ai_title_settings.since`; the sweep `enqueue_ai_titles` (and its per-user form for `test_run_cron`), `ai_titles_tick` with cron `saver-ai-titles` (pg_net to the function, Vault `ai_titles_url`, `ai_titles_secret`); `job_claim` with the title queue and its deferrals (image uploading, no image yet, daily cap of 500, a monthly title budget of its own), reading on past deferred messages; `job_inputs` and `job_output` for title jobs; worker RPCs `ai_title_complete`, `ai_title_fail`, `ai_titles_backfill` (service role).
- Edge Function `supabase/functions/assistant-title/` (`claude-haiku-5-5`, effort low, JSON schema; thumbnail or an original of at most 4 MiB; retry and refusal rules; shared secret; no key means 503 and no claim).
- Web: `web/src/core/ai_title.ts` (the display rule, `withAiNames`), the library reads `item_attributes`, local search keeps the saved title's words, `ui/library/AiName.tsx` in the overlay (mark, chips, saved title, Undo, Edit, Use); `aiName.*` strings; an "AI names" section in `styles.css`.
- `tools/fixtures/ai-title-cases.json`; the sync scenario drivers learn title job outputs and the `enqueue_ai_titles` cron name.

**Out of scope:** the Mac and the extension showing AI titles (they ignore the new columns; the fixture is ready); a "name again" action; deploy (steps in progress.md).

**Design notes:** ADR-0019. One job per item (`input_key` `title:v1`), so one model call per item. A title the user typed differs from `ai_basis`, so the display rule needs no merge rule of its own. The function uses the service role only through worker RPCs that take the user from the job row.

**Files:** `supabase/migrations/0033_ai_titles.sql`, `supabase/tests/{ai_titles,authz_rpc,schema_rls}.test.sql`, `supabase/seed.sql`, `supabase/config.toml`, `supabase/functions/assistant-title/*`, `supabase/functions/README.md`, `web/src/core/ai_title{,.test}.ts`, `web/src/data/{library.ts,ai_title_library.test.tsx}`, `web/src/core/scope.ts`, `web/src/ui/library/{AiName.tsx,ai_name_panel.test.tsx,Overlay.tsx}`, `web/src/messages/en.json`, `web/src/styles.css`, `tools/fixtures/{ai-title-cases.json,sync-scenarios/*}`, `tools/syncsim/worker.py`, `extension/src/sync/testing/worker.ts`, `docs/adr/0019-ai-titles.md`.

**Acceptance:** `pgtap:ai_titles`, `deno:assistant-title` (Claude and the store are fakes), `vitest:ai_title` (every case of `tools/fixtures/ai-title-cases.json`), `vitest:ai_name_panel`, `vitest:ai_title_library`, `scenario:ai_title_user_edit_wins` (Python and TypeScript drivers), `doc:docs/adr/0019-ai-titles.md`; `make test-db`, `make test-deno`, `make test-web`, `make test-sync`, `make lint` and `make coverage` pass.

**Done when:** the evidence passes on the local stack; hosted deploy waits for the user's go-ahead.

## Signup gate (user direction 2026-11-09)

### WP-10.41 — Only the owner's Google account signs in; a Salty Spitoon gate

**Goal:** The site's address is shared as a joke, so only the owner's Google accounts may get a Saver account. The signed-out landing is a full-screen joke door, "The Salty Spitoon": the bouncer asks "How tough are you?", and only the right answer leads on to Google sign-in. The server refuses to create an account for any other email, and that visitor is sent to the same video as a wrong answer.

**Spec refs:** SYS-02

**Depends on:** WP-10.3

**In scope:**
- Migration `supabase/migrations/0034_signup_gate.sql`: `app_private.signup_allowlist` (an exact address or a domain, lower case; RLS on, no grants) and `app_private.before_user_created_hook(event jsonb)` for Supabase Auth's before-user-created hook: `{}` when the email or the domain after its last `@` is listed, else `{"error": {"http_code": 403, "message": "not_a_cool_guy"}}`. SECURITY DEFINER, empty search_path; EXECUTE and USAGE on `app_private` for `supabase_auth_admin` only.
- `supabase/config.toml`: `[auth.hook.before_user_created]` with the hook's URI, `enabled = false` on the local stack (the suites create users at many test domains, so the local allowlist stays empty).
- Web: `ui/app/SaltySpitoon.tsx` (+ `styles/gate.css`) is the signed-out landing: the four-panel picture `assets/gate/salty-spitoon-bouncer.png` cropped by `background-position` (glaring, talking, impressed) and covering the screen; the line typed out RPG style while the bouncer glares and talks by turns (whole at once under reduced motion); an RPG dialog box with a blinking caret where Enter submits. "balls" (trimmed, any case) shows the impressed panel for 1.2 s, then starts Google sign-in; any other answer goes to `https://www.youtube.com/watch?v=dQw4w9WgXcQ`. `data/session.ts` turns a redirect whose `error_description` (query or fragment) carries `not_a_cool_guy` into `SignupRefused`, and `App.tsx` sends that to the same video. Other sign-in errors still show the sign-in screen with its error. Against a local stack the door has a "Local test account" button that opens the email and password sign-in (dev and e2e). Strings `gate.*`.

**Out of scope:** seeding the hosted allowlist and turning the hook on in the hosted project (the user does both; steps below); the extension and the Apple apps (they show their generic sign-in error for the refusal); removing existing users.

**Design notes:** The word is a joke, not security: it ships in the bundle. The hook is the lock. A before-user-created hook runs only when Auth is about to insert a new `auth.users` row, so an account that already exists signs in as before. Auth returns the hook's message as the redirect's `error_description` (query, and again in the fragment). With the hook on and the table empty, nobody new gets in. Hosted steps (user), after `0034` is applied: (1) in the SQL editor, `insert into app_private.signup_allowlist (entry, note) values ('owner@example.com', 'owner'), ('dev@example.com', 'owner') on conflict (entry) do nothing;` (no domains); (2) Authentication > Hooks > Add hook > Before User Created: hook type Postgres, schema `app_private`, function `before_user_created_hook` (URI `pg-functions://postgres/app_private/before_user_created_hook`), enabled. Do not run `supabase config push`.

**Files:** `supabase/migrations/0034_signup_gate.sql`, `supabase/tests/{signup_gate,schema_rls}.test.sql`, `supabase/config.toml`, `web/src/data/{session.ts,web_session.test.ts}`, `web/src/ui/app/{App.tsx,SaltySpitoon.tsx,salty_spitoon.test.tsx}`, `web/src/styles/gate.css`, `web/src/assets/gate/salty-spitoon-bouncer.png`, `web/src/messages/en.json`, `web/e2e/{web_signup_gate.spec.ts,web_shell.spec.ts,harness.ts}`.

**Acceptance:** `pgtap:signup_gate` (allowed email, allowed domain, refused email, lookalikes, grants), `vitest:web_session` (the refusal mapping), `vitest:salty_spitoon` (typing and panels, the answer, the video, the local way in), `e2e:web_signup_gate` (the door, "balls" to Google, a wrong answer and a refused account to the video, other errors unchanged, the local way in); `make test-db`, `make test-web`, `make test-sync`, `make lint` and `make coverage` pass.

**Done when:** the evidence passes on the local stack; the hosted allowlist rows and hook setting wait for the user.

### WP-10.42 — The website card

**Goal:** Saved websites look like the websites they are (user, 2026-11-11: "Our saved websites needs a massive improvement … so much SEO / metadata we're just not using … a nice card that shows the website"). Links get a new Home face, `site`, that picks one of seven looks from the metadata link-preview and the extension already store, with display titles cleaned of noise.

**Spec refs:** LIB-05, LIB-15, R-18, R-47

**Depends on:** WP-10.22, WP-10.37, WP-10.39

**In scope:**
- `web/src/core/page/faces.ts`: face id `site`, first in `FACES.link`, `HOME_FACES.link = 'site'`; the placard and the other link faces stay choosable per collection. String `customize.face.site`.
- `web/src/ui/faces/site_layout.ts` (pure): `cleanTitle`, `tidyDescription`, `kindFromUrl`, `pageKind`, `palette`, `chooseLook`, `siteParts` (parts and height for a width, a box, and the note snippet). `ui/faces/Site.tsx` draws the looks; `layout.ts` wraps them as a `FaceLayout` (`site` parts, bar over the panel's foot, flips to the placard back).
- Design: `07` §4.5 "Website card".

**Out of scope:** the Mac and iPhone cards; new stored metadata (WP-10.43); AI titles for websites (WP-10.44).

**Design notes:** Nothing new is stored: the card reads `source_description`, `source_site_name`, `source_theme_color` and the `screenshot`, `preview` and `icon` assets (WP-10.12, WP-10.37). Title cleaning is display only; `items.title` and the search keep the saved text. Heights stay known before images load: every block has a fixed height and clamps to it (`vitest:site_face` sums the drawn parts).

**Files:** `web/src/core/page/{faces.ts,page_style_faces.test.ts}`, `web/src/ui/faces/{site_layout.ts,Site.tsx,site_face.test.tsx,layout.ts,index.tsx,card_faces.test.tsx,link_logo.test.tsx,note_snippet.test.tsx}`, `web/src/ui/library/{catalog_card.test.tsx,library_view.test.ts}`, `web/src/messages/en.json`, `web/e2e/{web_card_faces,web_link_preview}.spec.ts`, `docs/dev-plan/07-web-library-design.md`.

**Acceptance:** `vitest:site_face` (titles, descriptions, kinds, looks, colors, every look's parts adding up to its counted height with and without a note, boxes, running time), the updated face tests (and the two e2e specs that show a link's face, updated); `make test-web`, `make lint` and `make coverage` pass.

**Done when:** the evidence passes on the local stack.


### WP-10.44 — AI titles for saved web pages

**Goal:** The website card shows a clean name and a plain one-line summary for every saved web page (user, 2026-11-11: "We can use an AI pass to format everything in the format we need it"; 2026-11-12: "just a claude haiku model"). The title job of WP-10.38 also names bookmarks, links, articles and videos, with the same model (`claude-haiku-5-5`) and caps.

**Spec refs:** LIB-15, R-47

**Depends on:** WP-10.38, WP-10.42

**In scope:**
- Migration `0035_ai_titles_websites.sql`: `ai_title_types()` adds `bookmark`, `link`, `article`, `video`; index `items_ai_title_web_idx`; `ai_title_image` also offers the share picture (role `preview`, preferred after a thumbnail); `ai_title_defer` holds a web page saved in the last 30 minutes until its preview was looked up (`preview_checked_at`); `job_inputs` hands over a web page's address.
- `supabase/functions/assistant-title`: web-page rules in the prompt (the page's own name, a homepage by its site or person, its own case, up to ten words, a summary in `facts.summary`); schema field `facts.summary`; `cleanTitle(raw, ownCase)` and `validResult(value, type)` keep a web page's case and summary.
- Web: `AiFacts.summary`; the website card shows the AI name, its summary in place of the stored description, and the saved title's tagline when there is no summary.

**Out of scope:** naming web pages saved before the sweep's start (run `ai_titles_backfill`); notes and files; the Mac and iPhone cards.

**Design notes:** Additive only: 0033's functions are redefined, its index kept, and `ai_title_settings.since` is not moved, so no old item is named without a backfill. The summary lives in `ai_facts` (an object already), so no column, entity spec or client store changes. A name the user typed still wins (`ai_basis`, TEST-22), and Undo turns the summary off with the name.

**Files:** `supabase/migrations/0035_ai_titles_websites.sql`, `supabase/tests/ai_titles_websites.test.sql`, `supabase/functions/assistant-title/{handler.ts,prompt.ts,schema.json,store.ts,index_test.ts}`, `web/src/core/ai_title.ts`, `web/src/ui/faces/{site_layout.ts,site_face.test.tsx}`.

**Acceptance:** `pgtap:ai_titles_websites` (types, sweep, the wait for a preview, the address and share picture in the claim, the summary stored), the web-page cases added to the assistant-title Deno tests and to the website card tests; `make test-db`, `make test-deno`, `make test-web` and `make coverage` pass.

**Done when:** the evidence passes on the local stack.

### WP-10.45 — AI titles through OpenRouter

**Goal:** AI titles cost less (user, 2026-11-12: "use openrouter a cheap deepseek flash model, that would reduce cost drastically … add that to server"). assistant-title asks DeepSeek V4.1 Flash through OpenRouter, with Claude Haiku as the fallback.

**Spec refs:** R-47

**Depends on:** WP-10.38, WP-10.44

**In scope:**
- `supabase/functions/_shared/assistant/openrouter.ts`: the `Claude` interface over OpenRouter chat completions (system, text and base64 images, strict `response_format`, reasoning off at effort low, `data_collection: deny`, the provider's cost in usage).
- `assistant-title`: `OPENROUTER_API_KEY` picks OpenRouter and `AI_TITLES_MODEL` (default `deepseek/deepseek-v4.1-flash`); `Deps.model`; the provider's cost is logged; 402 is out of credit; an empty title is `nothing_to_name` (failed once, not retried); the prompt asks for an empty title over a placeholder and for summaries in English.
- ADR-0019 amendment.

**Out of scope:** research and chat (they stay on Anthropic); streaming over OpenRouter.

**Design notes:** The adapter keeps the handler provider-neutral: the request is built as for the Messages API and translated, the answer comes back as a ClaudeMessage. Costs under $0.00005 round to 0 in `assistant_calls.cost_usd` (numeric 10,4); the daily cap of 500 titles still bounds spend.

**Files:** `supabase/functions/_shared/assistant/{openrouter.ts,openrouter_test.ts,claude.ts}`, `supabase/functions/assistant-title/{index.ts,handler.ts,prompt.ts,index_test.ts}`, `docs/adr/0019-ai-titles.md`.

**Acceptance:** `deno:openrouter` (request and answer translation, errors) and the assistant-title cases for the model, the provider's cost and an empty title; `make test-deno` and `make coverage` pass; a live call names the seeded web pages on the local stack.

**Done when:** the evidence passes and the function runs on the hosted project with the key set.

### WP-10.72 — Styled collection titles and intros

**Goal:** A collection's title can be set in its own face, colour and effect, with an intro when the page opens. The user, 2026-11-21: "for projects lets add the ability to edit the text more stylized. custom fonts (GOogle fonts), colors, styles, etc." and "Could have cool intro animatiosn like this: https://inkbleed.framer.website or this https://svg-draw.framer.website/"; on the approved mockups (Design artifact "Saver title and sidebar mockups", E–G): "Stylized titles Editor is a good start. everything else is good".

**Spec refs:** LIB-13, LIB-14; R-50, R-62 and §3 Type of `07-web-library-design.md`; ADR-0022 §1, §3–§5

**Depends on:** WP-10.27, WP-10.62, WP-10.68, WP-10.70

**In scope:**
- Page prop `title_style` in the collection's page block: `{look?, font?, weight? (300–900, step 50), tracking? (−6..14 hundredths of an em), case? ('none'|'upper'|'lower'), italic?, color? ('#rrggbb'|null), gradient? (2–3 stops)|null, effect? ('none'|'outline'|'extrude'|'shadow'|'ink'), intro? ('none'|'ink-bleed'|'ink-drying'|'word-rise'|'underline'|'blur-in')}`, validated on read (`readTitleStyle`: rounds and clamps, drops bad fields, undefined when nothing is left). One key, last writer wins. Absent means today's title exactly. A preset pick keeps it. No migration.
- Thirteen curated title families, self-hosted and loaded on first use (`ui/look/title_fonts.ts`): Newsreader, Instrument Sans, JetBrains Mono and Nunito (already bundled), and Fraunces (SOFT, WONK and opsz axes), Bodoni Moda, Instrument Serif, DM Serif Display, Gloock, Bricolage Grotesque, Space Grotesk, Syne and Caveat. `ensureTitleFont` waits for `document.fonts.load` before the title swaps; `useTitleFont` is called on every surface that shows the style.
- The editor (mockup E): an "Aa" button at the end of the title on hover, reached by Tab right after the title (label "Title style"), opens a popover (a bottom sheet at 600 px and under) with
  - eight named Looks, each previewing the collection's own name (Editorial, Ink soft, Magazine caps, Italic note, Poster, Label, Outline, Sunset), each with a colour for a light and for a dark page ground;
  - Adjust: the font list (each row in its own face), weight and letter-spacing sliders, case, italic, colour (swatches and Wada combos for the page ground, solid or a 2–3 stop gradient), effect chips, intro chips, and Reset (removes `title_style`);
  - a contrast check: a solid colour or every gradient stop must reach 3:1 on the page ground; below that a warning chip offers "Fix" (nudges lightness). It warns and never blocks.
  - Writes go through the page editor (`run(ed => ed.setStyle({ title_style }))`), so Undo reverses them.
- The title stays the InlineText textbox ("Collection name"). Unfocused, an aria-hidden overlay in the same grid cell draws the styled title (gradient, outline, extrude, shadow, ink, intros) over transparent textarea text; focused, the overlay hides and the textarea shows the title in its font, weight, tracking and case with a plain colour.
- Intros, once per page view per collection per tab session, once more after a change from the editor, never while editing, and none under reduced motion (the final frame shows): ink bleed (an SVG displacement filter per word, eased out over about 1.6 s, 140 ms between words, unique filter ids), ink drying (Fraunces SOFT and WONK to 0 and light to the chosen weight; other fonts fall back to blur in), word rise (120 ms apart, transform only), underline draw (a hand-drawn stroke in the title's colour), blur in (letters 40 ms apart; over 40 characters falls back to word rise).
- Where the style shows (mockup G): the page header; Home collection cards (`.home-card-mast`, `.home-card-name`: font, weight, tracking, case, italic, colour or gradient and outline; no extrude, shadow or intro; the prints stay above the name, WP-10.70); the same card in children strips and collection blocks; the All collections piles' names; the rail flyout's first row (WP-10.71). Sidebar rows keep the UI font.

**Out of scope:** the Mac and the extension (they ignore page blocks); body text and page headings (`--page-title-font` is unchanged); shared or public pages (the spec keeps public sharing outside the brief); handwriting draw-on (needs letters as paths); a remote font catalogue (`font-src 'self'`); intros on cards and in the sidebar.

**Design notes:**
- The title uses its own classes and variables, not `--page-title-font`, so a page's body font and its title style stay apart.
- Each family's CSS is a dynamic import, so Vite emits its woff2 files as hashed assets on the site (CSP `font-src 'self'`). Packages, exact versions published 2026-07-19 (more than 14 days before 2026-11-21), OFL 1.1, in `web/THIRD_PARTY_NOTICES.md`: `@fontsource-variable/{fraunces,bodoni-moda,bricolage-grotesque,space-grotesk,syne,caveat}` 5.3.0 and `@fontsource/{instrument-serif,dm-serif-display,gloock}` 5.3.0.
- Colour combos come from WP-10.71's Wada data (`titleCombos(data, ground)`, `readsOn`); the Fix nudge reuses `readableOn(color, ground, 3)` from `core/page/style.ts`.
- Intros are the one exception to R-55's three durations: title only, once per view, and off under reduced motion (`MotionConfig reducedMotion="user"` and the global CSS rule).
- Built alongside WP-10.71 on the same shared pieces (`core/page/identity_props.ts`, the `ShellLook` fields, `data/wada.ts`); the two are reviewed and deployed together.

**Files:** `web/src/core/page/{identity_props.ts,style.ts}`, `web/src/ui/look/{title_fonts.ts,title_fonts.test.ts}`, `web/src/ui/page/{PageHeader.tsx,CollectionPage.tsx,InlineText.tsx,TitleDisplay.tsx,title_intro.ts,title_style.test.tsx,title_intro.test.tsx}`, `web/src/ui/page/style/{TitleStyleEditor.tsx,title_looks.ts}`, `web/src/ui/home/{CollectionStrip.tsx,FolderStack.tsx,looks.ts,useShellLook.ts}`, `web/src/ui/views/CollectionsView.tsx`, `web/src/styles/title_style.css`, `web/src/lib/motion_tokens.test.ts` (the intros' R-62 exception), `web/e2e/web_title_style.spec.ts`, `web/package.json`, `pnpm-lock.yaml`, `web/THIRD_PARTY_NOTICES.md`, `web/src/messages/en.json`.

**Acceptance:** `vitest:title_fonts` (registry, memoized loads, `titleTypeCss`, the Fraunces ink axes), `vitest:title_style` (the editor: looks, adjust controls, the contrast chip and Fix, Reset, writes through the page editor and Undo), `vitest:title_intro` (each intro, once per view, replay after an edit, the final frame under reduced motion, the long-title fallback), `e2e:web_title_style` (pick a look, the title keeps typing in the "Collection name" textbox, a reload keeps the style, the Home card shows it, light and dark, 390 px without sideways scroll); the existing page, Home and nested-page e2e checks still pass (the prints-above-name check of WP-10.70 among them); `make test-web`, `make lint`, `make coverage`, `make exclusions` and `make test-tools` pass; screenshots at 1440 px light and dark and at 390 px.

**Done when:** the evidence passes and the site is deployed.

### WP-10.73 — The title style editor, redesigned

**Goal:** The title style editor of WP-10.72 is easier to scan and does more with less room. The user, 2026-11-22, on the design critique ("go through the title ui, it needs work"), the research report `docs/design-research/reports/Title style editor UI inspiration.md` ("Shrink the looks, tab the rest") and the mockups (Design artifact "Saver title editor v2"): "Build it. I noticed the gradients werent being applied they always looked liek one color. but it looks nice enough make it."

**Spec refs:** LIB-13, LIB-14; R-62 and §3 Type of `07-web-library-design.md`; ADR-0022 §3, §5

**Depends on:** WP-10.72

**In scope:**
- `title_style` gains `edited?` (the look was adjusted; its own colours show, not the look's for the ground), `size?` ('s'|'m'|'l'|'xl'; absent M, the title as before), `fit?` (absent on: names over 20 letters step down to 86 %, over 34 to 74 %, never under 26 px, and the lines balance), `amount?` (an effect's strength, 0–100 in steps of 5; absent 50, WP-10.72's look) and `combo?` (the Wada combination id the colour came from). `look` is kept after an adjustment. Validated on read like the rest; no migration.
- The editor: a header with the look's name ("Custom" for an adjusted style with no look, "No style"), "Edited" and "Revert to <look>" once it was adjusted, and Remove; the eight looks as a 4 × 2 grid of tiles, each its own (short) name set in that look on the page ground, previewed on the real title on hover or keyboard focus and applied on a click (a pick keeps the size and fit); tabs Type, Color, Effect and Motion (Radix Tabs; the last one used opens next time in the tab session).
  - Type: size S/M/L/XL and "Fit long titles" (neither marks the look edited), the 13 faces in a two-column grid with the chosen one checked, weight and letter spacing side by side, case and a separate Italic toggle.
  - Color: Solid or Gradient. Solid: Auto, the seven swatches, this session's custom colours and "+" (colour well, hex field, the EyeDropper where the browser has it). Gradient: the stops on a bar and Reverse. Wada combinations (10, then the rest): one button per colour in Solid, a blend in Gradient, marked again on reopening through `combo`. The worst contrast on the page as a badge, with Fix under 3:1.
  - Effect: tiles that draw "Aa" in the title's face with each effect, and one strength slider named for the effect (Stroke, Depth, Softness, Spread).
  - Motion: tiles that play each intro on hover or focus (none under reduced motion) and "Replay on title".
  - Phone (600 px and under): the bottom sheet with 44 px targets, 13 px labels, a fixed tab bar and tap to apply.
- On the page: the icon and the "Aa" button line up with the title's first line at any size (`--ts-fs`, `--ts-line`); a gradient spans the words, not the column, and the underline intro is as long as the longest line (`--ts-text-w`, measured).

**Out of scope:** a remote font catalogue; custom gradient stops beyond the Wada combinations; the Mac and the extension.

**Design notes:**
- The gradient bug the user saw was in the mockups: there a block-level title spread the gradient over the column, so a short name only showed the first stop. The app's copy is an inline grid as wide as its text; it now also sizes the gradient to the measured longest line, so balanced lines (Fit) do not cut the last stop off.
- Size and Fit are layout, not look: a look pick keeps them and they never set `edited`, so Revert means "the look's type and colour".
- An older style adjusted under WP-10.72 has `look: null` and no `edited`: it reads as "Custom" and shows its own colours, as before.

**Files:** `web/src/core/page/identity_props.ts`, `web/src/data/{wada.ts,wada.test.ts}`, `web/src/ui/page/style/{TitleStyleEditor.tsx,title_looks.ts}`, `web/src/ui/page/{TitleDisplay.tsx,title_style.test.tsx}`, `web/src/styles/title_style.css`, `web/src/lib/motion_tokens.test.ts` (the Motion tiles' previews join R-62's exception), `web/src/messages/en.json`, `web/e2e/web_title_style.spec.ts`.

**Acceptance:** `vitest:title_style` (edited and Revert, size and fit kept by a look pick, Fit's steps, the new fields read back, the tabs' writes, Wada by id, the contrast badge and Fix, Remove), `vitest:wada`, `vitest:title_intro`, `e2e:web_title_style` (with: the gradient no wider than the words; an edit shows "Edited", Revert puts the look back, XL makes the title larger and the icon stays on its first line); `make test-web`, `make lint`, `make coverage`, `make exclusions`; screenshots at 1440 px dark and light and at 390 px.

**Done when:** the evidence passes and the site is deployed.

### WP-10.74 — First-use fixes

**Goal:** Writing and filing notes works the first time on real notes. The user's first night of real use, 2026-11-29 (notes, two screen recordings, screenshots): "while it looks good the core part of notetaking is not good at all"; "Can't paste notes without the whole thing borking"; "WHY IS EVERY LINE A NEW LINE. Why cant we have notebooks / GROUPED notes"; "can't drag from organization to any other folder/grouping"; "they should not be in todo. Or overview … I'd rather it be the whiteboard"; on the board "Cant drag select item", "Tapping on text … is absolutely … atrocious", "make it like milanote"; "subcollections should not scroll. should be bento layout"; "Add quick bug note from saver". The bug list, themes and process changes are `docs/quality/2026-11-29-first-use.md`; the per-area reports (root cause, fix, tests, real-data check, how it slipped through, review fixes) are `docs/quality/2026-11-29/{editor,notebook,dnd,tabs,whiteboard,layout-hover,feedback,keys-search,stacks-capture}.md`, the audit is `docs/quality/2026-11-29/audit.md` and the Auctions critique `docs/quality/2026-11-29/auctions-critique.md`.

**Spec refs:** LIB-13, LIB-14, LIB-16, LIB-17, LIB-18, LIB-07, CAP-11; ADR-0013 §3 and its amendment of 2026-11-29, ADR-0016, ADR-0017, ADR-0018 §3–§4; R-28, R-59 and R-63 to R-67 of `07-web-library-design.md`

**Depends on:** WP-10.15, WP-10.16, WP-10.21, WP-10.24, WP-10.25, WP-10.28, WP-10.53, WP-10.67, WP-10.73

**In scope:**
- Page text (E1–E4, AU-5): an edit counts positions in the order it has itself left the container (`siblingOrder`, never the page as drawn), and the UI passes neighbour ids (`Position.after`/`before`, `placeAt`); tied keys re-key only the later blocks. Paste reads Markdown and rich clipboard HTML into styled blocks with nesting (text prop `indent`, 0–4), keeps inline marks, and stops at 2,000 blocks with a toast. One Backspace deletes an empty block; Enter on an empty nested item outdents. Block selection across lines (drag, Shift-click, Shift-↑/↓, ⌘A twice): delete, copy and cut as Markdown and HTML, type or paste over, Tab, ⌘B, ⌘I. Tab nests a list item and never leaves the line; keys and pastes made while an edit lands are replayed.
- The Notebook block (N1, AU-3; R-63): a page block that holds note pages as tabs, with Move into notebook (one page per section); notebook paste reads Markdown, rich HTML and tables.
- Cards on a tabbed page (T1, T2; R-64): a Cards tab of their own, page key `cards_place`, `frozen` blocks on every tab.
- Page cards onto library collection targets (D1; R-28): one pointer drop-target registry for sidebar rows, the rail and its flyout, Home cards, piles, folders and collection card blocks; the pinned strip carries the library payload.
- The whiteboard (W1–W5): one dock, Excalidraw's chrome not rendered and its hidden features' keys taken; a selection bar for every selected text; notes, columns and glass cells; a visible height handle; clicks land right after the page scrolls.
- Layout and motion (L1, L2, M1; R-65, R-66): the Subcollections bento, short rows that fill, feature cards, sharp pictures on big tiles, sidebar hover motion with intent.
- Report a problem (F1; R-67) and `make bugs`.
- The audit (AU-1, AU-2, AU-4, AU-6, AU-7): the Tab trap (Filters always mounted, Skip to library, roving tag list and card Tab stops, focus kept after a trash); a stack reorder by neighbour id after "Show on top", with ⌘Z in the sheet; one library undo stack for ⌘Z and the toasts; several links pasted or dropped save as one bookmark each; ⌘K finds page text and opens the page at the line.
- Integration fixes (2026-11-29): picture loading measured against `.main-scroll` (AssetImage's observer root; the cause of `e2e:web_cover_upload`'s failures since about 2026-11-13); "Mark as read" undo compares `read_at` by instant; the drag lock keeps the hit test's slop; the page keeps its height during a drag; e2e harness: a build's own `_headers` under `E2E_OUT`, the cutout function's CORS list takes the harness origin.
- Tooling: `make prod-copy`, `make web-local`, `make bugs`, `LOOK=1` (`web/e2e/look-prod-copy.spec.ts`), and the "Definition of done for interactive work" in `docs/agent-brief.md`.

**Out of scope:** the Auctions redesign (A1: options in the critique, waiting for the user's pick); dragging out of a stack sheet; a page card dropped on another app (dnd-kit carries no DataTransfer); filling masonry rows, rows of only products or lots, and collection blocks; the audit's low findings AU-8 to AU-11; the Mac and the extension (the Mac shows notebook pages as notes of the collection and ignores the new props); a migration.

**Design notes:**
- No migration. Every new key is in `block_props` (a map field merged per key, so older builds' writes keep them): text `indent`, tab `cards`, any block `frozen`, page `cards_place`, row `layout: 'notebook'`, and board elements marked `customData.kind` (`note`, `column`, `cell`). ADR-0013 §3 lists them in its amendment of 2026-11-29.
- Notebook pages are note items placed in the notebook row (`collection_places.block_id`, `sort_key`), not an id list in props: places merge per item, so a page moved on one device and one added on another both survive, and pages sync, are searched and keep revisions as notes.
- The Cards tab block's id is uuidv5(`NS_COLLECTION_PAGE`, `<collection>:cards-tab`), so two offline devices write one row. Until edited it is derived and nothing is written on view; the first edit writes it in the same undo step.
- Siblings order by (sort_key, id); uuid7 ids grow on each device, so tied keys show in creation order. `seq` is the row's last-change sequence and is never a tie-break. A tie re-keys only the later members of each tie, before any renumber; the same rule now serves pages, stacks and collections.
- Drop targets: the topmost element under the pointer decides (skipping the lifted card and dnd-kit's overlay), a target under `[inert]` or `[aria-hidden="true"]` takes nothing, and the page's own zones count only when the page is on top. A drop adds (R-28); onto a collection below the page it moves the page's own items.
- An embedded surface owns its pointer: BlockShell marks every block that is not text or a divider `data-own-pointer`, and the page's block selection leaves presses there alone (the seam bug where a Shift-click on the board selected the board block).
- Backspace on a non-empty styled block makes it body text first, as Notes, Docs and Notion do; body text merges up as before.
- Library undo: the library's stack and the page's take turns by their steps' own times; text fields, contenteditable, the board, the notebook, menus and dialogs keep ⌘Z. A step undoes only what is still as it left it (`stillDone`), and is dropped without a word otherwise.
- ⌘K over page text goes beyond spec Rev 11's search list; recorded in `21-decisions-and-risks.md`.
- "Saver feedback" has the id uuidv5(`NS_FEEDBACK`, `<user_id>:saver-feedback`); a report's Context and console lines are redacted (tokens, keys, emails) before they are clipped.

**Files:** `web/src/core/page/{editor.ts,model.ts,layouts.ts,style.ts,ids.ts,tabs.ts,notebook.ts,page_search.ts}`, `web/src/core/{stacks.ts,organize.ts,hierarchy.ts}`, `web/src/data/{capture.ts,report.ts}`, `web/src/lib/console_ring.ts`, `web/src/ui/page/editor/{RichText.tsx,BlockSelection.tsx,paste.ts,copy.ts,markdown.ts,extensions.ts,actions.ts,EmptyLine.tsx,SlashMenu.tsx}`, `web/src/ui/page/{BlockList.tsx,CollectionPage.tsx,TabsBar.tsx,FrozenBlocks.tsx,CardsPlace.tsx,MoveIntoNotebook.tsx,Nested.tsx,RestSection.tsx,PageHeader.tsx,controller.ts,context.tsx,reveal.ts}`, `web/src/ui/page/blocks/{NotebookBlock.tsx,BoardBlock.tsx,TextBlock.tsx,registry.tsx}`, `web/src/ui/page/board/{BoardStage.tsx,BoardDock.tsx,SelectionBar.tsx,notes.ts,keys.ts,offsets.ts}`, `web/src/ui/page/dnd/{PageDnd.tsx,LiftedCard.tsx,order.ts,hold.ts}`, `web/src/ui/page/items/{ItemField.tsx,Tile.tsx,FeatureWords.tsx,geometry.ts}`, `web/src/ui/notebook/{Notebook.tsx,extensions.ts,paste.ts}`, `web/src/ui/library/{Sidebar.tsx,LibraryScreen.tsx,SkipLink.tsx,roving.ts,grid_focus.ts,undo.ts,useRowSettle.ts,media.tsx,PinnedStrip.tsx,CardHoverBar.tsx}`, `web/src/ui/library/drag/{pointerTargets.ts,useCollectionDropTarget.ts}`, `web/src/ui/library/organize/{shortcuts.ts,read.ts,trash.ts,rename.ts,TagsField.tsx}`, `web/src/ui/library/stacks/StackSheet.tsx`, `web/src/ui/search/{SidebarSearch.tsx,PageHits.tsx}`, `web/src/ui/capture/{CaptureBar.tsx,useCapture.ts,useCaptureDrop.ts}`, `web/src/ui/report/ReportProblem.tsx`, `web/src/ui/look/CollectionIcon.tsx`, `web/src/ui/app/SignedIn.tsx`, `web/src/main.tsx`, `web/src/styles/{page_text.css,page_notebook.css,page_feature.css,tree.css,sidebar_icons.css,home.css}`, `web/src/styles.css`, `web/src/messages/en.json`, `web/e2e/{harness.ts,cutout_function.ts,look-prod-copy.spec.ts}` and the specs below, `web/vitest.e2e.config.ts`, `tools/{prod_copy.mjs,bugs.mjs}`, `tools/tests/test_bugs.py`, `Makefile`, `docs/agent-brief.md`, `docs/quality/`.

**Acceptance:**
- Page text: `vitest:block_order` (seeded multi-inserts, queued edits, splits, deletes and undo, ties; fails on the old code), `vitest:page_text_flow` (the real editors with a redraw lag; the seam with the board), `vitest:paste`, `vitest:rich_text`, `e2e:web_page_text` (real ⌘V on a Notes-shaped page, order on the server and after a reload, Enter and Backspace, a mouse selection across three lines, fast Enter-Tab typing, a Shift-click and a marquee on the board select no blocks).
- Notebook: `vitest:page_notebook`, `vitest:notebook_paste`, `vitest:notebook_block`, `vitest:notebook_block_flow`, `vitest:notebook_one_editor`, `e2e:web_page_notebook` (real ⌘V of Markdown, HTML and a PNG; pages added, renamed, moved, deleted with Undo; Move into notebook and ⌘Z; 390 px).
- Drag: `vitest:page_to_collection`, `vitest:pointer_targets`, `vitest:pinned_drag`, `vitest:drag_lift`, `vitest:drag_order`, `vitest:hold`, `e2e:web_page_drag` (real pointer drags onto a nested sidebar row, a subcollection card and a collection block; Undo after a move; Escape mid-hover). Native drop not run (headless Firefox never fires `drop`).
- Tabs: `vitest:page_tabs`, `vitest:page_cards_tab`, `e2e:web_page_cards_tab` (Organization-shaped seed; rename to Pins; the frozen board is the same element on every tab; a card dragged onto the Pins chip).
- Whiteboard: `vitest:notes`, `vitest:selection_bar`, `vitest:board_dock`, `vitest:board_block`, `vitest:keys`, `vitest:offsets`, `e2e:web_board_tools` (one dock and no Excalidraw chrome, marquee, shift-click, edit in place, group, column, ⌘V of a list, the height handle, a click after the page scrolls).
- Layout and motion: `vitest:children_bento`, `vitest:item_layouts`, `vitest:page_items`, `vitest:sharp_pictures`, `vitest:row_settle`, `vitest:picture_near`, `e2e:web_subcollection_bento` (1–10 children at 1440, 1024, 700 and 390 px).
- Report a problem: `vitest:console_ring`, `vitest:report`, `vitest:report_problem`, `pytest:tools/tests/test_bugs.py`, `e2e:web_report`.
- Keys, undo and search: `vitest:sidebar_search`, `vitest:undo`, `vitest:page_search`, `vitest:mark_read`, `e2e:web_polish` (a Tab walk with real Tab presses and no fallback, from the skip link to a toast's Undo; ⌘Z after Delete and after a tag; ⌘K finds a to-do on a page and opens its tab).
- Stacks and capture: `vitest:stack_move`, `vitest:stack_ui`, `vitest:pin_move`, `vitest:collection_ties`, `e2e:web_stack_cover` (Show on top, then real Alt+← and a pointer drag that hold, ⌘Z), `vitest:web_capture`, `vitest:capture_drop`, `vitest:capture_bar`, `e2e:web_capture_links` (real ⌘V of two links and of "title + link").
- Records: `doc:docs/quality/2026-11-29-first-use.md`, `doc:docs/quality/2026-11-29/audit.md`.
- The whole web e2e suite passes on one fresh build, and `make test-web`, `make lint`, `make test-tools`, `make coverage` and `make exclusions` pass. On the prod copy, ten user journeys with real input (paste notes, file a card into another collection, tabs and frozen board, the board's marquee, group and edit, a notebook from pasted Markdown, the bento, hover, Report a problem, the Tab walk and ⌘K) pass at 1440 px, the bento journey also at 390 px, with a light pass at 1440 and 390 px.

**Done when:** the evidence passes and the site is deployed.

### WP-10.71 — Collection icons, the sidebar tree and the rail

**Goal:** Each collection has an icon that tells it apart, in the sidebar, in its nested groups and in the folded rail. The user, 2026-11-21: "lets think of ways to make sidebar icons for projects more visual clear. Nested ones (bathroom, walldecor) should be shown if theyre not expanded. and if they are exapnded, it should be in a nested subgroup. right now theyre just dots no obvious way to see hwat is what. maybe we add in custom icons, svgs, etc."; on the approved mockups (Design artifact "Saver title and sidebar mockups", A–D; C was chosen over B for the rail): "I like the Saverr, home, everything, collections for A, then the parent ones I like C. Icon picker is good. Incorporate [the Wada colour dataset in ~/Desktop/color] to easily select nice color combo;s."

**Spec refs:** LIB-13, LIB-14, LIB-18; R-08, R-48, R-61 and §4.1 of `07-web-library-design.md`; ADR-0018 §2; ADR-0022 §1, §2, §4

**Depends on:** WP-10.21, WP-10.27, WP-10.32, WP-10.62

**In scope:**
- Page prop `icon` in the collection's page block: `{kind:'glyph', name} | {kind:'emoji', value} | {kind:'letters', value} | {kind:'image', src, mono?}`, each with optional `fg` (`#rrggbb`) and `bg` (`#rrggbb` or null for a tinted tile), validated on read (`core/page/identity_props.ts` `readIcon`): a glyph name `^[a-z0-9-]{1,48}$`, emoji 1–16 UTF-16 units, letters 1–3 code points, an image a `data:image/svg+xml` or `data:image/png` base64 URI of at most 24 KiB. A bad colour is dropped and the icon kept. A preset pick keeps it. No migration.
- Without an icon, a glyph from the collection's name by keyword (about 120 keywords to 56 Lucide glyphs: apartment → house, bath → bath, wall decor → frame, records → disc-3 …), else a one- or two-letter monogram; colours default to the look's accent (R-48) on a tinted tile.
- `IconTile` (`ui/look/CollectionIcon.tsx`, `styles/identity.css`): tile, bare glyph and mini variants. Letters and emoji are drawn from a data attribute by CSS, so a row link's text stays the bare name. Images render only through `<img>`, or, for a one-colour SVG, as a CSS mask in the icon's colour; never as inline markup. The 56 default glyphs are bundled; any other Lucide glyph loads lazily and the monogram shows until it arrives.
- Sidebar (mockup A): an Everything row after Home (LayoutGrid, count of every item, `#/all`, active while Home shows everything); top-level and parent rows lead with a 20–22 px tile; child rows lead with the bare glyph in its colour on a 1 px guide line in the parent's colour (about 30 %) down the open group; a closed parent shows its first three children as mini tiles after its name, then "+N", with ", N subcollections" for screen readers. Rows keep their flat list, `data-depth`, the chevron and its labels, the indent (22 + 12 px per level), the selected wash (R-49) and counts. "Icon and color…" in the collection menu opens the picker; so does a click on the row's tile (not a tab stop; the menu is the keyboard path).
- Rail (mockup C): top-level collections only, the first eight in sidebar order, as 38–40 px tiles. A parent's tile has a count badge of its direct children (`sb-rail-kids`, not the Auctions badge). Hovering a parent for 150 ms, ArrowRight on it or a click on its badge opens a flyout menu to its right: the parent (its tile, name in its title style, count; links to its page), its children with glyphs and counts (grandchildren indented, two levels at most), "New subcollection". It closes 300 ms after the pointer leaves, on Escape (focus back on the tile), on navigation and on an outside click; its rows take item drops like rail tiles. Other tiles keep their tooltip (R-57).
- The icon picker (mockup D): a popover "Icon for <name>" with Icons (search, "Suggested for <name>", then the Lucide set, loaded lazily), Emoji (about 150 named emoji and a field for any emoji; no emoji library), Letters (1–3, live preview) and Upload (drop, paste or choose an SVG, PNG, JPEG or WebP; SVG sanitized with DOMPurify's SVG profile and kept at 24 KiB or less as a data URI, one-colour SVGs marked `mono`; other images downscaled to 96 px PNG). Colours: ten swatches, a strip of Wada pairs with More, Shuffle (a suggested icon and a Wada pair) and Remove (back to the default). Each change is written at once through `writeCollectionProps` (`useWriteCollectionProps`); a failed write shows the usual toast. It is not on a page's undo stack.
- Wada colour combinations (shared with WP-10.72): `tools/wada_export.py` (standard library) turns the dataset into the committed `web/src/data/wada.json` (171 colours, 348 classic and 72 seasonal palettes); `web/src/data/wada.ts` loads it lazily and gives `iconPairs` (pairs at 3:1 or more, lighter as the tile in light, darker in dark), `titleCombos`, `seasonal`, `readsOn` and `colorName`. A "Data" entry in `web/THIRD_PARTY_NOTICES.md`.
- `ShellLook` gains `icon` and `titleStyle` from the page style (C10).

**Out of scope:** the Mac and the extension (they ignore page blocks); a `collections` column, a migration or a Storage upload for icons; icons on Home cards and pages; an emoji library; the title style (WP-10.72); mymind's `collections.json` from the same folder (personal use only).

**Design notes:**
- The icon lives in the page block's `block_props`, like the page style: a map field merged per top-level key, at most 64 KiB, validated on read, unknown keys kept by older builds. A collection with no page row gets one on the first write, with the legacy look as its seed (`ensurePageRow`, `lowerSeedVersions`, through a throwaway `PageEditor`).
- An uploaded icon is a data URI inside the prop: the CSP already allows `img-src data:`, a sync round trip needs nothing new, and 24 KiB leaves the page block room under its 64 KiB cap. The SVG is sanitized before it is stored and is shown only as an image or a mask, so a hostile file that skipped the sanitizer still cannot run.
- The dynamic Lucide map is its own chunk (about 31 KB gzip); with it reachable Vite emits about 1,800 small per-icon chunks. The service worker precaches nothing, so the cost is the file count only; a curated catalog chunk is the fallback if that becomes a problem.
- The Wada dataset is Sanzo Wada's *A Dictionary of Color Combinations* (1933; the author died in 1967; public domain), with colours converted from the book's CMYK to sRGB by the user's Wada Picker pipeline. CI cannot read `~/Desktop`, so the export is committed and the pytest compares it with a fresh export when the source is present.
- The tile colour pair is the icon's own: the selected row's wash, Home cards and the rest of R-48 still take the look's accent.
- Built alongside WP-10.72 on the same shared pieces; the two are reviewed and deployed together.

**Files:** `web/src/core/page/{identity_props.ts,style.ts}`, `web/src/ui/look/{CollectionIcon.tsx,glyphs.ts,useWriteCollectionProps.ts,collection_icon.test.tsx}`, `web/src/data/{collection_props.ts,wada.ts,wada.json,wada.test.ts}`, `web/src/ui/library/{Sidebar.tsx,sidebar_tree.ts,IconPicker.tsx,RailFlyout.tsx,icon_upload.ts,emoji.ts,useIconResolver.ts,icon_picker.test.tsx,rail_flyout.test.tsx,sidebar_tree.test.tsx}`, `web/src/ui/home/sidebar_nav.test.tsx`, `web/src/ui/library/organize/SidebarMenus.tsx`, `web/src/ui/home/{looks.ts,useShellLook.ts}`, `web/src/styles/{identity.css,sidebar_icons.css}`, `tools/wada_export.py`, `tools/tests/test_wada_export.py`, `web/e2e/web_collection_icons.spec.ts`, `web/THIRD_PARTY_NOTICES.md`, `web/.prettierignore`, `web/src/messages/en.json`.

**Acceptance:** `vitest:collection_icon` (validation, keyword defaults and monograms, `resolveIcon`, tiles that add no text, `writeCollectionProps` creating the page row), `vitest:wada` (pairs and combos at 3:1, seasonal palettes), `pytest:test_wada_export` (the export's shape, and the committed file equals a fresh export when the source is present), `vitest:icon_picker` (tabs, suggestions, emoji and letters, the SVG sanitizer and size cap, one-colour detection, Wada pairs, Shuffle and Remove, immediate writes), `vitest:rail_flyout` (top-level tiles only, the children badge, open by hover, ArrowRight and badge, close by leave, Escape and navigation, drops on its rows), `e2e:web_collection_icons` (tiles and guide lines in the sidebar, a closed parent's mini tiles, the Everything row, the picker's choice surviving a reload, the rail flyout, 390 px without sideways scroll, light and dark); the existing sidebar, rail and nested-sidebar checks still pass; `make test-web`, `make lint`, `make coverage`, `make exclusions` and `make test-tools` pass; screenshots at 1440 px light and dark and at 390 px.

**Done when:** the evidence passes and the site is deployed.

### WP-10.69 — Bench import: "Make Bench project" and trash for Bench

**Goal:** One of the user's Saver items becomes a project in Bench, the user's project app on the same Supabase project (Bench's plan, project-hub `docs/dev/plans/library.md`, "Saver"): a button in Saver's web library, in place, with "Move to Trash after" and an "Open in Bench" link, and an RPC that lets Bench's own picker move the item to Saver's Trash on every device.

**Spec refs:** LIB-13

**Depends on:** WP-10.37, WP-10.68

**In scope:**
- Migration `0047_trash_for_bench.sql`: `public.trash_item_for_bench(p_item uuid)`, called by Bench with the user's own token. The caller's item only; an item already in Trash is a no-op; otherwise sync_push's delete through `app_private.apply_change` (actor `system`), the item's open jobs cancelled as a device's delete does, and the seq broadcast. Authenticated only; its cross-user case in `authz_rpc`.
- Web: "Make Bench project" in the open item's More menu. It posts `{saver_item_id, trash_after: false}` to `<VITE_BENCH_URL>/v1/import/saver` with the session's access token and shows "Open in Bench". "Move to Trash after" is remembered in this browser; when on, Saver trashes the item itself (`Organizer.moveToTrash`) after Bench made the project. Failures (sign-in, network, not found, Bench down) are worded with Try again. `VITE_BENCH_URL` (default `https://bench.bench-hub.workers.dev`) and its origin in the CSP's connect-src.

**Out of scope:** Bench's import route, picker and CORS (Bench's repository); the Mac and the extension; importing several items at once.

**Design notes:** Bench never trashes on the web path, so the delete is Saver's own outbox op and syncs like any other. The RPC takes a plain uuid (Bench's fixed contract), not the protocol envelope. A stack the trash leaves underfilled is hidden on read by every client (ADR-0016).

**Files:** `supabase/migrations/0047_trash_for_bench.sql`, `supabase/tests/{trash_for_bench,authz_rpc}.test.sql`, `web/src/core/{bench.ts,bench.test.ts}`, `web/src/data/bench.ts`, `web/src/ui/library/organize/{BenchDialog.tsx,bench_dialog.test.tsx,ItemDock.tsx}`, `web/src/prefs/prefs.ts`, `web/src/lib/{headers.ts,headers.test.ts}`, `web/vite.config.ts`, `web/src/messages/en.json`.

**Acceptance:** `pgtap:trash_for_bench`, `vitest:bench`, `vitest:bench_dialog`; the new RPC's cases in `authz_rpc` and the Bench origin case in `headers.test.ts`; `make test-db`, `make test-web`, web lint, `make exclusions` and `make coverage` pass.

**Done when:** the evidence passes, 0047 is applied on hosted and the site is deployed with Bench's origin allowed.

### WP-10.70 — Home cards: the prints never cover the name

**Goal:** A collection card without a cover shows its prints and its name apart. The user, 2026-11-21, with a screenshot of Apartment and 3D Printing Ideas: "fix cards so theyre not behind the text."

**Spec refs:** LIB-13

**Depends on:** WP-10.21, WP-10.66

**In scope:**
- A theme card (no cover) is a column: the prints take the room the name leaves above it, each print as tall as that room (at most 132 px, 92:108), and the name paints above them. This holds for every caption style (plain, glass, placard, sticky), with or without the "In …" line, and at every card size (Home, narrow, a page's small and large blocks).

**Out of scope:** cover cards (the masthead is already apart from the count); the All collections card.

**Design notes:** The prints were absolutely placed at a fixed 92×108 from the top right, and the caption from the bottom; a glass caption (or the "In …" line) is tall enough that the two met, and the prints painted over it. Sizing the prints from the room left keeps them apart at every card height without a size table.

**Files:** `web/src/styles/home.css`, `web/e2e/web_home.spec.ts`.

**Done when:** the evidence passes and the site is deployed.

**Acceptance:** `e2e:web_home` (the lowest print ends above the name, at desktop width and at 390 px).

### WP-10.68 — Titles edited in place; pictures ready before they scroll in

**Goal:** Rename a save by clicking its title, and scroll without cards that sit empty and then fill. The user, 2026-11-17: "I should be able to [retitle it]. Without having to click edit. enter. confirm. just hover over text. click." and "whenever I scroll down a row, every single time, the cards are empty, then they populate … look for other holes like this as well."

**Spec refs:** LIB-13, ADR-0012

**Depends on:** WP-10.4, WP-10.15, WP-10.59

**In scope:**
- The open item's title is edited where it is shown: hover tints it, a click puts the caret in it, Return or clicking away saves (`items.title`), Escape puts it back, an empty title is not saved. Items in Trash keep plain text.
- The display cache answers at once for a picture this tab already holds (`known`), so a card drawn again after scrolling shows its picture in its first frame, with no fade and no wait for the screen.
- Cards one to two screens past the drawn ones load their pictures ahead (`prefetch`, decoded off screen), in the library's Masonry, Grid and Justified and in a collection page's rows and strips. Look-ahead never takes the last two download slots, so on-screen cards go first; at most 120 wait, newest first.
- The overlay loads the pictures one and two steps away, and shows the card's thumbnail while the full picture loads instead of a spinner.
- The library shows placeholder cards while its items are read, not an empty page (after 150 ms, no shimmer under reduced motion).
- Wider near-screen margins for the gated pieces: card pictures 1200 px, Home folders 900 px, boards 1200 px.

- Review fixes (code review, 2026-11-17): look-ahead takes a product's cut-out (the product row goes to `cardAsset`); a held picture is decided per picture, and a swap keeps the same item's picture from either path; Home's strip measures its grid when the first collection arrives (callback ref); a move into a subcollection whose second write fails takes the items out of the child again; "Original" is never a poster thumbnail (cover only when original, screenshot or preview); product photos go to fal.ai only after the user agreed (`agreed` in the browser's setting; the library asks once when it holds a product or lot; the Settings switch agrees when turned on); migration 0046 runs the asset delete role check for every existing asset and leaves a bad `item_id` on an asset create to 0032.

**Out of scope:** server-side paging of sync (the library is local-first: every row is already on the device; drawing is windowed); the Mac.

**Design notes:** "Pagination" here is windowing plus look-ahead: rows come from IndexedDB, and only the cards near the screen exist. What made cards empty was the picture path: every mount started with no URL, waited for an IntersectionObserver callback and an async cache lookup, then faded in, even for a picture shown seconds before.

**Files:** `web/src/blobs/cache.ts`, `web/src/ui/library/{media.tsx,Masonry.tsx,Overlay.tsx,GridSkeleton.tsx,LibraryScreen.tsx}`, `web/src/ui/content/MediaPane.tsx`, `web/src/ui/page/items/ItemField.tsx`, `web/src/ui/home/{FolderStack,CollectionStrip}.tsx`, `web/src/ui/page/blocks/BoardBlock.tsx`, `web/src/ui/page/move_into.ts`, `web/src/data/cutouts.ts`, `web/src/ui/settings/{CutoutConsent,CutoutSettings}.tsx`, `web/src/ui/app/SignedIn.tsx`, `supabase/migrations/0046_version_checks.sql`, `web/src/styles.css`, `web/src/messages/en.json`.

**Done when:** the evidence passes, 0046 is applied on hosted and the site is deployed.

**Acceptance:** `vitest:overlay_dock` (the title edited in place); `vitest:card_picture_ahead`; `vitest:display_cache` (look-ahead behind on-screen loads); `vitest:cutout_consent`; `pgtap:image_versions`; `e2e:web_library`.

### WP-10.67 — A collection page: drag into subcollections, no "New row"

**Goal:** Cards on a parent's page go into its subcollections by drag or menu. The user, 2026-11-17: "Can't drag item from Apartment into Wall Decor. Get rid of new line drag. 23 is just floating number. Instead of new row add to make it add to subcollection (if any) for example bathroom."

**Spec refs:** ADR-0013 §3, ADR-0018 §3

**Depends on:** WP-10.15, WP-10.33, WP-10.62

**In scope:**
- A subcollection's card or folder in the Subcollections strip is a drop zone for the page's dragged cards (dnd-kit; the browser-drag target stays for the sidebar and Home). A drop moves the items: into the child, out of the page's own collection, with Undo.
- The "New row" zone under the rows is gone (drop and button); Insert still adds a row.
- The card menu's "Move to row" becomes "Move to": rows, Everything else, then the page's subcollections. "New row" left the menu.
- "Everything else" shows its name, not a placeholder that a dark page hid (the count stood alone).

**Out of scope:** dropping onto deeper descendants; the Mac.

**Design notes:** The drop zone id is `sub:<collection id>`; it wins over the container around it, like a row header. Moving (not adding) keeps an item from showing twice, in the parent's own items and in the child's read-down section.

**Files:** `web/src/ui/library/drag/subDrop.ts`, `web/src/ui/page/move_into.ts`, `web/src/ui/page/{MoveToRow,RestSection,Nested,CollectionPage}.tsx`, `web/src/ui/page/dnd/{PageDnd.tsx,state.ts}`, `web/src/ui/home/{CollectionStrip,FolderStack}.tsx`, `web/e2e/web_nested_page.spec.ts`.

**Done when:** the evidence passes and the site is deployed.

**Acceptance:** `vitest:move_into`; `e2e:web_nested_page` (a real drag onto Bedroom's card moves the basket; no New row zone).

### WP-10.66 — Home strip: two rows of top-level collections, no sideways scroll

**Goal:** See every top-level collection on Home without scrolling sideways. The user, 2026-11-17: "I shouldnt have to scroll horizontally. if theres too many cards it should use two rows of cards" and "top level. not nested ones."

**Spec refs:** R-50

**Depends on:** WP-10.21, WP-10.62

**In scope:**
- Home's strip shows top-level collections only. Its cards keep their size and fill the width in columns, wrapping to a second row. At most two rows: when more don't fit, the last cell is All collections.
- Phones get two narrower columns.

**Out of scope:** collection cards on pages (`Nested`, `CollectionBlock`).

**Design notes:** Columns from the grid's width (`stripColumns`: cards at least 232 px, 150 px under 600 px); `stripFit` keeps two rows. A first attempt (cards spanning two rows) misread the request and was reverted the same night.

**Files:** `web/src/ui/home/CollectionStrip.tsx`, `web/src/styles/home.css`, `web/src/ui/home/strip_counts.test.tsx`, `web/e2e/web_home.spec.ts`.

**Done when:** the evidence passes and the site is deployed.

**Acceptance:** `vitest:strip_counts` (top-level only, columns, two-row fit), `e2e:web_home` (no sideways scroll, Kitchen not on Home).

### WP-10.65 — Effects on page headers and backgrounds

**Goal:** The same effects on a collection page's header and background, saved as new images (ADR-0021 §4).

**Spec refs:** ADR-0021 §4; LIB-13

**Depends on:** WP-10.64

**In scope:**
- The header picker gains an Effect tab: effect tiles, page colours or riso inks, and a size control. "Save header" writes a new `collection_media` image and points the page at it, and keeps the old header.
- The background picker gains an image background with an effect, a pattern size and "Fade into page colour", plus a live check of text contrast against 4.5:1.
- "Use as page header" in an item's version menu.

**Out of scope:** the Mac (it ignores `collection_media`).

**Design notes:** The background fade and its contrast check use the page's own colours, so text stays at or above 4.5:1 on average.

**Files:** `web/src/core/page/{style,editor,media_fx,page_effects}.ts`, `web/src/ui/page/style/{CoverPicker,BackdropPicker,FxTiles,HeaderEffects,BackgroundEffects,HeaderStyle}.tsx`, `web/src/ui/page/style/pageFx.ts`, `web/src/ui/page/{headerTarget,PageBackdrop,PageHeader}.tsx`, `web/src/ui/library/VersionStrip.tsx`, `web/e2e/web_page_effects.spec.ts`. No migration: storage fits the current schema (ADR-0021 §4).

**Done when:** the evidence passes and the site is deployed.

**Acceptance:** `vitest:page_effects` (the contrast check and the props), `e2e:web_page_effects` (style a header and a background, then reload); `make test-web`; screenshots at 1440 px light and dark.

### WP-10.64 — Image effects: the engine and the editor

**Goal:** Bake print and screen effects into new image versions (ADR-0021 §3). The user, 2026-11-15: "Risograph, ascii, overprint. Bitmap. Inkbleed. Halftone. CRT Screens. Nosiey halftone. … Dithering."

**Spec refs:** ADR-0021 §3

**Depends on:** WP-10.63

**In scope:**
- `web/src/core/effects/`: pure, deterministic RGBA functions for halftone, noisy halftone, riso, overprint, dither, bitmap, ink bleed, ASCII and CRT, run in a Web Worker. Sizes are relative to a 1000 px long side.
- The editor sheet from the approved mockups: preview, compare, effect grid, presets, controls, inks and paper, and "Save as new version" (full size, at most 2048 px, lossless WebP or PNG, an `effect` asset). The phone layout too.
- Remake from these settings, New effect and Delete version in the version strip.

**Out of scope:** FLUX edits; effects on video; live (unbaked) effects.

**Design notes:** Effect ids are `halftone`, `noisy_halftone`, `riso`, `overprint`, `dither`, `bitmap`, `ink_bleed`, `ascii` and `crt`; labels come from `effects.name.*` and `effects.preset.*`. `shown_asset_id` is written only after the effect asset is marked uploaded, because the server refuses a pending one.

**Files:** `web/src/core/effects/*`, `web/src/workers/{effects.worker,effects_host,effects_client,effects_protocol}.ts`, `web/src/ui/library/EffectsEditor.tsx`, `web/src/ui/library/versions.ts`, `web/src/ui/content/MediaPane.tsx`, `web/src/ui/library/{effects_editor,VersionStrip}.ts(x)`, `web/src/data/versions.ts`, `web/e2e/web_effects.spec.ts`

**Done when:** the evidence passes and the site is deployed.

**Acceptance:** `vitest:effects` (pinned output hashes for every effect and preset in Node), `vitest:effects_editor`, `e2e:web_effects` (bake a version, show it on the card, remake it, delete it); `make test-web`; screenshots at 1440 px and 390 px.

### WP-10.63 — Image versions and hosted cut-outs

**Goal:** Replace the 115 MB in-browser cut-out model with fal.ai's BiRefNet through an Edge Function. Keep the original and the cut-out as versions of an item, and let the user pick which version shows (ADR-0021 §1–2). The user, 2026-11-15: "can you make the image cutout model not be local? Have an image edit pipeline. make it save the origina. and the cutout."

**Spec refs:** ADR-0021 §1–2; supersedes ADR-0014 §1, §5 and §6

**Depends on:** WP-10.18, WP-10.19, WP-10.59

**In scope:**
- Migration 0045:
  - asset roles `cutout` and `effect`; columns `source_asset_id`, `label` and `edit_params`; acquisition `edit`;
  - client delete of `effect` assets;
  - `items.shown_asset_id`;
  - `polish_complete_mine` takes the raw cut-out, and the claim reply hands back a stored cut-out for reuse;
  - `polish_cutout_begin_mine` and `polish_cutout_end_mine`, with a daily cap.
- The Edge Function `cutout` (fal `fal-ai/birefnet/v2`, nothing stored at fal).
- The browser queue calls the function, and the ONNX model and everything around it are removed.
- One shown-image rule, with `tools/fixtures/shown-image-cases.json`.
- The version strip in the item panel.

**Out of scope:** the Mac reading `shown_asset_id` (a follow-up WP); cut-outs for non-product images; FLUX edits; a server claimer.

**Design notes:**
- fal is called with "General Use (Heavy)" and `mask_only: true`, chosen from 18 real calls on the three CC0 bench photos. The mask is an 8-bit greyscale PNG at exactly the posted size, and equals the alpha of fal's RGBA output bit for bit. Warm calls take 0.55–0.94 s, and the masks are 25–45 KB. Heavy kept the watch head clean where Light left a ragged piece of strap and Light 2K took the whole pillow.
- The browser composes the raw cut-out from the cover's own RGB and the mask, so fal never changes the colours (SHOP-07).
- A padding or shadow change reuses the stored cut-out that the claim reply hands back. Only Re-run calls fal again.
- `'wasm-unsafe-eval'` stays in the CSP: Excalidraw's font subsetting (HarfBuzz) needs it when a board is exported. ADR-0021 is amended to say so.
- The card keeps the newest uploaded polished image while a re-run is pending (phase-7 QA #2); `tools/fixtures/shown-image-cases.json` holds this rule.

**Files:**
- `supabase/migrations/0045_image_versions.sql`, `supabase/tests/{image_versions,polish_mine,authz_rpc,schema_rls,retention}.test.sql`
- `supabase/functions/cutout/*`
- `web/src/core/cutouts/{remote,legacy,queue,pipeline,segmenter}.ts`, `web/src/workers/*`, `web/src/data/{cutouts,versions}.ts`
- `web/src/ui/library/{media,versions,effects_editor}.ts(x)`, `web/src/ui/library/VersionStrip.tsx`, `web/src/ui/settings/Cutout*.tsx`
- `web/e2e/{cutout_function,web_cutouts.spec,web_versions.spec}.ts`, `tools/fixtures/shown-image-cases.json`

**Done when:** the evidence passes, 0045 is applied to the hosted project, `FAL_KEY` is set there, `cutout` is deployed, and the site is deployed.

**Acceptance:** `pgtap:image_versions`, `pgtap:polish_mine`, `pgtap:authz_rpc`; `deno:cutout`; `vitest:shown_image`, cut-out queue tests; `e2e:web_cutouts` against a fake fal; `make test-db`, `make test-deno`, `make test-web`, `make lint`, `make exclusions`, `make coverage`.

### WP-10.62 — Subcollections as folders, with automatic colour schemes

**Goal:** A parent collection can show its subcollections as a stack of paper folders. The user, 2026-11-14, linking a Framer component (angelic-requests-366363.framer.app): "Add this component as an option for subcollections. Add color schemes auto." The component is a drawer of overlapping folders with tabs, a two-digit index and a large lowercase name. Hovering greys the others, lifts the hovered folder and fans three pictures out of it; a variant tilts it in 3D.

**Spec refs:** LIB-13; ADR-0018 §4

**Depends on:** WP-10.49 (nested collections), WP-10.53

**In scope:**
- Page props `children_look` (`cards` | `folders`), `children_palette` (`auto` | `pastel` | `earth` | `mono`) and `children_hover` (`lift` | `tilt`). Absent means cards, auto and lift. They are validated on read in `web/src/core/page/style.ts`. No migration: the server checks block props only for type and size (0024).
- Customize gains a Subcollections section on pages that have children: the strip switch (new), "Show items from subcollections" (moved here), Cards or Folders, then the colour scheme and the hover.
- All collections gains a Piles or Folders switch (`prefs.collectionsLook`, browser-only).
- **Colours:** Auto takes the subcollection's cover colour, else a saturation-weighted blend of its newest pictures' dominant colours, softened to a pastel of similar lightness. No colour, or only greys, gives a stable pastel from a hash of the id, and neighbours of nearly one hue are pulled apart. Pastel is the Framer set, Earth six muted colours, Mono tints of the accent. Light and dark versions; ink from `textColorFor`, AA on every fill.
- **Folders:** one link per folder; SVG tab slant; overlapping rows of alternating widths with straight, flush outer edges and square 3–4 px corners; a lone last folder spans the row. One folder per row below 560 px. Hover greys the others, lifts the folder and fans its three newest pictures (rise capped at a third of the row step; fans mount on first hover or focus). Tilt follows the pointer. Reduced motion keeps only the colour change; touch has no hover.

**Out of scope:** a synced choice for All collections; folders inside the collection card block (it holds one collection); a new display font (names use Instrument Sans 500, lowercase in CSS only).

**Design notes:**
- The resting stack has no tilt or offsets: an early hand-made tilt read as misalignment. Variety comes from the alternating widths and tab lengths.
- On dark pages, auto colours from yellow or brown pictures come out olive; they still pass AA.
- A hovered folder's fan sits over the lower edge of the folder behind it, as in the Framer piece.

**Files:** `web/src/core/page/{style,folders}.ts`, `web/src/ui/home/FolderStack.tsx`, `web/src/styles/folders.css`, `web/src/ui/page/Nested.tsx`, `web/src/ui/page/style/ChildrenPickers.tsx`, `web/src/ui/page/inspector/StylePanel.tsx`, `web/src/ui/views/CollectionsView.tsx`, `web/src/prefs/prefs.ts`, `web/src/messages/en.json`; tests `folders.test.ts`, `folder_stack.test.tsx`, `e2e/web_folders.spec.ts`.

**Acceptance:** `vitest:folders`, `vitest:folder_stack`, `e2e:web_folders`; `make test-web`, `make lint` pass; screenshots at 1440 px light and dark and at 390 px.

**Done when:** the evidence passes and the site is deployed.

### WP-10.61 — A quick note in the popup; drag anything in to save it

**Goal:** The user, 2026-11-14: "Firefox Extension Quick Note: add quick note inside Firefox extension", and "I drag something (image, link, page, anything) into the firefox extension (say pinned to task bar), it ingests it."

**Spec refs:** CAP-05, CAP-01, CAP-04

**Depends on:** WP-2.18 (the quick-note sidebar), WP-10.60

**In scope:**
- **Popup quick note:** a first-class "Quick note" section with its own draft (never the sidebar's), "Attach this page" on by default, Save or Ctrl/Cmd+Enter through the sidebar's `saveNote` path. The popup's bookmark-on-open is unchanged.
- **Toolbar drops are impossible:** Firefox gives an extension's toolbar button no drop events (MDN `action` API; `ext-browserAction.js`), and a drop is not a user action for `permissions.request` (`UserActivation::IsUserInteractionEvent`), so no drop path prompts.
- **The sidebar is a drop target** for files, images, links, tabs, text and HTML, with a drop overlay and a results list.
- **In-page drop shelf:** a target slides in at a screen edge while the user drags on a page. It is registered with `scripting.registerContentScripts` only on origins Firefox has granted, top frame only, excluding the user's own server. Option "Show a drop target when I drag on a page" (on by default, local; turning it on asks for `<all_urls>` in that click). It counts trusted drags only, never cancels the page's drag events, and stops when the option is off or access is revoked.
- **Ingest:** `drop/classify.ts` sorts each drop. Files go to image, video (200 MiB) or file (50 MiB) by their bytes; a tab or browser address to a bookmark; a dragged image to the image routes (fetch-url when no grant); a link to a link item; YouTube or Vimeo to a linked video; text to a text item. No automatic screenshots.

**Out of scope:** drops onto the toolbar button (not possible in Firefox); Chrome.

**Design notes:**
- Tab drags carry `text/x-moz-text-internal`, not `text/x-moz-url` (Firefox's tab drag code sets neither the URL nor plain text); the classifier takes both.
- WebDriver cannot end a native drag with a drop, so the shelf e2e starts a real trusted drag and then hands the data to the shelf directly; the trusted drop itself is covered by unit tests.
- A sidebar drop from page content is credited to a page only when the drag can be tied to its tab; otherwise it is saved with no source page.

**Files:** `extension/src/drop/classify.ts`, `extension/src/acquire/file_capture.ts`, `extension/src/background/{drops,drop_shelf}.ts`, `extension/src/content/drop/*`, `extension/src/panel/drop.ts`, `extension/src/popup/quick_note.ts`, the popup, panel and options pages, `_locales/en/messages.json`, `vite.config.ts`; tests beside them and `e2e/drop_save.spec.ts`.

**Acceptance:** the classifier, shelf, popup and drop-save unit tests and `e2e:drop_save`; `make test-ext`, `make test-e2e`, `make lint` pass. By hand: drag a tab from the tab strip onto the sidebar.

**Done when:** the evidence passes and the add-on is rebuilt.

### WP-10.60 — Save videos like images: stored files, linked posters, a player

**Goal:** Videos are saved like images. The user, 2026-11-14: "i cant save videos either. add that. we want to save videos like images. hover autoplay yt style. and if we click it its opens a video player inside our site. we will start for images and more slowly start saving it ourselves instead of just linking same with site stuff." A video whose file can be fetched is stored (the bytes in Storage, with a poster); any other video is linked with its poster; the web library previews on hover and plays in its own player (ADR-0020).

**Spec refs:** CAP-04, CAP-07, CAP-11, READ-01, READ-03, LIB-13, DEC-10, TEST-46

**Depends on:** WP-4.3, WP-10.12, WP-10.28, WP-10.55

**In scope:**
- **Data contract** (all clients): type `video` for stored and linked videos; `source_kind = video`, `source_kind_by = page`; `source_facts.duration` in seconds (merged with the facts already there). A stored video has an `original` in `originals` (mime sniffed from the bytes: `video/mp4`, `video/webm`, `video/quicktime`, `video/ogg`; width, height, bytes, sha256) and a `thumbnail` in `derived` (a JPEG or WebP frame ≤ 512 px near min(1 s, 10% of the duration)) that is `cover_asset_id`, with `dominant_color`. A linked video has no original; its poster is the link-preview `preview` and/or a labeled `screenshot`. YouTube and Vimeo keep their `transcripts {state: queued}` row; clients write none for a stored video from any other page.
- **Status:** a stored video (a live `video/*` or `audio/*` original) requires that original, its poster only when a poster row exists (thumbnails, else a fallback `screenshot`), plus the transcript once available; `available_offline` is `complete_here` with no reading-state condition. A video with no such original (none, an image, or deleted) keeps the transcript rule. The status input carries `mime` and `deleted_at` per asset. SaverCore, `extension/src/status.ts` and `tools/syncsim/status.py` in step, with new cases in `tools/fixtures/status-cases.json`. SaverCore's pinned downloads follow the required assets, so a pinned stored video downloads its file.
- **Server:** migration 0044 (transcribe from a stored `video/*` or `audio/*` original, waiting for its upload; an original on a video supersedes the URL job); Storage `file_size_limit` 256 MiB.
- **Worker:** the transcribe asset path (stream with `Storage.download_to`, ffprobe duration and the 3 h limit, ffmpeg 16 kHz mono, faster-whisper; no captions, no yt-dlp).
- **Extension:** a video route in acquisition with a byte sniffer (ftyp `isom`, `mp4*`, `avc1`, `M4V`, `qt`; EBML `1A45DFA3`; Ogg), the client cap `MAX_VIDEO_BYTES` = 200 MiB, the poster frame, hover-save and the context menu on `<video>`; `blob:` (MediaSource), HLS and DASH sources, DRM and files over the cap are saved linked, the last with the notice "Too large to keep, saved as a link".
- **Web library:** drop or pick a video file (over the cap: a toast, nothing saved); video cards with a muted hover preview after a delay (`preload` none or metadata; not on touch, not with reduced motion); the player in the open item, streaming a signed URL with Range requests, re-signing on a media error and restoring `currentTime`, playing the local bytes before upload; `file` items with a `video/*` original play too; YouTube (`youtube-nocookie.com/embed/<id>`) and Vimeo (`player.vimeo.com/video/<id>`) embeds built only from a parsed id; CSP `media-src` adds the Supabase API origin, `frame-src` the two hosts.

**Out of scope:** downloading YouTube, Vimeo or streamed videos on the server; a derived hover clip; a Mac or iPhone player and video capture on Apple clients; a streamed hash or chunked upload from a Blob; per-user quotas; raising the hosted Storage limit (a dashboard step for the user).

**Design notes:**
- Do not reuse `preview` for a poster made on the client: `preview` belongs to link-preview (exempt from Needs attention, cleared by Refresh preview).
- The extension keeps a video's bytes after upload (eviction of uploaded originals was removed). Its screenshot fallback poster follows the screenshot option and is stored as role `screenshot`, labeled as a screenshot.
- macOS: H.264 and VP9 frames cannot be read in Firefox's event page (no compositor for the hardware decoder); AV1 works. The poster then comes from the page, else the screenshot fallback, else none. Follow-up: WebCodecs software decode.
- A stored video is told from a linked one only by its original row; clients push the item and its assets in one batch so a peer seldom sees the item without it.
- The status rule and 0044 both treat a video original with an `audio/*` mime as media, so an audio file saved as a video still transcribes.
- The local `file_size_limit` takes effect on the next restart of the local stack; until then uploads over 50 MiB get 413 locally.

**Files:** `supabase/migrations/0044_video_originals.sql`, `supabase/config.toml`, `supabase/tests/{video_assets,jobs_gating}.test.sql`; `worker/saver_worker/handlers/transcribe.py`, `worker/tests/transcribe/{fakes,test_transcribe_stored,test_transcribe_job,test_transcribe_tools}.py`; `tools/syncsim/status.py`, `tools/fixtures/status-cases.json`; `apple/Packages/SaverCore/Sources/SaverCore/Status/StatusDerivation.swift`; `extension/src/status.ts`; the extension's acquisition, capture and locale files; the web library's capture, cards, open item, player, CSP and `web/src/messages/en.json`; `docs/adr/0020-stored-videos.md`.

**Acceptance:** `pgtap:video_assets`; `pytest:worker/tests/transcribe/test_transcribe_stored.py`; `checklist:WEB-16` — TEST-46 on the local stack in Firefox (with the rebuilt add-on) and Chrome, and the Mac app pulling; the status cases pass in all three layers (`make test-sync`, `make test-ext`, SaverCore's status tests); `make test-db`, `make test-worker`, `make test-ext`, `make test-web`, `make lint`, `make exclusions`, `make coverage` pass. The extension's and the web library's own test ids are added here when their parts land.

**Done when:** the evidence passes, the hosted Storage limit is raised and 0044 is applied to the hosted project with the user's go-ahead, and the site and the add-on are rebuilt.

### WP-10.59 — Item detail Direction A: the note sheet, chips, Info footer, media fallbacks; screenshot-cover cards

**Goal:** The open item's details column reads as one quiet column with the user's own note as its most prominent block after the title, and the media pane never says "No image was saved". The user, 2026-11-14: "The note section needs to be more prominent. These aren't speaker notes, they're our personal ideas; we want the area to take them to be distinct as well as prominent." Approved mockups: Direction A (a saved page, an AI-named picture), the media pane fallbacks, and the site card's "screenshot cover".

**Spec refs:** LIB-05, LIB-09, LIB-15; R-29 (WP-10.25); ADR-0013 §2

**Depends on:** WP-10.25, WP-10.53, WP-10.55, WP-10.58

**In scope:**
- **Details column, top to bottom:** the position and Close; the title in the display serif (28 px) with one meta line (the site's icon and linked domain, then the author and reading time when the page gives them, else when it was saved), or for an AI-named picture the line "✦ Named from the picture" with Undo and Rename; one muted paragraph (the page's description, or the AI name's facts); a picture's source page as one link line. Then the action row, then only the panels that have something to say (the preview line only while it has a note; a product's values only when it has a price, a price seen or an as-of time; a lot always), then the note sheet, then one row of chips.
- **Action row** (`organize/ItemDock.tsx`, dock variant `row`): one labeled primary ("Open site" for a page, link, article, video, product or lot with a web address; "Download" for a picture or file whose original is uploaded; none for a note), then quiet icon buttons (Open the source, Mark as read or unread, Favorite with a filled heart when on, Copy link, Archive) and More (Pin on a collection page, Add to collection, Refresh preview, Move to Trash). It stays a toolbar with one Tab stop and the arrow keys. On a phone it is the bar at the panel's foot.
- **Note sheet** (the notebook's compact editor, restyled): a paper sheet of its own (`--paper`, `--paper-ink`), ruled every 28 px under each line of Newsreader 17/28 text, with the rules scrolling with the text; a 14 px radius, a ring and a shadow (firmer on light themes, where the paper is near the column's white); headed "YOUR NOTE" in mono in a warm label colour mixed from the theme tokens, with "Open as notebook"; the placeholder "What's the idea? Why is this worth keeping…". It grows to fill the column (230 px at least) and scrolls inside. Conflicts, revisions and the slash menu are unchanged.
- **Chips:** the item's tags and collections, the dashed "+ Tag" and "+ Collection" chips that open their editors, and the note pass's suggestion as the accent chip "Add to {name}?" with ×.
- **Foot and Info:** one muted line, "Saved from {client} · when · sync state" (each "·" sits before the part it introduces and is clipped when that part starts a wrapped line, so no line starts or ends on one); Info opens the facts said nowhere else (Picture type and size, Saved, Saved as under an AI name, Stored, Changed, In Trash) and is remembered per browser (localStorage, wrapped in try/catch).
- **Media pane fallbacks**, first one we have wins: (1) a page screenshot in a plain browser frame with the site in its bar and "SCREENSHOT" at its end, and "As you saw it when you saved it · {date}" under it; (2) for an article with its readable copy and no picture, the copy's opening on a paper sheet that opens Read; (3) the page placard on the site's theme colour (else its colour): the site's icon on a white tile (none without an icon: no letter in a frame), site · domain, title, description and Open site. Pictures and products without a picture get the placard; a picture still uploading says it is arriving.
- **Screenshot cover card** (`faces/Site.tsx`, look `screenshot`, replacing `browser`): the top of the page full bleed at 16:10 with no window drawn round it, the site's icon and address on a dark chip at its foot (hidden while the hover bar is up; kept clear of the bar on touch screens; hidden on cards under 240 px), then "author · N min read" (else the site's name), the title and the description. The picture has no blur, blend or mask and no hover zoom (WP-10.58) and keeps its "Page screenshot" label. The order is unchanged: screenshot, else preview image, else icon tile, else the typeset cover.

**Out of scope:** letting the preview image win over the screenshot on cards (LIB-15 puts the screenshot first); new data or migrations.

**Design notes:**
- Colours are the existing tokens (`--paper*`, `--ink`, `--surface*`, `--accent`, `--urge-day`), so every theme works; the mockups are dark only.
- "Saved as" moved from under the AI name into Info; the AI facts are the column's paragraph.
- The phone keeps one scroll: the picture, then the details with the note under the title, the action row as the bottom bar.

**Files:** `web/src/ui/library/{Overlay.tsx,AiName.tsx}`, `web/src/ui/library/organize/{ItemDock.tsx,ItemChips.tsx,TagsField.tsx,CollectionsField.tsx,NotePass.tsx,NoteEditor.tsx,download.ts,preview_refresh.ts}`, `web/src/ui/notebook/Notebook.tsx`, `web/src/ui/content/{MediaPane.tsx,ListingPanel.tsx}`, `web/src/ui/faces/{Site.tsx,site_layout.ts,layout.ts,kind_layout.ts}`, `web/src/ui/kit/dock.tsx`, `web/src/styles/{notebook.css,dock.css,faces.css}`, `web/src/styles.css`, `web/src/messages/en.json`; tests beside them and `web/e2e/{web_organize,web_link_preview,web_card_faces}.spec.ts`.

**Acceptance:** `vitest:overlay_dock`, `vitest:item_dock`, `vitest:item_chips`, `vitest:media_fallback`, `vitest:listing_panel`, `vitest:note_editor`, `vitest:ai_name_panel`, `vitest:site_face`; `e2e:web_organize`, `e2e:web_link_preview`, `e2e:web_card_faces`; `make test-web`, `make lint`, `make coverage`; a look in Chrome at 1440×900 and 390×844, light and dark.

**Done when:** the evidence passes and the library is deployed.

### WP-10.58 — Screenshots on listing saves; a flat site tile

**Goal:** A page saved with "Save item" (or as a listing from the popup or "Save for later") has a picture. The user, 2026-11-13, on a website that opened to "No image was saved with this item.": "The save website should take a screenshot of the current screen in browser so if nothing is found we at least have that." Also: "little visual scratches" on the website card.

**Spec refs:** LIB-15, CAP-03; ADR-0013 §2

**Depends on:** WP-10.12, WP-10.37

**In scope:**
- **Extension:** `saveListing` reads the page head and takes the screenshot before the listing read, the commit and the HUD, as a page save does, and writes the head fields with the item. After the commit the listing's own photo is saved first, then the screenshot, preview image and icon (`LinkPreviews.start`). The screenshot becomes the cover only when there is no usable cover, so a listing photo stays the cover; a page with no listing photo shows the screenshot. The screenshot option and the visible-tab check apply.
- **Healing:** reopening the popup or "Save for later" on a listing that has no picture of any kind (`LinkPreviews.lacksPicture`: no original, polished, screenshot or preview) takes the screenshot then; one with a picture takes none.
- **Web:** the site card's tile and cover looks lose the overlay-blended grain and the masked dot grid, and the tile's icon no longer zooms on hover. Those layers were split into GPU tiles under the hover bar and showed as dark hairlines. An icon narrower than 64 px shows at 32 px in the tile.

**Out of scope:** screenshots for links saved without an open tab (would need a server-side browser); screenshots on page visits without a user action.

**Design notes:**
- The listing photo is saved before the screenshot, so the cover never flickers from screenshot to photo.
- No new migration: assets already allow role and acquisition `screenshot` in `originals`.
- The hairlines did not reproduce in a software raster; the fix removes every blended or masked layer under the hover bar rather than tuning one. Checked in Chrome at DPR 2 on a hovered tile.

**Files:** `extension/src/background/{menu_saves.ts,link_preview.ts,link_preview_save.test.ts}`, `web/src/ui/faces/{Site.tsx,site_face.test.tsx}`.

**Acceptance:** `vitest:link_preview_save` (4 new cases), `vitest:site_face`; `make test-ext`, `make test-web`, `make lint`.

**Done when:** the evidence passes and the library is deployed; the Firefox add-on is rebuilt.

### WP-10.57 — Smart spaces

**Goal:** A collection can fill itself from a rule. The user, 2026-11-13: smart spaces, rule-based auto-sorting collections, with the rule written from a sentence by the model; it must "work right and smooth and help us rather than be useless or cause more work undoing it".

**Spec refs:** R-52; ADR-0019 (the model and its budget)

**Depends on:** WP-10.55, WP-10.52

**In scope:**
- **Storage:** `collections.rule` (0041), null for an ordinary collection; `app_private.smart_rule_valid` checks it, `tools/fixtures/smart-rule-cases.json` pins the check for SQL and TypeScript. Client-writable, last-writer-wins. `assistant_calls` gains mode `rule`.
- **Rule:** `{v: 1, match: all|any, when: [1–8 conditions]}` over kind, type, tag, site, text, saved within N days, read, and collection (real memberships only, so spaces cannot loop); each condition may be negated.
- **Model:** the Edge Function `assistant-rule` turns a sentence into a rule (DeepSeek V4.1 Flash through OpenRouter, strict JSON schema). Tags, sites and collections are sent as data, collections by reference, never by id; anything the user does not have is dropped and named in `unmatched`; the summary to confirm is built from the rule actually returned. Budget peek before, call log after.
- **Web:** rules are evaluated on the device (`core/smart_rule.ts`); a space shows its matches beside the items added by hand, writes no membership rows, and rolls its count up the sidebar. "Make smart" / "Edit rule" opens a dialog: a sentence field, editable condition chips, a live count of matches, and Remove rule with Undo.
- **Switch:** `smart_spaces` hides the sentence field; rules keep working and are edited by hand.

**Out of scope:** server-side membership; matches leaving the Inbox.

**Design notes:**
- A rule never moves or copies items, so turning a space back into a collection loses nothing.
- Text conditions match word starts ("cat" matches "category").
- Words for text rules are kept per item between library builds, so a rebuild with 5,000 items stays under 10 ms.

**Files:** `supabase/migrations/0041_smart_spaces.sql`, `supabase/tests/smart_spaces.test.sql`, `tools/fixtures/smart-rule-cases.json`, `supabase/functions/assistant-rule/*`, `supabase/functions/_shared/assistant/budget.ts`, `supabase/config.toml`, `web/src/core/{smart_rule.ts,smart_ask.ts,scope.ts,organize.ts}`, `web/src/data/smart_ask.ts`, `web/src/ui/library/organize/{SmartRuleDialog.tsx,SidebarMenus.tsx}`, `web/src/ui/library/{Sidebar.tsx,counts.ts,cover.ts,ScopeHeader.tsx}`, `web/src/ui/page/{PageHeader.tsx,controller.ts}`, `web/src/ui/settings/AiSettings.tsx`, `web/src/messages/en.json`.

**Acceptance:** `pgtap:smart_spaces`, `deno:assistant-rule`, `vitest:smart_rule` (the fixture agrees), `vitest:smart_ask`, `vitest:smart_space`, `e2e:web_smart_spaces`; `make test-db`, `make test-deno`, `make test-web`, `make lint`.

**Done when:** the evidence passes, 0041 is on the hosted project, assistant-rule is deployed and the library is deployed.

### WP-10.56 — Read later, mark as read, reader view

**Goal:** Saved reading is read, not just kept. The user, 2026-11-13: reader view ("no ads, recipes from JSON-LD"), read later and mark as read.

**Spec refs:** R-52; DEC-10 (reading content)

**Depends on:** WP-10.55

**In scope:**
- **Server:** the Edge Function `reader` does the archive job's work on a project without the Python worker: the page is fetched under the fetch-url policy, read with Readability on linkedom, rebuilt from an allow-list, its images stored in `derived` (any that cannot be stored are removed), and a JSON-LD recipe put first. `reader_tick` (0043) posts to it every minute when an archive job waits; the shared secret is in Vault and in the function's secrets. Parsing is capped (1 MiB, 20,000 tags, depth limits, a CPU budget per request).
- **Web:** Mark as read and unread (`items.read_at`) in the open item's dock and the card's menu, with Undo; read items carry a quiet mark. A "Read later" view lists unread reading items (articles, and pages that say they are articles) with a count. The open item has a Read mode: the stored article in a sandboxed frame, sanitized again, its images inline, fine reading type (serif or sans), minutes and byline. A bookmark without reading content offers "Make readable".
- **Switch:** `reader` turns off Make readable; existing reading content still opens.

**Out of scope:** Try again for a failed copy; highlights.

**Design notes:**
- The frame has no scripts and the app never reaches inside it; switching the font reloads it.
- A recipe's ingredients and steps come first, so a recipe page reads without its ads and stories.

**Files:** `supabase/functions/reader/*`, `supabase/migrations/0043_reader_cron.sql`, `supabase/tests/{reader_tick.test.sql,retention.test.sql}`, `Makefile`, `supabase/config.toml`, `web/src/core/reading.ts`, `web/src/ui/content/{MediaPane.tsx,reader.ts}`, `web/src/ui/library/organize/{ItemDock.tsx,ItemContextMenu.tsx,read.ts}`, `web/src/ui/library/{Card.tsx,CardHoverBar.tsx,Overlay.tsx,Sidebar.tsx}`, `web/src/ui/route.ts`, `web/src/ui/settings/AiSettings.tsx`, `web/src/messages/en.json`.

**Acceptance:** `pgtap:reader_tick`, `deno:reader`, `vitest:read_later`, `vitest:mark_read`, `vitest:reader_frame`, `vitest:reader_view`, `e2e:web_read_later`; `make test-db`, `make test-deno`, `make test-web`, `make lint`; on the hosted project the waiting archive jobs complete.

**Done when:** the evidence passes, 0043 and the reader function are on the hosted project, and the library is deployed.

### WP-10.55 — Smart bookmarking: page facts and cards by kind

**Goal:** A saved page shows what it is. The user, 2026-11-13: "do something like this for things we saved to read ... extract the name, author, website name, min read, etc." and "make it able to adapt aspect ratios, im not sure how I feel about tall ones so that may change but lets try it as is".

**Spec refs:** R-52; LIB-15 (link previews)

**Depends on:** WP-10.12, WP-10.51

**In scope:**
- **Server:** link-preview reads the page's own JSON-LD (else og:type) for its kind (article, recipe, product, book, movie, video, music), author, publish date, section, minutes and a recipe's, book's or film's details. 0039 adds `items.source_kind` (with `source_kind_by`: page, ai or user), `source_author`, `source_published_at`, `source_section`, `source_facts` and `read_at`.
- **Web:** the preview queue writes the facts (a kind the user set is never overwritten) and asks once more for pages checked before facts existed. Faces: a reading card (the picture's own shape held between 4:5 and 2:1, kicker "site · section", "By author · N min read", an arrow; with no picture, the site's color and a pattern), a book cover, a poster and a recipe card. Every height is measured before images load, so the masonry and grids hold.
- **Switch:** `kind` turns the kind faces off; nothing stored changes.

**Out of scope:** a model's guess for a page that says nothing about itself (`source_kind_by: ai` is reserved for it).

**Design notes:**
- Only what the page says about itself is used; nothing is made up.
- Tall reading cards are allowed for now; the clamp is one constant (`READING_RATIO`).

**Files:** `supabase/functions/link-preview/{parse.ts,handler.ts,*_test.ts}`, `supabase/migrations/0039_page_facts.sql`, `supabase/tests/page_facts.test.sql`, `web/src/core/previews.ts`, `web/src/data/{previews.ts,library.ts}`, `web/src/core/ai_features.ts`, `web/src/ui/faces/{Kind.tsx,kind_layout.ts,layout.ts,index.tsx,site_layout.ts}`, `web/src/styles/faces.css`, `web/e2e/web_card_faces.spec.ts`.

**Acceptance:** `deno:link-preview` (page facts), `pgtap:page_facts`, `vitest:preview_queue`, `vitest:kind_faces`, `e2e:web_card_faces`; `make test-db`, `make test-deno`, `make test-web`, `make lint`.

**Done when:** the evidence passes, 0039 and link-preview are on the hosted project, and the library is deployed.

### WP-10.54 — AI names that hold up

**Goal:** The naming job is right more often and never costs more for being wrong. The user, 2026-11-13: "Make sure to thoroughly evaluate deepseeks performance, your job is to get it working as smooth as possible, correctly."

**Spec refs:** ADR-0019, R-52

**Depends on:** WP-10.45, WP-10.52

**In scope:**
- **Evaluation:** all 206 hosted DeepSeek outputs judged on three lenses (faithful, useful, rules); 17% were bad on two or more, 3% failed. A 63-item regression set.
- **Prompt:** examples that show the form only; fact rules (a count is separate things, sizes as stated, no colours as materials, the maker as the text names it); keep a clean current title's words; never blend titles from two pages; summaries for shop pages; homepages, repositories, headlines and "Pin on" boards.
- **Checks in the handler:** facts the text does not state are dropped; details are cut at a word; a clean current title is kept; web titles lose site labels; a name the text does not support is not used without a picture; numbered file names are not names.
- **Retries and cost:** no call for an item with nothing to name it by; an empty name is asked for once more; an invalid answer is tried twice at most; a thing whose picture failed to download waits for it; temperature 0.2. 0042 keeps six decimals of cost and logs latency, the serving host, the prompt version, whether the picture went and why an answer went unused; the job's inputs drop image-viewer suffixes, boilerplate and "Pin on" titles, and a note's collection examples never include the note itself.

**Out of scope:** reasoning on and larger pictures (experiments for later).

**Design notes:**
- `input_key` stays `title:v1`: a new key would rename the whole backlog.
- A shop's own name is its brand (CB2 on cb2.com); marketplaces are not.

**Files:** `supabase/functions/assistant-title/{prompt.ts,handler.ts,schema.json,store.ts,index_test.ts}`, `supabase/functions/_shared/assistant/{budget.ts,budget_test.ts,claude.ts,openrouter.ts,openrouter_test.ts}`, `supabase/migrations/0042_ai_title_quality.sql`, `supabase/tests/ai_title_quality.test.sql`, `docs/dev-plan/02-data-model-and-sync.md`.

**Acceptance:** `deno:assistant-title` (a case per check), `pgtap:ai_title_quality`; `make test-deno`, `make test-db`; the regression set re-run: bad on two or more lenses from 34 of 63 to 5, no control lost.

**Done when:** the evidence passes and 0042 and the function are on the hosted project.

### WP-10.53 — Docks: the board's tools, the page's blocks, the selection and the open item

**Goal:** One dock language for the tools and actions people reach for most. The user, 2026-11-13: "For excalidraw make it bottom or top, left is where our navigation is. For blocks in pages gutter lets try right ... bar selected cards is good idea. same with actions under open item." The phone app-dock nav stays an idea, not built.

**Spec refs:** R-52; the dock proposal (variant A for the board, the right gutter for blocks)

**Depends on:** WP-10.27, WP-10.51

**In scope:**
- **Kit:** `ToolDock`, `DockTool`, `DockSeparator`, `AppDock`, `AppDockItem` and `AppDockCount` (`web/src/ui/kit/dock.tsx`, `styles/dock.css`). A tool dock is a labelled toolbar (arrow keys, Home and End move along it); an app dock is a tray of larger tiles that lift on hover. Colors from theme tokens, motion from the motion tokens, no transform under reduced motion.
- **Board:** a horizontal tool dock at the top centre of the Excalidraw board replaces Excalidraw's toolbar (select, hand, rectangle, ellipse, arrow, draw, text, image, eraser, and add from the collection). A "More tools" tile holds diamond, line, frame and laser. Excalidraw's on-canvas hints stay, under the dock.
- **Page:** a vertical dock in the page's right gutter inserts blocks; a wide page keeps the header's Insert instead (no room for the gutter).
- **Selection:** the selected-cards bar is an app dock (favourite, tag, collection, stack, archive, delete, clear), with the count in its label.
- **Open item:** an app dock of actions under the open item (open, copy link, favourite, collection, archive, delete).

**Out of scope:** the phone app-dock navigation (kept as an idea).

**Design notes:**
- The board dock sits at the top, not the left, because the left is the app's navigation.
- Excalidraw's toolbar is hidden, not removed: it keeps its grid slot so its hints and offsets still work.
- Every dock is labelled; counts a screen reader needs are in the label, not only the badge.

**Files:** `web/src/ui/kit/{dock.tsx,dock.test.tsx,menu.tsx,popover.tsx}`, `web/src/styles/{dock.css,layout.css}`, `web/src/styles.css`, `web/src/ui/page/board/{BoardDock.tsx,BoardStage.tsx,ItemPicker.tsx,board.css,board_dock.test.tsx,board_block.test.tsx}`, `web/src/ui/page/blocks/BoardBlock.tsx`, `web/src/ui/page/{PageDock.tsx,CollectionPage.tsx,page_dock.test.tsx,page_view.test.tsx}`, `web/src/ui/library/organize/{BatchBar.tsx,ItemDock.tsx,ItemActions.tsx,CollectionsField.tsx,batch_bar.test.tsx,item_dock.test.tsx}`, `web/src/ui/library/{Overlay.tsx,overlay_dock.test.tsx}`, `web/src/ui/content/MediaPane.tsx`, `web/src/lib/owners.ts`, `web/src/messages/en.json`.

**Acceptance:** `vitest:dock`, `vitest:board_dock`, `vitest:page_dock`, `vitest:batch_bar`, `vitest:item_dock`, `vitest:overlay_dock`; `make test-web`, `make lint`; e2e `web_board`, `web_collection_page`, `web_library`, `web_organize`, `web_shell`, `web_pages`.

**Done when:** the evidence passes and the library is deployed.

### WP-10.52 — AI and automation switches

**Goal:** Each AI feature can be turned off at any time, and off really means off. The user, 2026-11-13: "add settings panel in app to turn any of these off at any time. we want it to work right and smooth and help us rather than be useless or cause more work undoing it".

**Spec refs:** ADR-0019 (and its WP-10.47 amendment), R-52

**Depends on:** WP-10.38, WP-10.47

**In scope:**
- **Storage:** `user_settings.ai_features` (0038) is a map field merged per key, like `web_prefs`. Keys: names, note_tags, note_tidy and collection_suggest; kind, reader and smart_spaces are reserved for later work. Absent or true means on.
- **On again:** turning a switch on also writes `<key>_on_at`, so the sweep takes only what is saved after that.
- **Server:**
  - The sweep and backfill open no title job when nothing is wanted (`ai_title_wanted`).
  - The claim's inputs carry `want` and leave out the user's tags or collections for a part that is off. The prompt then says "Leave tags empty".
  - The completion drops whatever a switched-off part would write, read at completion, so a switch turned off mid-job is honoured. That covers the name and summary, a note's new tags (the pass's earlier tags are kept), the collection and the tidied text.
  - `job_output` accepts a null name.
- **Web:**
  - Settings gets an "AI and automation" section with one synced switch per existing feature.
  - The library shows saved titles when names are off.
  - The overlay hides the suggestion and the tidy when theirs are off.
  - The note pass writes no tidy while tidy is off.

**Out of scope:** switches for features not built yet (they join as they ship).

**Design notes:**
- The stored AI names stay when names go off, so turning back on restores them.
- An AI tag the user removed never comes back (0036), whatever the switches say.

**Files:** `supabase/migrations/0038_ai_features.sql`, `supabase/tests/ai_features.test.sql`, `supabase/functions/assistant-title/{prompt.ts,store.ts,handler.ts,index_test.ts}`, `extension/src/sync/merge.ts`, `tools/syncsim/client.py`, `tools/fixtures/sync-scenarios/schema.json`, `web/src/core/{ai_features.ts,ai_features.test.ts,note_pass.ts}`, `web/src/data/library.ts`, `web/src/ui/settings/{AiSettings.tsx,SettingsSheet.tsx}`, `web/src/ui/library/Overlay.tsx`, `web/src/messages/en.json`.

**Acceptance:** `pgtap:ai_features` (22), `vitest:ai_features`, `deno:assistant-title` (the prompt's `want`); `make test-db`, `make test-deno`, `make test-web`, `make test-ext`, `make test-sync`, `make lint`; a switch flipped in the browser reaches the server.

**Done when:** the evidence passes and 0038, the function and the library are on the hosted project.

### WP-10.51 — Background patterns, the sticky note as a pad, the link list

**Goal:** Three changes the user asked for on 2026-11-13:
- "Get rid of paper / film ... instead do something like this": opensourceui's background patterns and soft spotlight.
- "the post it note sucks", with the reference of a "note to self" card.
- A "Resources" list as a section option for links.

**Spec refs:** R-46, R-60

**Depends on:** WP-10.27, WP-10.48

**In scope:**
- **Patterns:** the textures become patterns in the ground's own ink, CSS gradients only:
  - hatch either way, dots, fine grain, graph and ruled;
  - spotlight: light from above with a vignette.
  - Only the fine grain lies on the document sheet; the rest stay around it, off the text.
  - A stored `paper` or `film` reads as none. The presets that used them take grain (Dune) or spotlight (Ember).
- **Sticky note:** cream (or a pale tint from the item's id) with a second sheet 6 px behind it.
  - A mono "NOV 12 · NOTE" label with a bookmark, filled when the item is a favorite.
  - The heading upright, the lines in serif italic, to-dos upright with square boxes.
  - No tilt and no clip; under the pointer the top sheet slides 2 px off the pad.
- **Link list:** a new row layout `links`, also offered for "Everything else".
  - One line per item: the site's icon, the name in bold, " / " and the description, and the address in mono at the right.
  - The actions come in over the address under the pointer. A note shows its first line, other items their kind.

**Out of scope:** the reading card and the read-later work (WP-10.52 proposal).

**Design notes:** An older build reads `links` as One row (unknown layouts do), and reads a new pattern id as none.

**Files:** `web/src/core/page/{style.ts,layouts.ts,page_palettes.test.ts,page_layouts.test.ts,page_style_faces.test.ts}`, `web/src/ui/page/{look.ts,PageHeader.tsx,page_look_ground.test.ts}`, `web/src/ui/page/items/{Tile.tsx,ItemField.tsx,catalog_tiles.test.tsx}`, `web/src/ui/page/inspector/inserts.ts`, `web/src/ui/page/style/LookPickers.tsx`, `web/src/ui/faces/{Paper.tsx,layout.ts,card_faces.test.tsx}`, `web/src/styles.css`, `web/src/styles/faces.css`, `web/src/messages/{en.json,look_messages.test.ts}`, `web/src/data/page_styles.test.tsx`.

**Acceptance:** `vitest:page_palettes` (patterns: gradients only; only the grain on the sheet; paper and film read as none), `vitest:page_layouts` (the link list's lines), `vitest:card_faces` (the pad: tint, sheet, label, square to-dos); `make test-web`, `make lint`; e2e `web_card_faces` and the style specs; a look in the browser.

**Done when:** the evidence passes and the library is deployed.

### WP-10.50 — Capture in the sidebar, day groups on their own line, page steps that move through

**Goal:** Four fixes after WP-10.49 (user, 2026-11-13): "today and yesterday should have a bit better separation. should have new line a bit more room"; "The side menu animation for customize is not good. too long too flashy"; "the transition from apartment to bathroom is too quick and feel unnatural. you can add shader transitions"; "instead of having that new note on EVERY single page, just add a text box inside the side menu. and if collapsed a plus button that opens up".

**Spec refs:** R-10, R-14, R-51, R-55

**Depends on:** WP-10.28, WP-10.49

**In scope:**
- **Day groups:** each masonry date group starts on a line of its own. The columns are levelled under the last group, with 36 px of room, and the stamp runs across all columns. Each group's last line is balanced.
- **Customize:** the inspector fades in from 12 px over `--dur`, with no spring, and leaves over `--dur-fast`; a tab change is a quick fade.
- **Capture:** the capture bar leaves Home and every collection page for the sidebar.
  - In the expanded sidebar, a field under the search saves to the collection shown and names it ("Note to Bathroom, or a link").
  - The folded rail and the phone's top bar get a + that opens the same field in a popover.
  - N opens it, and so does text pasted outside a field.
- **Page steps:** a step between collection pages is a view transition. The old page stays as a picture while the new one draws:
  - **deeper:** the old page swells into a blur while the new one opens in a widening lens from where you clicked, about 0.65 s;
  - **up:** the old page closes into a lens while the parent settles back;
  - **across:** a lift and a rise.

**Out of scope:** WebGL transitions (the lens is CSS `clip-path`, blur and scale on the view-transition pictures); the capture bar's own behaviour (unchanged).

**Design notes:** One shared route store sets every `useRoute` reader in one go, so `setRouteTransition` can wrap the change in `document.startViewTransition` with `flushSync`. Only the main scroller is named in the transition (`scene`); the sidebar and the backdrop change live underneath. Without the API, or with reduced motion, the scene's own entry (WP-10.49) plays instead. The + button takes N or a paste only when it shows and no capture field is on screen.

**Files:** `web/src/ui/{route.ts}`, `web/src/ui/library/{viewTransition.ts,view_transition.test.ts,LibraryScreen.tsx,Sidebar.tsx,layout.ts}`, `web/src/ui/library/organize/shortcuts.ts`, `web/src/ui/capture/{CaptureBar.tsx,SideCapture.tsx,capture_bar.test.tsx}`, `web/src/ui/page/{PageHeader.tsx,inspector/Inspector.tsx}`, `web/src/ui/layout/date_stamps.test.ts`, `web/src/styles.css`, `web/src/styles/{capture.css,home.css}`, `web/src/messages/en.json`.

**Acceptance:** `vitest:date_stamps` (a group on its own line with room), `vitest:web_capture` (the sidebar field names and saves to its collection), `vitest:view_transition`; `make test-web`, `make lint`, `make test-web-e2e` pass; a look in the browser at each change.

**Done when:** the evidence passes and the library is deployed.

### WP-10.49 — Scene transitions in the main pane

**Goal:** Moving around the library feels alive, and a bigger step feels bigger (user, 2026-11-13: "navigating between pages feel stale. add transition animations. make them subtle, not in the way of ux. going from navigation switches like different areas should feel more like a transition then going from apartments to bathroom, make it match the level of immersion"). The main pane swapped views in one frame; only a collection page's document faded up, and its backdrop vanished at once when you left.

**Spec refs:** R-55

**Depends on:** WP-10.15, WP-10.27

**In scope:** a scene per view (Home, All collections, Auctions, a list, search, a collection's page) and the change between two (`ui/library/scene.ts`): `area` (another area: the scene clears from a 6 px blur over 520 ms while its parts rise 14 px in turn, 60 ms apart), `deeper` (into a collection inside the one shown: forward from 98.5 %), `up` (to an enclosing one: back from 101.2 %), `across` (a sibling collection, another tag or type: an 8 px rise over 320 ms); none for a change inside a scene (Home's filters, the search's words, an item or stack opening); the page's backdrop fades in and out with its page.

**Out of scope:** exit animations (the old scene goes at once, so it never lies under the pointer), the sidebar.

**Design notes:** Enter only, CSS keyframes with `backwards` fill on a wrapper keyed by the scene, so no transform or filter remains once a scene has arrived (sticky and fixed parts, and the grids' measurements, behave as before). Reduced motion: a 160 ms fade. The collection page's own entry fade is removed: the scene does it.

**Files:** `web/src/ui/library/{scene.ts,scene.test.ts,LibraryScreen.tsx}`, `web/src/ui/page/CollectionPage.tsx`, `web/src/styles.css`.

**Acceptance:** `vitest:scene` (each step's shift); `make test-web`, `make lint`, `make test-web-e2e` pass; a look in the browser at each shift.

**Done when:** the evidence passes and the library is deployed.

### WP-10.48 — Textures that blend, palettes, colors that follow the theme

**Goal:** A collection page looks right out of the box in light and dark (user, 2026-11-12: "The paper and other textures dont really blend well, at all. also going from like a dark to light mode sometimes forces us to manually switch the text color ... premake some color palettes for like text header, background, etc."). Textures were grey SVG noise laid at up to 80 % opacity (paper also a dot lattice) behind the document only: a pale page turned to grey static and the sheet stayed flat. A page's own text and accent colors were fixed hex values, so dark text set on a page that keeps the library's document went unreadable when the library turned dark, and so did the pinned strip's label on a pale backdrop under a dark library.

**Spec refs:** R-46, ADR-0013 §3

**Depends on:** WP-10.15, WP-10.27

**In scope:** textures redrawn as grey noise in a narrow band near white (multiplied on a light ground) or near black (screened on a dark one), so they only darken or lighten the color below in its own hue; the texture also on the document sheet (`::before`/`::after` under its content); paper as fine tooth with soft clouding and faint fibers; `heading_color` (the title, title, subtitle and heading text, row titles); text, heading and accent shown adapted to their ground (`adaptColor`: a color on the same side as its ground is mirrored in its own hue, then made to read: text 4.5:1, heading and accent 3:1), the ground being the document color or the library's live surface; ink outside the document follows the backdrop's tone (`data-page-ground`); 12 palettes (6 light, 6 dark: backdrop, document, text, heading, accent) in the Style panel's Document section.

**Out of scope:** heading colors in the style presets (null: the text color), a picture backdrop's tone (unknown: the library's ink).

**Design notes:** Stored colors are never rewritten by the adaptation: switching back shows them as set, and the Style panel's contrast warning still names a stored color that does not read ("so the page shows it adjusted") with the suggested one to keep. A palette pick is one style write; it sets the backdrop color when the page has none, a plain color, or a gradient or pattern of the other tone, and keeps a picture or a backdrop of its own tone. `heading_color` is a new key in the page block's props: an older build drops it on read and never writes it back (a map write per key).

**Files:** `web/src/core/page/{style.ts,palettes.ts,page_palettes.test.ts,page_style.test.ts}`, `web/src/ui/page/{look.ts,page_look_ground.test.ts,CollectionPage.tsx,PageBackdrop.tsx}`, `web/src/ui/page/inspector/StylePanel.tsx`, `web/src/ui/page/style/PalettePicker.tsx`, `web/src/ui/look/scheme.ts`, `web/src/ui/library/LibraryScreen.tsx`, `web/src/styles.css`, `web/src/messages/en.json`.

**Acceptance:** `vitest:page_palettes` (palettes read at 7:1 and 4.5:1, a pick's backdrop rule, adaptation, textures blend), `vitest:page_look_ground` (dark text on a dark library is shown light, sheet texture blend); `make test-web`, `make lint` pass; the style e2e specs pass; a look in the browser at paper, a dark palette and the pinned strip.

**Done when:** the evidence passes and the library is deployed.

### WP-10.47 — The note pass: tags, a suggested collection and tidied text

**Goal:** Notes that come in are tagged, offered a place and tidied (user, 2026-11-12: "Start building out the auto tag for notes that come in. Tag + suggest location. Also auto formatting. For text, very quick new notes"; "you have full approval").

**Spec refs:** R-47, TEST-22

**Depends on:** WP-10.38, WP-10.45

**In scope:**
- Migration `0036_ai_notes.sql`: notes join the title job (swept once they have words, deferred while being written); `job_inputs` hands over the note, the user's tags and collections; `ai_title_complete` keeps only the user's own collection and writes new tags (`NS_AI_TAG`); the backfill skips empty notes.
- `assistant-title`: the note prompt and schema fields `tags`, `collection`, `formatted`; `validResult` keeps a note's own title, its tags, a listed collection and a safe tidied text (`safeFormat`); `formatted_from`.
- Web: `core/note_pass.ts` (AI tags, the suggestion, when a tidied text is written, Undo), `runNotePass` in the lock-holding tab, the overlay's suggestion chip and "Tidied automatically · Undo", AI tags marked in the tags field; a titled note shows no AI name.
- `tools/fixtures/uuid-namespaces.json`: `NS_AI_TAG`, `NS_AI_FORMAT`. ADR-0019 amendment.

**Out of scope:** the Mac and extension (they show the tags, which are ordinary rows, and the tidied text once the web writes it); filing a note automatically; tags for other types.

**Design notes:** Tags are written by the server so every device sees them at once; the tidied text is written by a client as a note revision, because note bodies are a revision graph only clients extend, and the client can check the note is unchanged at the moment of writing. A note's own words are the user's: `safeFormat` refuses a tidy that loses references or words, and the client writes it only on the exact body it was made from.

**Files:** `supabase/migrations/{0036_ai_notes.sql,0037_ai_notes_rerun.sql}`, `supabase/tests/ai_notes.test.sql`, `supabase/functions/assistant-title/{handler.ts,prompt.ts,schema.json,store.ts,index_test.ts}`, `web/src/core/{note_pass.ts,note_pass.test.ts,ai_title.ts}`, `web/src/ui/library/organize/{NotePass.tsx,TagsField.tsx}`, `web/src/ui/library/Overlay.tsx`, `web/src/ui/app/SignedIn.tsx`, `web/src/messages/en.json`, `tools/fixtures/uuid-namespaces.json`, `docs/adr/0019-ai-titles.md`.

**Acceptance:** `pgtap:ai_notes`, `deno:assistant-title` (note cases), `vitest:note_pass`; `make test-db`, `make test-deno`, `make test-web`, `make lint`, `make exclusions` and `make coverage` pass; a live call tags, files and tidies sample notes.

**Done when:** the evidence passes and the pass runs on the hosted project with the library deployed.

### WP-10.46 — Link previews from the custom domain

**Goal:** Saved websites get their picture, icon, color and description when the library is opened at tittyburger.com (user, 2026-11-12: "not a single one has its color, image, logo, anything"). link-preview allowed only `saver-library.pages.dev` and the dev servers, so the browser stopped every lookup from the custom domain after its preflight: on the hosted project no web page had ever been looked up (`preview_checked_at` empty on all 46).

**Spec refs:** LIB-15

**Depends on:** WP-10.12, WP-10.42

**In scope:** link-preview CORS allows `https://tittyburger.com`, `https://www.tittyburger.com` and a deployment's own `https://<hash>.saver-library.pages.dev`; the hosted function redeployed; the library's queue then fills the old saves.

**Out of scope:** the web queue itself (unchanged).

**Design notes:** Origins are matched exactly, plus one pattern for a deployment address (a single label before `.saver-library.pages.dev`), so a look-alike host never gets an Allow-Origin. The JWT still guards the function; CORS only lets the library read the answer.

**Files:** `supabase/functions/link-preview/{handler.ts,index_test.ts}`, `supabase/functions/README.md`.

**Acceptance:** `deno:link-preview` CORS cases for the custom domain, a deployment address and look-alike origins; a hosted preflight from `https://tittyburger.com` answers with its Allow-Origin.

**Done when:** the evidence passes and the hosted web pages have been looked up.
