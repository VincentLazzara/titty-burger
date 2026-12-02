# 00 — Overview

Plan revision 3, 16 October 2026. Spec: `capture-extension-product-notes.md` (Rev 06) and `capture-extension-software-notes.html` (Rev 05; the Markdown file is the source for chapter 05A).

## Reading order

1. `../agent-brief.md` — rules for every agent.
2. This file — product, decisions, phases.
3. `01-architecture.md` — components, trust boundaries, repo layout, version floors, verified facts.
4. Contracts: `02-data-model-and-sync.md`, `03-jobs-storage-accounts.md`, `04-reminders.md`, `05-listing-refresh.md`, `06-image-acquisition.md`.
5. Work packages: `10-phase-0.md` … `15-phase-5.md`, then `16-phase-6.md` … `18-phase-8.md` (Rev 06).
6. `20-acceptance-matrix.md` (TEST-xx → evidence), `21-decisions-and-risks.md` (decision register, risks, open items, prerequisites), `progress.md` (status).

`python3 tools/coverage.py --map` prints which WPs cover each requirement, DEC and TEST id.

## Product

A personal capture tool: a Firefox extension, a Mac app and an iPhone app that save images, snips, bookmarks, links, quick notes, text snippets, files, shopping and auction items, articles and video transcripts into one library synced through a Google account. Save first, organize later (Inbox). No Pinterest import, "ask your library" or semantic AI search. No Apple-account sync.

Since Rev 06 (2026-10-16): an auction tracker across HiBid houses, on-demand research reports with listed scores, suggested attributes, a priority list with budgets, a wish list, an inventory and item chat. AI output is a labeled opinion that never silently changes saved values (ADR-0011, phases 6–8).

The central requirement (spec §08): a save on one device appears with its actual content, not just a title, on another Mac and an iPhone signed into the same Google account, and the others keep working when the first device is off.

Handwritten-source details not in the spec's transcription: P01 says snips are "cut out, sent to media server". P05 draws the curated grid as a cut-out with name and price ("Vans $70") and the auction badge as `2d | 1hr | 100$`.

## Decisions

### Settled by the spec (do not reopen)

Own software; Google sign-in; Mac, iPhone and extension sharing one library where no single Mac must stay on; offline use with explicit status states; Mac-wide global-shortcut capture; iPhone share sheet; hover-save and multi-image picker; curated cut-out product cards with originals preserved; the Pinterest exclusion and the Rev 06 rule for AI output; save before organize; never show false success; never silently drop a conflicting edit.

### Confirmed with the user

| ID | Decision |
| --- | --- |
| C-1 | Backend: Supabase. |
| C-2 | Sites: auction-house platforms (HiBid, LiveAuctioneers, Proxibid) and Amazon. eBay and Facebook Marketplace are out of v1. |
| C-3 | Browser: Firefox only ("firefox always"). No Chrome or Safari build. |
| C-4 | A Cloudflare account exists. Use it where it removes work. |
| C-5 | Supabase Pro plan. |
| C-6 | The worker runs on the user's home box. |
| C-7 | iPhone builds ship through TestFlight. |
| C-9 | AI features allowed as labeled opinions; Claude API through Edge Functions (spec Rev 06, ADR-0011, 2026-10-16). |

### Proposed defaults

Everything else, including the engineering decisions and the DEC-01..10 answers below, is a proposed default. Build it as written. The user can change it in review. `21-decisions-and-risks.md` holds the register with status and change procedure.

### Engineering decisions

| Area | Decision | Why |
| --- | --- | --- |
| Apple clients | Swift/SwiftUI, one Xcode workspace, shared package `SaverCore` (models, GRDB store, sync engine, Supabase wrapper, BlobStore, status derivation, adapter host, notification scheduler). macOS 14+, iOS 17+. Mac: Developer ID, hardened runtime, not sandboxed in v1. iPhone: TestFlight. | Share extension, menu-bar app, global hotkeys, ScreenCaptureKit, multi-item pasteboard and drag-out need native APIs. |
| Local store | SQLite via GRDB with FTS5, one database per Supabase user id; `DatabasePool` in the App Group on iOS. Extension: one IndexedDB database per user id (Dexie). | Offline use and search (SYS-04, LIB-07). Account isolation by construction (TEST-20, TEST-24). Share-extension access. |
| Backend | One Supabase project. Single server write path: every change to a synced row goes through `app_private.apply_change`. Clients call RPCs only; the worker calls service-role RPCs. `authenticated` can SELECT its own rows and nothing else. Storage for blobs, Realtime broadcast after writes, Edge Functions `send-apns` and `fetch-url`, pg_cron, pgmq plus a `jobs` table. | One transactional, testable place for merge rules and authorization. Nothing to host except the worker. |
| Heavy jobs | Python 3.12 worker container on the user's home box (Docker, outbound connections only) with queues `polish` (rembg cut-out), `archive` (article cleanup and image rehost), `transcribe` (yt-dlp captions, else faster-whisper) and `maintenance` (Storage GC, account purge, R2 mirror). Jobs wait for their inputs and finish through `job_complete`, which writes through `apply_change`. Uses PostgREST and the Storage API with the service role; no direct database connection. Never fetches listing pages. | Does not fit Edge Functions. If it is down, queues hold and sync and reminders keep working. |
| Auth | Supabase Auth, Google provider, OAuth with PKCE everywhere. Apple: `ASWebAuthenticationSession` with custom scheme `saver://auth-callback`. Extension: `identity.launchWebAuthFlow` with redirect `identity.getRedirectURL()` (fixed `gecko.id`). | One identity path, no Google SDK. |
| Blobs | Private Storage buckets `originals` and `derived`, object path `{user_id}/{sha256}`, so identical bytes share one object. Uploads: signed upload URL + PUT on Apple (background-capable), resumable TUS in the extension. `asset_mark_uploaded` verifies the object. Clients make a ≤512 px thumbnail and dominant color at capture. Reference-aware GC. Nightly mirror to Cloudflare R2. | The grid renders before originals download. No dependency on image transforms. Media is restorable. |
| Extension | MV3, TypeScript, Vite. One Firefox `manifest.json` with an event page (`background.scripts`), `sidebar_action`, `browser_specific_settings.gecko.{id, strict_min_version: "140.0", update_url, data_collection_permissions}`. the native `browser` API, Dexie, a TypeScript sync engine that runs the same scenario fixtures as Swift. Image bytes fetched in the event page under host permissions. AMO unlisted signing; XPI and `updates.json` on Cloudflare Pages. e2e with Puppeteer over WebDriver BiDi. | "firefox always". AMO has required `data_collection_permissions` since 3 Nov 2025, which needs Firefox 140. |
| Sync | Per-user `seq` serialized by a per-user row lock, `change_log`, permanent tombstones, receipts kept 2 years, per-field last-writer-wins on hybrid logical clocks with a server clamp, observed-remove sets for collection membership and tags, a revision graph for notes, consistent snapshot resync, protocol version handshake. | TEST-17/18/19/20/24/26 and the recovery cases are explicit scenarios run by three drivers. |
| Push | APNs from Edge Function `send-apns` (Deno, HTTP/2, ES256 JWT cached ≤50 min). Reminders are local-first: each device schedules its own notification from synced data; the server pushes only to devices that have not scheduled the current occurrence, plus a wake push when the time changes. | SHOP-05 and TEST-25 with documented, bounded duplicate cases. |
| Shopping | All listing reads on the user's devices: the extension at capture and for unattended refresh where the site allows it, the Mac app through a hidden WKWebView with its own cookie store, the iPhone in the foreground. A server lease coordinates devices. Machine values (`observed_*`) and user corrections (`user_overrides`) are stored separately. Keepa API off by default; Keepa's chart image shown as external history. | Site terms prohibit automated extraction. Proxibid sits behind a WAF. Amazon blocks scrapers. |
| Testing | `supabase start`; pgTAP for merge rules and RPC authorization; sync scenario fixtures run by Python, Swift and TypeScript drivers; worker pytest with golden files; Firefox e2e over BiDi against a fixture server; XCTest for Apple logic and UI; CI string check for excluded features. | Each TEST-xx has named evidence in `20-acceptance-matrix.md`. |

### Where Cloudflare helps, and where it does not

- **Yes:** Pages hosts the signed Firefox XPI, `updates.json` and a privacy page. R2 holds the nightly Storage mirror used by the restore drill (no egress fees).
- **Optional later:** R2 as the primary blob backend.
- **No:** Workers cannot run rembg, whisper or yt-dlp. Workers AI has no dependable background-removal model. Browser Rendering is server-side scraping and conflicts with the site terms. Pages also hosts the web library (ADR-0012, Phase 10), a static site with no server code.

### Proposed answers to the open design questions

- **DEC-01** Firefox only (floor 140); no Chrome or Safari build. Review Mac layouts first, then iPhone. iPad gets a size-class adaptation with no new features (WP-4.8).
- **DEC-02** Keep-offline pins are per device, for items, collections, or (Mac only) the whole library. Mac: everything captured or opened here also stays cached. iPhone: thumbnails always; originals and articles on demand or pinned, with progress. Storage screen: bytes per collection, pinned versus cache; "Clear cache" never touches pinned or unsynced content. Trash keeps items 30 days; "Delete now" is explicit and confirmed.
- **DEC-03** Boards and collections are one concept, **Collections**: one level of nesting, many-to-many, an item appears once in the library. Duplicate collections can be merged. Inbox = live, not archived, in no collection. Sidebar types follow LIB-01: Quick notes, Bookmarks, Links, Images, Ideas (saved text snippets), Items, Reading, Files. Favorites yes. "Purchased" deferred. Receipts and order tracking out.
- **DEC-04** The **Shelf** is a per-device, ordered, persistent list of library items. It is not synced; SYS-03 lists library content, not shelf order. Pasting onto the shelf imports to Inbox and adds the new item. Actions: Copy all (multi-item pasteboard), Drag all, Export to folder, reorder, remove, clear. The UI says some apps paste only the first item.
- **DEC-05** Mac defaults, remappable: region snip `⌃⇧4`, quick note `⌃⇧N`, quick capture `⌃⇧S`. Registration uses `kEventHotKeyExclusive` and checks `CopySymbolicHotKeys()`. Apps that hold a combination non-exclusively cannot be detected, so the remap UI has "Test shortcut" and says "If nothing happens, another app is using this shortcut." Extension commands: `Alt+Shift+S` snip, `Alt+Shift+N` note, `Alt+Shift+B` bookmark. Save feedback is a non-blocking HUD (about 6 s) with Add note / Tags / Choose collection. Destination = Inbox or the remembered collection.
- **DEC-06** On-device adapters for HiBid, LiveAuctioneers, Proxibid and Amazon; a generic parser everywhere else. Required fields: title, images, price and currency, shop or house, source URL. Auctions add kind (timed or live), lot number, current or starting bid, start or end time, pickup location. A missing value shows "Unknown" with inline edit; edits are stored as user overrides and never overwritten by refresh.
- **DEC-07** Reminder presets 1 h, 30 min, 10 min before end (default 30 min) plus an absolute time. Relative reminders move when the effective end time changes and the item shows "End time changed". Absolute reminders do not move. Live auctions remind relative to the start. All signed-in Apple devices by default, with a per-reminder override. Rev 11 (ADR-0015): the web library adds its own ending-soon alerts at 24 h, 1 h and 10 min (in the tab, from the browser, by Web Push), separate from these device reminders. Distance = straight-line distance from a user-set home location to the pickup location, geocoded on-device, shown as "~12 mi" (or km by locale), blank when unknown.
- **DEC-08** Observed prices: a small chart labeled "Observed by this app since <date>", gaps shown as gaps, each point marked refresh or visit. External history: Keepa's chart image when online, labeled external; Keepa API only with a user-supplied key, called from the user's device. Comparables: explicit links the user creates ("Compare with…"), typed same variant / alternative / comparable, plus "Search <site> for similar". No automated matching.
- **DEC-09** Cut-out runs automatically once the cover original has uploaded. The card shows the original until the polished image is ready. Per item: Use original, Re-run, padding, shadow. Neutral light backdrop, 12% padding, soft grounded shadow. Edits never change the item's color or shape (SHOP-07). Card = image, title, price. Hover (Mac) or tap (iPhone) reveals shop, date saved and gallery. Click opens the detail with originals and seller details. Rev 10 (2026-11-07, ADR-0014): the web library also runs the cut-out, in the browser on WebGPU or else the processor, through the same polish jobs (`polish_*_mine`, WP-10.18); its output is a transparent 1024 px square, so the card's plate (not a baked backdrop) gives the light or dark ground. On the web, products and lots are catalog cards (WP-10.19): the image on a plate, Brand · Category, name and price.
- **DEC-10** Reading is an explicit action: "Save for reading" (menu, popup, share sheet) or "Make available for reading" on a bookmark. A bookmark is not an article. Articles: a Readability snapshot taken in Firefox, or server extraction for share-sheet saves. Acceptance classes: static news or blog page; single-page-app page through the Firefox snapshot; paywalled page = snapshot of what the user saw (Firefox only); server fetch failure → "Could not archive" with "Open it in Firefox and save again". Video: YouTube with captions; YouTube without captions (speech recognition, English default, other languages labeled); Vimeo public; other hosts best effort, labeled; private, login-only or age-restricted → unsupported with the reason. Text only at first; since 2026-11-14 (ADR-0020, WP-10.60) a video whose file the client can fetch is stored like an image (the file and its poster) and plays in the web library, and other videos stay links with their poster. Transcript = paragraphs with timestamps that link to the source. Annotation = the item's note; highlights deferred. PDF: preview only.

## Phases

| Phase | Goal | Exit |
| --- | --- | --- |
| 0 — Foundations and spikes | Contracts implemented server-side; three sync drivers; platform unknowns answered | Spike write-ups S1–S6; pgTAP and all scenario drivers green on `supabase start`; CI green |
| 1 — M1: one real save | Firefox image + source + note → local → Supabase → Mac and iPhone, surviving interruption | `checklist:M1-*` passed |
| 2 — Library, capture breadth, reuse | Mac library, all extension capture, Mac system capture, iPhone app, shelf, export | Every Phase 2 WP done |
| 3 — One auction and one polished item | HiBid end to end with refresh, reminders and a polished card | `checklist:P3-*` passed |
| 4 — Reading, adapters, iPad | Articles, transcripts, LiveAuctioneers, Proxibid, Amazon, iPad | Every Phase 4 WP done |
| 5 — Release and recovery | Acceptance sweep, release pipelines, restore drill | `checklist:SWEEP-*` and `checklist:RESTORE-01` recorded |

### Work packages

- **Phase 0:** 0.1 Repo, tooling and CI · 0.2 Spikes S1–S6 · 0.3 Supabase project and auth · 0.4 Schema v1 · 0.5a Write path, push/pull, authorization · 0.5b LWW, memberships, tag rules · 0.5c Note revisions · 0.5d Tombstones, retention, jobs, GC, account deletion · 0.5e Realtime, scenario fixtures, Python driver, authorization suite · 0.6 Blob storage contract and TypeScript BlobStore · 0.7 Worker skeleton · 0.8a SaverCore store · 0.8b SaverCore Supabase client · 0.8c SaverCore sync engine · 0.8d SaverCore blobs and status · 0.9 Extension core · 0.10 Edge Functions · 0.11 Signing and distribution bootstrap · 0.12 Observability.
- **Phase 1:** 1.1 Image acquisition and minimal save · 1.2 Mac minimal app · 1.3 iPhone minimal app · 1.4 M1 acceptance.
- **Phase 2:** 2.1 Library grid · 2.2 Inspector, batch edit, previews · 2.3 Inbox, organization, Trash · 2.4 Collections · 2.5 Notes editor and drafts · 2.6 Tags and rules · 2.7 Search and filters · 2.8 Mac import · 2.9 Status, offline, Needs attention · 2.10 Export · 2.11 Mac settings, onboarding, account · 2.12 Shelf · 2.13 Generic listing parser · 2.14 Context menus · 2.15 Toolbar popup · 2.16 Hover-save · 2.17 Multi-image picker · 2.18 Sidebar quick note · 2.19 In-page region snip · 2.20 Save for reading · 2.21 Menu bar and hotkeys · 2.22 Mac region snip · 2.23 Quick capture panel · 2.24 iPhone library · 2.25 Share extension · 2.26 iPhone offline controls · 2.27 iPhone push and background refresh · 2.28 Mac push · 2.29 iPhone import · 2.30 iPhone settings and onboarding.
- **Phase 3:** 3.1 Adapter bundle and harness · 3.2 HiBid adapter · 3.3 Device-side refresh engine · 3.4 Reminders · 3.5 Curated treatment pipeline · 3.6 Item cards, detail, auction badge · 3.7 Observations and comparables · 3.8 Distance · 3.9 Workflow acceptance.
- **Phase 4:** 4.1 Article archiving · 4.2 Reader · 4.3 Video to text · 4.4 Transcript view · 4.5 LiveAuctioneers · 4.6 Proxibid · 4.7 Amazon · 4.8 iPad.
- **Phase 5:** 5.1 Acceptance sweep · 5.2 Release engineering · 5.3 Backup and restore drill.

### Dependency order

- Phase 0: 0.1 → 0.3 → 0.4 → 0.5a → {0.5b, 0.5c, 0.5d} → 0.5e. 0.6 and 0.7 after 0.5d. 0.8a after 0.4, then 0.8b → 0.8c (needs 0.5e) → 0.8d (needs 0.6). 0.9 after 0.5e and 0.6. 0.10 after 0.4. 0.11 any time after 0.1 (the user does it). 0.2 runs alongside: S2, S5 and S6 need only 0.1; S1 needs 0.3; S3 and S4 need 0.11. 0.12 after 0.7, 0.8a and 0.9.
- Phase 1 after Phase 0. Phase 2 after WP-1.4 passes; its four groups (Mac library, extension capture, Mac system capture, iPhone) run in parallel.
- Worker-side WP-3.5, WP-4.1 and WP-4.3 may start right after Phase 0.
- Phase 3 after the extension capture group (2.13–2.20), 2.1, 2.24, 2.27 and 2.28. Phase 4 after Phase 3. Phase 5 last.

Exact per-WP dependencies are in `progress.md` and each WP's "Depends on" line.

## Revision history

**R1 (2 Oct 2026).** First plan: Supabase, native Swift clients, Firefox MV3 extension, device-side listing access, eight phases.

**R2 (2 Oct 2026).** Revised after an external review supplied by the user.

| # | Review finding | Addressed in |
| --- | --- | --- |
| 1 | Image path skipped the privileged background fetch; server fetch unhardened | `06-image-acquisition.md`; WP-1.1; spike S2; fetch policy in `03` |
| 2 | Recovery after purge and compaction undefined; clock authority; membership ids; no extension sync WP | `02` §0–§13; WP-0.5a–e; WP-0.9; scenario fixtures run by three drivers |
| 3 | "Same key" is not a reminder delivery policy | `04-reminders.md`; WP-3.4 |
| 4 | Refresh promises exceeded the runners; WKWebView has no Firefox session; Proxibid gap; iPhone runner undefined | `05-listing-refresh.md` capability table and lease; WP-3.3; spike S5 |
| 5 | Jobs could start before their inputs exist; worker results bypassed the change log | `03` jobs (waiting for input, input keys, `job_complete` through `apply_change`); WP-0.5d, WP-0.7 |
| 6 | Authorization inside SECURITY DEFINER functions unspecified; account deletion incomplete | `02` §1; composite same-owner keys; `pgtap:authz_rpc`; resumable purge in `03` |
| 7 | Export excluded screenshots; shared-object deletion; backups exclude Storage; share-sheet "saved" | `02` assets; `03` GC and backups; WP-2.10, WP-2.25, WP-5.3 |
| 8 | Drafts versus saved items | Agent brief; WP-2.5, 2.18, 2.19, 2.22, 2.23 |
| – | Labeling of choices; Chrome scope; shelf; comparables; article and video classes; TestFlight | Confirmed versus proposed split; DEC-01/04/08/10; WP-5.2; Chrome dropped in R3 |
| – | Milestone order; size labels | Phases rebuilt around a vertical slice (M1); sizes dropped; every WP names its evidence |

**Refinements made while writing these docs (R2).** Each changes a detail of the approved plan text. All are proposed and listed in the decision register.

1. Snapshot pages return each row's current state with no `seq` filter. Filtering by `seq` would make rows modified during the snapshot look absent, and the client would delete them.
2. `body_md` is revisioned on every item type, not only notes, so an attached note edited on two devices keeps both versions.
3. Tags are names on `item_tags` rows; there is no tag entity. Two devices creating the same tag offline can no longer collide. Rule-added tag rows get deterministic ids, so client and server application produce one row.
4. Refresh leases live in a server-only table, and observed listing values arrive through `report` operations. An observation is never lost because a lease expired.
5. `register_device` moves an APNs token from any other account to the registering one, so a switched device stops receiving the old account's alerts once it is online.
6. Keep-offline pins are per device and not synced.
7. Article HTML and transcripts are stored as derived assets; synced rows stay small.
8. Item type `link` is added (LIB-01 lists bookmarks and links separately). The sidebar "Ideas" shows saved text snippets.
9. The screenshot fallback is offered to the user, not taken automatically (spec: "an explicit screenshot alternative").
10. Cron and sweep functions take `p_now` so scenarios can move time.
11. WP-0.6 and WP-0.7 depend on WP-0.5d, which defines `asset_mark_uploaded` and the job RPCs.
12. Keepa API calls run on the user's device with a key kept in the Keychain; no user secret is stored server-side.

**R3 (5 Oct 2026).** The user confirmed Supabase Pro, the worker on a home box, TestFlight for iPhone builds, and Firefox only. WP-4.9 (Chrome build) was removed, and the extension drops `webextension-polyfill` and per-target manifests.
