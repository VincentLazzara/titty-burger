# Phase 4 — Reading, remaining adapters, iPad

Goal: articles and transcripts, the other three sites, and iPad.

Worker-side WP-4.1 and WP-4.3 may start right after Phase 0. The rest follows Phase 3.

Exit: every Phase 4 WP done.

---

### WP-4.1 — Article archiving

**Goal:** Saved articles become readable offline copies, or say why not.

**Spec refs:** READ-01, READ-02, DEC-10, TEST-10

**Depends on:** WP-0.7; WP-2.20 for the snapshot path (the server-fetch path can start after WP-0.7)

**In scope:**
- Worker `archive` handler: input is the Firefox snapshot (sanitized again with `nh3`) or a server fetch with `trafilatura` (`include_images`, `with_metadata`) under the fetch policy.
- Rehost images as `article_image` assets (at most 50, 10 MB each) and rewrite references; store `article_html`; write `content_text`, `word_count`, `byline`.
- States `link_saved` → `preparing` → `available`, `failed` or `unsupported`.
- "Make available for reading" on bookmarks (creates `reading_content` and an archive job).

**Out of scope:** the reader UI (4.2).

**Design notes:** Sanitize on the server even for Firefox snapshots; clients sanitize again before rendering. Image rehosting goes through the fetch policy and its deny-list.

**Files:** `worker/saver_worker/handlers/archive.py`, `worker/tests/archive/`.

**Acceptance:**
- `pytest:worker/archive` — one fixture per DEC-10 class: static page, single-page app through the snapshot, paywalled snapshot, server fetch failure → `failed` with the hint; images rehosted; denied hosts refused.

**Done when:** green.

---

### WP-4.2 — Reader

**Goal:** Read saved articles on Mac and iPhone, offline once prepared.

**Spec refs:** LIB-09, READ-02, TEST-10, TEST-21

**Depends on:** WP-4.1, WP-2.1, WP-2.24

**In scope:** readable column on Mac and a reader on iPhone; sanitized HTML in a WKWebView with JavaScript disabled and a strict content security policy; images served from the local cache through a custom URL scheme; the item note beside the article (Mac) or in a sheet (iPhone); state labels "Link saved", "Preparing offline copy", "Available offline", "Could not archive" with Retry.

**Out of scope:** highlights (deferred).

**Design notes:** Load HTML with `loadHTMLString` and a scheme handler for `saver-asset://`; block every other network load in the reader.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Reader/`, `apple/SaverMac/Reader/`, `apple/SaveriOS/Reader/`.

**Acceptance:**
- `xctest:ReaderTests` — offline, a prepared article shows its text and images; an unprepared one is not labeled ready; scripts never run.

**Done when:** green.

---

### WP-4.3 — Video to text

**Goal:** A text version of a saved video, with its source kept.

**Spec refs:** READ-01, READ-03, DEC-10, TEST-11

**Depends on:** WP-0.7

**In scope:** worker `transcribe` handler: `yt-dlp --skip-download --write-subs --write-auto-subs --sub-langs "en.*" --sub-format "vtt/best"`, preferring manual subtitles; otherwise audio (`-f bestaudio`, at most 3 h) → ffmpeg 16 kHz mono → faster-whisper `small` int8 with language detection; segments with start and end; `transcript` asset; `text`; states including `unsupported` with the reason. A hosted speech-recognition backend sits behind an interface, off by default.

**Out of scope:** keeping video files.

**Design notes:** Run yt-dlp in a per-job temporary directory with a time limit; delete audio after transcription. Pin yt-dlp and update it monthly.

**Files:** `worker/saver_worker/handlers/transcribe.py`, `worker/tests/transcribe/`.

**Acceptance:**
- `pytest:worker/transcribe` — captions path; speech path on a short fixture clip; unsupported cases keep the link and record the reason.

**Done when:** green, with the yt-dlp version recorded.

---

### WP-4.4 — Transcript view

**Goal:** Read and search transcripts, jumping to the moment in the source.

**Spec refs:** READ-03, LIB-07, TEST-11

**Depends on:** WP-4.3, WP-2.1, WP-2.24

**In scope:** paragraphs grouped by pauses; timestamps linking to the source (YouTube `&t=123s`, Vimeo `#t=123s`); local search over downloaded transcripts; label "Text only — the video is not saved".

**Out of scope:** transcript editing.

**Design notes:** Start a new paragraph at pauses longer than 2 s or about every 60 s; each paragraph links from its first timestamp.

**Files:** `apple/SaverMac/Transcript/`, `apple/SaveriOS/Transcript/`.

**Acceptance:**
- `xctest:TranscriptUITests` — grouping, timestamp links, search hit highlighting, unavailable state with the reason.

**Done when:** green.

---

### WP-4.5 — LiveAuctioneers adapter

**Goal:** LiveAuctioneers capture and refresh within the capability table.

**Spec refs:** SHOP-01, SHOP-02, SHOP-03, SHOP-04, DEC-06

**Depends on:** WP-3.3

**In scope:** embedded page state; timed and live; `starts_at`; estimates; house; location; refresh per S5; challenge handling.

**Out of scope:** —

**Design notes:** current page-state key names are **verify at build time**; record fixtures first. S5 (2026-10-05): the state is an inline script `window.__data=` with a JavaScript object literal (it contains `undefined`, so it is not JSON). The page deletes the global after hydration, so parse the script text. Keys: `itemSummary.byId[<itemId>].{title, lotNumber, leadingBid, bidCount, startPrice, lowBidEstimate, highBidEstimate, saleStartTs, lotEndTimeEstimatedTs, isLiveAuction, isTimedAuction, isExtended, isSold, isPassed, salePrice, currency, sellerName, sellerCity, sellerStateCode, lotLocation, catalogId, catalogTitle}`, `catalog.byId[<catalogId>].buyersPremium`, `itemDetail.byId[<itemId>]`. Times are Unix seconds. JSON-LD `Product` is also present. Imperva refuses non-browser user agents.

**Files:** `extension/src/adapters/liveauctioneers.ts`, `extension/src/adapters/fixtures/liveauctioneers/`.

**Acceptance:**
- `vitest:adapter_liveauctioneers` — timed and live lots; missing fields; closed lot.

**Done when:** green.

---

### WP-4.6 — Proxibid adapter

**Goal:** Proxibid capture and refresh within the capability table.

**Spec refs:** SHOP-01, SHOP-02, SHOP-03, DEC-06

**Depends on:** WP-3.3

**In scope:** parse the user's open page (auction type, timing, price, location, house); visit observations when the user opens the lot page; unattended refresh from all three runners, capability `unattended` (S5: the Firefox event page fetched the lot HTML, and a WKWebView loaded public lot pages, without a challenge).

**Out of scope:** —

**Design notes:** Visit observations need host permission for Proxibid, requested when the user turns on updates for that site. S5 (2026-10-05): lot pages are server HTML with no page-state JSON. Markers: `h1.lotHeaderDescription`, `#lotNumber`, `#BidWidget`, inline `MainDays`, `MainHours`, `MainMins`, `MainSecs` (a relative countdown), `HasStarted`, `bTimedOnly`, `HiddenExtended`; "Internet Premium" and "Location" lines. Take times from the countdown and the observation time. `LotDetail.asp?lid=` redirects to `/…/lotInformation/<lid>`. S5 (2026-10-06): the event page parses the fetched HTML with `DOMParser`, so no page script runs. The fetched HTML of a lot that had not started has no `#BidWidget` element, while the rendered page showed "Opening Bid". Record a started lot from the fetched HTML first and take the bid values from the server HTML or its inline scripts.

**Files:** `extension/src/adapters/proxibid.ts`, `extension/src/adapters/fixtures/proxibid/`.

**Acceptance:**
- `vitest:adapter_proxibid` — open-page fixtures; a fetched lot page through `refresh(url, fetcher)`.

**Done when:** green.

---

### WP-4.7 — Amazon adapter

**Goal:** Amazon items with category, visit prices and optional external history.

**Spec refs:** SHOP-01, SHOP-06, DEC-06, DEC-08, TEST-08

**Depends on:** WP-3.3, WP-3.7

**In scope:** DOM parse (`#productTitle`, `#corePriceDisplay_desktop_feature_div .a-price .a-offscreen`, `#landingImage` `data-a-dynamic-image` or the `colorImages` JSON, breadcrumbs for category; seller and variant hooks re-checked at build time); visit observations behind the opt-in; Keepa chart image; Keepa API client in SaverCore with a user key in the Keychain sending `external` reports.

**Out of scope:** server-side Amazon access of any kind.

**Design notes:** the Keepa chart image URL format is **verify at build time**.

**Files:** `extension/src/adapters/amazon.ts`, `extension/src/adapters/fixtures/amazon/`, `apple/Packages/SaverCore/Sources/SaverCore/Keepa/`.

**Acceptance:**
- `vitest:adapter_amazon` — product, variant and missing-price fixtures; category from breadcrumbs.
- `xctest:KeepaClientTests` — with a mocked API: observations reported as `external`; no key means no calls.

**Done when:** both are green.

---

### WP-4.8 — iPad adaptation (proposed)

**Goal:** The iPhone app uses the larger screen well, with no new features.

**Spec refs:** DEC-01

**Depends on:** WP-2.24

**In scope:** regular-width layout with sidebar, grid and inspector; pointer and keyboard shortcuts where cheap.

**Out of scope:** iPad-only features.

**Design notes:** Use `NavigationSplitView` so regular and compact widths share one code path.

**Files:** `apple/SaveriOS/Layout/`.

**Acceptance:**
- `xctest:IPadLayoutTests` — regular and compact size classes render the expected layouts.

**Done when:** green.
