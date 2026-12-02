# Whiteboard, round 2: the flaky column marquee, a stale canvas offset, early loading, the bar over the title, edits lost on reload (2026-11-29)

Round 1 is in `whiteboard.md`. These are the four whiteboard items still open after it, plus one the coordinator added during the round: edits lost on a reload ("Reload rescue"). Everything changed is in `web/src/ui/page/board/`, `web/src/ui/page/blocks/BoardBlock.tsx` and the two board specs. No shared file was touched: the reload rescue uses `data/drafts.ts` as it is.

## 1. W4: the drag-select in a column failed in about 2 of 5 runs

`e2e:web_board_tools` › "a column takes a note dropped into it and stacks it at its top" timed out waiting for `.board-sel[data-count="2"]` after its marquee.

### Root cause

It was the test, not the board.

- Excalidraw 0.18 handles a drag's pointer moves through `throttleRAF` with no trailing call. Per animation frame it runs the first move it got, with that move's position, then forgets the rest. A second move in the same frame is dropped. On `pointerup` it flushes only a frame that has not run yet.
- The spec's drag moved 12 steps of 24.5 × 15.4 px, 16 ms apart (about one frame), and let go right after the last step. When the last two moves fell in one frame, the marquee ended one step short.
- The marquee had only 16 px to spare on the right and 10 px at the bottom, less than one step. So a short marquee missed both notes and selected nothing.

### How I found it

I added probes to the spec. They read Excalidraw's state through React's fiber at the press, after moves 1, 3 and 12, and at the release, and they logged every pointer event. All of that has been taken out again.

- Failing run (base-4): the box after the last move was `[104, 242, 270, 170]` in scene units, which is move 11. The release was at move 12, which would give `[104, 242, 294, 185]`. The notes end at x 382, past the box's 374, so nothing was selected.
- Passing runs: the box was `294 × 185`. Or it was still at move 10 with a frame pending, and the release flushed it.
- Base rate with the probes and the old pacing: 3 of 7 runs failed.

### Ruled out, from the failing runs' probes

- **The view moved:** no. Scroll was `[0, 0]` and zoom was 1 every time.
- **A stale offset:** no. Excalidraw's offset `[294.07, 260]` matched the canvas's rect.
- **The column frame's hit tolerance:** no. At the marquee's start, `getElementAtPosition` found nothing (`hits: []`). The tolerance is 8 px at 100 %, and the press is 16 px outside the frame.
- **The tool:** no. It was `selection`.
- **The deselect click:** no. It hit nothing and left nothing selected.
- **Lost events:** no. Every `pointerdown` and `pointerup` reached Excalidraw's interactive canvas, and there was no `pointercancel`.

### Would a person's marquee fail the same way?

No. The browser hands over a person's moves about once a frame. The box Excalidraw draws is the box it selects with, so what you see is what you get. At most, the last frame of a fast flick at release is lost, and the box on screen already shows that. So it's a test bug.

### The pointer-enter refresh from round 1

Round 1 blamed this failure on an `api.refresh()` call when the pointer came onto the board. The refresh didn't cause it. I emulated that variant in the page, with no product change:

- **On the canvas's `pointerenter`, once a frame:** it ran once per spec run, in the first test, never in the column test. The column test failed in 1 of 5 runs.
- **Listening in the capture phase:** it ran about 40 times per run, once right at the marquee's press. It failed in 1 of 3 runs.
- **The failures:** they showed the same short box (`270 × 170`) as the runs without it.

Round 1's runs with that variant failed for the same reason as the runs without it.

### Change

- The drag helpers move the pointer once a frame. After each move they wait for two animation frames in the page, which is how the browser delivers a person's moves.
  - `web_board_tools.spec.ts` `drag`.
  - `web_board.spec.ts` `stroke`: same pacing, so a rectangle, a move or a pen stroke can't lose its last step either.
- The marquee itself is unchanged: same start, same end, same tight margins.

### Tests

- `e2e:web_board_tools`, column test: 5 of 5 runs with the probes kept the full box `[104, 242, 294, 185]` and passed.
- The final counts are under "Verification".
- The new pacing on the round-2 base build: the column test passed 2 of 2. The pacing alone fixes the flake.

### How it slipped through

- The drag paced moves by wall-clock time and let go right after the last step.
- The marquee's margins were smaller than one step.
- Nobody read how Excalidraw throttles moves. The flake was put down to offsets because a change to offsets "made it fail", and that was the same flake.

## 2. The canvas offset went stale when what is above the board grew or shrank with no scroll

### Root cause

Excalidraw turns a pointer into a scene point with the canvas's screen offset, which it keeps in its state. It reads the offset again only in these cases:

- when its own box resizes;
- when the window resizes;
- on scrolls of the container it found at mount.

Round 1 added any scroll of an ancestor. Nothing fires when the board moves because something above it changed height (a line typed, a picture loading) with no scroll, so a press landed off by the distance the board moved. (Folding the sidebar also moves the board, but it changes the board's width too, so Excalidraw's own resize observer catches that one.)

The round-2 base build, with the new e2e: the title wrapped onto a second line and nothing scrolled. A press on "Tickets" then opened "Trams" in one run, and selected nothing in another.

### Change (`board/offsets.ts`, `BoardStage.tsx`)

- `keepOffsets(host, api)` compares the canvas's rect with the offset Excalidraw holds:
  - before each press (`pointerdown`, capture phase, on the board);
  - before each wheel (a zoom centres on the pointer);
  - when the pointer comes onto the board;
  - on every move over it, so hovering is right when the board moved under a resting pointer (added in the review fixes below).
- When the offset moved, it calls `flushSync(() => api.refresh())`. Excalidraw's own handler runs later in the same event, so it reads the new offset.
- The scroll path now refreshes only when the offset moved too. `refresh()` always re-renders the whole board, so a refresh it doesn't need is avoided.
- `BoardStage` no longer uses Excalidraw's held offset in its own code:
  - a card dropped on the board (`addItems`) reads the canvas's rect at the drop;
  - so does the double-click that opens an item.

### Tests

- `vitest:board_offsets`: 7 tests, 4 new and 3 rewritten for the API-based `keepOffsets` (8 after the review fixes). They cover:
  - a press reads the offset again before the canvas's own listener runs;
  - a wheel does too;
  - so does the pointer coming onto the board;
  - nothing is refreshed when nothing moved;
  - the scroll path refreshes only when the offset moved.
- New e2e, `e2e:web_board_tools` › "a press after what is above the board grew, with no scroll, lands on what is under it". It uses real input:
  - a wheel scrolls the page to its top, where no scroll anchor applies;
  - a click in the page's title;
  - the pointer comes to rest on the board, so the enter check happens before the move;
  - the title is typed longer until it wraps, and Enter;
  - the board has moved down more than 30 px, and the scroll is still 0;
  - a click on a text selects one, and a double-click types into that same text.
- That e2e failed on the round-2 base build, and it passes now.

### How it slipped through

Round 1 fixed the case it saw, a scroll. The no-scroll case was written up in `offsets.ts`'s header and left open, because the fix that was tried seemed to break the drag-select (item 1).

## 3. The board's near-screen observer used the window as its root

### Root cause

`useNear` in `BoardBlock.tsx` built its `IntersectionObserver` with no root, so it used the window. The board sits inside the library's main scroller, `.main-scroll`. The scroller's clip applied first, so the 1200 px `rootMargin` never did, and Excalidraw loaded only once the board was on screen. `media.tsx` had the same mistake.

### Change

The root is `el.closest('.main-scroll')`, as in `media.tsx`. Outside the scroller it falls back to the window.

### Tests

`vitest:board`, `board_block.test.tsx`, 2 new tests:

- in the main scroller, the root is the scroller and the margin is 1200 px;
- outside it, the root is the window.

The first test failed before the change: its `root` was `undefined`.

### Load time on the prod copy

The Organization page at 1440, 5 loads each. "Before" gives the board's observer the window as its root through an `IntersectionObserver` wrapper in the page, with no file changed. Times are from navigation start, as medians:

|                      | Page shown | Board's canvas ready | Page to canvas |
| -------------------- | ---------- | -------------------- | -------------- |
| Before (window root) | 1,194 ms   | 1,553 ms             | 359 ms         |
| Now (scroller root)  | 709 ms     | 1,067 ms             | 358 ms         |

- **The board is on screen when this page opens,** so both versions load Excalidraw at once. The time from the page to the canvas is the same: 359 ms before, 358 ms now.
- **The spread between loads is large** (the page took 387–2,358 ms). It comes from load order and caching, not from the change.
- **Opening the Organization page is not slower, but this page can't show it either way.** The board is on screen when it opens, so the observer's root changes nothing there (review finding; the case the change does affect is measured under "Review fixes").
- **Where the change matters:** a board 1–1,200 px below the fold now loads before it is scrolled onto the screen, not when it arrives there.

### How it slipped through

`useNear` was written before the `media.tsx` fix and copied its first version. No test looked at the observer's root. Boards usually sit near the top of a page, so it never showed.

## 4. The selection's bar covered the board's title

Seen in the shot `journeys-shots/05g-two-selected-1440.png`.

### Root cause

`barPlace` placed the bar above the selection, else below it, else at the board's top. It kept the bar inside the board's edges and knew nothing else about the board. The title, a glass label at the top left, came in during round 1, at the same time as the bar. Notes selected near the top left therefore put the bar right on it.

### Change (`SelectionBar.tsx`, `BoardStage.tsx`)

- `barPlace` now gives only the selection's box on the board.
- A new pure `barBox(place, size, room, avoid)` places the bar so it never covers anything in `avoid`, with 8 px to spare:
  - first above the selection, else below it, else at the board's top;
  - where it would cover something, it moves along beside it, as long as it still stands over the selection;
  - otherwise it takes the next side;
  - at the board's top, it goes under them.
- The bar measures what to avoid when it lays out. `BoardStage` passes the board's title and its dock.
- The boxes were measured as laid out (`offset*`), so the title's fade-in translate didn't count. That missed the phone dock's centring translate; see "Review fixes": they are now the laid-out box joined with the drawn one.
- The title is avoided even when it is hidden. It shows whenever the pointer is over a named board, which is when a bar is there.
- Fixed along the way: the bar could sit off the board above the view when the selection was scrolled out of it. Each candidate now has to fit inside the board.

### Tests

- `vitest:board_selection_bar`: 15 tests.
  - The 3 placement tests were rewritten for `barBox`.
  - 3 are new:
    - the shot's case moves beside the title, still above and over the selection. Placed without regard to the title, as before, it covers it;
    - a narrow selection under the title goes below rather than far away;
    - a property sweep: 12,000+ selections on a 1440 board and a phone board, at three bar widths. The bar never touches the title or the dock and always stays on the board.
  - 1 new component test: the bar measures what the board says to avoid.
  - All of them failed before the change.
- New e2e, `e2e:web_board_tools` › "the selection's bar never covers the board's title", with real input:
  - the board is named in full screen, which is where an unnamed board shows its title;
  - full screen is closed;
  - a note is placed at the top left with the Note tool and typed into;
  - the note is selected with a click;
  - the pointer stays on the board, so the title shows;
  - the bar's rect and the title's rect don't meet.
- That e2e failed on the round-2 base build (`meets: true`), and it passes now.

### How it slipped through

The placement tests checked only the board's edges. The title and the bar were designed separately, and no test selected something near the top left of a named board.

## Reload rescue: board edits made just before a reload or a closed tab were lost

Added by the coordinator during the round, from the search-capture agent's probe in Firefox 161.

### Root cause

- The board writes its scene through the page editor to IndexedDB 300 ms after a change (`BoardSync`, `WRITE_EVERY_MS`). It flushes only on unmount and when the pointer lifts.
- A reload or a closed tab unmounts nothing. And Firefox drops an IndexedDB write started as the page goes, even one opened at once in `pagehide`.
- So whatever changed in the last 300 ms was lost. The same went for the board's view: it is saved 900 ms after a pan, and its timer was cleared on unmount without saving.

### Reproduced with real input

New e2e test, `e2e:web_board_tools` › "what was typed or moved on the board just before a reload is kept".

- A note is placed with the Note tool. Everything but the last key is typed, and the test waits until the server has it. Then the last key, and `page.reload()`.
- After the reload, the note is clicked, ⇧↓ is pressed 6 times (30 px), and the page reloads at once.
- The server's rows are read after each reload.
- On the build without the rescue, the move was lost: the note stayed at y −10 where 20 was expected.
- The last typed key was kept even without the rescue. The text editor loses focus as the page goes, which ends the typing and starts the write early enough. The test keeps the typing as a guard.

### Change

The rescue uses the drafts' own helper, not a second one: `QuickNoteDraft` from `data/drafts.ts`, keyed `board:<board id>`.

- **The storage:**
  - `rescue()` writes localStorage at once.
  - `load()` takes a rescue that is newer than the drafts table's entry back into the table.
  - `keep()` with an empty text clears it.
  - Sign Out forgets it through `forgetRescuedDrafts`, because the key has the same prefix.
  - Nothing else reads the drafts table as a list.
- **As the page goes** (`pagehide`), `BoardStage` keeps:
  - the scene's unstored edits, from `BoardSync.unsaved()`. These are the elements whose copy is neither the one the last write stored nor the page's. That includes an edit whose write may not finish. Each edit is kept with the stored node and copy it was made from;
  - a view not saved yet, with the stored view it replaces;
  - a rescue already taken back but not stored yet.
- **On the next load**, once the board is ready:
  - it takes the rescue back (`load()`);
  - it runs one sync first, so the server's edits from elsewhere are here;
  - it reads the board's node rows, tombstones included, and asks `takeBack` which edits to keep.
- **The order against the server, in `scene.ts` `takeBack`.** A rescued edit comes back when:
  - nothing stored it since: the stored copy is still the one it was made from, or the element is new;
  - or it was made after what is stored now. This is decided by the elements' `updated` edit time, else by Excalidraw's version rule;
  - an element deleted since comes back only when the rescued edit was made after the delete's `deleted_at`.
  - So a newer edit from another device is never overwritten.
- **How it comes back:**
  - each element gets a version above every copy of it, so every browser's merge keeps it;
  - it goes into the scene outside the undo history;
  - it is written, and then the rescue is forgotten.
  - The view comes back only when the stored view is still the one it replaced. It is shown if the board hasn't been touched yet.
- **On unmount**, a pending view is now saved, not dropped.
- **Limits:**
  - Offline, the sync can't run. A rescued edit is then taken back against the local rows only, and the server orders it by its own write when it is pushed.
  - Edit times come from each device's clock, so a skewed clock can order a near-simultaneous pair wrongly.
  - Two reloads in a row, the second within the few milliseconds before the next load has read the first rescue, can replace that rescue with a newer one. The first one's edits are then lost. The page-going step merges in a rescue only once the load has read it (`waitingBack`).

### Tests

- `vitest:board_rescue` (new, 8):
  - `unsaved` lists waiting edits with their base, and drops new-then-deleted elements;
  - an edit in a write still in flight is listed, and is gone once stored;
  - `takeBack` takes an edit nothing stored since, and a new element;
  - it leaves an edit that was stored after all;
  - it never overwrites another device's later edit;
  - it takes an edit made after its own earlier write;
  - it brings back an element deleted elsewhere only when the edit came after the delete;
  - `readRescue` refuses what is not a rescue.
  - I wrote these next to the helpers, after the e2e had failed, so I did not watch them fail first.
- `e2e:web_board_tools` › "what was typed or moved on the board just before a reload is kept" (above): it failed on the build without the rescue, and it passes now.
- `e2e:web_board_tools` › "a rescued edit never overwrites a newer one made on another device meanwhile" (new), with real input:
  - the note from the test before is clicked and moved 20 px with ⇧→, and the tab leaves at once (`about:blank`);
  - the library opens again on Home, where no board is mounted. The move is kept in localStorage (`saver:draft-rescue:…:board:<id>`) and is not on the server;
  - the seed's Mac device then moves the same note 200 px down, writes it and syncs;
  - the board opens again. The rescue leaves localStorage, then leaves the drafts table once it has been weighed;
  - the server still has the Mac's move.
  - **Mutation check:** `takeBack` was made to always take the rescued copy, and the build was run against the spec. Only this test failed (14 of 15): the rescued x +20 had overwritten the Mac's y +200. Then the change was reverted.
- Not run on the prod copy, because it would edit the user's library.

### Verification

- `vitest run src/ui/page/board/board_rescue.test.ts src/data/draft_rescue.test.ts`: 12 of 12.
- `vitest run src/ui/page/board/`: 11 files, 143 of 144 tests.
  - The one failure is the review's new test in `selection_bar.test.tsx`, "stands clear of the dock where it is drawn: centred with a translate on a phone". It was added after my last board change, and `SelectionBar.tsx` hasn't changed since, so it is waiting for its fix.
- `eslint` and `prettier --check` pass on `BoardStage.tsx`, `scene.ts`, `board_rescue.test.ts` and `web_board_tools.spec.ts`.
- `tsc`: no errors in the board's files. The only errors are in `editor/typing_rescue.test.ts`, the notes agent's file, which is still in progress (`./typing_rescue` doesn't exist yet).
- e2e with the rescue, real input, Firefox:
  - **5201** (spec with the first rescue test, 14 tests):
    - `web_board_tools` alone: 9 of 10 runs passed;
    - with `web_board`: 3 of 3 passed (16 tests).
  - **5281** (`E2E_OUT=/private/tmp/claude-501/saver-e2e/r2-board-rescue`, spec with both rescue tests, 15 tests), before the review's spec edits:
    - `web_board_tools` alone: 10 of 10 passed, on two builds of the tree (5 and 5);
    - with `web_board`: 2 of 2 passed (17 tests).
  - **5281, after the review's apply agent changed** `web_board_tools.spec.ts` (02:08), `harness.ts` and `web_board.spec.ts` (02:12–02:13) in the middle of my last loop:
    - `web_board_tools` alone: 14 of 15 in each of 5 runs. The only failure is the review's reworked item-2 test ("a press after what is above the board grew…", `moveTo` at line 825: "expected -1 to be ≥ 0").
    - With `web_board`: 15 of 18 in each of 3 runs. The failures are that same test, the review's new Escape step in "a reload keeps every element…" (line 215: the item's overlay never closed), and the new "on a phone, the selection's bar never stands on the dock".
    - My build predates those source fixes, so these are the review's own tests, red ahead of their fixes.
    - In every run, both rescue tests passed. So did "a reload keeps every element…" up to its new Escape step.
- The temporary console and DOM probes are out of the spec again.

### Still open

- **The board never loaded, once in a while.**
  - In 1 of the 10 runs on 5201, the board the first test inserts never got `.board-shell[data-loaded]` within 30 s, so every test in the run failed.
  - It also happened once on the first run after a fresh build.
  - Round 1 recorded the same failure before the rescue existed (`whiteboard.md`: "board never loaded", right after a fresh build).
  - With console and DOM probes in place, the insert test alone passed 15 of 15, and the board loaded in all 15 full runs on 5281. The cause is unknown.
- **The other places that lose a delayed write on a reload** are listed in the pattern sweep (item 5). They are not mine to fix: the page text in `RichText.tsx`, the synced prefs, the notebook's note, the icon letters and the colour field.
- The limits listed under "Change".

### How it slipped through

- The board's writes were tested on the server rows after a pause, never across a reload inside the write window.
- The drafts had the same gap. Its fix (`vitest:draft_rescue`) landed in this round.

## Verification

- `npx tsc --noEmit -p web`: no errors in the files I changed.
- `eslint` and `prettier --check` pass on every file I changed.
- `pnpm --filter @saver/web exec vitest run src/ui/page/board/`: 10 files, 139 tests, all passing. `picture_near` and `draft_rescue` pass too.
- Full web unit suite: 3,118 passed and 1 failed. The failure isn't in the board's files:
  - `e2e_gestures.test.ts` flags two scratch files of another agent, `e2e/zz_r2_harness_base.ts` and `e2e/zz_r2_old_helpers.ts`.
  - `tsc` reports one error, also outside the board, in `ui/page/items/item_layouts.test.ts:378`.
- e2e on `E2E_PORT=5201`, `E2E_OUT=/private/tmp/claude-501/saver-e2e/r2-board`, on a fresh build of the tree:
  - `web_board_tools` alone, 10 runs: 10 of 10 passed, 13 of 13 tests each.
  - `web_board_tools` + `web_board`, 3 runs: 3 of 3 passed, 15 of 15 tests each.
- "Before": the round-2 base (`93563996`) in a worktree, built the same way, then the new spec run against it:
  - the two new tests failed, as described above;
  - the column test passed with the new pacing, 2 of 2.
- On the prod copy (the Organization board, real input, my build on 5201):
  - **Press after a no-scroll shift, at 1440 and at 390.** The pane was at its top (scrollTop 0, reached with the wheel). A 64 px block was put above the board by script, standing in for a picture loading. Nothing scrolled and nothing resized. Then a real click on a picture.
    - Excalidraw's held offset was 64 px stale before the press. At 1440 it held `top 259.8`, and the canvas was at `323.8`.
    - The press brought it up to date (`323.8`) and selected the picture under the pointer, at both widths.
    - On the round-2 base build, the same click selected a different element at 1440 and nothing at 390. The offset stayed stale.
  - **The bar, at 1440 and at 390.** A real marquee around the topmost things at the board's left.
    - The bar stood clear of the title and the dock at both widths.
    - In the board's fitted view (22 %), the nearest content is 130 px below the board's top at 1440 and 175 px at 390. The shot's position, content 69 px down, doesn't come up there without moving the view. I didn't move it, because moving it saves the view to the user's copy. That case is covered by the seeded e2e and by the unit test built from the shot's numbers.
  - Shots: `/private/tmp/claude-501/saver-e2e/r2-board-shots/after/` (`bar-1440.png`, `bar-390.png`, `press-1440.png`, `press-390.png`), and the base build's in `.../before/`.
  - Nothing in the copy was edited: no rename, no move and no view saved. The extra block was taken out again.

## Pattern sweep

1. **Moves paced by time against a handler that keeps one move per frame.**
   - Fixed: `web_board_tools` `drag` and `web_board` `stroke`. These are the only specs that drive Excalidraw.
   - Checked, not affected:
     - Other specs drag dnd-kit or our own handlers, which act on every move.
     - Our own frame throttles keep no event's position. They read the state when the frame runs: `items/viewport.ts`, `library/useViewport.ts`, `items/ItemField.tsx`, `search/highlight.ts`, `board/offsets.ts`. Excalidraw's `throttleRAF` is the only "keep the first" throttle in play.
2. **A screen position kept from the last scroll or resize, blind to a layout shift.**
   - Fixed:
     - Excalidraw's offset (`offsets.ts`);
     - `BoardStage`'s drop (`addItems`) and its double-click to open.
   - Listed, not mine: `ui/page/editor/FormatToolbar.tsx` (about line 162). It re-places itself on scroll, on resize and when its own editor resizes. It doesn't when a block above grows, which moves the editor without resizing it.
3. **An `IntersectionObserver` with a `rootMargin` and the window as its root, inside `.main-scroll`.**
   - Fixed: `BoardBlock.tsx` `useNear`.
   - Already fixed in round 2 by other areas: `library/media.tsx` (`vitest:picture_near`) and `home/FolderStack.tsx` (`vitest:folder_near`).
   - Checked, not affected: `page/style/TitleStyleEditor.tsx` and `look/ShaderCanvas.tsx` use no margin, so the root makes no difference.
4. **Floating chrome placed without knowing the other floating chrome.**
   - Fixed: the selection's bar against the title and the dock.
   - Checked: the dock and the title have fixed corners and never overlap each other.
   - The item picker and the tips are Radix popovers, which flip and shift against the window, not the board's chrome. They open only from the dock, so they stand over it, not over the title.
   - Listed, not fixed: the board's fit (`BoardStage` `chromeInsets`) leaves room for the dock but not for the title. A fitted board can put content under the title's corner, which shows on hover and in full screen. Changing it would move every existing board's fitted view, so it's left for a decision.
5. **A write held back by a timer, with nothing done as the page goes, or only an IndexedDB write started in `pagehide` (dropped by Firefox).**
   - Fixed: the board's scene and its view ("Reload rescue").
   - Already rescued in round 2 by other areas: `capture/CaptureBar.tsx` and `report/ReportProblem.tsx` (`data/drafts.ts`).
   - Listed, not mine:
     - `page/editor/RichText.tsx` (about line 341) flushes page text on `pagehide`. That is an IndexedDB write, so Firefox drops it.
     - `app/SignedIn.tsx` (about line 153) flushes the synced prefs (`prefs/synced.ts`, 300 ms delay) the same way.
     - `library/organize/note_saver.ts` (the notebook's note, saved after a delay) has no page-going step at all.
     - `library/IconPicker.tsx` (about line 392) keeps the letters 300 ms. It flushes on blur and Enter, not on a reload.
     - `page/style/ColorField.tsx` (about line 98) has a delayed change.

## Review fixes

The independent review found one medium and five low issues. I checked each one myself. Four were fixed, one was a seam with another agent's work, and one turned out to be true but empty. One more bug turned up while I wrote the tests: Escape didn't close an item opened from the board. Every new test failed first on a build made before the fixes, except the full-screen one (see 7).

### 1. On a phone, the selection's bar stood on the dock (medium): fixed

- **Root cause.** The bar measured what it avoids as laid out (`offsetLeft`/`offsetTop`), so the title's 4 px fade-in wouldn't count. On a board narrower than 640 px, the dock is centred with `left: 50%; translate: -50% 0` (`board.css`). The laid-out box leaves that translate out, so the bar saw the dock 152 px right of where it is drawn. A tall shape at the board's left got its bar below it, on the dock's Select tile. The unit sweep missed it because it hands `barBox` a dock already in its true place.
- **Change (`SelectionBar.tsx`).** `chromeBox` replaces `laidOut`: the box the bar avoids is the laid-out box joined with the drawn one (`getBoundingClientRect`). A translate is either a fade (the title: its place is where it is laid out) or a placement (the phone dock: its place is where it is drawn). The joined box holds the place either way. The title's box grows by only the 4 px it slides, upwards, where the bar never goes.
- **Tests.**
  - `vitest:board_selection_bar`, now 16 tests. The new one, "stands clear of the dock where it is drawn: centred with a translate on a phone", uses the review's numbers. It failed before the change (the bar at left 11, top 412, `meets: true`).
  - New e2e, `e2e:web_board` › "on a phone, the selection's bar never stands on the dock". At 390 × 844, a rectangle is picked from the compact dock's menu and drawn tall at the board's left, one move a frame. The bar's rect must not meet the dock's, and a tap at the middle of each dock tile must reach the dock. On the build before the fix it failed with `meets: true`.

### 2. "Opening the Organization page is not slower" proved nothing (low): true, now measured where it matters

- The review was right. On the prod copy's Organization page the board is on screen at open at 1440 and at 390. The prod copy has no other board. So the observer's root changes nothing there, and the fixer's medians were noise. I corrected that line in item 3.
- **The case the change affects, measured.** I used a scratch probe on a seeded page, not committed: `probe_near_open.spec.ts` under `/private/tmp/claude-501/saver-e2e/r2-board-probe/`, with results in `r2-board-logs/probe_near_open.out`.
  - Forty lines of text were typed above the board, so it starts 757–1,131 px below the fold.
  - The page was opened 5 times with each root. "Old" wraps the board's observer to use the window, as the reviewer did; no file changed.
  - With the old root, Excalidraw never loaded in the first 5 s. With the new root, its chunk was fetched as the page showed, and the board was ready about 355–390 ms later.
  - Medians from navigation start. "Pictures" is from the page showing to every picture on screen being loaded. "Longest frame" is the longest gap between frames in the first 3 s:

    | Window      | Root | Page shown | Pictures | Longest frame |
    | ----------- | ---- | ---------- | -------- | ------------- |
    | 390 × 844   | old  | 415 ms     | 17 ms    | 19 ms         |
    | 390 × 844   | new  | 425 ms     | 61 ms    | 49 ms         |
    | 1440 × 1000 | old  | 494 ms     | 69 ms    | 58 ms         |
    | 1440 × 1000 | new  | 500 ms     | 86 ms    | 66 ms         |
    | 1440 × 640  | old  | 548 ms     | 55 ms    | 60 ms         |
    | 1440 × 640  | new  | 643 ms     | 126 ms   | 76 ms         |

- **What it means.** The page shows at the same time: the observer fires only after the first layout. Loading and mounting Excalidraw then shares the main thread with the pictures on screen. They finish 17–71 ms later (medians), and the longest frame in the first 3 s grows by 8–30 ms. In exchange, the board is ready before it is scrolled to. With the old root it only starts loading when it arrives, and is ready about 350 ms later, in the middle of the scroll. That is the trade the 1,200 px margin was chosen for in round 1, and I left it as it is.
- The machine was busy during these runs (load average 15–50 on 10 cores, with other agents' e2e runs), so single loads spread widely. Only the medians are worth reading.

### 3. Hovering used the old offset under a resting pointer (low): fixed

- **Root cause.** `keepOffsets` checked the canvas's offset before a press, a wheel and the pointer coming onto the board. If the pointer was already resting on the board when the content above grew, no pointer came onto it. Excalidraw's hover then used the old offset until the next press. That covers the move cursor, the hover hit and a resize handle's cursor.
- **Change (`offsets.ts`).** `pointermove` (capture, passive) runs the same check before Excalidraw's hover. It reads one rect and asks for a refresh only when the offset moved.
- **Tests.**
  - `vitest:board_offsets`, now 8. The new test is "reads it again on a move when the board moved under a resting pointer, before its hover". It failed before the change (refresh called 0 times).
  - In `e2e:web_board_tools`, "a press after what is above the board grew…" now checks the hover before the press. Its text is one with bare canvas as far below it as the board moved, where the old offset would look. The pointer moves onto it in steps, and Excalidraw's cursor must be `move`. On the build before the fix the cursor was `''`.
  - In that test the move now refreshes the offset before the press does, so the press path is covered by its unit test.

### 4. The board spec failed on the current tree (low): a seam, not a defect here

The failures were the rescue agent's two reload tests, red while their fix was being written. In my runs on a build of the current tree, both pass.

### 5. The drag pacing was written three times (low): fixed

- `web_board_tools.spec.ts`'s `drag` now calls the harness's `pointerDrag`, then waits 300 ms for the board.
- `web_board.spec.ts`'s `stroke` keeps its own curved path, but waits with the harness's `nextFrame(page)`.
- The new phone test uses `pointerDrag`.
- One thing for the harness owner: Puppeteer's BiDi mouse starts a move in steps from its last point. After `setViewport` makes the window smaller, that point can lie outside it, and the move fails with "move target out of bounds". The phone test moves the pointer once into the new window first.

### 6. The counts didn't match (low): fixed

- `board_offsets` had 3 tests at the round-2 base. The fixer added 4 and rewrote the 3, which makes 7; with the review fix it has 8.
- The board unit tests are now 10 files and 141 tests, all passing: `board_block` 7, `board_cutouts` 17, `board_dock` 15, `board_fit` 10, `board_rescue` 8, `board` 35, `keys` 4, `notes` 21, `offsets` 8, `selection_bar` 16.
- The 131 the reviewer counted, plus `board_rescue`'s 8 and my 2.

### 7. Found while testing: Escape didn't close an item opened from the board

- **What happened.** I selected the pinned item, pressed Open on the bar, then pressed Escape. The item's overlay stayed open.
- **Root cause.**
  - `.board` stops every keydown from reaching the window, so Delete and the arrows don't act on the page's cards.
  - The bar's buttons keep the focus where it was, and the overlay doesn't take the focus when it opens.
  - So with an item opened from the board, the focus stayed in Excalidraw's container. The keys never reached the overlay's window listener.
  - By Excalidraw's code (read, not run), an arrow would also have nudged the selected picture on the board behind the overlay.
- **Change (`BoardBlock.tsx`).** After `openItem`, the focus leaves the board when it is still inside it. This happens a frame later, because leaving full screen closes the board's dialog, which hands the focus back into the board.
- **Tests.**
  - `e2e:web_board` › "a reload keeps every element…" now ends with Escape closing the item it opened. On the build before the fix it failed: the overlay never closed.
  - New: "from full screen, Open steps out of it, and the item's keys reach the item, not the board". In full screen, the picture is clicked and opened. ArrowRight and Escape go to the overlay and close it, and the picture's x and y on the server are unchanged. I wrote this test after the fix, so I didn't see it fail first. Its non-full twin did.
- **Sweep.**
  - Openers of the overlay: the board's bar and its double-click, which both go through `openItem`; `AttentionPanel`, `CardHoverBar`, `ItemContextMenu`, `LotRow` and `AuctionsView`.
  - Only the board keeps its keys from the window. `BoardBlock.tsx` is the only `onKeyDown={(e) => e.stopPropagation()}` in `web/src/ui`.
  - Listed for the library's owner: `library/Overlay.tsx` is `aria-modal` but never takes the focus. A modal dialog should move the focus into itself and hand it back on close. That would fix this from the other side, for any opener.

### Pattern sweep for the review fixes

- **A box measured as laid out for something placed with a translate.** The other `offsetLeft`/`offsetTop` readers in `web/src` all want the laid-out place:
  - `TitleDisplay.tsx` lines the title's gradient up across its pieces;
  - `TabsBar.tsx` reads the tabs' ends at rest;
  - `StylePanel.tsx` reads a strip's scroll position;
  - `dnd/cells.ts` deliberately ignores a frame of motion;
  - `style/gridNav.ts` groups rows.
  - `BoardStage`'s fit (`chromeInsets`) already measures the dock as drawn.
- **A check made only on discrete events, blind to a change under a resting pointer.** The board's offsets now check on every move. `FormatToolbar.tsx` is still listed above for its owner.

### Verification

- **Unit tests.** `vitest run src/ui/page/board/`: 10 files, 141 of 141.
- **Static checks.**
  - `eslint` and `prettier --check` pass on every file I changed: `SelectionBar.tsx`, `selection_bar.test.tsx`, `offsets.ts`, `offsets.test.ts`, `BoardBlock.tsx`, `web_board.spec.ts` and `web_board_tools.spec.ts`.
  - `tsc --noEmit -p web` reports no errors in them. The errors it does report are in other agents' files still in progress: `editor/typing_rescue.test.ts`, `e2e/web_page_notebook.spec.ts` and `settings/cutout_consent.test.tsx`.
- **e2e**, `E2E_PORT=5201` and `E2E_OUT=/private/tmp/claude-501/saver-e2e/r2-board`, real input in Firefox.
  - On the build from before the fixes, with the new specs: exactly the new checks failed. These were the phone bar (`meets: true`), the hover cursor (`''`) and Escape after Open (the overlay stayed).
  - On a fresh build with the fixes, `web_board` + `web_board_tools`, 5 runs:
    - `web_board_tools`: 15 of 15 in all 5 runs, the rescue agent's two reload tests among them;
    - `web_board`: 4 of 4 in runs 2, 4 and 5, and 3 of 3 in run 1, before the full-screen test was written;
    - in run 3, `web_board`'s `beforeAll` timed out at the default 120 s, so none of its tests ran. That hook seeds a library with real image bytes, starts Firefox and signs in. The load average was about 80 on 10 cores then, with other agents' e2e runs, and the next two runs passed. I left the timeout alone. `web_board_tools` gives its own `beforeAll` 300 s for the same reason.
- Logs are in `/private/tmp/claude-501/saver-e2e/r2-board-logs/` (`apply-before*.log`, `apply-after*.log`).

### Still open after the review

- The board's fit leaves no room for the title (above, unchanged; needs a decision).
- `library/Overlay.tsx` doesn't take the focus when it opens (7; the library's).
- `ui/page/editor/FormatToolbar.tsx` doesn't re-place itself after a no-scroll shift (the page editor's).
