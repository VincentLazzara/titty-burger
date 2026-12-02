# Phase 9 — Library refresh

User direction 2026-10-24 (spec Rev 07). Goal: the Mac library window works like the best visual libraries the user has seen (research: `docs/research/mymind/README.md`) without losing what we have: a large chip search bar above the grid, media-first cards with type-specific details and a density control, a large item overlay with arrow-key paging, a synced pinned strip, and a quick-note cell at the top of the grid. The sidebar, collections, Inbox, inspector and the AppKit grid (ADR-0009) stay.

Exit: `checklist:REFRESH-*` recorded.

Design: upgrade inside the existing shell. Every new part plugs in through `LibraryFeature` or the existing grid; accessibility identifiers that UI tests use keep their names. Pins sync (one ordered field on `items`); saved searches stay on the Mac (per account, `local-settings.json`). We study other products for behavior only and copy none of their code, styles, icons or fonts (research README, "Legal note").

---

### WP-9.0 — Spec Rev 07, research record, phase doc

**Goal:** The spec, plan and research record describe the refresh before code changes.

**Spec refs:** LIB-05, LIB-07, LIB-12, TEST-33

**Depends on:** —

**In scope:**
- Spec Rev 07: LIB-05 and LIB-07 additions, LIB-12, TEST-33; the TEST-26 table row repaired (its last words had moved below TEST-32).
- `docs/research/mymind/README.md`: what the reference product does, its evidence ids, and the conflicts with our spec. Raw captures stay on the Mac (git-ignored).
- This phase doc, `progress.md` rows, matrix section TEST-33, register entry C-11.

**Out of scope:** code; anything the exclusions forbid (semantic or "similar" search, AI summaries, AI-written tags).

**Design notes:** The reference product has no sidebar; our spec keeps one (LIB-05, "Layout direction"), so the search bar sits above the grid instead of replacing navigation.

**Files:** `capture-extension-product-notes.md`, `docs/research/mymind/README.md`, `docs/research/mymind/.gitignore`, `docs/dev-plan/19-phase-9.md`, `20-acceptance-matrix.md`, `21-decisions-and-risks.md`, `progress.md`.

**Acceptance:**
- `doc:docs/research/mymind/README.md` — evidence table, product model, interface, conflicts with the spec.
- `doc:docs/dev-plan/19-phase-9.md` — this file.

**Done when:** `make coverage` and `make exclusions` pass.

---

### WP-9.1 — Pins: schema and SaverCore

**Goal:** An item can be pinned, with an order that is the same on every device.

**Spec refs:** LIB-12, SYS-03

**Depends on:** WP-9.0

**In scope:**
- `supabase/migrations/0020_pins.sql`: `items.pin_key text` (null = not pinned) with a check that it is null or 1–64 characters of `0-9A-Za-z`; `pin_key` added to the client-writable item fields of `app_private.entity_spec`; last-writer-wins like `favorite`.
- The pinned order is `pin_key` bytewise, ties by `id`, like `collections.sort_key`; a client picks a key between its neighbors with `SortKey`.
- SaverCore: `Item.pinKey`, the local migration `pin_key`, `SyncEngine.pinnedItemIDs()`, `pin(itemIDs:)`, `unpin(itemIDs:)`, `movePin(_:toIndex:)`; the pull and push paths carry the field (rows go through `Codable`, so no field list changes).
- The scenario drivers (Python, TypeScript, Swift) are field-generic; the Swift driver lists the new fixture.
- `02` text: the field and its merge rule.

**Out of scope:** Mac UI (WP-9.6); iPhone UI.

**Design notes:** A field on `items` instead of a pins table: one LWW register per item is enough, and Trash keeps the key so Restore brings the pin back. A purged item takes its key with it. Two devices that pick the same key both keep it; ties order by `id`, so every device shows the same order.

**Files:** `supabase/migrations/0020_pins.sql`, `supabase/tests/pins.test.sql`, `tools/fixtures/sync-scenarios/pin_two_devices.json`, `apple/Packages/SaverCore/Sources/SaverCore/{Models,Store,Library}/`, `apple/Packages/SaverCore/Tests/SaverCoreTests/SyncScenarioTests.swift`, `apple/Packages/SaverCore/Tests/SaverCoreTests/PinOrderTests.swift`, `docs/dev-plan/02-data-model-and-sync.md`.

**Acceptance:**
- `pgtap:pins` — pin, unpin, reorder; LWW between two devices; the key check rejects bad keys; a trashed item keeps its key.
- `scenario:pin_two_devices` — one device pins three items, the other reorders one; both end with the same order.
- `xctest:PinOrderTests` — keys between neighbors, order with ties, pin and unpin through the engine.

**Done when:** `pgtap:pins` and `scenario:pin_two_devices` pass in the Python, TypeScript and Swift drivers, and `pgtap:schema_rls`, `pgtap:authz_core` and `pgtap:merge_lww` stay green.

---

### WP-9.2 — Search chips and saved searches

**Goal:** The search text becomes chips that narrow together, with plain-language dates; a chip set can be saved on the Mac.

**Spec refs:** LIB-07, TEST-33

**Depends on:** WP-9.0

**In scope:**
- SaverCore `Search/SearchChips.swift`: a pure parser from text to chips: type words (singular and plural: "image", "notes", "bookmarks", "links", "ideas", "files", "products", "auctions", "articles", "videos"), `#tag`, `site:host`, color words, `-term` exclusions, `"quoted phrase"`, plain-language dates ("today", "yesterday", "this week", "last week", "this month", "last month", "this year", "last year", "May 19", "May 2024", "December", "2024", "3 days ago", "2 weeks ago"); everything else is a text chip.
- Chips to `SearchCriteria` (types, dates, colors, text) plus local filters for tags, sites and exclusions over the results.
- Saved searches: name and chip texts, per account, in `local-settings.json`; never synced.

**Out of scope:** OR between chips; field syntax beyond `site:` and `#`; anything semantic.

**Design notes:** Dates resolve against a calendar and a "now" the caller passes, so tests are stable. A chip keeps the text the user typed; its meaning is recomputed, so "yesterday" stays "yesterday".

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Search/SearchChips.swift`, `apple/Packages/SaverCore/Tests/SaverCoreTests/SearchChipParserTests.swift`, `apple/SaverMac/Search/`, `apple/SaverMac/Settings/LocalSettings.swift`, `apple/SaverMacTests/SavedSearchesTests.swift`.

**Acceptance:**
- `xctest:SearchChipParserTests` — every chip kind, dates at month and year edges, unknown words stay text.
- `xctest:SavedSearchesTests` — save, rename, delete; two accounts keep separate lists.

**Done when:** both pass and `make exclusions` passes.

---

### WP-9.3 — Window: search bar and chrome

**Goal:** A large search bar above the grid replaces the toolbar field; the inspector is hidden for new windows.

**Spec refs:** LIB-05, LIB-07

**Depends on:** WP-9.2

**In scope:**
- A centered chip search bar (up to 720 pt wide) above the grid: Return turns text into a chip, Backspace on an empty field removes the last chip, Escape clears, Command-F focuses it.
- A suggestions row under it while it has focus: the most-used types, saved searches, collections.
- "Saved searches" in the sidebar; "Save Search…" from the bar.
- The existing filter popover, offline-coverage note and results bar keep working.
- The inspector stays (Command-Option-I) and starts hidden in new windows.

**Out of scope:** removing the sidebar.

**Design notes:** The bar uses the existing `LibrarySearchModel`; chips only change how criteria are entered.

**Files:** `apple/SaverMac/Search/`, `apple/SaverMac/Library/Shell/`, `apple/SaverMac/Library/LibraryBrowser.swift`, `apple/SaverMacTests/SearchBarModelTests.swift`, `apple/SaverMacUITests/LibraryRefreshUITests.swift`.

**Acceptance:**
- `xctest:SearchBarModelTests` — chip entry, removal, Escape, saved search apply.
- `xctest:LibraryRefreshUITests` — type a chip, the grid narrows; save and reapply a search; overlay, pin and composer flows (needs Automation Mode).

**Done when:** `xctest:SearchBarModelTests` passes; `xctest:LibraryRefreshUITests` passes or is recorded as needing Automation Mode, like the other Mac UI tests.

---

### WP-9.4 — Cards and density

**Goal:** Cards lead with their media and show only type-specific details.

**Spec refs:** LIB-05, TEST-26, TEST-09

**Depends on:** WP-9.0

**In scope:**
- Image and snip cards: the image only; the state shows as a small badge when it is not plain "Saved" or "Synced".
- Bookmark, article and video cards: the cover or a type placeholder, the title and the site.
- Note and idea cards: the text on a paper card in the system serif. A text in quotation marks shows as a quote with its attribution after a dash. A text of hex colors shows swatches.
- Product and auction cards keep the catalog card (WP-3.6) and its freshness.
- Corners, a soft shadow and a lift on hover; selection ring in the accent color; light and dark.
- A five-step density control (card widths 180, 240, 300, 400, 520) on the existing `library.thumbnailSize` setting.

**Out of scope:** new fonts or third-party assets.

**Design notes:** Caption heights depend on the type only, so a state change never moves cards. An arriving image still shows its placeholder and text (TEST-26).

**Files:** `apple/SaverMac/Library/Grid/`, `apple/SaverMac/Library/Shell/LibraryWindowView.swift`, `apple/SaverMacTests/CardPresentationTests.swift`.

**Acceptance:**
- `xctest:CardPresentationTests` — quote and attribution, swatches, caption heights per type, density steps, an arriving image keeps its placeholder.

**Done when:** it passes and `xctest:GridLayoutTests` stays green.

---

### WP-9.5 — Item overlay

**Goal:** Opening an item shows a large overlay over the dimmed grid instead of replacing it.

**Spec refs:** LIB-05, LIB-08

**Depends on:** WP-9.4

**In scope:**
- Return or double-click opens the overlay: the media on the left (the features' opened views — reader, record, transcript — render here), a 360 pt details column on the right with title, source link, saved date (relative, exact on hover), state and freshness, tags, collections, note, and actions (favorite, pin, open original, Quick Look, Trash).
- Left and Right arrows move to the previous and next visible item; Escape closes.
- The surface is tinted from `dominant_color` when the item has one.

**Out of scope:** AI summaries (excluded).

**Design notes:** `browser.opened` stays the single source of truth; the overlay replaces only how it is drawn.

**Files:** `apple/SaverMac/Library/Overlay/`, `apple/SaverMac/Library/Shell/LibraryWindowView.swift`, `apple/SaverMac/Library/LibraryBrowser.swift`, `apple/SaverMacTests/ItemOverlayTests.swift`.

**Acceptance:**
- `xctest:ItemOverlayTests` — next and previous at the ends, closing keeps the selection, tint from a color.

**Done when:** it passes.

---

### WP-9.6 — Pinned strip

**Goal:** Pinned items show in a strip above the grid of All and Inbox.

**Spec refs:** LIB-12, TEST-33

**Depends on:** WP-9.1, WP-9.3

**In scope:**
- The strip shows when there are pins and no search; small square thumbnails in pin order.
- Pin with the context menu, `P`, or the overlay; unpin the same ways. Drag within the strip to reorder.
- Pinned items stay in the grid.

**Out of scope:** the iPhone strip.

**Design notes:** `P` is free among the grid's single-key shortcuts (Space, C, E, F, T, Delete are taken).

**Files:** `apple/SaverMac/Pins/`, `apple/SaverMac/Library/Shell/LibraryFeature.swift`, `apple/SaverMacTests/PinnedStripTests.swift`.

**Acceptance:**
- `xctest:PinnedStripTests` — order, pin and unpin commands, reorder keys, hidden during search.

**Done when:** it passes.

---

### WP-9.7 — Quick-note cell

**Goal:** The first cell of the grid writes a quick note.

**Spec refs:** LIB-12, CAP-05

**Depends on:** WP-9.4

**In scope:**
- On All, Inbox and Quick notes, the first grid cell is a note field. `N` focuses it. Typing starts a local draft at once (`NoteDrafts`); Command-Return saves it as a note item; Escape on an empty draft discards it; an unfinished draft comes back after relaunch.
- Command-Shift-F opens the draft in the note window.

**Out of scope:** formatting toolbars beyond what the note editor has.

**Design notes:** The draft rule of the brief applies: drafts never sync, and Save is the only path to an item.

**Files:** `apple/SaverMac/Notes/`, `apple/SaverMac/Library/Grid/`, `apple/SaverMacTests/ComposerCellTests.swift`.

**Acceptance:**
- `xctest:ComposerCellTests` — draft on first keystroke, save makes one item, Escape discards an empty draft, the draft returns.

**Done when:** it passes.

---

### WP-9.8 — Refresh acceptance (human-run)

**Goal:** The refreshed window holds up on the user's library.

**Spec refs:** TEST-33, LIB-05, LIB-07, LIB-12

**Depends on:** WP-9.3, WP-9.5, WP-9.6, WP-9.7

**In scope:**

| ID | Step | Expected |
| --- | --- | --- |
| REFRESH-01 | Type `images`, Return, `last week`, Return | only images saved last week |
| REFRESH-02 | Save that search, quit, relaunch | it is in the sidebar on this Mac only |
| REFRESH-03 | Pin three items on Mac A, reorder on Mac B | both show the same order |
| REFRESH-04 | Open an item, press → three times, Escape | each next item shows; the grid keeps the selection |
| REFRESH-05 | Press N, type, quit before saving, relaunch | the draft is there; Command-Return saves one note |
| REFRESH-06 | Change density through all five steps with 2,000 items | no stutter; proportions hold |
| REFRESH-07 | Disconnect another Mac mid-upload | the card says the image is still arriving |

**Out of scope:** —

**Design notes:** Run on two Macs signed in to the same account.

**Files:** `docs/dev-plan/progress.md`.

**Acceptance:**
- `checklist:REFRESH-*` — each step recorded with date, devices and result.

**Done when:** every step passed or has a fix recorded.
