# Keys and search: the Tab trap, ⌘Z in the library, page text in ⌘K (AU-1, AU-4, AU-7)

These are fixes for three findings of the audit (`audit.md`). The context is the user's first real use (`../2026-11-29-first-use.md`). Each one was reproduced first, then given a test that fails with the real gesture, then fixed and checked on the local prod copy.

## Root causes

### AU-1: Tab looped between the search and the body

- `web/src/ui/search/SidebarSearch.tsx:186` (HEAD) rendered the Filters button only while `focused || chips.length > 0 || filtersOpen`. The input's own `onFocus` and `onBlur` (lines 143 and 147) set `focused`.
  - Tab moved the focus from the field to Filters. The field's blur set `focused = false`, and React unmounted the button that had just taken the focus. The focus fell to `body`.
  - Firefox then restarted sequential navigation inside `.sb-field`, which led back to the field. The cycle repeated forever.
- `SidebarSearch.tsx:286` (HEAD), `onCloseAutoFocus={(e) => e.preventDefault()}`: closing Filters with Escape left the focus on `body`. It is the same pattern on a smaller scale.

### AU-4: ⌘Z did nothing after a library action

- No ⌘Z listener existed outside a collection page. The only one was `CollectionPage.tsx:268` (HEAD), which undoes page edits only.
- Library Undo existed only as closures inside toast buttons (`organize/trash.ts`, `read.ts`, `collection_moves.ts` and others).
- The Delete key (`organize/shortcuts.ts:161-175`, HEAD) used `act(…, t('organize.trashed'))`. Its toast had no Undo at all. The card bar's "Move to Trash" (`CardHoverBar.tsx:387`) had the same problem.
- F, E and P (`shortcuts.ts:136`, …) and adding or removing a tag (`TagsField.tsx:104`, `:62`) wrote changes with no way back.
- The card action bar's `onKeyDown` stopped propagation for every key, so ⌘Z pressed on a card's bar never reached `window`.

### AU-7: ⌘K could not find text written on pages

- `web/src/core/search.ts:32` matched only `index.haystack(item)`. That is the item fields, assembled in `core/scope.ts:380`.
- `page_blocks` rows are loaded only for the page on screen (`data/library.ts:79`, `usePageRows`). Nothing indexed them.
- Notebook pages are note items whose text is in `body_md`, and `body_md` is already in the haystack. So they were already found. The gap was text blocks: body, headings, lists and to-dos.

## Fixes

### AU-1

- The Filters button is always mounted. It carries `data-shown` when there are chips or the popover is open. `home.css` hides it with `.sb-search:not(:focus-within) .sb-filters:not([data-shown])`, so the focus never removes a control that the focus is moving to.
- The ⌘K hint is hidden by the same `:focus-within` rule.
- The `onCloseAutoFocus` override is removed. Radix now returns the focus to the trigger after Escape, and doesn't after a click outside.

### AU-4

- New `web/src/ui/library/undo.ts` holds one `LibraryUndo` stack and `offerUndo(notify, action)`.
- `offerUndo` pushes the step and shows the toast. The toast's Undo calls `undoStep(step)`, so a step is undone exactly once, whether by the toast or by ⌘Z. ⇧⌘Z (and Ctrl+Y) redoes it.
- `useLibraryUndoKeys()` is mounted in `SignedIn.tsx`. It listens on `window` in the bubble phase, and the stack is cleared on sign-out.
- These actions now use the stack:
  - Trash: Delete, the context menu, the dock and the card bar
  - Tag added and tag removed
  - Favorite: F and the card bar's heart
  - Archive (E) and pin (P)
  - Read marks
  - Collection moves
  - Stack made
  - Smart rule removed
  - Drop into a collection
- Precedence is documented at the top of `undo.ts`:
  1. Text fields, contenteditable (the page's line editor and the notebook), `[data-board]`, `[data-notebook]`, menus, dialogs other than the item overlay, and any key already `defaultPrevented` (Tiptap, Excalidraw, the sketch pad) keep ⌘Z. One exception: an empty field marked `data-library-undo` (the tag input after Enter) passes ⌘Z on.
  2. On a collection page, the page's stack and the library's stack take turns. The one that changed last answers. `CollectionPage` calls `libraryUndo.watch(editor.history)` and asks `libraryUndo.takes(e)` before it answers.
  3. Everywhere else, the library's stack answers.
- The item overlay is marked `data-library-overlay`.

### AU-7

- New `web/src/core/page/page_search.ts`, with `PageTextIndex` and `inlineText`:
  - Each live text block is one line, with its collection and its tab (the nearest `tab` ancestor).
  - Lines are skipped if they are deleted, under a deleted tab, or on a deleted collection.
  - A line matches when every typed word starts one of its words. This is the same rule as item search, so "pant clos" matches "Pantry Closet".
- New `web/src/ui/search/PageHits.tsx`:
  - `usePageHits` reads `page_blocks` only while the search has text.
  - It shows "N lines on collection pages" above the cards. Each row has an icon, the line and the page name.
  - A search within a collection lists only that page's lines.
  - Type, tag, color and date chips hide page hits, because a page line is none of those things.
  - Page hits replace "No results" when no items match.
- New `web/src/ui/page/reveal.ts`: choosing a hit clears the search and opens the page. `useRevealLine` in `CollectionPage` then switches to the line's tab, scrolls the line to the centre and marks it for 2.4 s (`[data-search-hit]`).
- New strings: `search.pageHits`, `search.pageHitLabel`, `tags.added`, `tags.removed`, `undo.action`, `undo.undid`.

## Tests

- **e2e, `web/e2e/web_polish.spec.ts`. Every test uses real input.**
  - "Tab walks the sidebar, the capture box, the collections, the cards and the toast". This test was rewritten, and the `focus()` fallback from 9d37ab0 is gone.
    - It ⌘-clicks a card, presses Delete, clicks the top-left corner, and then uses only Tab until it reaches the toast's Undo.
    - It asserts the order search → capture → collections → card → toast, that the focus never landed on `body`, and that a focus ring is visible. Enter on Undo restores the card.
    - **Before the fix:** `expected -1 to be greater than 1` (capture was never reached).
  - "⌘Z undoes a card trashed with Delete and a tag added in the overlay". It presses Meta+Z, Meta+Shift+Z and Meta+Z on the card, then adds a tag and presses ⌘Z from the emptied tag field.
    - **Before the fix:** the Delete toast had no Undo and the card stayed in Trash.
  - "⌘K finds a to-do written on a page and opens the page at it". It seeds Lisbon trip's page with a Notes tab and a To Do tab, then types "pantry clos". It asserts the hit, its page name, the route after a click, that the To Do tab is selected, and that the line is marked and on screen.
- **vitest, `web/src/ui/library/undo.test.tsx`, 10 tests:**
  - the stack, undoing once by toast or ⌘Z, redo, a failed undo
  - taking turns with a page stack
  - `undoKey` and `libraryKeyTarget` for fields, contenteditable, notebook, board, dialogs, menus, the overlay and the empty tag field
  - Delete → ⌘Z → ⇧⌘Z, and F → ⌘Z, with real `keydown` on window
  - ⌘Z left alone in a field, on the board, and when `defaultPrevented`
- **vitest, `web/src/core/page/page_search.test.ts`, 5 tests:**
  - prefixes, tabs, tombstones, deleted tabs and deleted collections
  - search within a collection
  - JSON-string props
  - timing
- **vitest, `web/src/ui/search/sidebar_search.test.tsx`:** "keeps the Filters button mounted as the focus moves from the field to it".

## Verification

- **e2e:** `cd web && E2E_PORT=5189 E2E_OUT=/private/tmp/claude-501/saver-e2e/keys npx vitest run --config vitest.e2e.config.ts e2e/web_polish.spec.ts` passes 6 of 6. A run during the Docker VM hang (about 07:00) failed at `supabase status`; it was rerun after the restart.
  - Across the last three full runs, the existing "Escape closes the inspector … gives the focus back" test failed once at `:277`. It checks `focusIn('[data-inspector-panel]')` as soon as the panel appears, before the panel has taken the focus, so it is timing-dependent. My changes don't touch that path, and the next run passed 6 of 6.
- **Unit:** `pnpm --filter @saver/web exec vitest run` gives 2,961 passed. 3 tests failed; 2 of those were mine and are fixed:
  - `lint.test` flagged `parent_id` in `core/page_search.ts`, so the file moved to `core/page/`.
  - `motion_tokens` flagged a raw `600ms`, now `var(--dur-slow)`.
  - The third, `no_native_titles` on `ui/page/blocks/NotebookBlock.tsx:268`, belongs to another agent.
- **Other checks:** `tsc --noEmit` shows no errors in my files. The only error is `e2e/web_board_tools.spec.ts:337`, which is not mine. `tools/exclusions_check.py` passes, and so do eslint and prettier on my files.
- **Real data:** a read-only scratch spec on the local prod copy (490 items, 105 blocks) signed in as in `look-prod-copy.spec.ts`, then was deleted.
  - **Tab:**
    - 6 routes (`#/`, `#/all`, `#/auctions`, `#/later`, `#/collections`, `#/type/images`), 200 Tabs each: 0 `body` landings, against 20 per 40 Tabs before.
    - `#/`, `#/all` and `#/auctions` reach the main pane, or an auction card, at Tab 204.
  - **⌘K:**
    - "Pantry Closet" and "pantry clos" give 1 hit, "Pantry Closet · Organization", within 6 ms and 4 ms of the last key.
    - Clicking it opens Organization on the To Do tab, with "Pantry Closet" marked.
    - "Under Sink" shows its page line plus 2 cards in 59 ms.
  - **Speed:** in unit timing, 5,001 lines build in 12 ms and a search takes 0.6 ms.

## How this slipped through

- **AU-1:**
  - The only Tab test hit the trap on the day it was written (9d37ab0). It blamed macOS "Keyboard navigation" and switched to `el.focus()` in DOM order. That synthetic walk can't see a control that unmounts on blur (P9).
  - No unit test moved the focus off the field.
  - Every screenshot showed a Filters button, because screenshots were taken with the field focused.
- **AU-4:**
  - Undo was designed per feature: each toast got its own closure (WP-10.37, 10.55 and others). No WP owned "⌘Z in the library".
  - The page's stack (WP-10.15) was the only keyboard undo.
  - Tests asserted that a toast had an action. None pressed ⌘Z.
- **AU-7:**
  - Spec Rev 11's search list (product notes l.308) predates writing notes on pages.
  - The search tests use the e2e seed, which has no page blocks (audit H2).

## Same patterns elsewhere

### Fixed

- The card bar's "Move to Trash" had no Undo (`CardHoverBar.tsx:387`).
- The card bar's heart had no ⌘Z.
- The card bar swallowed ⌘Z (`CardHoverBar.tsx` `key`).
- Escape out of Filters dropped the focus to `body`.

### Checked and fine (P7)

- `CaptureBar`: buttons always mounted; the bar's blur checks `relatedTarget`.
- `CollectionStrip`, `FolderStack`, `StylePanel`, `StyleGallery`: focus only toggles styling.
- `ItemField` fan and `TitleDisplay`: focus only changes styling or state, and no control mounts or unmounts on it.
- The sidebar, home and tree stylesheets have no hover-only `display: none` controls.

### Listed, not fixed

- **Tab stops:** the sidebar has about 200 Tab stops on real data. Each of about 90 tags is a link plus a "More" button. There is no skip link to the main pane. Options: a roving tabindex in the tag list, or a "Skip to library" link.
- **Arrow keys in the card bar:** Tab enters a card through its action bar (`role="toolbar"`). From there the arrows and Delete don't act on the cards (`keyPlace` returns `none`).
- **Focus after a trash:** after a card is trashed, the focus falls to `body`. Firefox keeps the Tab position, but a screen reader loses its place.
- **`FormatToolbar`:** it shows only while the page editor has a selection. Its keyboard path is shortcuts (⌘B, ⌘I and ⌘K), and Tab in a line is AU-5.
- **Still no undo:**
  - `CardHoverBar`: pin, archive and read
  - `StackSheet`: rename and unstack
  - renaming a collection (`PageHeader.tsx:173`)
  - `EffectsEditor`, `AiName` and `NotePass`, which keep their own Undo buttons
  - purge, which can't be undone by design
- **The toast's 8-second life:** the Tab walk reaches Undo in about 4 s on the seed. On real data, about 204 sidebar stops come first, so the toast would expire before a keyboard user got there. The fix is either a skip link or keeping the toast while it holds the focus.

## Round 2: decisions from the coordinator

### Skip link and the sidebar's Tab stops

- **Skip link.** `ui/library/SkipLink.tsx` adds "Skip to library", the first Tab stop on every route. It is off screen until it has the focus, and Return focuses `#library-main`, the main pane (`tabIndex={-1}`).
- **Tag list.** It is now one Tab stop (`ui/library/roving.ts`, `Section roving` in `Sidebar.tsx`).
  - The Tab stop is the current tag, else the last one used, else the first.
  - ↑ and ↓ move between tags, and Home and End go to the first and the last.
  - → goes to the row's More button. ← or Escape goes back to the tag.
  - The DOM is watched, so lazily mounted menu triggers stay out of the Tab order.
- **Prod copy, 6 routes** (`#/`, `#/all`, `#/auctions`, `#/later`, `#/collections`, `#/type/images`), after a reload:
  - The skip link is the first stop on every route.
  - With it, the main pane is reached in **2 Tab presses** (Tab, Return, Tab).
  - Without it, the main pane is reached in 51 or 52 presses, down from 204.
  - 0 presses landed on the body.

### Cards and the focus

- **Tab lands on the card itself** (`ui/library/grid_focus.ts`). Cards use a roving Tab stop: the card the keyboard is on, else the first, has `tabIndex 0`. Taking the focus makes a card the anchor, so the arrows start from it.
- **The card's bar is the next Tab.** `useTabOrderWithin` takes every control inside the other cards out of the Tab order: bar buttons, "Open the source", and the "In Lisbon trip" chips, which the first try missed. Each control gets its own tabIndex back later.
- **Delete, F, E, T and Return act on the focused card** when nothing is selected (`shortcuts.ts`).
- **Collection pages keep their own model.** Their tiles (`Tile.tsx`) don't read the context.
- **After a trash or archive, the focus moves to the next card**, or the previous one at the end, never to the body (`useFocusRescue`). This covers the Delete key, the card menu and the card bar.

### Undo added

These now go through `offerUndo`, so ⌘Z undoes them:

- the card bar's pin and archive (read already did)
- stack rename
- unstack, which makes the stack again with its members in order, its name and its cover
- collection rename from the page title and the sidebar (`organize/rename.ts`)

### `page_view.test.tsx` ⌘Z

- **It encoded test leakage, not a bug.** `libraryUndo` is one per window, and the earlier test "renames the collection from its title" left a rename step on it. The page had no undo history, so the library answered ⌘Z. That is correct.
- The test file now clears the stack in `afterEach`.
- A new test, "takes turns with the library's undo: a rename, then a page edit", shows the precedence both ways.
- `CollectionPage` now answers the library's turn itself (`answerUndoKey`), so it doesn't rely on `SignedIn`'s listener.

## Independent review of `undo.ts` and `page_search`

### 1. Stale steps

Fixed. Steps carry `stillDone` and `stillUndone`. Before each undo or redo they read the rows through `libraryUndo.reader`, which is `account.store` from `SignedIn`, using `rowsHold` and `tagHolds`. A step whose rows changed or are gone is dropped without a word.

The checks cover:

- trash, favorite, archive and pin, in the shortcuts and the card bar
- tags added and removed
- read marks
- collection moves, through `core/hierarchy.ts storedParent`, as the parent_id lint asks
- collection and stack renames
- unstack

Smart-rule removal, a drop into a collection, and a stack made have no check. Their undo writes only what they wrote.

### 2. A failed undo lost the step

Fixed. The step goes back where it was. A failed redo goes back on the redo list.

### 3. Overlapping undo and redo

Fixed.

- One undo or redo runs at a time, in the order asked. When nothing is in flight, the call starts at once, which keeps the toast tests' synchronous timing.
- A redone step goes back on the stack *before* its redo runs, so a newer action lands above it.
- An undo that finishes after a new action doesn't offer its redo.

### 4. The redo toast's Undo, clicked at once, did nothing

Fixed by the same change as 3.

### 5. Keys `takes()` should leave alone

- **Fixed:**
  - `isContentEditable`, plus the selector `[contenteditable]:not([contenteditable="false"])`, which covers plaintext-only
  - `isComposing` and `keyCode` 229
  - `[data-radix-popper-content-wrapper]` and `[role="combobox"]`
- **Pushed back:** excluding every `role="listbox"`. The grid (`Masonry`), the list and film views, and a page's rows and strips are listboxes too. Excluding them broke ⌘Z on a card; the existing test caught it. Popup lists are covered by the popper rule, and the suggestion lists keep the focus in their combobox.

### 6. Tie-break between the page and the library

Confirmed and fixed.

- **The problem:** `UndoStack` notifies on push, settle (after an undo or redo) and clear. Stamping "changed last" on those notifications put the page ahead after its own undo. An older page edit then beat a newer library action.
- **The fix:** both stacks now compare their steps' own times. `UndoStack` gets `undoAt`, the time of the newest edit, and `redoAt`, the time of the newest undo, stamped in `settle`. Library entries carry `at` and `undoneAt`.
- **Sync:** synced rows never enter `UndoStack`, so a sync is never counted.
- **Tests:** "takes turns … by the steps' own times" and "redoes by who undid last".

### 7. `page_search`

- **Rebuild after a sync:** confirmed. `usePageHits` reads through `useLive` (Dexie liveQuery on `entity = page_blocks`), so a sync that writes page rows reads them again and rebuilds the index.
- **Order:** fixed. Results now go by the sidebar's page order (`rank`), then the body, then tabs by their `sort_key`, then lines. Before, they were sorted by uuid.
- **Frozen blocks:** a block shown on every tab is one line, under its own tab (its `parent_id`). Opening it shows that tab.
- **No HTML:** confirmed. There is no `dangerouslySetInnerHTML`. Lines are text nodes, and the marks come from the CSS Custom Highlight API.
- **Filters popover:** confirmed. `data-shown` (open or chips) keeps the button shown while the portalled popover has the focus. There is a new unit test for it.

## Round 2 verification

- **e2e:** `web_polish.spec.ts` passes 7 of 7 (port 5189).
  - "Tab walks …" starts from a reload and uses only the keyboard:
    - The first stop is the skip link, and the tag list is 1 stop.
    - Tab lands on a card, then on that card's bar.
    - Delete trashes the card, and the focus goes to the next card.
    - The walk visits only that card, then reaches the toast's Undo with 0 body landings.
  - "Skip to library, and the tag list moves with the arrows" checks the main pane in ≤ 15 presses, plus ↓, →, ←, End and Home.
  - "⌘Z undoes …" also asserts that the focus goes to the next card after Delete.
  - The inspector test now waits for the panel to take the focus, which fixes its timing.
  - The ⌘K test leaves the page at the end, which fixed a race with the next test.
- **Unit:** `vitest run src/ui/page src/ui/library` passes in full. The whole web suite gives 2,986 passed, 1 failed and 1 skipped. The failure is the other agent's `no_native_titles` on `NotebookBlock.tsx:268`. `undo.test.tsx` has 15 tests and `page_search.test.ts` has 6.
- **Typecheck:** `tsc` is clean, apart from other agents' files. eslint and prettier pass on my files.
