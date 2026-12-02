# Round 2: ⌘K search and capture

Round 2 of the first-use fixes (`../2026-11-29-first-use.md`) for ⌘K search and capture. It covers five items: the results count, AU-8, AU-11, the two hand-built pastes, and the timestamp comparisons. Each was reproduced first. Each got a test that failed for the right reason before the fix. Each was then fixed and checked with real input, on the e2e seed and on the local prod copy.

Two more bugs came up while doing the user's task with real input. Both are in this area and both are fixed:

- A press on a sidebar entry just after typing in the capture field did nothing.
- On a tabbed collection page, a note saved there was on no tab shown.

Nothing was committed, pushed or deployed. The hosted project was not touched, and no migration was needed.

## 1. ⌘K's count left out the page lines

**Root cause.**
- `LibraryScreen.tsx` passed `count={items.length}` to `ResultsHeader`. That is the cards only.
- `PageHits` draws the matching page lines in a section of their own, under their own heading ("1 line on a collection page").
- So "Results for “Pantry Closet”" showed 0 above one line.

**Fix.**
- `ResultsHeader` takes `count` (cards) and `lines` (page lines) and shows their sum. It is the one place that counts.
- `LibraryScreen` passes `lines={pageHits.length}`. That is a one-line change.

**Tests.**
- `vitest:sidebar_search` "counts the page lines it shows with the cards" (16 tests in the file).
  - Before the fix: `expected '0' to be '1'`.
- `e2e:web_polish` "⌘K finds a to-do written on a page…", with real ⌘K and typing:
  - "tram" finds 1 card and 1 line, and the count is their sum.
  - Then ⌘A and Backspace, and "pantry clos" gives `{count: 1, cards: 0, lines: 1}`.
  - I added the e2e lines after the fix, so its own red run was not seen. The unit test's red run and the journeys shot (10c) are the before.

**Real data.** On the prod copy, ⌘K "Pantry Closet" now shows the count 1, with 0 cards and 1 line. The shot is `/private/tmp/claude-501/saver-e2e/r2sc-journey/5-search-1440.png`.

**How it slipped through.**
- AU-7 added the page lines as a second list beside the cards.
- Its tests checked the line and the page it opened. None read the header's number.

**Sweep: a count taken from another list than the one drawn.**
- `ScopeHeader` counts `items`, the list drawn. A stack counts as its members, the same as the sidebar.
- The overlay's "n of N" counts the list it pages through.
- `PageHeader` counts the tab on show (`tabStats`), as fixed in round 1.
- Sidebar counts use the same scope query as the view, with no filters (`counts.ts`).
- `PageHits` counts the hits it draws.
- Listed, not changed:
  - `PageTextIndex.search` stops at 50 lines, so "50 lines" can stand for more.
  - A collection's sidebar count includes its subcollections (R-12), even when the page's read-down is off.

## 2. AU-8: a just-saved note was hard to find

**Evidence.** The prod copy's notes (a local DB query, read only):

- `01a22569…`: its draft began at 03:47 (the uuid7 time) and was saved at 06:23 into Organization.
- `01a225fb…` was saved at 06:26 into no collection.
- At 06:28 the same two texts were saved again into no collection (`01a225fd-7170…`, `01a225fd-bf1e…`), together with one new note.

The first copy of one pair was filed in Organization, and the user saved it again from somewhere else. That fits "couldn't find it".

**Root causes.** There are five, all found by doing the task with real input.

1. **The toast.** `CaptureBar.save` said `t('capture.savedNote')` ("Note saved"), with no place and no action. The window paste and drop said "Saved 3 items" with no place when the items went to no collection. A paste on Images or Auctions lands on Home, not on the page it was made on.
2. **The note's time.**
   - The note's id was the draft's id, made when the bar mounted or after the last save (`QuickNoteDraft.fresh()`).
   - Until the server answers, an item goes by its id's time (`core/scope.ts` `createdMs`), because a local row has no `created_at`.
   - So a note sorted by when its draft began. 22569's draft began 2.5 h before it was saved, so it sat hours down "Newest" until the sync's echo arrived.
   - The unit test measured exactly 2 h early.
   - The report sheet had the same mistake: its draft id is made when the library mounts.
3. **"Recently changed".** `ui/home/feed.ts` `updatedMs` fell back to `0` when an item had neither `updated_at` nor `created_at`. A note just saved went to the very end of that sort. `layout/stamps.ts` already fell back to `createdMs`.
4. **A press on the sidebar after typing.**
   - The bar closes on blur, and the sidebar slides up 108 px.
   - A press on a sidebar entry takes the focus on its pointerdown. With the button held about 100 ms, as a person holds it, the release landed on another entry. Probe: down on "Home", up on "Read later", the click went to the `<ul>`, nothing happened.
   - So "save, then click Home to look for it" did nothing.
   - In jsdom there is no layout, so no unit test could see it. Every e2e click was instant (`page.click`).
5. **Tabbed pages.** On Organization's page (with tabs), the note saved there was on no tab shown. The page was on "Overview", and its cards are on their own tab. Prod copy journey: `orgCardOnTab: "not on the tab shown"`.

**Fixes.**

- **Toast.**
  - "Note saved to Organization", "Note saved to Home", "Link saved to …" and "2 links saved to …".
  - Each has an action: Open for one item, Show for several.
  - Window pastes and drops say "Saved 3 items to Home". They keep their Undo, because a toast has one action.
  - The report's toast "Saved to Saver feedback" gets Open.
- **Open** (`showSaved` in `ui/capture/useCapture.ts`) goes to where the item went (the collection's page, or plain Home with no filter hiding it) with the item open. On a collection, it also asks the page to reveal the card.
- **Reveal** (`ui/page/reveal.ts`, from AU-7).
  - A request can now name an item.
  - The page switches to the tab its cards are on (`cardsTabFor`), scrolls the card into view and marks it (`[data-item][data-search-hit]`, `home.css`).
  - The call in `CollectionPage.tsx` passes `cardsTabFor(ctl.tabs)`.
- **The note gets its id when it is saved** (`QuickNoteDraft.save`).
  - The draft is kept under the new id first, so a retry writes the same note.
  - A draft whose note is already stored keeps its id, so nothing is saved twice.
  - Once the note is committed, a failed draft delete no longer reports a failure.
  - The report sheet does the same.
- **Feed.** `updatedMs` falls back to `createdMs`.
- **Held field.**
  - The capture field is read-only while a save runs, and a change during it is ignored. This is the report sheet's review fix 1, which the bar never got.
  - Typing during a save started a keep that could write the saved note's id back as a draft. The next ⌘↵ then rewrote that note.
- **Press.** While a press is on, the bar stays open. It closes after the pointerup, once the click has happened, unless the focus came back. The keyboard still closes it at once.

**Tests.**
- `vitest:web_capture`, `capture_bar.test.tsx` (16 tests):
  - "says where the note went and opens it there" (Home and Lisbon trip, the hash, the reveal request)
  - "says where links went: Open for one, Show for several"
  - "gives the note the time it was saved, not the time its draft began"
  - "holds the field while it saves…"
  - "stays open until a press elsewhere is over…"
  - the toast strings
- `vitest:report_problem` (17): "offers Open…" and "gives the note the time it was saved…".
- `vitest:quick_note` (4): "a retry of a save that wrote the note writes that note again, not a second one".
- `vitest:web_capture` (`data/web_capture.test.ts`, 16) uses the ids `save` returns.
- `vitest:home_feed` (7): "puts an item the server has not answered for yet by its own time, not last".
- `vitest:reveal` (4, new): the card on its cards tab; a request made while the page is already shown; a line on its tab; and `cardsTabFor`.
- Before the fixes: "expected 'Note saved' to be 'Note saved to Home'", "expected 1796063387176 to be greater than or equal to 1796070587176" (exactly 2 h), "expected 'false' to be 'true'" (the press), and `cardsTabFor is not a function`.
- `e2e:web_capture`, all with real input:
  - "a quick note … the toast says where and opens it": real Ctrl↵, a real click on Open, the overlay shows the note.
  - "a note saved on a page with tabs: Open shows it, and the page its card": real keys and click, then Esc. The page is on the cards tab and the card is on screen. Lisbon trip's page now has a Notes and a To Do tab in this spec.
  - "a press on a sidebar entry just after typing goes there": the pointer moves in 8 steps and the button is held 120 ms. It failed before: `timed out waiting for location.hash === "#/"`.
  - Red run (before the fixes): `/private/tmp/claude-501/saver-e2e/r2sc-red-capture.log`, `r2sc-red2-capture.log`.

**Real data** (prod copy, 1440 px, then 390 px, real keys, clicks and presses; scratch spec deleted, copy kept at `/private/tmp/claude-501/saver-e2e/r2sc-journey/zz_r2sc_journey.spec.ts.txt`):

- **Home:**
  - The note just saved is the first card.
  - The toast says "Note saved to Home [Open]".
  - Open shows the note (`#/?item=…`).
- **Auctions:** "Note saved to Home [Open]". Open goes to Home with the note.
- **Organization:**
  - Before Open, the card is "not on the tab shown" (Overview).
  - The toast says "Note saved to Organization [Open]".
  - After Open and Esc, the tab is Cards, and the card is on screen and marked.
  - Shot: `3c-org-after-open-1440.png`.
- **390 px:** the top bar's + opens the field, then a real tap on Save. The toast says "Note saved to Home [Open]", and Open shows the note (`6-phone-open-390.png`).
- **The first try at this journey found two bugs:**
  - The reveal did nothing on a page already shown, because `useRevealLine` only looked again when the tab or the blocks changed. It now subscribes to requests (`vitest:reveal` "answers a request made while the page is already shown", red before the fix).
  - My own journey deleted its notes before the sync had pushed. They are cleaned now: a check of the database shows 15 of 15 in Trash, 0 live.

**How it slipped through.**
- The toast was checked for its words ("Note saved"), not for whether the user could get to the note.
- No test saved from a view the note doesn't show in, or on a page with tabs. The e2e seed has no page blocks (audit H2).
- No test ran with a draft older than its save, or looked at the order before the sync's echo.
- e2e clicks were instant, so no test held a button while the layout moved.

**Sweep.**
- **Toasts after a save with no place or way there:**
  - Capture bar notes and links, window paste and drop, and the report: fixed.
  - The window paste and drop keep Undo as their one action.
- **Ids made long before the item** (`uuid7()` at draft time):
  - The capture bar and the report: fixed.
  - `core/page/notebook.ts` `makePage`, `data/capture.ts`, `data/report.ts` image ids and `core/stacks.ts` make their ids when they write.
- **Sorts that put an unsynced item last:**
  - `feed.ts` `updatedMs`: fixed.
  - `stamps.ts` was already right.
  - The created-at sorts of assets, cut-outs, versions and reports now fall back to the id's time (item 5).
- **Focus-conditional height above things people press:**
  - The capture bar: fixed.
  - The sidebar search swaps its Filters button and ⌘K hint in the same row, with no height change.
  - Listed, not mine: `RowBlock.tsx:172`, where the subtitle closes on blur and the row shrinks; and `TitleDisplay.tsx:210`, where the editor swaps with the styled title on blur. Both can move content under a held press.

## 3. AU-11: the last 250 ms of the draft were lost

**Root causes.** There are two.

1. **Unmount.**
   - `CaptureBar`'s `[drafts]` effect cleanup did `clearTimeout(timer.current)` and never kept what the timer was holding.
   - Switching collections remounts the bar (`SideCapture key={target.id}`), so the words typed in the last 250 ms were gone.
   - Real-gesture red run: type on Lisbon trip, click Home within 250 ms of the last key, come back, and the field is empty (`r2sc-red-capture.log`).
   - The report sheet had the same cleanup.
2. **Tab close and reload.**
   - Nothing kept the draft as the page went.
   - A `pagehide` flush is not enough in Firefox. Probe (`r2sc-probe2.json`): a `pagehide` handler wrote the field to localStorage and to IndexedDB (a transaction opened at once, one after a microtask, and one after a timeout). After the reload, localStorage had it and the IndexedDB store was empty.

**Fix.**
- `CaptureBar` and `ReportProblem` keep the waiting draft in a ref with its place, and flush it:
  - on unmount
  - on `visibilitychange` to hidden (the page is still alive)
  - on `pagehide`
- On `pagehide` (and on hidden), the draft is first rescued synchronously into localStorage: `QuickNoteDraft.rescue`, key `saver:draft-rescue:<the account's local DB name>:<draft key>`, with its time.
- `QuickNoteDraft.load()` takes a rescue back into the drafts table only when it is newer than the table's record. So another tab's later typing wins.
- `keep` and `save` drop the rescue. An empty rescue clears the draft (the field was cleared just before).
- Sign Out (`data/forget.ts`) forgets the account's rescues.

**Tests.**
- `vitest:capture_bar`:
  - "keeps what was typed just before switching collections": `keep` is called at once on the rerender, and the field shows the text again.
  - "…before the tab closes or hides": pagehide and visibilitychange.
  - "comes back after a reload, though the write the page started as it went is lost". `keep` is mocked to do nothing during pagehide and unmount, as Firefox does.
- `vitest:report_problem`: the same two for the sheet.
- `vitest:draft_rescue` (4, new): back after a reload, into the table; empty when cleared; loses to a newer draft another tab kept; gone after a save and after Sign Out.
- Before the fixes: "expected "keep" to be called with arguments…" and "expected '' to be 'buy film'".
- `e2e:web_capture` "words typed just before switching collections, or a reload, are kept":
  - Real typing at full speed, then one real click on Home.
  - The test asserts that the switch came less than 250 ms after the last key. If it didn't, it fails and says so: past 250 ms the timer would have kept the words and the test would prove nothing.
  - Then it comes back, adds ", 10 am", and does a real reload. The full text is back.
  - Its first red run showed the loss after the switch. A later red run of the reload part was spoiled by a test mistake: End stops at the end of a wrapped line, so the words landed mid-text. That is fixed with ⌘↓ (Ctrl+End off macOS).

**Real data.** On Organization: type, press Home (button held 120 ms), press Organization, and the words are back (`au11`).

**How it slipped through.**
- The draft tests waited past 250 ms before they looked.
- No test left the bar or the page inside the timer's window.
- The page editor's `pagehide` flush looked like the right pattern to copy. Nobody had checked that the write survives the reload.

**Sweep: every debounced or deferred save in the web app.**

| Site | Wait | Unmount | Tab close or reload | Status |
| --- | --- | --- | --- | --- |
| Capture bar draft (`CaptureBar.tsx`) | 250 ms | lost | lost | **fixed** (flush + rescue) |
| Report sheet draft (`ReportProblem.tsx`) | 250 ms | lost | lost | **fixed** (flush + rescue) |
| Page text (`ui/page/editor/RichText.tsx`) | 400 ms | flushed | `pagehide` flush into IndexedDB, which Firefox drops | listed (page editor), sent to the coordinator |
| Notes (`ui/notebook/Notebook.tsx`, `NoteSaver`) | 450 ms | flushed | no `pagehide` at all | listed (notebook) |
| Board scene (`BoardStage.tsx`, `board/scene.ts`) | 300 ms | flushed | none | listed (board) |
| Board view (`BoardStage.tsx` `viewTimer`) | 900 ms | **cleared, not saved** | none | listed (board; only the scroll and zoom) |
| Title colour (`style/ColorField.tsx`) | 260 ms | flushed | none | listed |
| Collection letters (`IconPicker.tsx`) | 300 ms | flushed | none | listed |
| Card size gesture (`layout/LibraryLayout.tsx`) | settle | flushed | none | listed (a pref) |
| Synced prefs (`prefs/synced.ts`) | 300 ms | flushed on stop | the local record is written at change time; only the server write waits | fine as far as checked |
| Titles (`ui/page/InlineText.tsx`, `StackSheet` name) | on blur | an unmount while focused (Back while typing) never blurs | none | listed (page) |
| Sync push (`data/sync.ts`) | 800 ms | n/a | the outbox is already committed | fine |

## 4. Two specs built a paste by hand

**Root cause.** `web_capture.spec.ts` and `web_report.spec.ts` built a `ClipboardEvent` and attached a `DataTransfer` to it. The comment said Firefox leaves `clipboardData` empty. That is true of a built event, not of a real ⌘V.

**Fix.**
- Both specs turn on Firefox's async-clipboard test prefs, put the content on the system clipboard with `navigator.clipboard.write`, and press a real ⌘V.
- `web_capture`: text is pasted outside a field, after a real Esc in the capture field. Its assertions are unchanged ("Saved 1 item", the bookmark, its preview, the membership).
- `web_report`: a PNG is pasted into the text box.
  - A probe showed this works in headless Firefox 161: `files: [["image.png","image/png",118]]`.
  - Its assertions are unchanged: one attachment, then the `note_image` asset uploaded and its link in the note.
  - The account menu now opens with a real click, and its item gets a real click. Before, it was a built `pointerdown` and `el.click()`.
- `web_capture`'s file drops remain built `DragEvent`s. They are named "native drop not run" in the test titles and the file header, and they are on the harness's allow list (`e2e/synthetic-gestures.json`, 3).

**Tests.**
- `e2e:web_report` passes 3 of 3. Its red run failed only on the new Open check; the real ⌘V of the picture already worked.
- `e2e:web_capture` passes 8 of 8.

**How it slipped through.** The note "Firefox leaves clipboardData empty" was about a constructed event. Nobody tried the real key with the test prefs until the audit.

**Sweep.** No `e2e/*.spec.ts` builds a `ClipboardEvent` or a `'paste'` event any more (`grep`).

## 5. Synced timestamps compared as text

**Root cause.**
- This browser writes `toISOString()`, for example "…27.697Z".
- The server's echo of the same instant is "…27.697+00:00".
- A time the server stamps itself has microseconds ("…27.697738+00:00"), and a whole second has no fraction ("…27+00:00").
- So one instant can be two strings, and the text order inverts within a second: "…27Z" sorts after "…27.1+00:00".
- A row this browser just made has no `created_at`, and it compared as `''`, the oldest of all.

**Fix.**
- New `core/instant.ts` with `sameInstant`, `compareInstants` (unset first), `compareCreated` (`created_at`, else the uuid7 id's time) and `instantKey`.
  - It compares to the microsecond.
  - Each spelling is parsed once, because the library index sorts the same rows again on every change.
  - Measured on 5,000 tag rows: 0.3 ms per sort as text; 3.7 ms as instants with no cache; about 1 ms with the cache. The prod copy has 150 tag rows.
- Every site uses it:

| Site | What it compared | Now |
| --- | --- | --- |
| `core/scope.ts` `byAddedThenId` | an item's tags by `added_at` text | `compareInstants`, then id |
| `core/scope.ts` `tagNames` | the most recent spelling, `added > entry.added` | `compareInstants` |
| `core/organize.ts` `byAddedThenId` | memberships and tags in organize | `compareInstants` |
| `core/organize.ts` `liveRules` | tag rules by `created_at` text | `compareCreated` |
| `core/cutouts/state.ts` `newer` | the newest polished asset | `compareCreated` |
| `ui/library/media.tsx` `newer` | the newest cut-out (`polishedAsset`) | `compareCreated` |
| `ui/library/versions.ts` `newerFirst` | versions, newest first | `compareCreated` |
| `data/library.ts` | each item's assets by `created_at` (`localeCompare`) | `compareCreated` |
| `ui/content/OpinionPanels.tsx` | research reports (`localeCompare`) | `compareCreated` |
| `ui/content/ListingPanel.tsx` | price history by `observed_at` (`localeCompare`) | `compareInstants` |
| `ui/auctions/TrackedAuctions.tsx` | auctions by `observed_ends_at` (`localeCompare`) | `compareInstants` |
| `ui/page/board/files.ts` | a card picture's key with `updated_at` text, so the echo drew it again | `instantKey` |

`ui/library/organize/read.ts` `sameReadAt` (round 1) already compared instants. It was left as it is.

**Tests.** `vitest:instant` (7, new):
- the same instant in its spellings
- the orders the text gets wrong
- `compareCreated` for a row just made
- the sites, through their real functions: an item's tags keep their order when one comes back from the server; a tag takes its most recent spelling; the cut-out just made here wins (`newestPolished`, `polishedAsset`)
- a guard that walks `web/src` and fails on any `String(x.<field>_at…)` compared, `localeCompare`d or put in a key

Before the fix, the guard listed 18 lines in 10 files. The site tests failed with "expected [ 'lamp', 'Brass' ] to deeply equal [ 'Brass', 'lamp' ]", "expected [ 'lamp' ] to deeply equal [ 'Lamp' ]" and the old cut-out's id.

**How it slipped through.** The tests write every timestamp with `toISOString()`, so text order and time order agree there. The sync's echo is never in a unit test.

## Gates

- **Typecheck.** `npx tsc --noEmit -p web` gives 0 errors. Earlier runs showed only other agents' files: `item_layouts.test.ts` and `e2e_gestures.test.ts`.
- **eslint and prettier.** `--check` passes on all 33 files I changed, plus `en.json` and `home.css`.
  - The harness agent's new `saver/real-gestures` rule passes on my specs. `web_capture`'s 3 built drops are in its allow list.
- **vitest**, the files I touched, on the final tree: 126 of 126 in 20 files.
  - `instant` 7, `draft_rescue` 4, `quick_note` 4, `web_capture` 16, `capture_bar` 16, `capture_drop` 9, `report_problem` 17, `sidebar_search` 16, `home_feed` 7, `reveal` 4, `messages`.
- **Wider vitest.** `src/core`, `data`, `ui/page`, `library`, `capture`, `report`, `search`, `home`, `content` and `auctions` (2,654 tests): 3 failed under load from the concurrent e2e runs. They were time budgets: effects ink, 1,000 pasted blocks, and 20,000 items filtered. All 3 pass when run alone, 121 of 121. None of them runs code I changed.
- **e2e**, on a fresh build, `E2E_PORT=5203`, `E2E_OUT=/private/tmp/claude-501/saver-e2e/r2-search-capture`, logs `r2sc-final-*.log`:
  - `web_capture` 8 of 8, `web_report` 3 of 3, `web_polish` 7 of 7, `web_capture_links` 3 of 3.
  - `web_capture` also passed on 3 runs in a row before the tabbed-page test was added.
  - `web_cutouts` was not run (its port is shared).
- **Probes and scratch specs.** All deleted from `web/e2e`. Copies are in `/private/tmp/claude-501/saver-e2e/r2sc-journey/*.txt`, results in `r2sc-probe.json` and `r2sc-probe2.json`.

## Files

- **Mine:**
  - `web/src/core/instant.ts` (new)
  - `web/src/data/drafts.ts`
  - `web/src/ui/capture/CaptureBar.tsx`
  - `web/src/ui/capture/useCapture.ts`
  - `web/src/ui/report/ReportProblem.tsx`
  - `web/src/ui/search/ResultsHeader.tsx`
  - `web/src/ui/page/reveal.ts`
- **Tests:**
  - `web/src/core/instant.test.ts` (new)
  - `web/src/data/draft_rescue.test.ts` (new)
  - `web/src/ui/page/reveal.test.tsx` (new)
  - `web/src/data/quick_note.test.ts`
  - `web/src/data/web_capture.test.ts`
  - `web/src/ui/capture/capture_bar.test.tsx`
  - `web/src/ui/report/report_problem.test.tsx`
  - `web/src/ui/search/sidebar_search.test.tsx`
  - `web/src/ui/home/home_feed.test.ts`
  - `web/e2e/web_capture.spec.ts`
  - `web/e2e/web_report.spec.ts`
  - `web/e2e/web_polish.spec.ts` (the ⌘K test only)
- **Shared, small edits:**
  - `web/src/messages/en.json`: four capture values gain `{name}`; `capture.open` and `capture.show` added
  - `web/src/styles/home.css`: the card's mark
  - `web/src/ui/library/LibraryScreen.tsx`: `lines=`
  - `web/src/ui/page/CollectionPage.tsx`: `cardsTabFor`
  - `web/src/ui/home/feed.ts`: `updatedMs`
  - `web/src/data/forget.ts`
- **The timestamp sweep, one comparison each:**
  - `core/scope.ts`
  - `core/organize.ts`
  - `core/cutouts/state.ts`
  - `data/library.ts`
  - `ui/library/media.tsx`
  - `ui/library/versions.ts`
  - `ui/content/OpinionPanels.tsx`
  - `ui/content/ListingPanel.tsx`
  - `ui/auctions/TrackedAuctions.tsx`
  - `ui/page/board/files.ts`

## Review fixes

The independent review (`/private/tmp/claude-501/saver-e2e/r2-state/review-search-capture.json`) found four medium and four low issues. I checked each one myself. Seven were real and are fixed, each with a test that failed first. The eighth (a seam with the board) is not a defect; a contract test now pins it. Three more bugs turned up while the tests were made reliable, and they are fixed too (9–11).

The new e2e tests failed on a build made before the fixes, for the reasons the review gave: six of them, in `/private/tmp/claude-501/saver-e2e/r2sc-apply/red-web_capture.log`. All gestures are real: clicks are real pointer presses (Puppeteer's `page.click`, `mouse.click`, or the harness's `press`, which moves in steps), keys are real keys, and the paste is a real ⌘V. No test in this area calls the harness's `click()`, which still uses `el.click()` unless `E2E_REAL_CLICK=1`.

### 1. Open didn't end a ⌘K search (medium): fixed

- **Root cause.** `showSaved` only set `location.hash`. An item opened from the results keeps the search under it, so the route alone can't end one. The sidebar's places and the page-line hits call `search.clear()` before they go; the toast's Open did not.
- **Change (`useCapture.ts`).** `useShowSaved()` ends the search (`SearchContext.clear`) and then shows what was saved. The bar's toasts (a note, links, files) and the report sheet's Open use it. A paste on the window asks the page for its cards only when no search is on, because the page is not shown then.
- **Tests.** `vitest:capture_bar` "ends a search that is on before it opens or shows" (Open and Show). `e2e:web_capture` "Open while a ⌘K search is on ends the search, and Home shows the note": real ⌘K, "tram", a real click in the capture field, a note, ⌘↵, a real click on Open, Esc. The main area shows Home with the note and no results, and the search field is empty.

### 2. Show asked the page for nothing (medium): fixed

- **Root cause.** Several links called `showSaved(collectionId, null)`. With no item ids, the page had nothing to reveal, so on a page with tabs the links stayed on a tab not shown. The unit test checked only the hash. A paste or drop on a collection's page (Undo only) had the same gap.
- **Change.** `showSaved` takes the saved ids and asks the page to reveal all of them whenever there is a collection: Open for one (the item opens too), Show for several. Files saved in the bar get Open or Show as well. A paste or drop on a collection's page asks for its cards while keeping Undo as its toast's one action.
- **Tests.** `vitest:capture_bar`: "says where links went: Open for one, Show for several" now checks the reveal request holds both links' ids; "offers Open for one file saved in the bar and Show for several"; "shows what a paste or drop saved on a collection's page, and nothing on Home". `e2e:web_capture`: "Show, after links saved on a page with tabs, shows their cards on the Cards tab" (two links typed with real keys, a real click on Show, both cards marked, Notes no longer shown) and "a URL pasted in a collection joins it, and the page shows its card" (real ⌘V on Notes).

### 3. The reveal could never show the body tab (medium): fixed

- **Root cause.** `cardsTabFor` returned `null` both for "no switch needed" and for "the body", which is the first tab once the Cards tab is removed (`cards_place: 'first'`). `useRevealLine` read `null` as no switch. AU-7's line reveal had the same flaw for a line in the body (`PageHit.tabId` is `null` there).
- **Change (`reveal.ts`).** `tabToShow(want, layout, shown)` replaces `cardsTabFor`. It returns `undefined` for "no switch" and `null` for the body. It covers both lines and cards, and it uses `cardsShownOn` from `core/page/tabs.ts`, so "the cards are shown here" means the same thing as on the page.
- **Tests.** `vitest:reveal`: "shows the body when the cards are under it, from another tab"; "still shows a line on its own tab, and one in the body from another tab"; and three for `tabToShow`. `e2e:web_capture`, on a seeded Kitchen page with `cards_place: 'first'`, a body line and the tabs Plans and Shopping: "Open on a page whose cards are under Overview, from another tab, shows Overview at the card" and "⌘K on a page left on another tab: a line in the body opens Overview at the line" (a real press on the page hit).

### 4. The AU-11 e2e test failed by design on a busy machine (medium): fixed

- **Root cause.** The test asserted that one real click came less than 250 ms after the last key. On a loaded machine that was not always true (294 ms), and then it failed. With no cleanup, the next two tests failed on the words it left behind. Run alone, all three failed because `beforeAll` didn't wait for the first sync.
- **Change (test only).**
  - The test checks the race instead of assuming it. It watches the drafts table's writes in the page. A write less than 250 ms after the last change can only be the keep of the bar that went, because the timer can't fire sooner. A later one proves nothing, so the test tries again, up to five times. Every try still checks that the words came back.
  - The reload half checks that the page went before any keep (`pagehide`'s `timeStamp` against the writes) and that the rescue held the words.
  - `afterEach` clears the drafts (IndexedDB and the localStorage rescue) and reloads after a failed test. `beforeAll` waits for the first sync and Lisbon trip's sidebar entry, so each test can run alone with `-t`.
  - `emptyField` waits for the bar to finish closing: Esc closes it at once, and the entries below slide up while it does, so the next click landed on the wrong entry (the prior run's one failure of "a press on a sidebar entry…").
- **Evidence.** Each test run alone with `-t` passes. Three full runs on a fresh build all pass (see Gates below). The first keep came 106, 146 and 41 ms after the last key, on the first try each time, with load averages of 22 to 147.

### 5. The timestamp guard was too narrow (low): fixed

- **Change (`instant.test.ts`).** The guard's patterns now catch a raw `_at` value compared with `===`, `!==`, `<` or `>` (but not against null, undefined or its `typeof`), `localeCompare` on either side, an `_at` value in a template key or keying a Map or Set, and a `created_at` turned into a number with no fallback (`time(b.created_at) - time(a.created_at)`).
- **Tests.** A new test, "the guard knows the shapes the mistake takes", runs it on 12 lines it must catch (the review's 5 among them) and 8 it must leave alone. The wider guard found the two sorts of finding 6 and nothing else.

### 6. Two newest-first sorts put a just-captured picture last (low): fixed

- **Change.** `FolderStack.newestPictures` (Home's folder previews and auto colours) and `style/images.ts libraryImages` (the picture picker, 120 at most) use `compareCreated`, so a row with no `created_at` yet goes by its id's time.
- **Test.** `vitest:instant` "puts a picture just captured first among the newest", through both real functions. It failed before: the fresh picture came last.

### 7. The card's mark ran out under the open note (low): fixed

- **Root cause.** The 2.4 s mark started when the card was found, while the note Open had opened was over the page.
- **Change (`reveal.ts`).** While an item is open over the page (the route has `item`), the mark waits. When the overlay closes, the card is scrolled into view and its 2.4 s start then. The route is read from `location.hash` too: Open sets it in the same step as the request, and the page can find the card before the route hears of the item.
- **Tests.** `vitest:reveal`: "keeps the mark while the item is open over the page, and a moment after it closes", and "keeps the mark when the card is found before the route hears the item opened" (it failed first). `e2e:web_capture` "a note saved on a page with tabs…" now reads the note for 3 s before Esc, then needs the card on screen and marked.

### 8. drafts.ts is shared with the board (low): not a defect; pinned

- The review found no defect, and I found none. The board (`board:<id>`) and the page text (`typing_rescue.ts`) keep rescues in `QuickNoteDraft` with JSON as the text.
- **Test.** `vitest:draft_rescue` "keeps another key's rescue apart, its text whole, and Sign Out forgets it": JSON with a line break comes back whole, the notes' draft is untouched, an empty text clears it, and Sign Out forgets it. It passes as is; it is there so the next change to `drafts.ts` can't break the board quietly. The board's and page text's own rescue tests pass too (`board_rescue`, `typing_rescue`, `note_saver`: 19 of 19).

### 9. Found while testing: the page stopped looking for the card after 120 frames

- **Root cause.** `useRevealLine` looked for the card for 120 frames. On a loaded machine a pasted link's card came later, and nothing else on the page changes when a card arrives, so the page never looked again (the prior run's failure of "a URL pasted in a collection…").
- **Change (`reveal.ts`).** It looks every frame for as long as the request waits (6 s).
- **Test.** `vitest:reveal` "looks for a card as long as the request waits, not for a number of frames" (it failed first).

### 10. Found while testing: a keep still being written when the page went got no rescue

- **Root cause.** The flush took the waiting draft out of `pending` and started its IndexedDB keep. If the page went before that write finished, `pagehide` found nothing waiting, rescued nothing, and Firefox dropped the write.
- **Change.** `CaptureBar` and `ReportProblem` hold the draft whose keep is in flight (`keeping`) until the write ends, and `pagehide` rescues it too.
- **Tests.** `vitest:capture_bar` and `vitest:report_problem` "comes back too when the page goes while the keep is still being written" (both failed first).

### 11. Found while testing: a rescue lost its tie with the keep before it

- **Root cause.** `vitest:draft_rescue` "comes back empty when the field was cleared just before" failed 3 runs in 8. `keep` stamped the table's record with `Date.now()`, `rescue` stamped its record the same way, and `load` took the rescue only when its time was greater. A keep and the rescue after it in the same millisecond tied, and the older draft came back.
- **Change (`drafts.ts`).** Both stamps come from one clock that never repeats in a tab: the time, or one more than the last stamp. Between tabs a tie still goes to the table.
- **Tests.** `vitest:draft_rescue` "wins over the keep before it in the same millisecond", with the clock held still. It failed every time before the change. Afterwards the file passed 12 runs in 12.

### Also: the ⌘K tests moved no focus by hand

- The harness's gesture check now flags `el.blur()` in a spec. `web_polish`'s two ⌘K tests blurred the focused element before ⌘K. ⌘K works from any field (`ui/search/keys.ts`), so the first test just presses it. The second waits until Home shows with no item open and no page editor focused, since the editor uses ⌘K for a link. Both pass, and no line of this area is flagged any more.

### Gates for the review fixes

- **Typecheck.** `npx tsc --noEmit -p web`: 0 errors.
- **eslint and prettier.** Clean on every file changed here, except `web_polish.spec.ts:420`: the inspector test's `el.blur()`, which is not in this area (below).
- **vitest**, 12 files, 145 of 145: `instant` 9, `draft_rescue` 6, `quick_note` 4, `web_capture` 16, `capture_bar` 20, `capture_drop` 9, `folder_stack` 20, `home_feed` 7, `report_problem` 18, `reveal` 12, `sidebar_search` 16, `page_fx_panels` 8. `page_fx_panels` timed out once at a load average of 167; it passes at 145.
- **e2e**, one fresh build, `E2E_PORT=5203`, `E2E_OUT=/private/tmp/claude-501/saver-e2e/r2-search-capture-c`, logs in `/private/tmp/claude-501/saver-e2e/r2sc-apply-c/`:
  - `web_capture` 12 of 12, three runs in a row (8 tests at the review, 4 new).
  - `web_report` 3 of 3, `web_polish` 7 of 7 (twice; the second after the change below), `web_capture_links` 3 of 3.
  - Nearby: `web_page_cards_tab` 7 of 7, `web_home` 6 of 6.
  - Alone with `-t`: "words typed just before…", "a press on a sidebar entry…" and "a note saved on a page with tabs…" each pass (the review saw all three fail alone).
- **Not run.** `web_cutouts` (shared function port), the full suite and `make coverage` (the integration round runs them).

### Still open

- `web_polish`'s inspector test ("Escape closes the inspector from the page…") is not in this area. It presses "Customize" with the harness's `click()`, which is still `el.click()` unless `E2E_REAL_CLICK=1`, and it blurs the focus by hand (line 420, flagged by the gesture check). It is listed for the harness and page owners.
- The harness's gesture check fails on 18 specs today. Of this area's specs, only that `web_polish` line is flagged; `web_capture`, `web_report` and `web_capture_links` pass it.
