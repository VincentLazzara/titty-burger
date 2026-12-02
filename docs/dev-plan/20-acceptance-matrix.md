# 20 — Acceptance matrix

One section per spec behavior check (spec §08). "Check" and "Pass" quote the spec. Evidence ids follow `../agent-brief.md`; every id is owned by a WP's Acceptance block, and `tools/coverage.py` enforces that. A TEST passes when all of its evidence passes.

Result format: `YYYY-MM-DD · devices and versions · pass | fail | partial | not run · note or fix WP`. `partial` means that some evidence passes and the rest is not run; the note lists both. Agents update automated results; the user records checklist results.

---

### TEST-01 — Save a page to Apartment and attach a note

**Spec refs:** CAP-01, CAP-02, CAP-03, LIB-01, LIB-02

**Check:** Save a page to Apartment and attach a note.

**Pass:** The chosen collection contains the saved page with its source and note intact.

**Surfaces:** Firefox, Mac, iPhone

**WPs:** WP-2.14, WP-2.15, WP-2.4, WP-5.1

**Evidence:**
- `e2e:context_menus`
- `e2e:popup_bookmark`
- `xctest:CollectionsTests`
- `checklist:SWEEP-01`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `e2e:context_menus` (Firefox 157), `e2e:popup_bookmark`, `xctest:CollectionsTests` (macOS and iOS 18.5 simulator). Not run: `checklist:SWEEP-01` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). Release check 2026-10-12: an image saved from Firefox (signed XPI 0.1.0) with a note reached the Mac app's store and the simulator (`docs/ops/release-2026-10-12.md`). Still not run: `checklist:SWEEP-01`.

---

### TEST-02 — Draw a snip, release, add a caption, and save

**Spec refs:** CAP-04, CAP-06

**Check:** Draw a snip, release, add a caption, and save.

**Pass:** The saved image matches the chosen region and retains the caption; it is not replaced by the whole page.

**Surfaces:** Firefox, Mac

**WPs:** WP-2.19, WP-2.22, WP-5.1

**Evidence:**
- `e2e:region_snip`
- `xctest:MacSnipTests`
- `checklist:SWEEP-02`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `e2e:region_snip` (4, Firefox 157), `xctest:MacSnipTests` (23, 1 skipped: no Screen Recording in the test host). Not run: `checklist:SWEEP-02` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode).

---

### TEST-03 — Quick note beside a page; Save and Cancel

**Spec refs:** CAP-05

**Check:** Open a quick note beside a page; try Save and Cancel.

**Pass:** The page stays visible. Save adds the note; Cancel does not create a saved note.

**Surfaces:** Firefox, Mac

**WPs:** WP-2.18, WP-2.5, WP-2.23, WP-5.1

**Evidence:**
- `e2e:quick_note`
- `xctest:NoteDraftTests`
- `xctest:QuickCaptureDraftTests`
- `checklist:SWEEP-03`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `e2e:quick_note` (3), `xctest:NoteDraftTests` (4), `xctest:QuickCaptureDraftTests` (9). Not run: `checklist:SWEEP-03` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode).

---

### TEST-04 — Manual tag and an explicit rule

**Spec refs:** LIB-03

**Check:** Add a manual tag and apply an explicit source/type rule.

**Pass:** Tags show whether the user or a rule added them, remain editable, and appear consistently on other devices.

**Surfaces:** Firefox, Mac, iPhone

**WPs:** WP-0.5b, WP-0.5e, WP-0.9, WP-2.6, WP-5.1

**Evidence:**
- `pgtap:tag_rules`
- `scenario:tags_two_devices`
- `vitest:tag_rules`
- `xctest:TagRuleTests`
- `xctest:TagsUITests`
- `checklist:SWEEP-04`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `pgtap:tag_rules`, `scenario:tags_two_devices` (three drivers), `vitest:tag_rules`, `xctest:TagRuleTests` (12). Not run: `xctest:TagsUITests` (WP-2.6, needs Automation Mode; `TagsFlowTests` covers the same steps and passes), `checklist:SWEEP-04` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). 2026-10-25 (WP-9.8 run, Automation Mode on, local stack, macOS 27.0.1, Xcode 27.0): `xctest:TagsUITests` pass.

---

### TEST-05 — Several images on the copy/paste shelf

**Spec refs:** LIB-04

**Check:** Select several images for the copy/paste shelf.

**Pass:** The selected items and chosen order remain clear. The agreed reuse action uses those images, not just the last one.

**Surfaces:** Mac

**WPs:** WP-2.12, WP-5.1

**Evidence:**
- `xctest:ShelfTests`
- `checklist:SWEEP-05`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `xctest:ShelfTests` (18). Not run: `checklist:SWEEP-05` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode).

---

### TEST-06 — Auction listing with details missing

**Spec refs:** SHOP-01, SHOP-02, SHOP-03, SHOP-08

**Check:** Save an auction listing with some details missing.

**Pass:** Keep the item and available context. Unknown details are visibly missing, not invented; correction is possible.

**Surfaces:** Firefox, Mac, iPhone

**WPs:** WP-2.13, WP-2.14, WP-3.2, WP-3.6, WP-5.1

**Evidence:**
- `vitest:listing_parser`
- `e2e:save_item`
- `vitest:adapter_hibid`
- `xctest:ItemDetailTests`
- `checklist:SWEEP-06`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `vitest:listing_parser` (29), `e2e:save_item`, `vitest:adapter_hibid` (27), `xctest:ItemDetailTests` (5). Not run: `checklist:SWEEP-06` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). Release check 2026-10-12: two live HiBid lots read by `ListingFiller` (title, bid, bid count, end time, house, cover; values equal to the live page); one live LiveAuctioneers lot gave no current bid (21, Release). Still not run: `checklist:SWEEP-06`.

---

### TEST-07 — A tracked listing changes its bid or ending time

**Spec refs:** SHOP-04, SHOP-05, SHOP-09

**Check:** A tracked listing changes its bid or ending time.

**Pass:** Show the latest known value and its freshness. The reminder follows the chosen changed-ending-time behavior.

**Surfaces:** Firefox, Mac, iPhone

**WPs:** WP-3.3, WP-3.4, WP-3.6, WP-3.9, WP-5.1

**Evidence:**
- `pgtap:refresh_lease`
- `pgtap:refresh_report`
- `vitest:refresh_engine`
- `xctest:RefreshRunnerTests`
- `pgtap:reminder_fire_at`
- `xctest:AuctionBadgeTests`
- `checklist:P3-02`
- `checklist:P3-03`
- `checklist:P3-05`
- `checklist:SWEEP-07`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `pgtap:refresh_lease`, `pgtap:refresh_report`, `vitest:refresh_engine`, `xctest:RefreshRunnerTests`, `pgtap:reminder_fire_at`, `xctest:AuctionBadgeTests`. Not run: `checklist:P3-02`, `P3-03`, `P3-05` (WP-3.9), `checklist:SWEEP-07` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). `xctest:AuctionBadgeTests` follow the fixture after the cadence fix (2e339f0). Still not run: `checklist:P3-02`, `P3-03`, `P3-05`, `checklist:SWEEP-07`.

---

### TEST-08 — Amazon item without price history or comparables

**Spec refs:** SHOP-06

**Check:** Open a saved Amazon item without price history or comparables.

**Pass:** The item is still saved. Missing coverage is explained; the app's own observations are not presented as a complete history.

**Surfaces:** Firefox, Mac, iPhone

**WPs:** WP-3.7, WP-4.7, WP-5.1

**Evidence:**
- `vitest:adapter_amazon`
- `xctest:ObservationsTests`
- `checklist:SWEEP-08`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `vitest:adapter_amazon` (18), `xctest:ObservationsTests` (7). Not run: `checklist:SWEEP-08` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode).

---

### TEST-09 — Cleaned product in the gallery and item detail

**Spec refs:** SHOP-07, SHOP-08

**Check:** Open a cleaned product in the gallery and item detail.

**Pass:** The card uses the isolated item, consistent framing, and soft shadow. The original photo and source remain accessible.

**Surfaces:** Mac, iPhone

**WPs:** WP-0.5e, WP-3.5, WP-3.6, WP-3.9, WP-5.1

**Evidence:**
- `pytest:worker/polish`
- `scenario:job_input_late`
- `scenario:job_cover_changed`
- `scenario:worker_result_reaches_peer`
- `xctest:ItemCardTests`
- `checklist:P3-04`
- `checklist:SWEEP-09`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `pytest:worker/polish` (2026-10-05; the 2 real-model tests ran with `POLISH_REAL_MODEL=1`), `scenario:job_input_late`, `scenario:job_cover_changed`, `scenario:worker_result_reaches_peer`, `xctest:ItemCardTests` (6). Not run: `checklist:P3-04` (WP-3.9), `checklist:SWEEP-09` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). Live worker run 2026-10-12 (`make worker`, local stack): one real polish job done in 48 s, `polish_state = ready`, 1881x1881 PNG in `derived` (21, Server lane integration). Still not run: `checklist:P3-04`, `checklist:SWEEP-09`.

---

### TEST-10 — Article prepared for offline, then disconnect

**Spec refs:** READ-01, READ-02

**Check:** Save an article, finish offline preparation, and disconnect.

**Pass:** The article text and saved images remain readable. Incomplete captures are not labeled ready.

**Surfaces:** Firefox, Mac, iPhone

**WPs:** WP-2.20, WP-4.1, WP-4.2, WP-5.1

**Evidence:**
- `e2e:reading_snapshot`
- `pytest:worker/archive`
- `xctest:ReaderTests`
- `checklist:SWEEP-10`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `pytest:worker/archive` (56; 2026-10-05), `e2e:reading_snapshot` (4), `xctest:ReaderTests` (12, macOS and iOS 18.5 simulator). Not run: `checklist:SWEEP-10` (WP-5.1; real-article quality is checked there). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode).

---

### TEST-11 — Video and its text version

**Spec refs:** READ-01, READ-03

**Check:** Save a video and request its text version.

**Pass:** Keep the source with the resulting text. If text is unavailable, explain that without deleting the saved video link.

**Surfaces:** Firefox, Mac, iPhone

**WPs:** WP-4.3, WP-4.4, WP-5.1

**Evidence:**
- `pytest:worker/transcribe`
- `xctest:TranscriptUITests`
- `checklist:SWEEP-11`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `pytest:worker/transcribe` (107; 2026-10-05), `xctest:TranscriptUITests` on iOS (2). Not run: `xctest:TranscriptUITests` on the Mac (needs Automation Mode; `TranscriptFlowTests` covers it), `checklist:SWEEP-11` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). 2026-10-25 (WP-9.8 run, Automation Mode on, local stack, macOS 27.0.1, Xcode 27.0): `xctest:TranscriptUITests` on the Mac pass.

---

### TEST-12 — Two Macs and an iPhone, different Apple accounts

**Spec refs:** SYS-02, SYS-03

**Check:** Use the same Google account on two Macs and an iPhone, with different Apple accounts.

**Pass:** The same items, original and polished images, notes, tags, and collections appear. Turn the first Mac off; the other devices still work.

**Surfaces:** two Macs, iPhone, Firefox

**WPs:** WP-0.5e, WP-0.8c, WP-0.9, WP-1.4, WP-5.1

**Evidence:**
- `scenario:test12_three_devices_first_offline`
- `xctest:SyncScenarioTests`
- `vitest:sync-scenarios`
- `checklist:M1-06`
- `checklist:SWEEP-12`

**Result:** 2026-10-05 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0, Postgres 17.11.0.002) · partial · pass: `scenario:test12_three_devices_first_offline` (Python, Swift and TypeScript drivers), `xctest:SyncScenarioTests` (26 tests, macOS), `vitest:sync-scenarios` (24 of 24). Not run: `checklist:M1-06` (WP-1.4), `checklist:SWEEP-12` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). `scenario:test12_three_devices_first_offline` pass in the Python and TypeScript drivers (`make test-sync`) and in `xctest:SyncScenarioTests` (`make test-apple-scenarios`, 43); `vitest:sync-scenarios` 25 of 25. Release check 2026-10-12: one account on the signed extension, the Mac Release app's store and the simulator Release app on the local stack; the simulator keeps the content with the Mac app off (`dist/evidence/05e-ios-mac-off.png`). Still not run: `checklist:M1-06`, `checklist:SWEEP-12`.

---

### TEST-13 — Hover-save without leaving the page

**Spec refs:** CAP-07

**Check:** Hover-save an image without leaving the page.

**Pass:** Save the selected image and available source. Show saved, waiting, or retry feedback without navigating away.

**Surfaces:** Firefox

**WPs:** WP-1.1, WP-2.16, WP-5.1

**Evidence:**
- `e2e:acquire_routes`
- `e2e:hover_save`
- `checklist:SWEEP-13`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `e2e:acquire_routes` (13), `e2e:hover_save` (9). Not run: `checklist:SWEEP-13` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode).

---

### TEST-14 — Three images from a page with many

**Spec refs:** CAP-08

**Check:** Choose three images from a page with many images.

**Pass:** Only those three are saved. Show an individual outcome if any one cannot be captured.

**Surfaces:** Firefox

**WPs:** WP-2.17, WP-5.1

**Evidence:**
- `e2e:multi_image`
- `checklist:SWEEP-14`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `e2e:multi_image` (2). Not run: `checklist:SWEEP-14` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode).

---

### TEST-15 — Capture with the browser closed and another app in front

**Spec refs:** CAP-09

**Check:** Close the browser and invoke capture while another Mac app is open.

**Pass:** Selection, preview, note, and save work while our Mac app is running. Denied permission or shortcut conflicts get a useful message.

**Surfaces:** Mac

**WPs:** WP-2.21, WP-2.22, WP-2.23, WP-5.1

**Evidence:**
- `xctest:HotkeyTests`
- `xctest:MacSnipTests`
- `xctest:QuickCaptureDraftTests`
- `checklist:SWEEP-15`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `xctest:HotkeyTests` (13), `xctest:MacSnipTests`, `xctest:QuickCaptureDraftTests`. Not run: `checklist:SWEEP-15` (WP-5.1; includes real key presses, 2x and 1x displays, the clipboard permission prompt). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode).

---

### TEST-16 — Share sheet, close it, lose connectivity

**Spec refs:** CAP-10, SYS-04

**Check:** Save from the iPhone share sheet, close it, and lose connectivity.

**Pass:** A confirmed save is still there when the app reopens; it reaches the other devices after syncing can finish.

**Surfaces:** iPhone

**WPs:** WP-0.2, WP-2.25, WP-5.1

**Evidence:**
- `spike:S3`
- `xctest:ShareExtensionTests`
- `checklist:SWEEP-16`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `xctest:ShareExtensionTests` (18 on macOS; 16 on the iOS 18.5 simulator before the review fixes). Not run: `spike:S3` (device memory run, needs the iPhone and signing), the device checks in `apple/SaverShare/README.md`, `checklist:SWEEP-16` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). `xctest:ShareExtensionTests` 18 (`make test-apple-share`). Still not run: `spike:S3`, the device checks, `checklist:SWEEP-16`.

---

### TEST-17 — Save an image offline, reopen, reconnect

**Spec refs:** SYS-03, SYS-04

**Check:** Save an image offline, reopen the app, and reconnect.

**Pass:** Keep one saved item and its image; do not require the user to save it again or create duplicates.

**Surfaces:** Firefox, Mac, iPhone

**WPs:** WP-0.5e, WP-0.8d, WP-1.1, WP-1.4, WP-2.9, WP-5.1

**Evidence:**
- `scenario:test17_offline_image_retry`
- `scenario:retry_same_failed_save`
- `e2e:offline_save`
- `xctest:BlobStoreTests`
- `xctest:StatusUITests`
- `checklist:M1-02`
- `checklist:M1-03`
- `checklist:SWEEP-17`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `scenario:test17_offline_image_retry` and `scenario:retry_same_failed_save` (three drivers), `e2e:offline_save` (2), `xctest:BlobStoreTests` (macOS). Not run: `xctest:StatusUITests` (WP-2.9, needs Automation Mode; `StatusFlowTests` covers the behavior), `checklist:M1-02`, `M1-03` (WP-1.4), `checklist:SWEEP-17` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). 2026-10-25 (WP-9.8 run, Automation Mode on, local stack, macOS 27.0.1, Xcode 27.0): `xctest:StatusUITests` pass (2).

---

### TEST-18 — Same note edited offline on two devices

**Spec refs:** SYS-03, SYS-04

**Check:** Edit the same note offline on two devices, then reconnect.

**Pass:** Both versions survive with a clear way to choose or combine them.

**Surfaces:** Mac, iPhone

**WPs:** WP-0.5c, WP-0.5e, WP-2.5, WP-5.1

**Evidence:**
- `pgtap:note_revisions`
- `scenario:test18_note_fork`
- `xctest:NotesConflictUITests`
- `checklist:SWEEP-18`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `pgtap:note_revisions` (40), `scenario:test18_note_fork` (three drivers), also `scenario:note_edit_after_lost_ack` (three drivers; not an evidence id of this test), `NotesConflictFlowTests` (4, same steps as the UI test). Not run: `xctest:NotesConflictUITests` (WP-2.5, needs Automation Mode), `checklist:SWEEP-18` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). 2026-10-25 (WP-9.8 run, Automation Mode on, local stack, macOS 27.0.1, Xcode 27.0): `xctest:NotesConflictUITests` pass.

---

### TEST-19 — Delete while another device is offline

**Spec refs:** SYS-03, SYS-04, SYS-05

**Check:** Delete an item while another device is offline, then reconnect that device.

**Pass:** The deleted item does not reappear automatically. An explicit Restore action is needed to bring it back.

**Surfaces:** Firefox, Mac, iPhone

**WPs:** WP-0.5d, WP-0.5e, WP-2.3, WP-5.1

**Evidence:**
- `pgtap:tombstones`
- `scenario:test19_delete_vs_offline_device`
- `scenario:delete_vs_concurrent_edit`
- `scenario:stale_device_after_purge`
- `scenario:lost_ack_create_after_delete`
- `scenario:restore_from_trash`
- `xctest:TrashUITests`
- `checklist:SWEEP-19`

**Result:** 2026-10-05 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0, Postgres 17.11.0.002) · partial · pass: `pgtap:tombstones` (42 tests), and these scenarios in the Python, Swift and TypeScript drivers: `test19_delete_vs_offline_device`, `delete_vs_concurrent_edit`, `stale_device_after_purge`, `lost_ack_create_after_delete`, `restore_from_trash`. Not run: `xctest:TrashUITests` (WP-2.3), `checklist:SWEEP-19` (WP-5.1). 2026-10-12 update: `scenario:restore_from_trash` has a new step (push, then check the tombstone before any pull) and passes in all three drivers; `pgtap:account_purge` (39) and `pgtap:storage_gc` (27) pass with the review-fix cases. `xctest:TrashFlowTests` (3, extra) and `xctest:InboxTests` pass. `xctest:TrashUITests` still not run (needs Automation Mode). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). `pgtap:tombstones` and the five scenarios pass again (`make test-db` 885, `make test-sync`, `make test-apple-scenarios`). Still not run: `xctest:TrashUITests` (Automation Mode), `checklist:SWEEP-19`. 2026-10-25 (WP-9.8 run, Automation Mode on, local stack, macOS 27.0.1, Xcode 27.0): `xctest:TrashUITests` pass.

---

### TEST-20 — Switch Google accounts

**Spec refs:** SYS-02, SYS-05

**Check:** Switch from one Google account to another.

**Pass:** Only the second account's library appears. Search, previews, exports, and pending work do not mix the two libraries.

**Surfaces:** Firefox, Mac, iPhone

**WPs:** WP-0.4, WP-0.5e, WP-0.8a, WP-0.8c, WP-0.9, WP-1.4, WP-5.1, WP-10.63

**Evidence:**
- `pgtap:schema_rls`
- `pgtap:authz_rpc`
- `scenario:test20_account_switch`
- `scenario:account_switch_pending_uploads`
- `scenario:cross_account_references`
- `xctest:LocalStoreTests`
- `xctest:AccountSwitchTests`
- `vitest:account_switch`
- `checklist:M1-05`
- `checklist:SWEEP-20`

**Result:** 2026-10-05 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0, Postgres 17.11.0.002) · partial · pass: `pgtap:schema_rls` (170 assertions), `pgtap:authz_rpc` (36 tests), `scenario:test20_account_switch`, `scenario:account_switch_pending_uploads` and `scenario:cross_account_references` (three drivers), `xctest:LocalStoreTests`, `xctest:AccountSwitchTests` (macOS and iOS simulator), `vitest:account_switch`. Not run: `checklist:M1-05` (WP-1.4), `checklist:SWEEP-20` (WP-5.1). The M1 apps have no search, so the search part waits for WP-2.7 and the sweep. 2026-10-12 update: `pgtap:authz_rpc` now has 46 tests; `xctest:SignOutTests` (3) and `AccountDeletionFlowTests` (3) pass (extra). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). `pgtap:schema_rls`, `pgtap:authz_rpc` (46), the three scenarios, `xctest:LocalStoreTests`, `xctest:AccountSwitchTests` and `vitest:account_switch` pass again. Still not run: `checklist:M1-05`, `checklist:SWEEP-20`.

---

### TEST-21 — iPhone offline article or collection in airplane mode

**Spec refs:** SYS-04, READ-02

**Check:** Make an article or collection available offline on iPhone, then use airplane mode.

**Pass:** Prepared content opens normally. Anything not downloaded is clearly marked as needing a connection.

**Surfaces:** iPhone

**WPs:** WP-2.26, WP-4.2, WP-5.1

**Evidence:**
- `xctest:OfflineControlsTests`
- `xctest:ReaderTests`
- `checklist:SWEEP-21`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `xctest:OfflineControlsTests` (4, iOS 18.5 simulator), `xctest:ReaderTests` (iOS 18.5 simulator). Not run: `checklist:SWEEP-21` (WP-5.1, iPhone in airplane mode; also a real-device check of the kept-offline downloads). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode).

---

### TEST-22 — No excluded features anywhere

**Spec refs:** LIB-03, LIB-07

**Check:** Review saving, search, reading, settings, research and chat screens.

**Pass:** AI output is labeled as a suggestion or opinion, appears only on the user's action or when a tracked auction is read, and is stored apart from observed and user values. No Pinterest import, "ask your library" or semantic AI search appears. (Rev 06, 2026-10-16; before Rev 06 the check excluded every AI feature.)

**Surfaces:** Firefox, Mac, iPhone

**WPs:** WP-0.1, WP-5.1, WP-6.0

**Evidence:**
- `ci:exclusions_grep`
- `pytest:tools/tests/test_exclusions_check.py`
- `checklist:SWEEP-22`

**Result:** 2026-10-05 · local Mac, macOS 27.0 · pass (local) · `ci:exclusions_grep`: planted "Summarize with AI" fails and passes once removed; the CI run needs a GitHub remote. `checklist:SWEEP-22` not run (WP-5.1). 2026-10-12 update: `make exclusions` passes (it reads every `*.xcstrings` table and skips `extension/src/adapters/fixtures`). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). `make exclusions` pass; the planted-string case (`tools/tests/test_exclusions_check.py`) passes in `make test-tools`; `ci:exclusions_grep` stays a local run (no GitHub remote). Still not run: `checklist:SWEEP-22`. 2026-11-12 ruling (user, WP-10.38, WP-10.47; ADR-0019 and its amendments): AI titles run on every save, and the note pass writes tags on notes and tidies quick notes; both are labeled ("AI-named", "Added automatically", "Tidied automatically · Undo"), the originals are kept, and the user can undo each. No excluded feature was added: `make exclusions` passes.

---

### TEST-23 — Export a collection

**Spec refs:** SYS-05, LIB-08

**Check:** Export a collection and inspect what can be reused.

**Pass:** Original files, notes, source links, tags, and collection context are included; polished thumbnails do not replace originals.

**Surfaces:** Mac

**WPs:** WP-2.10, WP-5.1

**Evidence:**
- `xctest:ExportTests`
- `checklist:SWEEP-23`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `xctest:ExportTests` (8, macOS). Not run: `checklist:SWEEP-23` (WP-5.1); no app menu entry calls the export yet (21). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). The Mac app now has File > Export… (Shift-Command-E), File > Export Library…, Export… in the grid menu and Export Collection… in the sidebar menu (8dc617f); `xctest:ExportFlowTests` (3) pass in `make test-apple-mac` and is in the WP-2.10 Acceptance block. Still not run: `checklist:SWEEP-23`.

---

### TEST-24 — Sign-in expires with pending work

**Spec refs:** SYS-02, SYS-04

**Check:** A sign-in expires with pending work; sign into the same account again.

**Pass:** Keep the work and continue syncing. Choosing a different account does not move the pending work into it.

**Surfaces:** Firefox, Mac, iPhone

**WPs:** WP-0.5e, WP-0.8b, WP-0.9, WP-1.4, WP-2.9, WP-5.1

**Evidence:**
- `scenario:test24_session_expired_pending`
- `xctest:SessionExpiryTests`
- `vitest:session_expiry`
- `xctest:StatusUITests`
- `checklist:M1-04`
- `checklist:SWEEP-24`

**Result:** 2026-10-05 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0, Postgres 17.11.0.002) · partial · pass: `scenario:test24_session_expired_pending` (three drivers), `xctest:SessionExpiryTests` (macOS, local stack), `vitest:session_expiry`. Not run: `xctest:StatusUITests` (WP-2.9), `checklist:M1-04` (WP-1.4), `checklist:SWEEP-24` (WP-5.1). 2026-10-12 update: `xctest:StatusUITests` not run (needs Automation Mode); `StatusFlowTests` (8), `StatusStackFlowTests` (6) and `StatusViewsTests` pass. Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). `scenario:test24_session_expired_pending` (three drivers), `xctest:SessionExpiryTests` (`make test-apple-scenarios`) and `vitest:session_expiry` pass again. Still not run: `xctest:StatusUITests` (Automation Mode), `checklist:M1-04`, `checklist:SWEEP-24`. 2026-10-25 (WP-9.8 run, Automation Mode on, local stack, macOS 27.0.1, Xcode 27.0): `xctest:StatusUITests` pass (2).

---

### TEST-25 — Auction reminder due with several devices signed in

**Spec refs:** SYS-03, SHOP-04, SHOP-05

**Check:** An auction reminder becomes due while several devices are signed in.

**Pass:** Notify the chosen devices according to the user's settings, without unintended repeated notifications.

**Surfaces:** Macs, iPhone

**WPs:** WP-0.10, WP-2.27, WP-3.4, WP-3.9, WP-5.1

**Evidence:**
- `deno:send-apns`
- `pgtap:reminder_dispatch`
- `xctest:ReminderSchedulingTests`
- `xctest:PushRegistrationTests`
- `checklist:REMINDERS-*`
- `checklist:P3-06`
- `checklist:SWEEP-25`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `deno:send-apns` (2026-10-05), `pgtap:reminder_dispatch` (33), `xctest:ReminderSchedulingTests` (12, macOS and iOS 18.5 simulator), `xctest:PushRegistrationTests` (5, iOS 18.5 simulator), `ReminderStackTests` (1, extra). Not run: `checklist:REMINDERS-*`, `checklist:P3-06`, `checklist:SWEEP-25`; the served path pg_net -> send-apns -> APNs; device push delivery (WP-0.11, S4). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). Still not run: the served path pg_net -> send-apns -> APNs (the Vault secrets and the APNs Edge secrets wait for the hosted project), `checklist:REMINDERS-*`, `P3-06`, `SWEEP-25`.

---

### TEST-26 — Interrupted sync; another device sees the title but not the image

**Spec refs:** SYS-03, SYS-04

**Check:** Interrupt sync while another device can see the title but not the image yet.

**Pass:** Show that the image is still arriving. Retrying finishes the same item; no empty card is falsely presented as complete.

**Surfaces:** Mac, iPhone

**WPs:** WP-0.5e, WP-1.2, WP-1.3, WP-1.4, WP-2.24, WP-5.1

**Evidence:**
- `scenario:test26_metadata_before_blob`
- `xctest:ImageArrivingTests`
- `xctest:MacM1UITests`
- `xctest:IOSM1UITests`
- `xctest:IOSLibraryUITests`
- `checklist:M1-03`
- `checklist:SWEEP-26`

**Result:** 2026-10-12 · local Mac (macOS 27.0, Xcode 26.6), local stack (Supabase CLI 2.119.0) · partial · pass: `scenario:test26_metadata_before_blob` (three drivers), `xctest:ImageArrivingTests`, `xctest:IOSM1UITests`, `xctest:IOSLibraryUITests` (6). Not run: `xctest:MacM1UITests` (needs Automation Mode), `checklist:M1-03` (WP-1.4), `checklist:SWEEP-26` (WP-5.1). Close 2026-10-12/13 (local Mac, macOS 27.0, Xcode 26.6, Firefox 157, iOS 18.5 simulator, local stack, Supabase CLI 2.119.0): every automated evidence id of this test that `make test` runs passed again (suite counts in `progress.md`, WP-0.1; the Mac XCUITests are not in `make test` and were not run: Automation Mode). `xctest:IOSM1UITests` and `xctest:IOSLibraryUITests` pass in `make test-apple-ios-ui`; `xctest:ImageArrivingTests` in `make test-apple-mac`. Still not run: `xctest:MacM1UITests` (built, Automation Mode), `checklist:M1-03`, `checklist:SWEEP-26`.

---

### TEST-27 — Track an auction catalog

**Spec refs:** SHOP-10

**Check:** Paste an auction catalog link, let it read, then come back after the auction ends.

**Pass:** Every lot appears under its house with pickup date, distance and how fresh the read is. Seen marks sync to the other devices. Junk is hidden but one click shows it. After the end the auction moves to the archive.

**Surfaces:** Mac, iPhone

**WPs:** WP-6.1, WP-6.3, WP-6.5, WP-6.7

**Evidence:**
- `pgtap:tracker`
- `scenario:tracker_two_devices`
- `xctest:CatalogPullTests`
- `xctest:AuctionsModelTests`
- `checklist:TRACKER-*`

**Result:** not run.

---

### TEST-28 — Research report label and breakdown

**Spec refs:** SHOP-11

**Check:** Request a research report for an auction lot and for a new product.

**Pass:** The label shows next to the item everywhere it appears. Opening it shows every score with its reason, the summary and the sources. The report says it is an opinion.

**Surfaces:** Mac, iPhone

**WPs:** WP-7.1, WP-7.2, WP-7.3, WP-7.5

**Evidence:**
- `pgtap:research`
- `deno:assistant-research`
- `xctest:ResearchModelTests`
- `checklist:RESEARCH-*`

**Result:** not run.

---

### TEST-29 — Priority list co-edit

**Spec refs:** SHOP-12

**Check:** Rank lots from several auctions in the priority list; let the assistant change one entry.

**Pass:** Tiers, order and min/max bids sync. The assistant's change is marked and can be set back. Entries of an ended auction leave the list.

**Surfaces:** Mac, iPhone

**WPs:** WP-7.1, WP-7.3, WP-7.5

**Evidence:**
- `scenario:plan_assistant_edit`
- `xctest:PlanModelTests`
- `checklist:RESEARCH-*`

**Result:** not run.

---

### TEST-30 — Chat memory

**Spec refs:** LIB-11

**Check:** Chat about a lot, close it, and open the auction's chat the next day.

**Pass:** The lot's chat history is there. The auction chat knows the earlier conversation in summary.

**Surfaces:** Mac, iPhone

**WPs:** WP-8.1, WP-8.2, WP-8.3, WP-8.6

**Evidence:**
- `scenario:chat_two_devices`
- `deno:assistant-chat`
- `xctest:ChatModelTests`
- `checklist:ASSIST-*`

**Result:** not run.

---

### TEST-31 — Wish list without a link

**Spec refs:** SHOP-13

**Check:** Paste an image with no link into the wish list.

**Pass:** It is saved as a wish item, separate from items to buy, and tracked lots that match it are flagged.

**Surfaces:** Firefox, Mac

**WPs:** WP-8.3, WP-8.4, WP-8.6

**Evidence:**
- `xctest:WishListTests`
- `e2e:wish_list_menu`
- `checklist:ASSIST-*`

**Result:** not run.

---

### TEST-32 — Suggestions never overwrite user values

**Spec refs:** LIB-10, SHOP-14

**Check:** Change a suggested attribute, then ask for new suggestions.

**Pass:** The user's value stays. Tags and listing values are never changed by AI.

**Surfaces:** Mac

**WPs:** WP-6.4, WP-7.1

**Evidence:**
- `deno:assistant-tag`
- `xctest:AttributeTaggingTests`
- `pgtap:research`

**Result:** not run.

### TEST-33 — Pins and search chips

**Spec refs:** LIB-07, LIB-12

**Check:** Pin three items on one Mac, reorder them on another, and search with a type chip and a date chip.

**Pass:** Both Macs show the same pins in the same order. The search shows only items of that type saved in that period, and saved searches stay on the Mac that saved them.

**Surfaces:** Mac

**WPs:** WP-9.1, WP-9.2, WP-9.8

**Evidence:**
- `pgtap:pins`
- `scenario:pin_two_devices`
- `xctest:SearchChipParserTests`
- `checklist:REFRESH-03`

**Result:** pass, 2026-10-25: `pgtap:pins` pass; `scenario:pin_two_devices` pass (both drivers); `xctest:SearchChipParserTests` pass; `checklist:REFRESH-03` pass (`RefreshAcceptanceUITests.testPinOrderFromAnotherDeviceAndOverlayPaging`, a `PeerDevice` as the second Mac; the saved-search half in `testChipsSavedSearchAndDraftSurviveRelaunch`, a second app launch as the other Mac) (WP-9.8)

### TEST-34 — Web library

**Spec refs:** LIB-13, SYS-03

**Check:** Sign in to the web library in Firefox on a computer without the app, tag and pin an item, edit a note, then open the Mac library.

**Pass:** The web shows the same items and counts as the Mac. The tag, pin and note reach the Mac; a note edited on both keeps both versions. Listing values show their freshness and offer no refresh. After Sign Out the library is gone from that browser.

**Surfaces:** Web, Mac

**WPs:** WP-10.1, WP-10.5, WP-10.8, WP-10.59, WP-10.68, WP-10.74

**Evidence:**
- `scenario:web_device_organize`
- `e2e:web_organize`
- `vitest:card_picture_ahead`
- `vitest:cutout_consent`
- `vitest:undo` (⌘Z and ⇧⌘Z undo and redo a trash, a tag, a pin and a favorite in the library, once, by key or by the toast)
- `checklist:WEB-*`

**Result:** partial, 2026-11-14 · local Mac (macOS 27.0), local stack (Supabase CLI 2.122.0) · WP-10.59: pass `e2e:web_organize` (tags through "+ Tag", Pin through the action row's More, the note on its sheet). Not run: `scenario:web_device_organize`, `checklist:WEB-*`. 2026-11-29 · local Mac (macOS 27.0), local stack (Supabase CLI 2.122.0) with the prod copy, headless Firefox · WP-10.74: pass `vitest:undo` (15). Not run: `scenario:web_device_organize`, `checklist:WEB-*`.

### TEST-35 — Collection pages

**Spec refs:** LIB-14, SYS-03

**Check:** In one browser, make two rows in a collection, drag items into them and reorder them, add a heading, a divider and a whiteboard, and pick a style; meanwhile in another browser move a different item.

**Pass:** Both browsers show the same rows, order, text and style, and both moves survive. Deleting a row puts its items back under the rows. Undo reverses the last change.

**Surfaces:** Web

**WPs:** WP-10.14, WP-10.15, WP-10.16, WP-10.17, WP-10.74

**Evidence:**
- `pgtap:collection_pages`
- `scenario:collection_page_two_browsers`
- `vitest:page_model`
- `vitest:page_editor`
- `e2e:web_collection_page`
- `e2e:web_board`
- `vitest:block_order` (multi-inserts, moves and undo keep the other blocks' order, on seeded pages with tabs)
- `e2e:web_page_text` (a real ⌘V of notes into a line with content below; selecting, deleting and ⌘Z across lines)
- `e2e:web_page_drag` (a page card dragged onto a sidebar collection, a subcollection card and a collection block)
- `e2e:web_page_cards_tab` (the cards on their own tab; a whiteboard shown on every tab)
- `e2e:web_page_notebook` (a Notebook block from pasted Markdown, named pages)
- `e2e:web_board_tools` (one dock, marquee, the selection bar, notes, columns and groups, the height handle)
- `e2e:web_subcollection_bento` (subcollections fit without sideways scroll at 1440 to 390 px)
- `checklist:WEB-09`

**Result:** 2026-11-07 · local Mac (macOS 27.0), local stack (Supabase CLI 2.122.0) · partial (WP-10.11–10.16 phase 3) · pass: `pgtap:collection_pages` (37), `scenario:collection_page_two_browsers` (Python and TypeScript drivers), `vitest:page_model` (25), `vitest:page_editor` (41), `e2e:web_collection_page` (5), `e2e:web_board` (2). Not run: `checklist:WEB-09` (WP-10.17). Phase 4 (2026-11-07, same setup): pass again: `pgtap:collection_pages` (40, with migration 0025), `scenario:collection_page_two_browsers`, `vitest:page_model`, `vitest:page_editor` (43), `e2e:web_collection_page` (5), `e2e:web_board` (2). 2026-11-29 · local Mac (macOS 27.0), local stack (Supabase CLI 2.122.0) with the prod copy, headless Firefox · WP-10.74: pass `vitest:block_order` (97), `e2e:web_page_text` (8), `e2e:web_page_drag` (6), `e2e:web_page_cards_tab` (7), `e2e:web_page_notebook` (7), `e2e:web_board_tools` (11; "a column takes a note dropped into it" failed in 2 of 5 full runs, cause not found), `e2e:web_subcollection_bento` (4), and `e2e:web_collection_page` (6 runs of 6 alone after the drag-lock fix) and `e2e:web_board` in the full suite (198 of 198); the user's Organization page on the prod copy took a pasted list in order, a card filed into Bathroom, its cards on their own tab and the board on every tab. Native drop not run (headless). Not run: `checklist:WEB-09`.

### TEST-36 — Website previews

**Spec refs:** LIB-15, CAP-03

**Check:** Bookmark a page that is not a homepage from Firefox; open it in the web library. Then look at a bookmark saved earlier from the Mac.

**Pass:** The new bookmark shows its page screenshot, labeled, with the site's logo, name and description. The earlier one gets its preview image, logo, name and description, unless it is a shopping or auction site.

**Surfaces:** Web, extension

**WPs:** WP-10.12, WP-10.17, WP-10.46, WP-10.55, WP-10.58, WP-10.59

**Evidence:**
- `pgtap:link_previews`
- `vitest:page_meta`
- `vitest:link_preview_save`
- `deno:link-preview`
- `vitest:preview_queue`
- `e2e:link_preview`
- `e2e:web_link_preview`
- `checklist:WEB-10`

**Result:** 2026-11-07 · local Mac (macOS 27.0), local stack (Supabase CLI 2.122.0) · partial (WP-10.11–10.16 phase 3) · pass: `pgtap:link_previews` (22), `vitest:page_meta` (13), `vitest:link_preview_save` (16), `deno:link-preview` (16), `vitest:preview_queue` (33), `e2e:link_preview` (2), `e2e:web_link_preview` (4). Not run: `checklist:WEB-10` (WP-10.17). Phase 4 (2026-11-07, same setup): pass again, `deno:link-preview` 19 (the linear head parser and its hostile-input timing test). WP-10.59 (2026-11-14, same setup): pass `e2e:web_link_preview` (the screenshot in the overlay's browser frame, labeled "SCREENSHOT", with "As you saw it when you saved it"; the page's facts in the details column; Refresh preview through More) and `e2e:web_card_faces` (the screenshot cover).

---

### TEST-37 — Product cut-outs in the browser

**Spec refs:** SHOP-07, LIB-13

**Check:** Save a few products from different shops and an auction lot; open the web library in Firefox and leave it open.

**Pass:** Each card shows its item cut out, centred on the same plain plate, with brand · category, name and price (a lot: house, current bid, time left). The original photo is one press away and "Use original" brings it back on the card; colors and shape of the item are unchanged. Another device shows the same cut-outs after sync. A photo the model cannot isolate keeps its original and says so.

**Surfaces:** Web

**WPs:** WP-10.18, WP-10.19, WP-10.17, WP-10.63

**Evidence:**
- `pgtap:polish_mine`
- `vitest:cutout_treatment`
- `vitest:cutout_queue`
- `vitest:catalog_card`
- `e2e:web_cutouts`
- `checklist:WEB-11`

**Result:** 2026-11-07 · local Mac (macOS 27.0, M2 Pro), local stack (Supabase CLI 2.122.0), Firefox for the e2e suite · partial (WP-10.18, WP-10.19 phase 5) · pass: `pgtap:polish_mine` (77), `vitest:cutout_treatment` (31), `vitest:cutout_queue` (29), `vitest:catalog_card` (22), `e2e:web_cutouts` (2; the e2e build's tiny segmenter, not the model). The real model (`make cutout-bench`, three CC0 photos, production build under its real `_headers`) ran to completion on every engine: Chrome WebGPU 1.9–2.1 s a photo, Firefox 159 WebGPU 6.2–6.3 s (real window), Chrome processor 23.6–24.5 s, Firefox processor 29.4–30.9 s, Node 22.4–24.3 s; every output a centred transparent 1024 px square, no CSP violation. Not run: `checklist:WEB-11` (WP-10.17, the user's devices).

---

### TEST-38 — Home and navigation on the web

**Spec refs:** LIB-13, LIB-05, LIB-07, LIB-12

**Check:** Open the web library on a computer with several collections, saves in and out of collections, and pins; search from the sidebar, from Home and inside a collection; change the layout and size; open an old `#/inbox` link.

**Pass:** Home shows the collections first, each card in its collection's look, then the saves in no collection grouped lightly by date; the switch shows everything and is remembered. Searches show results in the main area, scoped to the collection when started there. Each view keeps its own layout. The old link opens Home. Clicking Saver returns to Home.

**Surfaces:** Web

**WPs:** WP-10.21, WP-10.22, WP-10.23, WP-10.29, WP-10.30, WP-10.50, WP-10.55, WP-10.59, WP-10.66, WP-10.70, WP-10.71, WP-10.74

**Evidence:**
- `vitest:home_route`
- `vitest:sidebar_search`
- `e2e:web_home`
- `e2e:web_card_faces`
- `vitest:date_stamps`
- `e2e:web_display`
- `vitest:rail_flyout` (the folded rail: top-level tiles, a parent's flyout)
- `e2e:web_collection_icons` (the Everything row, the rail and its flyout)
- `e2e:web_polish` (a Tab walk with real Tab presses from the skip link to a toast's Undo, never on `body`; ⌘K finds a line written on a page and opens it)
- `vitest:page_search` (page text in ⌘K: prefixes, tabs, tombstones, the collection scope)
- `checklist:WEB-13`

**Result:** partial, 2026-11-14 · local Mac (macOS 27.0), local stack (Supabase CLI 2.122.0) · WP-10.59: pass `e2e:web_card_faces` (a saved page's screenshot cover). Not run: the rest. 2026-11-21 · local Mac, local stack (Supabase CLI 2.122.0) · WP-10.71: pass `vitest:rail_flyout` (11), `e2e:web_collection_icons` (4); the existing Home and sidebar specs (`e2e:web_home`, `e2e:web_nested_sidebar`) pass unchanged. 2026-11-29 · local Mac (macOS 27.0), local stack (Supabase CLI 2.122.0) with the prod copy, headless Firefox · WP-10.74: pass `e2e:web_polish` (7), `vitest:page_search` (6), `vitest:sidebar_search` (15). On the prod copy, 6 routes: the skip link is the first Tab stop, the main pane is 2 presses away with it and 51 or 52 without, 0 presses land on `body`; ⌘K "Pantry Closet" finds the line on Organization's To Do tab and opens it there.

---

### TEST-39 — Ending-soon alerts on the web

**Spec refs:** SHOP-15, SHOP-12, SHOP-10

**Check:** Save three auction lots ending in about 25 hours, 70 minutes and 12 minutes, rank one; turn on notifications in the web library, close the tab, then let the times pass; reopen.

**Pass:** Lots are sorted by end, colored by how near it is, with the ended one at the bottom. Each lot alerts at 24 h, 1 h and 10 min once, also with the tab closed; nothing alerts twice in one browser; the priority filter shows the ranked lot and edits work there. Denying permission says what will not happen and how to allow it.

**Surfaces:** Web, server

**WPs:** WP-10.26, WP-10.30

**Evidence:**
- `vitest:urgency`
- `vitest:auction_alerts`
- `vitest:auctions_view`
- `pgtap:push_alerts`
- `deno:auction-alerts`
- `e2e:web_alerts`
- `checklist:WEB-13`
- `checklist:WEB-14`

**Result:** not run

---

### TEST-40 — Stacks

**Spec refs:** LIB-16, SYS-03

**Check:** In one browser stack three images by dragging, rename the stack, then unstack one; in another browser open the stack; save two images from one social post with the extension; open the Mac library.

**Pass:** Both browsers show the same stack, name and order; one item left alone is no longer a stack. The two post images form one stack named after the account. Searching shows the items one by one. The Mac shows every item and loses none.

**Surfaces:** Web, extension, Mac

**WPs:** WP-10.24, WP-10.30, WP-10.74

**Evidence:**
- `pgtap:stacks`
- `scenario:stack_two_devices`
- `vitest:stacks`
- `vitest:post_stack`
- `e2e:web_stacks`
- `vitest:stack_move` (any move, with or without a cover, shows as intended; Undo restores keys and cover)
- `e2e:web_stack_cover` (Show on top, then a reorder by keys and by pointer holds)
- `checklist:WEB-13`

**Result:** partial, 2026-11-29 · local Mac (macOS 27.0), local stack (Supabase CLI 2.122.0) with the prod copy, headless Firefox · WP-10.74: pass `vitest:stack_move` (7; 2,000 seeded moves), `e2e:web_stack_cover` (1), `e2e:web_stacks` in the full suite. Not run: the rest.

---

### TEST-41 — Notes as notebooks

**Spec refs:** LIB-17, LIB-09, SYS-03

**Check:** Open a note written on the Mac in the web library, add a heading, a to-do, a pasted picture and a sketch; edit the same note's text on the Mac meanwhile.

**Pass:** The web shows the note as a notebook; lines the user did not touch are unchanged on the Mac; the Mac shows the picture and sketch as references; both edits are kept as versions to choose or combine; the picture and sketch still show on the web.

**Surfaces:** Web, Mac

**WPs:** WP-10.25, WP-10.30, WP-10.74

**Evidence:**
- `vitest:note_markdown`
- `scenario:note_markdown_mac`
- `xctest:NoteFormatFixtureTests`
- `e2e:web_notebook`
- `vitest:notebook_paste` (pasted Markdown, rich HTML and tables land formatted after the caret, never merged into its line)
- `checklist:WEB-13`

**Result:** partial, 2026-11-29 · local Mac (macOS 27.0), local stack (Supabase CLI 2.122.0) with the prod copy, headless Firefox · WP-10.74: pass `vitest:notebook_paste` (32), `e2e:web_notebook` in the full suite. Not run: the rest.

---

### TEST-42 — Saving from the web

**Spec refs:** CAP-11, LIB-13

**Check:** On Home and inside a collection of the web library, paste a link, drop two image files and a PDF, and type a quick note and save it; go offline and drop another image.

**Pass:** Each save appears at once where it was made, saved by the web; the link gets its website preview; the images and file open with their originals on another device after sync; the offline drop is kept and syncs later; nothing claims to be saved before it is.

**Surfaces:** Web

**WPs:** WP-10.28, WP-10.30, WP-10.50, WP-10.74

**Evidence:**
- `vitest:web_capture`
- `e2e:web_capture`
- `e2e:web_capture_links` (a real ⌘V of two links, and of "title + link", saves one bookmark each)
- `checklist:WEB-13`

**Result:** partial, 2026-11-29 · local Mac (macOS 27.0), local stack (Supabase CLI 2.122.0) with the prod copy, headless Firefox · WP-10.74: pass `vitest:web_capture` (16), `e2e:web_capture_links` (3), `e2e:web_capture` in the full suite. A multi-link native drop is unit-tested only (native drop not run headless). Not run: `checklist:WEB-13`.

---

### TEST-43 — Collection looks

**Spec refs:** LIB-14, SYS-03

**Check:** Give a collection an animated background, a texture, polaroid image cards, sticky-note notes and glass captions; open it in another browser and with reduced motion; look at Home and the sidebar.

**Pass:** Both browsers show the same look; the background moves slowly, stops when hidden and is still with reduced motion or without graphics support; the collection's Home card and selected sidebar row show its look; Home itself keeps its single style.

**Surfaces:** Web

**WPs:** WP-10.27, WP-10.22, WP-10.30, WP-10.51, WP-10.71, WP-10.72, WP-10.73

**Evidence:**
- `vitest:page_style_faces`
- `vitest:shader_canvas`
- `vitest:collection_look`
- `vitest:card_faces`
- `e2e:web_themes`
- `vitest:collection_icon` (the icon prop, its defaults and its tile)
- `vitest:icon_picker`
- `vitest:wada` (Wada pairs and title combos at 3:1)
- `pytest:test_wada_export`
- `vitest:title_fonts`
- `vitest:title_style` (the title style editor, its contrast check, Undo)
- `vitest:title_intro` (intros, the final frame under reduced motion)
- `e2e:web_collection_icons` (an icon chosen in one tab survives a reload)
- `e2e:web_title_style` (the page title and its Home card in the chosen style, light and dark)
- `checklist:WEB-13`

**Result:** partial, 2026-11-21 · local Mac, local stack (Supabase CLI 2.122.0) · WP-10.71, WP-10.72: pass `vitest:collection_icon` (15), `vitest:wada` (4), `pytest:test_wada_export` (9), `vitest:icon_picker` (17), `vitest:rail_flyout` (11), `vitest:title_fonts` (5), `vitest:title_style` (20), `vitest:title_intro` (15), `e2e:web_collection_icons` (4), `e2e:web_title_style` (5). Not run: the rest of this test's evidence.

---

### TEST-44 — Synced web settings and the installable app

**Spec refs:** LIB-13, SYS-03

**Check:** Change the theme, accent and Home layout in one browser; open the library in a second browser and install it as an app; then edit a reminder default on the Mac.

**Pass:** The second browser shows the same theme, accent and layout; offline settings stay per browser; the installed app opens in its own window; the Mac's change and the web settings both survive.

**Surfaces:** Web, Mac

**WPs:** WP-10.28, WP-10.30

**Evidence:**
- `pgtap:web_prefs`
- `scenario:web_prefs_two_browsers`
- `vitest:synced_prefs`
- `e2e:web_app_shell`
- `checklist:WEB-13`

**Result:** not run

### TEST-45 — Nested collections, featured links and an uploaded cover

**Spec refs:** LIB-18, LIB-14, SYS-03

**Check:** Nest Bathroom under Apartment and Sink under Bathroom by dragging in the sidebar, then undo and redo it; add a card of Bathroom to Apartment's page; feature a Sink save on Apartment's page in a "Purchase list" row; remove it from the page; move the save to Trash and restore it; upload a cover for Apartment from a file; open a second browser and the Mac library.

**Pass:** The sidebar shows the three levels indented and folds them; each collection opens its own page with its path; Apartment's page shows Bathroom's card and its saves grouped under Bathroom; the featured save is the same item, tagged "Sink", and removing it from the page leaves it in Sink; it hides while in Trash and returns on restore; the uploaded cover is not a save; counts on Home and the sidebar agree; the second browser shows the same; the Mac loses no collection, save or membership.

**Surfaces:** Web, Mac

**WPs:** WP-10.31, WP-10.32, WP-10.33, WP-10.34, WP-10.35, WP-10.36, WP-10.66, WP-10.67, WP-10.71

**Evidence:**
- `pgtap:nested_collections`
- `vitest:hierarchy`
- `vitest:strip_counts`
- `vitest:move_into`
- `e2e:web_nested_sidebar`
- `e2e:web_collection_icons` (an open group's guide line and child glyphs, a folded parent's mini tiles and "+N")
- `vitest:rail_flyout` (a parent's children, two levels, in the rail's flyout)
- `e2e:web_nested_page`
- `e2e:web_featured_links`
- `scenario:featured_link_mac`
- `pgtap:collection_media`
- `e2e:web_cover_upload`
- `xctest:collection_tree`
- `scenario:nested_collections_mac`
- `checklist:WEB-15`

**Result:** partial, 2026-11-21 · local Mac, local stack (Supabase CLI 2.122.0) · WP-10.71: pass `e2e:web_collection_icons` (4), `vitest:rail_flyout` (11). Not run: the rest of this test's evidence.

---

### TEST-46 — Save a video and play it

**Spec refs:** CAP-04, READ-03, LIB-13

**Check:** Save a video file from a page with the context menu and with hover-save, a YouTube video, and a video file over 200 MB; drop a video file into the web library; hover each card, open each one, then open the Mac library.

**Pass:** The page's video and the dropped file are kept with a poster and play in the library's player, also before their upload finishes; the YouTube video is a link with its poster that plays in its embedded player; the large one is saved as a link and says why; hover plays a muted preview, not on touch or with reduced motion; a kept video's text comes from its file; nothing says Saved before the bytes are stored; the Mac shows each item with its poster.

**Surfaces:** Firefox, Web, Mac

**WPs:** WP-10.60

**Evidence:**
- `pgtap:video_assets`
- `pytest:worker/tests/transcribe/test_transcribe_stored.py`
- `checklist:WEB-16`

**Result:** partial, 2026-11-14 · local Mac (macOS 27.0), local stack (Supabase CLI 2.122.0) · WP-10.60 (server, worker, status): pass `pgtap:video_assets` (12), `pytest:worker/tests/transcribe/test_transcribe_stored.py` (10). Not run: `checklist:WEB-16`; the extension and web evidence is added when those parts land.
