# Audit: bugs the user hasn't hit yet (2026-11-29)

The question: which other parts of the web library break the way the first-use bugs did (`../2026-11-29-first-use.md`)? This audit answers it in two ways: it counts what the test suites actually do, and it tries to break the rest of the app with real gestures on the real library.

## Method

- **Build.** A production web build of the working tree at 02:00 local time (HEAD `52d8454` plus the title-style work in progress). It was served on port 5188 (`E2E_PORT=5188 E2E_OUT=/private/tmp/claude-501/saver-e2e/audit`) and pointed at the local stack, which holds the prod copy (`make prod-copy`). The hosted project was never touched.
- **Data.** The user's library as copied: 490 items, 10 collections (3 nested), 105 page blocks. Organization's page has 4 tabs and a 37-node whiteboard; its Notes tab has 42 blocks.
- **Gestures.** Every test used real input through Puppeteer over WebDriver BiDi in headless Firefox:
  - mouse down/move/up in 16 to 30 steps;
  - ⌘-click, Shift-click and double click;
  - key presses typed at full speed, with no delay between keys;
  - real clipboard pastes: `navigator.clipboard.write` with `text/plain` and `text/html`, then ⌘V. This needed the prefs `dom.events.testing.asyncClipboard` and `dom.events.asyncClipboard.clipboardItem`.
- **Scratch tests.** The tests were `web/e2e/zz_audit_*.spec.ts`, guarded by `AUDIT=1`. They have been deleted. Their outputs are in `audit-evidence/`: one JSON file per run and five screenshots. The other screenshots are in `/private/tmp/claude-501/saver-e2e/audit-results/shots/`.
- **Out of scope.** The page editor's paste and selection (E1–E4), the whiteboard (W1–W5) and the Auctions page (A1) belong to the group agents. They are only re-confirmed here.

## Hypotheses

### H1 Seams: confirmed, and wider than drag and drop

- **No test crosses the drag seam.** No test drags from a dnd-kit source to a native HTML5 target. On the real build, a page card dragged over the sidebar fires only `pointerdown` and `pointerup`, with no native drag event, so the sidebar's native drop target never hears it. This is D1's root cause (`dnd.json` D).
- **The same gesture means different things in different systems.**
  - Undo has 4 systems that don't talk to each other. The page has its own ⌘Z stack, the notebook has Tiptap's history, the board has Excalidraw's, and library actions have only a toast button. ⌘Z does nothing after trashing or tagging in the library (AU-4).
  - The two text editors handle keys and pastes in opposite ways. In the notebook, Tab indents. On a page, Tab moves focus out of the line and the next keys are lost (AU-5). A multi-line paste flattens into one block per line on a page and nests under the current item in the notebook (AU-3).
- **Features that combine are tested only alone.** A stack's cover ("Show on top") and its reorder are each tested. No test does both, and together they break (AU-2: 0 of the stack tests set a cover and then reorder).

### H2 Tiny, synthetic data: confirmed

- **The e2e seed.** 34 of the 36 committed `web/e2e/web_*.spec.ts` files use the same seed: about 12 items, 3 collections and no page blocks. None opens a page tab. None types into or pastes into a page text block. The one text block any spec adds is a heading, put in through an inspector click.
- **The page unit tests.** `rich_text.test.tsx` has 29 tests: 25 use a one-block page and 4 use two blocks. Across the 667 tests in `ui/page`, `core/page` and `ui/notebook`, 5 build more than 5 blocks.
- **The only paste test.** It is "pastes lines as blocks after this one" (`rich_text.test.tsx:395`). It runs on a one-block page against a mocked editor and asserts `addBlock(…, { index: 1 })` and `{ index: 2 }`. That assertion holds while E1 exists, because E1 needs blocks after the paste point in a tab.
- **Refinement.** Ordering bugs need three things together: siblings after the insert point, a container whose shown list differs from the model's (tabs, a stack's cover first, filters), and a multi-insert. AU-2 is the same bug class as E1 and was found by that recipe.
- **Refuted for Enter.** Enter in the middle of the Notes tab (42 blocks) and the To Do tab inserts in the right place, and ⌘Z restores the tab exactly (`tabs.json`). E1 is specific to multi-insert.

### H3 Gestures not performed: confirmed, with a tooling cause

| Gesture | In the suite | Possible in this harness? |
|---|---|---|
| Real clipboard paste | 0. Two specs build a `ClipboardEvent` by hand, citing "Firefox leaves clipboardData empty". | Yes. Real ⌘V of plain text and HTML works in headless Firefox (`capture.json`, `page.json`). |
| Multi-line text paste into a page or note | 0 e2e; 1 unit test, mocked | Yes |
| Real pointer drag, dnd-kit or canvas | 4 specs, 1 drag each (`web_board`, `web_collection_page`, `web_nested_page`, `web_notebook`) | Yes |
| Native HTML5 drag and drop | 5 specs, all with synthetic `DragEvent`s (`web_capture`, `web_folders`, `web_nested_sidebar`, `web_stacks`, `web_video`) | **No.** A real pointer starts the drag session (`dragstart`, `dragenter` and `dragover` fire) but never drops: no `drop`, no `dragend` (`dnd.json` A, C). |
| Cross-system drag | 0 | Only the dnd-kit half can be performed |
| Clicks | The harness `click()` calls `el.click()` in the page (82 calls); `openCard` dispatches a synthetic `dblclick` | Real clicks work |
| Tab walk | 1 test (`web_polish.spec.ts:62`). When the real walk fails, it falls back to calling `el.focus()` on each control in DOM order. The comment blames macOS "Keyboard navigation" being off. | Yes. Tab reaches links and buttons in this harness, so the fallback hid AU-1. |

Finding: a test hit the trap on the day it was written (9d37ab0, 2026-11-08), explained the failure away, and switched to synthetic focus.

### H4 Verified by screenshot, not by doing the task: confirmed

- **Screenshots stood in for doing the task.** 12 of the 72 phase-10 rows in `progress.md` cite screenshots (1280/1440/1920 and 390 px, light and dark) as acceptance evidence.
- **The user-run checklists were never run.** These are the checklists where a person performs the gestures: `checklist:WEB-01`…`08` are "blocked: waiting for user", and WEB-09…14 and 16 are "not run" or "not yet recorded". Across the matrix, 26 of 49 checklist ids are recorded as "Not run".
- **The WPs shipped anyway.** WP-10.30's QA pass did perform gestures (⌘-click, a drag onto a sidebar collection, a typed URL, a pasted image), but on single items, and every fix it recorded was visual (gaps, hover bars, toast stacking). Phase 10 has 18 deploy commits.
- **Tests assert calls, not results.** Unit tests for editing assert calls on mocked editors (`ed.tx.addBlock` called with an index). They never check the order of the page that results.

### H5 Third-party defaults not curated: confirmed where looked

- Tiptap's paste is the stock ProseMirror paste. A heading pasted into a line merges into that line, a table becomes run-together text, and a paste mid-list splits the list (AU-3).
- linkifyjs logs an "already initialized … mailto" warning each time a new text editor is created (5 on one page visit, `page.json` logs). It is harmless now, but the scheme setup runs again for every editor.

### H6 Flat structure: confirmed for pages, not for the notebook

- Page lines can't nest. Tab isn't indent; it moves focus (AU-5).
- Search doesn't look into page text (AU-7). A page full of notes is invisible to ⌘K.
- The notebook does nest lists, keeps headings and exits a list on Enter at an empty item.

## New patterns

- **P7 Focus-conditional UI.** A control that renders only while another element has focus unmounts as Tab reaches it, and the focus falls to `body` (AU-1). Look for `focused && <…>` around focusable children.
- **P8 Two lists, one index.** The UI computes a position in the list it shows; the model applies it to a list sorted or filtered another way. E1 (tabs) and AU-2 (a stack's cover first) are both this. Rule: pass neighbour ids or keys, never an index, across that boundary.
- **P9 Silent fallbacks in tests.** When the real gesture fails, the test switches to a synthetic one instead of failing: `ClipboardEvent` construction, synthetic `DragEvent`s, the `focus()` walk. A blind spot like this should fail loudly or be listed as known.
- **P10 Actions in flight eat keys.** While a block split, merge or replace is saving, Tab, modified keys and pastes are dropped on purpose (`RichText.tsx` `HELD_KEYS`, about line 128). Fast typists lose Enter→Tab and Enter→⌘V.

## Findings (sorted by severity)

| ID | Sev | Area | Repro (real build, prod copy) | Evidence | Fits | Suspected file |
|---|---|---|---|---|---|---|
| AU-1 | **High** | Keyboard / every screen | On any route (`#/`, a collection, `#/auctions`, `#/later`, `#/collections`, `#/type/images`), press Tab from the top. Focus goes logo → Fold → Search, then `body`, then Search again, forever. Nothing after the search (capture field, collections, grid, page, toasts' Undo) can be reached by Tab. Cause: the Filters button renders only while the input is focused; Tab moves to it, the input's blur unmounts it, and focus drops to `body`. | `keys.json`: 40 Tabs per route reach 2 unique targets with 20 `body` hits, and `reachedMain` is false on all 6 routes. Started from the capture field instead, Tab walks the sidebar normally. | H3, P7, P9 | `web/src/ui/search/SidebarSearch.tsx` (`{(focused \|\| chips.length > 0 \|\| filtersOpen) && <FiltersPopover…/>}`); the masking test is `web/e2e/web_polish.spec.ts:84-110` |
| AU-2 | Medium | Stacks | 1. Make a stack of 4 (select, then Create stack); it shows D, C, B, A. 2. In its sheet, "Show on top" on the third member: B, D, C, A. 3. Focus A and press Alt+←: it moves, then snaps back to B, D, C, A. 4. Alt+← on C: nothing changes. The sheet passes an index in the cover-first order; `Stacker.move` applies it to the `stack_key` order, which has no cover first. Pointer reordering uses the same `commitMove`. | `stack.json`, `audit-evidence/stack-sheet.png` | P8, H1 (feature combination), H2 | `web/src/ui/library/stacks/StackSheet.tsx` `commitMove` (about line 113); `web/src/core/stacks.ts` `move()` (about line 257) and `withCoverFirst` (line 85) |
| AU-3 | Medium | Notebook paste | Open a note with a list, click at the end of "eggs" and paste. (a) HTML `<h2>Sub heading</h2><ul>…</ul><table>…</table>`: the heading merges into the line ("eggsSub heading"), the list nests under "eggs", the table becomes the paragraph "ab" with no separator, and the user's list is split in two around it. (b) Plain text `\nbread\nbutter\n# Not a heading?`: the lines nest as children of "eggs", and the Markdown stays literal ("# …"), so Markdown copied from a plain-text source isn't formatted. The `body_md` written keeps all of it. | `capture.json` E.*, `audit-evidence/cap-E-final.png`; the note's `body_md` in the local DB | H3, H5, H6 | `web/src/ui/notebook/extensions.ts` (its `handlePaste` takes only images; text goes to ProseMirror's default) |
| AU-4 | Medium | Undo / library | Select a card and press Delete: the toast says "Moved 1 item to Trash". ⌘Z leaves the card gone. In the overlay, add a tag: no toast, and ⌘Z keeps the tag. Only the toast button undoes, and with AU-1 a keyboard user can't reach it. | `misc.json`: `cardBackAfterCmdZ: false`, `tagsAfterCmdZ` still has the tag | H1 (4 undo systems), P9 | `web/src/ui/library/organize/shortcuts.ts`, `ItemActions.tsx`; no library-level undo stack |
| AU-5 | Medium | Page lines | Click in a page to-do and press Tab: focus moves to "Insert a block here", then "Block actions", and the letters typed next go nowhere. Enter→Tab typed fast: the Tab is dropped while the split saves, and "child" lands in the new line. The notebook indents on Tab, so the same key does two different things. | `tabs.json` (`tab.activeAfterTab`), `page.json` step 2 | H1, H6, P10 | `web/src/ui/page/editor/RichText.tsx` `tab()` returns false outside the slash menu; `HELD_KEYS` |
| AU-6 | Medium | Capture box | Paste two links on two lines. The status says "Draft kept in this browser", Enter adds a newline, and ⌘↵ saves one note of raw URLs: no bookmarks, no previews. "Great lamp" + newline + URL (what share sheets produce) also becomes a note. Code read: a window drop of several links keeps only the first and drops the rest silently. | `capture.json` B, C | H2 (single-URL tests) | `web/src/data/capture.ts` `captureUrl` (rejects any whitespace); `web/src/ui/capture/useCaptureDrop.ts` `onDrop` (`.split(/\r?\n/)[0]`) |
| AU-7 | Medium (spec gap) | Search | ⌘K "Pantry Closet", a to-do on Organization's page: 0 results. Page text, including the Notes tab's 42 blocks, isn't searched. The spec's search list (product notes l.308) leaves page text out, but the user now writes notes on pages. | `misc.json` | H6 | `web/src/core/search.ts`; spec decision needed |
| AU-8 | Low | Capture feedback | The toast after ⌘↵ says only "Note saved": not where, no Open. The library has two pairs of identical web notes saved 1.7 and 5 minutes apart (`01a225fb…`/`01a225fd-7170…`, `01a22569…`/`01a225fd-bf1e…`). Cause unknown; ask the user whether they re-saved because they couldn't find the first. | local DB query; `capture.json` A.toast | H4 | `web/src/ui/capture/CaptureBar.tsx` (`capture.savedNote`) |
| AU-9 | Low | Notebook | A note whose first line is a heading opens with an empty "Untitled" title above that heading. | `/private/tmp/claude-501/saver-e2e/audit-results/shots/cap-F-phone-popover.png` | H2 | `web/src/ui/notebook/Notebook.tsx` title field |
| AU-10 | Low | Phone 390 | Touch targets are below 24 px on the collection page ("Insert a block here" 15×15, "Library" 14×14) and in Read later ("In UI Inspo" chips 55×20). No sideways scroll on any of the 6 routes. | `keys.json` `overflow390 *` | H4 | `BlockList.tsx` gutter, `page.css` |
| AU-11 | Low (code read) | Capture draft | What was typed in the last 250 ms before switching collections isn't kept: the unmount clears the `keepSoon` timer without flushing it. | not reproduced | P10 | `web/src/ui/capture/CaptureBar.tsx` (effect cleanup) |

### Known issues re-confirmed on the audit build

- E1 also hits to-do lists. Pasting "x1\nx2\nx3" at the start of the first of several to-dos gives x1, x2, **t**, x3one: the pasted lines are interleaved with the existing list, and their styles are mixed (todo, body, body). One ⌘Z removes the whole paste. A fix is in progress (`RichText.tsx` now cites `paste.ts`).
- E4: Shift+↓ never leaves the block (`page.json` step 10).
- D1: root cause above.
- T1: the To Do tab shows the collection's 19 cards under its 5 to-dos.

### Checked and working

- **Capture box.** A multi-line Markdown paste saves as a note with real headings, nested lists and to-dos. Text pasted outside any field opens the box with it.
- **Search.** It ignores accents: "skolast" finds SKOLÄST and "gerome" finds Gérôme.
- **Selection.** ⌘-click, Shift-click, and ⌘A (492 of 492).
- **Grid keyboard.** The arrows move the selection, Enter opens the item, ←/→ page through the overlay, and Escape closes it and returns focus to the card.
- **Notebook keys.** Enter on an empty item leaves the list, and one ⌘Z undoes a whole paste.
- **Page drag.** A dnd-kit reorder of page lines works with a real pointer.
- **Sidebar.** The collection menu offers Move up, Move down and Move to…, a keyboard alternative to dragging.
- **Phone overlay.** Its Close button is on screen at 390 px.

## Process changes that would have caught these

1. **Real gestures or a declared blind spot.** e2e helpers get `realPaste(text, html)` (clipboard write, then ⌘V) and `pointerDrag`, and synthetic `ClipboardEvent`/`DragEvent` construction is forbidden outside one marked file. Native drag and drop can't be completed in headless Firefox. For that, either run the drag-and-drop specs headful under a virtual display, or list "native drop untested" in the WP's evidence so a human checklist owns it. Never fall back silently.
2. **Real-shaped fixture.** A seed with a page of 3 tabs and 40+ mixed blocks (bullets, to-dos, headings), a whiteboard, nested collections, a stack with a cover, 200+ items and duplicates, used by every page, stack and sidebar spec. `make prod-copy` gives a local check against the real shape before a WP is marked done.
3. **Ordering invariants as property tests.** One generator of containers (tabs, filters, cover-first) and operations (multi-insert, move, paste, undo). The invariants: blocks not touched keep their relative order, the result matches the order shown, and undo restores the original exactly. This covers E1, AU-2 and future moves. Separately, ban passing an index across the UI→model boundary; pass neighbour ids.
4. **A seam matrix in every WP that joins two systems.** Rows are drag sources and keys; columns are drop targets and editors (page line, notebook, board, sidebar, grid, toast). Each cell is tested or marked "not supported" in the UI. This covers undo (⌘Z everywhere or a visible "Undo" that the keyboard can reach), Tab, paste and drag.
5. **A keyboard walk as a gate.** A spec Tabs from the top on every route and asserts that focus reaches the main pane and a toast's action, with no `body` in between. No fallback (AU-1).
6. **Feature-combination tests.** When a WP adds a mode to something (cover, tabs, filters, smart collections), its tests rerun the existing operations of that thing with the mode on (AU-2, E1, T1).
7. **Definition of done for interactive work.** One e2e that does the user's task start to finish with real input on the real-shaped fixture: paste these notes, file these cards, reorder this stack, find this text. Add a 1440 and 390 px pass on the prod copy. A screenshot is a supplement, never the evidence. A user-run checklist left "not run" keeps the WP `in_review`, not `done`.
8. **Paste corpus.** Fixtures of real clipboards (Apple Notes HTML, Google Docs HTML, ChatGPT and Claude Markdown, plain text, tables, several URLs, "title + URL") run against every paste target: page line, notebook, capture box, and the window outside a field.

## Left in the local prod copy

- The scratch collection "zz Audit scratch" was created and then deleted. The user's note "Whiteboard UI Feedback" (`01a225fd-bf1e…`) was in it briefly; it is back to no collection.
- Six audit notes are in Trash: "Groceries…", the two-link note, and "audit A" through "audit D".
- The Groceries note in Trash still carries the tag "zz-audit tag": the restore needed to remove it didn't sync before the test browser closed.
- The empty stack row `01a2262d-2b1c…` is deleted.
- Nothing hosted was touched. `make prod-copy` resets all of this.
