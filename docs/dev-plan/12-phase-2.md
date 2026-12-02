# Phase 2 — Library, capture breadth, reuse

Goal: the full library on Mac and iPhone, every capture surface, and multi-item reuse, built on the slice proven in M1.

Every Phase 2 WP depends on WP-1.4 (M1 passed). Four groups run in parallel: **2A** Mac library and reuse (2.1–2.12), **2B** Firefox capture (2.13–2.20), **2C** Mac system-wide capture (2.21–2.23), **2D** iPhone (2.24–2.30).

Exit: every Phase 2 WP done.

---

## 2A — Mac library and reuse

### WP-2.1 — Library grid and sidebar

**Goal:** A fast, image-led library with predictable selection.

**Spec refs:** LIB-01, LIB-05, DEC-03

**Depends on:** WP-1.4, WP-1.2

**In scope:**
- Sidebar: Inbox, All, Favorites, Quick notes, Bookmarks, Links, Images, Ideas, Items, Reading, Files, Collections, Tags, Trash.
- Masonry grid preserving aspect ratios; thumbnail size slider; list view toggle.
- Selection that survives filter and layout changes; keyboard navigation (arrows, Space for Quick Look, Return to open).
- Type, date and source overlays on hover only.

**Out of scope:** inspector (2.2), search (2.7).

**Design notes:** render from thumbnails; never block the grid on originals. Budget: first paint under 500 ms with 10,000 items; scrolling without dropped frames on Apple silicon.

**Files:** `apple/SaverMac/Library/`, tests in `apple/SaverMacTests/`.

**Acceptance:**
- `xctest:MacLibraryUITests` — sidebar filters; list toggle; keyboard navigation.
- `xctest:GridLayoutTests` — aspect ratios preserved; selection kept across filter and layout changes.
- `xctest:GridPerformanceTests` — 10,000 seeded items within the budget.

**Done when:** all three are green.

---

### WP-2.2 — Inspector, batch edit and previews

**Goal:** Everything about an item in one place, editable for one or many items.

**Spec refs:** LIB-08, LIB-09

**Depends on:** WP-1.4, WP-2.1

**In scope:**
- Inspector: content, source, note, tags, collections, dimensions and type, dates, sync and content state, acquisition label ("Screenshot", "Saved image").
- Multi-select edits: tags add and remove, collections add and remove, favorite, archive.
- Copy or drag the original file out (file promise); download with progress when it is not local.
- Quick Look previews for images, files and PDFs.

**Out of scope:** note editing UI (2.5).

**Design notes:** Drag-out uses `NSFilePromiseProvider` so large originals download only when dropped. A batch edit is one outbox batch, so it syncs together.

**Files:** `apple/SaverMac/Inspector/`.

**Acceptance:**
- `xctest:InspectorUITests` — fields shown per type; batch edit applies to every selected item.
- `xctest:DragOutTests` — dragging a non-local original downloads it first and delivers the original bytes.

**Done when:** both are green.

---

### WP-2.3 — Inbox, organization and Trash

**Goal:** Keyboard-friendly triage and deliberate deletion.

**Spec refs:** LIB-06, SYS-05, TEST-19

**Depends on:** WP-1.4, WP-2.1

**In scope:**
- Shortcuts: C collection, F favorite, T tag, E archive, Delete to Trash; batch selection.
- Trash with days remaining, Restore, and "Delete now" (confirmed); purged items disappear; restore of a purged item shows "Permanently deleted on <date>".

**Out of scope:** —

**Design notes:** Moving to Trash is the `delete` op; "Delete now" is the `purge` op and is confirmed. Organization actions write membership rows and last-writer-wins fields only.

**Files:** `apple/SaverMac/Organize/`, `apple/SaverMac/Trash/`.

**Acceptance:**
- `xctest:InboxTests` — Inbox membership updates as items are filed, archived or deleted.
- `xctest:TrashUITests` — delete, restore, Delete now, and the purged message.

**Done when:** both are green.

---

### WP-2.4 — Collections

**Goal:** One collection concept that covers boards and destinations.

**Spec refs:** LIB-02, DEC-03, TEST-01

**Depends on:** WP-1.4, WP-2.1

**In scope:** create, rename, nest one level, reorder (fractional `sort_key`), delete (items with no other collection return to Inbox), merge two collections, a reusable searchable picker with recent and remembered destinations.

**Out of scope:** keep-offline pins (2.9).

**Design notes:** Deleting a collection tombstones its membership rows, then the collection. Merging moves memberships to the target in one batch, then deletes the source. The server enforces one level of nesting as well.

**Files:** `apple/SaverMac/Collections/`, `apple/Packages/SaverCore/Sources/SaverCore/Collections/`.

**Acceptance:**
- `xctest:CollectionsTests` — nesting limit; delete returns items to Inbox; merge moves memberships; an item in two collections appears once in All.

**Done when:** green.

---

### WP-2.5 — Notes editor and drafts

**Goal:** Formatted notes that keep drafts and never lose a concurrent version.

**Spec refs:** CAP-05, LIB-09, TEST-03, TEST-18

**Depends on:** WP-1.4, WP-2.1

**In scope:**
- Markdown source editor with live styling (headings, lists, links, code blocks) and a formatting bar.
- Existing notes autosave into revisions with the coalescing rule in `02`.
- New notes are drafts until Save; Cancel discards; unfinished drafts reopen after a restart.
- Conflict banner with Keep A, Keep B and Combine (side-by-side editor producing a revision that resolves both).

**Out of scope:** the quick-capture panel (2.23).

**Design notes:** Combine opens every leaf side by side; the result is one revision whose `resolves` lists all leaves. The editor never merges text automatically.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Notes/`, `apple/SaverMac/Notes/`.

**Acceptance:**
- `xctest:NoteDraftTests` — Cancel creates no item; restart restores the draft; Save creates exactly one item.
- `xctest:NotesConflictUITests` — a fork shows both versions; each resolution clears the conflict on every device.

**Done when:** both are green.

---

### WP-2.6 — Tags and rules

**Goal:** Manual tags and explicit rules, always marked and editable.

**Spec refs:** LIB-03, TEST-04

**Depends on:** WP-1.4, WP-2.1

**In scope:** tag field with autocomplete; rule editor (domain, type, collection → tag); "Added by rule: <rule>" badge, removable like any tag; rename, merge and delete tags as batches.

**Out of scope:** any automatic tag suggestion.

**Design notes:** Rule matching uses the shared fixtures, so Swift, TypeScript and SQL agree. Renaming a tag is one batch of tombstones and adds.

**Files:** `apple/SaverMac/Tags/`, `apple/Packages/SaverCore/Sources/SaverCore/Tags/`.

**Acceptance:**
- `xctest:TagRuleTests` — `tag-rule-cases.json` and `tag-norm-cases.json`.
- `xctest:TagsUITests` — badge shown; removal sticks; rename keeps every item tagged.

**Done when:** both are green.

---

### WP-2.7 — Search and filters

**Goal:** Find anything by text, tag, type, collection, date or color, with honest offline scope.

**Spec refs:** LIB-07

**Depends on:** WP-1.4, WP-2.1

**In scope:**
- Local FTS5 over titles, source sites and links, notes, tags, article text and transcripts that are on this device.
- Filters: type, collection, date range, color (12 hue buckets plus neutrals from `dominant_color`).
- `search` RPC (server full-text search) merged with local results when online; "Results cover this device only" when offline.

**Out of scope:** any semantic or AI search.

**Design notes:** Server results for content not on this device are marked as needing a connection to open; merge with local results by item id. Color buckets: hue in 30° steps for saturated colors; low saturation maps to white, grey or black by lightness.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Search/`, `apple/SaverMac/Search/`, `supabase/migrations/0014_search.sql`, `supabase/tests/search.test.sql`.

**Acceptance:**
- `xctest:SearchTests` — each field is searchable; filters combine; the offline label appears.
- `pgtap:search` — owner-only results; tag and article text matches.

**Done when:** both are green, and `search` is in `pgtap:authz_rpc`.

---

### WP-2.8 — Mac import

**Goal:** Paste, drag and open files, images, links and text into the library.

**Spec refs:** CAP-11

**Depends on:** WP-1.4, WP-2.1

**In scope:** Command-V in the library; drag-in of files, images, URLs and text; open panel; tag rules applied; items sync like any other. No clipboard history.

**Out of scope:** the quick-capture panel (2.23).

**Design notes:** Read the pasteboard only on the user's Paste command. Prefer file URLs over image data so originals keep their bytes; bitmap-only pastes are stored as PNG.

**Files:** `apple/SaverMac/Import/`.

**Acceptance:**
- `xctest:ImportTests` — each input kind creates the right item type with original bytes and provenance `import`.

**Done when:** green.

---

### WP-2.9 — Status, offline pins and Needs attention

**Goal:** The user always knows what is saved, what is synced and what works offline.

**Spec refs:** SYS-04, DEC-02, TEST-17, TEST-24

**Depends on:** WP-1.4, WP-2.1

**In scope:**
- Status badges per item from status derivation.
- Keep offline per item and collection, plus "Keep entire library offline" (Mac).
- Storage screen: bytes per collection, pinned versus cache, "Clear cache".
- Needs attention list: sync problems (with "Keep as new item" and "Discard" for `target_deleted`) and processing failures, each with Retry.
- Clock-skew notice; session-expired banner; sign-out warning with unsynced counts.

**Out of scope:** iPhone (2.26).

**Design notes:** Badges come from the status-derivation function only; no view computes status itself. "Clear cache" deletes only uploaded, unpinned blobs.

**Files:** `apple/SaverMac/Status/`, `apple/SaverMac/Storage/`.

**Acceptance:**
- `xctest:StatusUITests` — each status string appears in its state; Retry clears a retryable failure.
- `xctest:CacheEvictionTests` — "Clear cache" and eviction never remove pinned or unsynced content.

**Done when:** both are green.

---

### WP-2.10 — Export

**Goal:** Take originals and context out in reusable formats.

**Spec refs:** SYS-05, LIB-08, TEST-23

**Depends on:** WP-1.4, WP-2.2

**In scope:**
- Export a selection, a collection or the whole library to a folder: one folder per item (`<date>-<slug>/`) with its source files (original, screenshot, imported file, article HTML with images, transcript as text and VTT), `item.json` (fields, tags, collections, source, note, asset roles and provenance) and `note.md`; an `index.md` per export.
- Polished images optional, in a `polished/` subfolder and labeled. Thumbnails never.
- Missing originals download first, with progress; anything unavailable is listed in an export report.

**Out of scope:** import of an export.

**Design notes:** Export runs in the background with progress and cancel. File names are sanitized and de-duplicated. `item.json` carries `schema_version: 1`.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Export/`.

**Acceptance:**
- `xctest:ExportTests` — includes a snip (screenshot role), an imported file and an image original; notes, sources, tags and collections present; no thumbnail exported; polished only when chosen.
- `xctest:ExportFlowTests` — the Mac menu entries (File > Export…, File > Export Library…, grid and sidebar menus) call the exporter with the right scope and show progress and the report (added 2026-10-12).

**Done when:** green.

---

### WP-2.11 — Mac settings, onboarding and account

**Goal:** Settings and account controls that explain consequences.

**Spec refs:** SYS-02, SYS-05

**Depends on:** WP-1.4, WP-1.2

**In scope:**
- Settings: Account, Library (default collection), Capture, Shortcuts (filled by 2.21), Reminders (defaults), Shopping (home location, refresh toggle, server refresh opt-in shown off and explained as not available), Storage.
- First-run onboarding: sign-in, what syncs, permissions explained when first needed.
- Sign out: unsynced-work warning; option to remove downloaded content, which never removes unsynced work.
- Delete account: what is removed, backups keep data up to 30 days, requires typing the account email; calls `delete_account`.

**Out of scope:** iPhone (2.30).

**Design notes:** Sign-out keeps the account's database and pending work on disk; "remove downloaded content" deletes only uploaded blobs. The deletion copy states the 30-day backup retention.

**Files:** `apple/SaverMac/Settings/`, `apple/SaverMac/Onboarding/`.

**Acceptance:**
- `xctest:SettingsTests` — settings persist and sync where they are synced fields.
- `xctest:AccountDeletionUITests` — consequences shown; wrong email blocks; deletion signs out and removes local data for that account only.

**Done when:** both are green.

---

### WP-2.12 — Shelf

**Goal:** Multi-item reuse with a clear order.

**Spec refs:** LIB-04, DEC-04, TEST-05

**Depends on:** WP-1.4, WP-2.1

**In scope:** per-device persistent ordered shelf; add from a library selection; paste onto the shelf imports to Inbox and adds the item; drag to reorder; Copy all (one pasteboard with every item in order), Drag all, Export to folder (numbered in order), remove, clear; the note "Some apps paste only the first item."

**Out of scope:** syncing the shelf.

**Design notes:** Copy all writes one `NSPasteboardItem` per item in shelf order (file URL when local, image data otherwise). Drag all uses one dragging session with several items.

**Files:** `apple/SaverMac/Shelf/`.

**Acceptance:**
- `xctest:ShelfTests` — order persists across launches; Copy all writes every item in order; Export numbers files in order; non-local originals download first.

**Done when:** green.

---

## 2B — Firefox capture

### WP-2.13 — Generic listing parser

**Goal:** Any product or auction page yields what it honestly can.

**Spec refs:** SHOP-01, SHOP-02, SHOP-03, SHOP-08, DEC-06, TEST-06

**Depends on:** WP-1.4, WP-0.9

**In scope:** JSON-LD Product, Offer and AggregateOffer; OpenGraph product tags; microdata; price heuristics; gallery images; output per `listing-schema.json` with `missing`; fixture pages.

**Out of scope:** site adapters (Phase 3 and 4).

**Design notes:** never invent values; unknown is a valid answer.

**Files:** `extension/src/adapters/generic.ts`, `tools/fixtures/listing-schema.json`, `extension/src/adapters/fixtures/`.

**Acceptance:**
- `vitest:listing_parser` — fixture pages with complete and partial data; missing fields listed, none invented; schema-valid output.

**Done when:** green.

---

### WP-2.14 — Context menus

**Goal:** The sketched right-click actions, saving immediately with optional context.

**Spec refs:** CAP-01, CAP-02, SHOP-01, LIB-02, TEST-01, TEST-06

**Depends on:** WP-1.4, WP-1.1, WP-2.13

**In scope:**
- Page: "Save for later", "Save for reading", "Save item". Link: "Save link for later". Image: "Add to image board" (remembered and recent collections, "Choose…") and "Save image". Selection: "Save selection".
- HUD with Add note, Tags and Collection; remembered destination.
- "Save item" creates a product or auction item through the parser (adapters later).

**Out of scope:** reading snapshot (2.20).

**Design notes:** Register menus with fixed ids at install and startup. The HUD lives in a Shadow DOM so page styles cannot affect it. On pages where content scripts cannot run (`about:` pages, addons.mozilla.org), the save still happens and feedback appears as the toolbar badge.

**Files:** `extension/src/background/menus.ts`, `extension/src/content/hud/`.

**Acceptance:**
- `e2e:context_menus` — each action creates the right item type; saving a page to "Apartment" with a note puts it in that collection with source and note.
- `e2e:save_item` — a fixture auction page missing its end time saves with "Unknown" and accepts a correction stored as an override.

**Done when:** both are green.

---

### WP-2.15 — Toolbar popup

**Goal:** One-click bookmark with an optional note.

**Spec refs:** CAP-03, CAP-02

**Depends on:** WP-1.4, WP-1.1

**In scope:** opening the popup saves the current page as a bookmark to Inbox or the remembered collection, then offers Add note, Tags, Collection, Undo and "Also save for reading"; "Recent saves" with status.

**Out of scope:** —

**Design notes:** a `default_popup` suppresses `action.onClicked`, so the popup itself performs the save.

**Files:** `extension/src/popup/`.

**Acceptance:**
- `e2e:popup_bookmark` — opening saves once; Undo removes it; the note attaches; reopening on the same page does not duplicate.

**Done when:** green.

---

### WP-2.16 — Hover-save

**Goal:** Save the image under the pointer without leaving the page.

**Spec refs:** CAP-07, TEST-13

**Depends on:** WP-1.4, WP-1.1

**In scope:** Shadow DOM button on images at or above the minimum size (natural size; largest `srcset` candidate; CSS background images; lazy-loaded `currentSrc`); enabled per site (host permission requested then; `hover_save_sites`); hide on a site; button states saved, waiting and retry.

**Out of scope:** —

**Design notes:** Add buttons lazily with `IntersectionObserver` and `MutationObserver`; touch nothing on the page except an overlay host. The button stops event propagation so images inside links do not navigate. S2: the hover button cannot ask for a permission. Content scripts cannot call `permissions.request`, and the event page rejects it in a message handler (S2 row B7); a click on a page button also gives no activeTab. So a cross-origin image (a CDN host) needs `<all_urls>` or its origin granted before; else route 2 tries `credentials: "omit"`, then route 3. The screenshot alternative needs `<all_urls>` here. Show this in the retry state and link to the options page.

**Files:** `extension/src/content/hover/`.

**Acceptance:**
- `e2e:hover_save` — saves the hovered image with its source; small images get no button; disabling the site removes it; the page does not navigate.

**Done when:** green.

---

### WP-2.17 — Multi-image picker

**Goal:** Choose exactly the images to save from a busy page.

**Spec refs:** CAP-08, TEST-14

**Depends on:** WP-1.4, WP-1.1

**In scope:** candidates and dedupe per `06`; grid picker in an extension page; select a subset; choose a collection; save; per-image outcome with Retry or "Save a screenshot instead".

**Out of scope:** Pinterest boards or crawling.

**Design notes:** The picker is an extension page that receives candidate URLs from the content script. Each image is acquired independently through the routes in `06`, so one failure never blocks the others. S2: request missing host permissions (`<all_urls>`, or the selected images' origins) in the Save button's click handler of the picker page, synchronously, before any `await`; a click in an extension page is a user action. The event page cannot request them from a message (S2 row B7). Not tested in S2.

**Files:** `extension/src/picker/`.

**Acceptance:**
- `e2e:multi_image` — on a fixture page with 40 images, selecting 3 saves exactly 3; one blocked image shows its own failure while the others save.

**Done when:** green.

---

### WP-2.18 — Sidebar quick note

**Goal:** Write a note beside the page without losing it.

**Spec refs:** CAP-05, TEST-03

**Depends on:** WP-1.4, WP-0.9

**In scope:** `sidebar_action` panel with the Markdown editor and formatting bar; page title and URL attached; a draft per tab URL in Dexie; Save creates a note item; Cancel discards the draft; `Alt+Shift+N` opens the sidebar.

**Out of scope:** —

**Design notes:** `sidebarAction.open()` needs a user action; a command or menu click counts.

**Files:** `extension/src/panel/`.

**Acceptance:**
- `e2e:quick_note` — the page stays visible; Save creates one note with the page as source; Cancel creates nothing, also after a restart; an unfinished draft reopens.

**Done when:** green.

---

### WP-2.19 — In-page region snip

**Goal:** Capture exactly the selected region of a page, with a caption.

**Spec refs:** CAP-04, CAP-06, TEST-02

**Depends on:** WP-1.4, WP-1.1

**In scope:** command or menu → crosshair overlay → drag → release → `tabs.captureVisibleTab` → crop at `devicePixelRatio` → preview as a draft with caption, collection and tags → Save as a `snip` (role `screenshot`); Escape cancels.

**Out of scope:** full-page capture.

**Design notes:** handle scrolled pages and zoom; regions beyond the viewport are out of v1.

**Files:** `extension/src/content/snip/`.

**Acceptance:**
- `e2e:region_snip` — on a fixture page with a known pattern, the saved image matches the region at device pixel ratio; the caption is kept; it is labeled a screenshot; Cancel saves nothing.

**Done when:** green.

---

### WP-2.20 — Save for reading

**Goal:** Keep the article the user saw, ready for offline preparation.

**Spec refs:** READ-01, READ-02, DEC-10

**Depends on:** WP-1.4, WP-0.9

**In scope:** "Save for reading" (menu and popup): Readability on a cloned document in the content script (`isProbablyReaderable` first; if not readerable, save as an article for server extraction); DOMPurify; the snapshot HTML uploaded as a `snapshot` asset, which releases the archive job; YouTube and Vimeo pages become `video` items.

**Out of scope:** the archive worker (4.1), the reader (4.2).

**Design notes:** Run Readability on `document.cloneNode(true)` so the live page is untouched; strip scripts and event handlers with DOMPurify before upload. Snapshot size cap 5 MB.

**Files:** `extension/src/content/reading/`.

**Acceptance:**
- `e2e:reading_snapshot` — fixture article saves with a sanitized snapshot asset; a video page saves as a video item; a bookmark does not become an article.

**Done when:** green.

---

## 2C — Mac system-wide capture

### WP-2.21 — Menu bar and global shortcuts

**Goal:** Capture from anywhere on the Mac with remappable shortcuts.

**Spec refs:** CAP-09, DEC-05, TEST-15

**Depends on:** WP-1.4, WP-1.2

**In scope:** `MenuBarExtra` (Snip, Quick note, Quick capture, Open library, recent saves); `RegisterEventHotKey` with `kEventHotKeyExclusive`; `CopySymbolicHotKeys()` check; recorder UI with "Test shortcut" and the conflict message; shortcuts stored per device; launch at login (`SMAppService`).

**Out of scope:** —

**Design notes:** Carbon hotkeys need no Accessibility permission. `CopySymbolicHotKeys` behavior is **verify at build time**.

**Files:** `apple/SaverMac/MenuBar/`, `apple/SaverMac/Hotkeys/`.

**Acceptance:**
- `xctest:HotkeyTests` — registration; an exclusive conflict reports the message; a system shortcut is detected; remaps persist.

**Done when:** green.

---

### WP-2.22 — Mac region snip

**Goal:** Crosshair → drag → preview → note → save, while another app is in front.

**Spec refs:** CAP-04, CAP-06, CAP-09, TEST-02, TEST-15

**Depends on:** WP-1.4, WP-2.21

**In scope:** an overlay window per display; crosshair; drag; `SCScreenshotManager` with `SCContentFilter(display:excludingWindows:)` excluding the overlays and `SCStreamConfiguration.sourceRect`; preview as a draft with caption, collection and tags; save as `snip` (role `screenshot`) with the front app and window title as source; Screen Recording permission at first use, with a denied message, "Open System Settings" and retry, and a note about macOS 15's periodic re-approval.

**Out of scope:** —

**Design notes:** macOS 14 path (`captureImage(in:)` is 15.2+). The app may need a relaunch after permission is granted.

**Files:** `apple/SaverMac/Snip/`.

**Acceptance:**
- `xctest:MacSnipTests` — rectangle math across displays and scale factors; the captured image size matches the selection; Cancel saves nothing.

**Done when:** green.

---

### WP-2.23 — Quick capture panel

**Goal:** Save the clipboard, a note or both from anywhere, without clipboard history.

**Spec refs:** CAP-11, CAP-05, TEST-03, TEST-15

**Depends on:** WP-1.4, WP-2.21, WP-2.5

**In scope:** floating panel that reads the pasteboard only when invoked (image, file, URL or text) with "Save clipboard"; note editor; tags; destination; a draft until Save; Escape cancels. The quick-note shortcut opens it in note mode.

**Out of scope:** clipboard history.

**Design notes:** The panel floats above other apps and returns focus to the previous app when it closes. The pasteboard is read once, when the panel opens.

**Files:** `apple/SaverMac/QuickCapture/`.

**Acceptance:**
- `xctest:QuickCaptureDraftTests` — the pasteboard is read only on open; Cancel creates nothing; Save creates one item; a draft survives a restart.

**Done when:** green.

---

## 2D — iPhone

### WP-2.24 — iPhone library

**Goal:** Browse, find and organize the same library on touch.

**Spec refs:** LIB-01, LIB-02, LIB-05, LIB-06, LIB-07, TEST-26

**Depends on:** WP-1.4, WP-1.3

**In scope:** collection switcher; adaptive grid (two columns in portrait); full-screen detail with a sheet for tags and notes; search and filters; swipe and context-menu actions (favorite, collection, tag, archive, Trash); Trash with Restore; collections management; arriving and not-downloaded states.

**Out of scope:** —

**Design notes:** Share logic with the Mac app through SaverCore view models. Touch targets are at least 44 pt.

**Files:** `apple/SaveriOS/Library/`.

**Acceptance:**
- `xctest:IOSLibraryUITests` — filters, detail, organization actions, Trash restore, arriving state.

**Done when:** green.

---

### WP-2.25 — Share extension

**Goal:** A confirmed share-sheet save that survives the sheet closing and lost connectivity.

**Spec refs:** CAP-10, SYS-04, TEST-16

**Depends on:** WP-1.4, WP-1.3

**In scope:** accepts URLs, images, text and files; capture per `06` (file copied into the App Group, then one transaction for item, asset and outbox rows; only then "Saved"); optional collection, tags and note (later edits are extra outbox ops); ImageIO thumbnail; upload from a background `URLSession` with its own identifier and a fresh signed URL when online and the access token is valid, otherwise left for the app; Darwin notification to the app; completion handled in the app and the extension.

**Out of scope:** —

**Design notes:** use spike S3's memory figures. Never decode the full image in the extension.

**Files:** `apple/SaverShare/`.

**Acceptance:**
- `xctest:ShareExtensionTests` — commit order (file, then rows, then "Saved"); a kill after "Saved" leaves a complete item; the app picks up pending uploads; no duplicate on retry.

**Done when:** green, and a manual save from Safari and Photos works on the user's iPhone.

---

### WP-2.26 — iPhone offline controls

**Goal:** The user chooses what stays on the phone and sees what needs a connection.

**Spec refs:** SYS-04, DEC-02, READ-02, TEST-21

**Depends on:** WP-1.4, WP-2.24

**In scope:** Keep offline per item and collection with progress; storage screen; "Needs a connection" on content that is not downloaded; airplane-mode behavior.

**Out of scope:** —

**Design notes:** Pinned downloads use a background `URLSession` so they continue while the app is suspended. Progress is shown per item and per collection.

**Files:** `apple/SaveriOS/Offline/`.

**Acceptance:**
- `xctest:OfflineControlsTests` — a pinned collection downloads with progress; offline, pinned content opens and unpinned originals show "Needs a connection".

**Done when:** green.

---

### WP-2.27 — iPhone push registration and background refresh

**Goal:** The iPhone can receive reminder alerts and wake pushes.

**Spec refs:** SYS-03, SHOP-05, TEST-25

**Depends on:** WP-1.4, WP-1.3, WP-0.10

**In scope:** notification permission requested when the first reminder is created; `registerForRemoteNotifications`; token, environment and topic sent through `register_device`; wake push → pull, reschedule, report; `BGAppRefreshTask` pull (best effort).

**Out of scope:** reminder UI (3.4).

**Design notes:** Device tokens differ between sandbox and production builds; send `apns_env` from the build configuration. Register on every launch, because tokens can change.

**Files:** `apple/SaveriOS/Push/`.

**Acceptance:**
- `xctest:PushRegistrationTests` — registration payload; a denied permission registers `notifications = denied`; a simulated wake push triggers a pull.

**Done when:** green.

---

### WP-2.28 — Mac push registration

**Goal:** The Mac app can receive reminder alerts.

**Spec refs:** SYS-03, SHOP-05

**Depends on:** WP-1.4, WP-1.2, WP-0.10

**In scope:** as WP-2.27 for macOS (`NSApplication.registerForRemoteNotifications`, `aps-environment` in the Developer ID profile).

**Out of scope:** —

**Design notes:** macOS delivers background pushes only while the app runs, so the Mac relies on local scheduling and pulls at launch and after wake (`NSWorkspace.didWakeNotification`).

**Files:** `apple/SaverMac/Push/`.

**Acceptance:**
- `xctest:MacPushRegistrationTests` — registration payload and denied handling.

**Done when:** green, and spike S4's Mac result is reproduced with the real app.

---

### WP-2.29 — iPhone import

**Goal:** Add photos and files from the phone at full quality.

**Spec refs:** CAP-11

**Depends on:** WP-1.4, WP-2.24

**In scope:** `PHPickerViewController` (multiple, full-quality originals, HEIC kept); document picker for files; tag rules applied.

**Out of scope:** —

**Design notes:** `PHPickerViewController` needs no photo-library permission. Request the file representation, not an image object, to keep the original encoding and metadata.

**Files:** `apple/SaveriOS/Import/`.

**Acceptance:**
- `xctest:IOSImportTests` — originals are byte-identical to the picked files.

**Done when:** green.

---

### WP-2.30 — iPhone settings and onboarding

**Goal:** WP-2.11 on touch.

**Spec refs:** SYS-02, SYS-05

**Depends on:** WP-1.4, WP-1.3

**In scope:** the same settings, onboarding, sign-out and delete-account flows as WP-2.11, adapted to touch.

**Out of scope:** —

**Design notes:** Reuse the Mac strings through the shared string catalog wherever the wording fits.

**Files:** `apple/SaveriOS/Settings/`.

**Acceptance:**
- `xctest:IOSSettingsTests` — as `xctest:SettingsTests` and `xctest:AccountDeletionUITests`.

**Done when:** green.
