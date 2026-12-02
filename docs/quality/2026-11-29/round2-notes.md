# Round 2: page text and notebooks (2026-11-29)

Area: `core/page/editor.ts`, `model.ts`, `notebook.ts`, `ui/page/editor/*`, `NotebookBlock.tsx`, `MoveIntoNotebook.tsx`, `ui/notebook/*`, `page_notebook.css`, and the specs `web_page_text`, `web_page_notebook` and `web_notebook`. The items still open after round 1 (`editor.md`, `notebook.md`, `audit.md` AU-9).

All e2e runs used `E2E_PORT=5202` and `E2E_OUT=/private/tmp/claude-501/saver-e2e/r2-notes`, in headless Firefox on the local stack.

## 1. Backspace in an empty nested list item deleted it

**Root cause.** `doMergeText` (`editor.ts`) checked "empty block, with a block above" before "nested list item". An empty nested item therefore took the delete branch and never moved out a level. `editor.md` said a nested item moves out a level first. That was true only for items with text, or with nothing above them.

**Change.** The nested check now runs first. At the start of a nested item, empty or not, Backspace moves it out one level, and the caret stays in it. At the top level, Backspace works as before: an empty item goes in one press, a styled line becomes body text, and body text joins the line above. Each press is one undo step.

**Tests.**
- `vitest:block_order` gains 2 tests (99 in all): an empty item at indent 2 goes 2 → 1 → 0 and is then deleted, with undo; a nested to-do with text moves out and keeps its text and its check. Before the fix, the first one failed (the caret went to "Kitchen", offset 7).
- `vitest:page_text_flow` gains 1 test (22): the real `RichText` and a Backspace keydown on an empty nested item. Before the fix it failed (the block was gone).
- `e2e:web_page_text` gains "Backspace at the start of a nested item moves it out a level first, empty or not" (9 tests in all). Every step is a real key:
  - Enter, Tab, then Backspace on the empty nested item.
  - Two levels down, one Backspace a level, then the empty item goes and the caret ends the line above.
  - Backspace at the start of "Bin!" moves it out and keeps the text.
  - Tab and Shift-Tab move it in and out.
  - Enter continues at the item's depth. Enter in an empty nested item moves it out, then out of the list. One Backspace then takes the empty line.
  - The server row checks `indent: 1`.
  - Before the fix, the first version of this test failed at the first Backspace (9 rows instead of 10).
- Home and End scroll on a Mac instead of moving the caret. The test moves the caret with ArrowLeft and ArrowRight.

**Verified on real data.** On the prod copy (Organization → Notes, 1440 px), at the end of the first bullet under "Mia": Enter, Tab, Backspace. The empty item moved out and stayed (rows +1). A second Backspace deleted it, and the tab's rows were as before.

**How it slipped through.** The nested test used an item with text ("Valves"). The empty-block test used a top-level to-do. No test had an empty nested item with a line above it, the only case where the two rules meet.

**Pattern sweep** (a general early return placed before a more specific rule):
- RichText `enter`: checks the nested item first. Fine.
- RichText `backspace`: its own delete runs only when `mergeText` returns null. Fine.
- `deleteForward`: merges body text only. Fine.
- `doSplitText`: keeps the indent. Fine.
- The notebook editor (Tiptap): a throwaway probe showed that Backspace lifts a nested item out a level, empty or not. Fine.
- No other site found.

## 2. The notebook's "+" moved under the pointer

**Root cause.** "+" sat right after the tabs. A page with no name of its own takes its first line's name (`pageName`) from the saved note. The tab changed from "Untitled" to "Garage plan" when the save landed, about a second after the paste. That widened the tab by about 24 px and pushed "+" right. A click aimed at "+" landed on the tab. The same delay moved every tab after a page that names itself. Picking a tab also made it bold, which widened it by a few px.

**Change** (`NotebookBlock.tsx`, `page_notebook.css`).
- "+" sits at the head's end, after the save line, with "Open full screen" and the page menu. With no page open, those two keep their room (`.pnb-slot`), so "+" never moves. Adding several pages is click, click, click on the same spot.
- While the pointer is on the tabs, a name that changes by itself (a late rename, another device) waits until the pointer leaves. A page added meanwhile is held too. A name typed in place shows at once.
- The open page's tab keeps its weight. Its ink colour and the accent line mark it.

**Tests.**
- `vitest:notebook_block` gains 2 tests (12): "+" is after the spacer and the save line, with the slots kept when no page is open; names are held on pointer enter, a new page is held, a typed name shows, and names are released on pointer leave.
- `e2e:web_page_notebook`, test 2: the pointer rests on "+" while a real ⌘V of Markdown lands and the page renames itself. "+" stays at the same pixel, and a hit test at the pointer finds "+". Test 3 then adds a page by clicking where the pointer rested.
  - Before the fix this failed: "+" moved from (424, 499) to (446, 474). The 25 px in y was the page scrolling for the caret, so the test now puts the notebook at the top of the view first.
- `e2e:web_page_notebook`, new test "tabs stay under the pointer while a page names itself, and when one is picked". An untitled page is moved first with ⌥←. The pointer rests on the second tab during a real paste into the first page, and stays there until the Mac pulls the save. Then:
  - the second tab's box is unchanged, and a click there opens it;
  - its width is unchanged once picked;
  - off the tabs, the first page shows its new name.
  - With only the "+" fix in the build, this failed (the second tab moved).
- 8 of 8 tests pass.

**Verified on real data.** "Move 42 lines into a notebook" on the prod copy made 6 pages: Mia · Rags & Laundry · Organization / Mindset · Active / Inactive System (Proje… · Under the Sink · Pantry. "+" sits at the head's end. A real click on the second tab opened it, and its left edge and width did not change. At 390 px the head fits, the tabs scroll and "+" stays in place. Shots: `/private/tmp/claude-501/saver-e2e/r2-notes-shots/prod/2a-moved-notebook-1440.png`, `2b-second-page-1440.png`, `2c-moved-notebook-390.png`.

**How it slipped through.** The tests clicked "+" with `page.click`, which aims at wherever "+" is at the moment of the click. A move between aiming and clicking can't show that way. The rename was checked (the tab's text), but not its effect on the controls beside it. The journeys worked around it by waiting.

**Pattern sweep** (a control placed after content whose width changes by itself):
- Notebook "+": fixed.
- Notebook tabs after a page that renames itself late: fixed.
- The picked tab's bold: fixed.
- The notebook's save line: it sits left of the end cluster and the spacer takes up its width, so nothing moves.
- Page tabs bar (`TabsBar.tsx`), checked:
  - Tab names change only when typed in place or by another device.
  - "+" follows the tabs.
  - The tab on show grows 21 px for its "…" (`data-menu-room`). That happens on the click itself, and the clicked tab still covers the pointer.
  - Left as it is, and listed: another device renaming or adding a tab, and the derived Overview and Cards tabs appearing or hiding, move "+" and the later tabs. These are rare. Fixing them means moving "+" off the end of the tabs, which is a design call.

## 3. A toast with Undo stayed after ⌘Z undid its step

**Root cause.** A toast was tied to its step only by the moment it was shown. Nothing told it when the step was undone another way. There were three forms:
- **Page edits** (the page editor's history): "Move into notebook" toasted with no Undo and kept saying "Moved…" after ⌘Z. A notebook page's "Deleted" toast kept its Undo after ⌘Z, and that Undo then did nothing. "Remove from page" and "Feature on" had the same problem.
- **Library steps** (`offerUndo`): an action given no `key` kept its toast after ⌘Z. "Undone: …" appeared beside it, and its Undo did nothing. Archive from a card's menu and E were the visible cases.
- **Undo that only the toast offered** (stack drop, the batch bar's Stack, Move to a subcollection): these were on no stack, so ⌘Z undid an older step instead.

**Change.** The rule now lives in one place for each stack:
- **Page edits.** `UndoStack.watch(tag, fn)` in `editor.ts` tells a tagged edit's watchers when it is undone or redone, by any path: ⌘Z, the page's buttons, or the toast. The watchers live on the history entry and go when it goes. The new `ui/page/undo_toast.ts` (`undoTag`, `offerPageUndo`) shows the toast with Undo. When the step is undone, the toast says so in its place ("Undone: …", or the caller's text, such as "Restored “Day two”"), with no Undo left. When it is redone, the toast offers Undo again. An edit that changed nothing shows its message alone.
  - Used by "Move into notebook" (which now offers Undo; `moveTextIntoNotebook` takes a tag), a notebook page's delete, "Remove from page" and "Feature on".
- **Library steps.** `offerUndo` (`undo.ts`, 3 lines) gives every toast a key, so the undo's toast replaces the action's.
- **Toast-only Undo.** `useStackDropTarget` (×2), the batch bar's Stack and `move_into.ts` now use `offerUndo`. ⌘Z takes the same step, and the toast says when it is undone.

**Tests.**
- `vitest:page_undo_toast` (new, 4): ⌘Z, then ⇧⌘Z, then the toast's Undo, with a real `PageEditor` and a real `moveTextIntoNotebook`. A page delete undone by ⌘Z, after which its toast's Undo does nothing. An older edit taken by its toast from under newer ones. An edit that changed nothing.
- `vitest:undo` gains 1 test (16): keyless toasts get distinct keys, and the undo and redo toasts replace them. It failed before the change.
- `vitest:move_into` gains 1 test (5): ⌘Z on the library stack undoes the move, and the toast says the items are back in its place. This is a regression test, written with the change.
- `vitest:notebook_block_flow` (2): its fake page editor now has a history.
- `e2e:web_page_notebook`, test 6: after ⌘Z of "Move into notebook", the toast reads "Undone: Moved 3 lines into a new notebook" with no Undo, and the old toast is gone (the test waits out its fade). Before the change this failed (nothing said it was undone). The toast had offered Undo before ⌘Z.
- `e2e:web_page_notebook`, test 3: the delete toast's Undo is now a real click (it was a JS `click()`), and the toast then reads "Restored “Day two”". A second delete is undone with ⌘Z, and the toast reads "Restored “Day two”" with no "Deleted" toast left.

**Verified on real data.** On the prod copy, "Moved 42 lines into 6 pages" offered Undo. After ⌘Z outside the text, all 42 lines were back in order and the toast read "Undone: Moved 42 lines into 6 pages", with no Undo. Shot: `/private/tmp/claude-501/saver-e2e/r2-notes-shots/prod/3-move-undone-1440.png`.

**How it slipped through.** Tests checked the toast's Undo and ⌘Z separately, and never looked at the toast after ⌘Z. The library test that pressed ⌘Z used an action with a key, so the keyless case never ran. The toast-only Undos were on no stack, so no test tied them to ⌘Z.

**Pattern sweep: every toast with an action in the web app.**
- `offerUndo`, 17 sites: `useCapture`, `collection_moves`, `CardHoverBar` ×3, `read.ts`, `TagsField` ×2, `SmartRuleDialog`, `StackSheet` ×2, `trash.ts`, `shortcuts.ts` ×3, `ItemContextMenu`, `rename.ts`, `useCollectionDropTarget`. All fixed by the key in `offerUndo`.
- Page edits, 4 sites: `NotebookBlock` delete, `MoveIntoNotebook`, `LinkMenu` ×2. Fixed with `offerPageUndo`.
- Toast-only Undo, 4 sites: `useStackDropTarget` ×2, `BatchBar` Stack, `move_into.ts`. Fixed, now on `offerUndo`.
- Not Undo, nothing to do: `AuctionAlerts` (Open or Show), `BenchDialog` (Open), and the paste-truncation notices.
- Open: `headerTarget.tsx` "Set as the header" is a page edit (`attachPageMedia`) that ⌘Z undoes, and its toast stays. A fix means tagging `copyAsHeader` in `page_effects.ts` and the editor's `attachPageMedia` (the effects area).
- Open: a step undone by hand (say, unarchived from the menu) leaves its old toast until it times out. Its Undo then finds the rows changed and does nothing.

## 4. AU-9: a note whose first line is a heading opened with an empty "Untitled" title

**Root cause.** The sheet's `TitleField` (`Notebook.tsx`) showed for every note, with "Untitled" as its placeholder. A captured note has no title, and its heading is its first line, so the empty field sat above the real title.

**Change.** A note with no title of its own whose first line is a heading opens without the title field: the heading is the title. A note with a title still shows it. A note without a heading still gets the empty field to name it. The check runs when the note opens, so typing "# " into an untitled note doesn't make the field jump away.

**Tests.**
- `vitest:notebook_editor` gains 4 tests (38): a heading first line (h1 and h2) shows no field; an own title shows, heading or not; no heading gives the empty field; the field stays while a heading is typed. Before the change the first one failed (the field was there).
- `e2e:web_notebook` gains "a note whose first line is a heading opens with that heading as its title (AU-9)". At 1440 and 390 px, a real double-click opens the note: no title field, no "Untitled", and the first block is the h1 "Groceries". On the build without the change it failed (`title: true`). Shots: `/private/tmp/claude-501/saver-e2e/r2-notes-shots/au9-1440.png` and `au9-390.png`.

**Real data.** The prod copy has no untitled note that starts with a heading (0 found). It was checked on seeded data only.

**How it slipped through.** The notebook tests used "Packing list", which has a title. The capture tests never opened the note.

**Pattern sweep** (a name taken from the content is ignored when the item has no title):
- The notebook block's tabs use `pageName` (title, else first line). Fine.
- Listed, not my area:
  - `ui/library/Card.tsx:260`: an untitled note's card is labelled "Note" for screen readers.
  - `ui/library/Overlay.tsx:548`: the details column's title placeholder is "Note". It shows in `au9-1440.png`.
  - `ui/library/organize/ItemDock.tsx:118`: title, else the type.

## 5. `web_notebook` built a paste by hand

**Change.** The run now sets Firefox's async-clipboard test prefs. The test puts a PNG on the system clipboard (`navigator.clipboard.write`) and pastes it with a real ⌘V (Ctrl+V elsewhere). The caret gets there by a real click in the note below the sketch, because focus leaves the note when the sketch pad closes. `caretAtEnd` was a DOM selection; it is now a real click after the note's last line. A real Escape closes the overlay before the reload, because the round-2 harness refuses to click a covered card. All assertions are kept: the body matches byte for byte, then the sketch line, then the photo line, and a reload keeps everything. 2 of 2 tests pass.

## Runs

- Unit, the 13 files I touched or that cover what I changed: 324 of 324 pass (`block_order` 99, `page_text_flow` 22, `notebook_block` 12, `notebook_block_flow` 2, `page_undo_toast` 4, `undo` 16, `move_into` 5, `notebook_editor` 38, `page_notebook` 16, `page_editor` 47, `rich_text` 30, `notebook_paste` 32, `notebook_one_editor` 1).
- The whole web unit suite: 3,112 pass and 3 fail, none in my changes:
  - `e2e_gestures` flags another agent's scratch file, `zz_r2_old_helpers.ts`.
  - `stack_drag_out` "a press on a toast’s Undo is no press outside" is the stacks agent's work in progress.
  - `block_order` "thousands of pasted blocks" went over its 20 s budget under the full suite and the other agents' load. It passes alone in 4.6 s, and I didn't touch `addBlocks`.
- e2e on a fresh build: see the last line.
- `tsc --noEmit -p web`: no errors in my files. The 2 errors left are in `e2e_gestures.test.ts` and `item_layouts.test.ts`, other agents' files. `eslint` (with the new `real-gestures` rule) and `prettier --check` pass on every file I changed.
- The prod-copy journey (a scratch spec, deleted; copy at `/private/tmp/claude-501/saver-e2e/zz_r2_notes.spec.ts.txt`) passed 3 of 3, with real keys, pointer and ⌘Z, at 1440 and 390 px, dark.
  - Its side effects: the 6 pages it made are in Trash after ⌘Z (as in earlier rounds), and the Backspace check left one deleted block row.
  - Light theme was not shot.

## Files

- New: `web/src/ui/page/undo_toast.ts` and `undo_toast.test.ts`.
- Changed in my area:
  - `core/page/editor.ts`, `core/page/notebook.ts`
  - `ui/page/blocks/NotebookBlock.tsx`, `ui/page/MoveIntoNotebook.tsx`, `ui/notebook/Notebook.tsx`
  - `styles/page_notebook.css`
  - tests: `block_order`, `page_text_flow`, `notebook_block`, `notebook_block_flow`, `notebook_editor`
  - specs: `web_page_text`, `web_page_notebook`, `web_notebook`
- Changed for the toast sweep, small edits:
  - `ui/library/undo.ts` (shared), `undo.test.tsx`
  - `ui/page/LinkMenu.tsx`, `ui/page/move_into.ts`, `move_into.test.ts`
  - `ui/library/drag/useStackDropTarget.ts`, `ui/library/organize/BatchBar.tsx`
- No migration and no new strings.

E2E result, fresh build (`E2E_PORT=5202`): `web_page_text` (9), `web_page_notebook` (8) and `web_notebook` (2), plus `web_page_drag`, `web_featured_links` and `web_stacks`, which drive the toast sites I changed outside my area. 6 of 6 specs, 36 of 36 tests passed.

## Review fixes (2026-11-29 to 2026-12-01)

Two reviews read this report: the workflow review (8 findings) and `round2-notes-review.md` (7 findings, most of them the same). The coordinator added four items. A usage limit stopped the first pass halfway; this section covers the whole scope. All e2e runs used `E2E_PORT=5282` and `E2E_OUT=/private/tmp/claude-501/saver-e2e/r2-notes-apply-b`, in headless Firefox on the local stack. Logs are in `/private/tmp/claude-501/saver-e2e/r2-notes-apply-b-logs/`.

### R1. Typing just before a reload or a closed tab was lost (coordinator; review b, finding 1)

**Root cause.** Firefox drops an IndexedDB write started as the page goes. A page line saved 400 ms after the last key (`RichText`), a note and its title 450 ms after (`NoteSaver`). `RichText` flushed on `pagehide`, but through IndexedDB, so it saved nothing. The notebook had no `pagehide` handler at all, and a reload doesn't unmount React. A save still running when the page went was lost too.

**Change.** The drafts' own rescue is reused, as the capture bar and the board do. Nothing new stores anything.
- New `ui/page/editor/typing_rescue.ts`. Each editor registers what it has not stored yet (`watchTyping`). As the page goes, `keepTyping` writes every waiting edit to localStorage at once, through `QuickNoteDraft` (`data/drafts.ts` `rescue()`), keyed `typing`.
- Each edit carries the text it was typed on (`from`): the stored text the editor knew, and the texts it handed to save since. That is its base.
- On the next load, `load()` takes the rescue back, one sync runs so the server's edits from elsewhere are here, and each edit is checked against the row as it is now:
  - a line or a title still holding its base takes the typing; one changed since keeps the other device's text (`changed`);
  - a note still holding its base takes the typing as its next version (`editNote`);
  - a note changed since gets the typing as a second version, grown from its base. The note then shows both, to keep one or combine them. It is never dropped;
  - a row deleted since is left (`gone`); one that has the typing already is left (`stored`).
- Then the rescue is forgotten. If the page goes again before that, it is kept again. Sign Out forgets it with the other drafts (same prefix).
- Wired in `RichText` (dirty or a write in flight), `Notebook` (the note and its title field; every variant: the overlay's sheet, the details note, a collection page's notebook page) and `SignedIn` (starts `keepTyping`). `NoteSaver` gained `unsaved()` and `sent`.
- The base is the text, compared as stored docs (`sameDoc`), not a version number. A page line has no version of its own on the client, and a text match also accepts an earlier save of the same editor that landed.

**Tests.**
- `vitest:typing_rescue` (new, 9): back on the next load (a line, a note, a title), with the line's other props kept and the note as one version; nothing kept when nothing waits; nothing written when the save had landed; written over an earlier save of the same editor; never over a line or a title changed elsewhere; a note changed elsewhere becomes a second version whose parent is the base; deleted rows left; kept again if the page goes during the take-back; bad rescues refused.
- `vitest:note_saver` (new, 2): what is not stored yet, waiting, being written or failed, and what was sent. It failed before (`unsaved` was not there).
- `e2e:web_text_reload` (new, 5). Real click at the end of the text, real keys, then at once `page.reload()` or `page.close()`:
  - a page line, reloaded at 0 ms and at 450 ms (the save on its way); back once, not twice;
  - a closed tab; then a closed tab whose line the Mac changed meanwhile, which keeps the Mac's text, on screen and on the server;
  - a collection page's notebook page;
  - a note in the overlay, then its title;
  - a note the Mac changed while the tab was closed shows both versions.
  - On the build without the wiring all 5 failed, each at the typed text missing (`reload-before.txt`). They pass now.

**How it slipped through.** No test reloaded inside the save delay. RichText's comment "A page closed or hidden while typing still writes" was never run with a reload.

**Sweep** (a write started as the page goes, in IndexedDB):
- Fixed: page lines, notes, note titles.
- Already rescued: the capture bar, Report a problem, the board.
- Not my area, listed: `prefs/synced.ts` (300 ms, flushed on `pagehide` by `SignedIn`) and `IconPicker` (a 300 ms flush). Fields that save on Enter or blur (the overlay's title, a collection's title, tab and page names, tags) lose an unfinished name on a reload, as Escape would. Left as they are.

### R2. ⌘Z right after "Move into notebook" did nothing (workflow finding 1, review b finding 2)

**Root cause.** Three faults, each found under the last.
1. The move leaves the caret in the new page. The collection page's ⌘Z skipped every key pressed in an editable field, and the page's notebook editor had nothing of its own to undo.
2. ProseMirror prevents the default of ⌘B, ⌘I, ⌘Y and ⌘Z in its text whether or not anything undid (`captureKeyDown` keeps the browser's own undo out). So "the editor left the key alone" can't be read from `defaultPrevented`. The first fix did that and passed in jsdom, whose `fireEvent` sent no key code; the real ⌘Z in the e2e still did nothing. A diagnostic wrapped `preventDefault` and caught ProseMirror's keydown handler with an empty history (0 events).
3. The page's text often reaches its editor after the editor opens. `Notebook.tsx` showed text from the store with a plain `setContent`, which went into the editor's own history. ⌘Z there "undid" that load: nothing visible after a move, but after another device's change it put the old text back and saved it. `RichText` already marks a remote doc `addToHistory: false`; the notebook didn't.

**Change.**
- `undo.ts`: `handOnUndoKey(e)` marks a ⌘Z or ⇧⌘Z as handed on. `LibraryUndo.takes` and `CollectionPage`'s ⌘Z read the mark, not `defaultPrevented`, and take a handed key wherever it was pressed.
- `Notebook.tsx`: a collection page's notebook editor (`embed`) hands the key on when its own history has no step in that direction (`undoDepth`, `redoDepth`). An editor with a step keeps the key. The overlay's sheet and the details note hand nothing on.
- `Notebook.tsx`: text from the store is no step of the editor's own (`addToHistory: false`).

**Tests.**
- `vitest:notebook_editor` +3: hands on a key it has no step for and keeps one it undoes; text from the store is no step; the sheet and the details note hand nothing on. They send the key as the browser does, with its key code, so ProseMirror's guard runs. Each failed first (the mark was missing; before the store fix, the key undid the load).
- `vitest:undo` +1 (a handed key is taken though prevented), `vitest:page_view` +1 (the page takes a handed key, not a kept one).
- `e2e:web_page_notebook`, test 6, now with the pointer: a click on "•••", the pointer onto "Move 3 lines into a notebook", a click on "New notebook". The test checks the focus is in the new page, then presses a real ⌘Z there, with no `blur()`. The lines come back, the page goes, and the toast reads "Undone: …" with no Undo. It failed with the attribute fix and with the store fix alone; it passes now. Test 3's ⌘Z after a page delete also runs where the focus is.

**How it slipped through.** Every ⌘Z in the specs and the prod-copy journey ran a JS `blur()` first. The unit tests sent the key without its key code, so ProseMirror's guard never ran.

**Sweep.**
- `setContent` from the store: `Notebook.tsx` (fixed) and `RichText` (already right). No other site.
- Editors that use ⌘Z for their own history and keep it: the page's lines (`RichText`, which hands the page its undo itself), the board and the sketch pad. Left as they are.

### R3. A double-click on a note card selected and lost text (workflow finding 2)

**Root cause.** A card opens its overlay on its first click. The second click of a double-click landed in the note just drawn under the pointer: the browser selected the word there, and the next key replaced it and saved. The overlay already ignored that click on its veil (a 400 ms guard), but nothing guarded what it shows.

**Change.** New `ui/kit/opening_click.ts` (`useEatOpeningClicks`), used by the overlay. It eats the rest of the click run that opened it: presses whose click count says they began before it opened (2 and up), until the pointer goes down anew, for at most a second. A prevented mousedown neither moves the focus nor selects. The overlay's own double clicks select as ever, and a keyboard click (count 0) is left alone.

**Tests.**
- `vitest:opening_click` (new, 3).
- `e2e:web_notebook` new test: a real double-click on a note card at 1440. Nothing is selected, no press of that run reaches the overlay, and a key typed then loses no word, on screen and as the Mac pulls it. On the build without the hook it failed: "glue" was selected.

**Sweep** (a single click opens a surface under the pointer). Every card, tile, list row and film frame opens the same overlay, so one place covers them. Listed, not changed: a collection card on Home is a link, so a double-click could land on the collection page it opens (on a line or the title). A seeded e2e can't show it, because puppeteer's double click lands before the page draws. The stack sheet (stacks area) is the same kind.

### R4. AU-9 fixed only on the surface it named (workflow finding 3, review b finding 6, coordinator item 4)

**Change.**
- New `itemLabel` (`core/page/notebook.ts`): the title as shown, else, for a note, its first line without Markdown (`pageName`).
- The overlay's name for screen readers ("Item" before), the title's placeholder in the details column ("Note") and its read-only form in Trash, and a note card's label ("Note") use it.
- The sheet's title field now follows the note. It comes back, and stays, once the note has a title of its own (given on another device too), or when the text is left with its first line no longer a heading. It still doesn't jump away while a heading is typed.

**Rejected:** `ItemDock.tsx:118` is the download's file name. A note never gets a Download (`primaryAction` returns none for notes), so it never shows for a note.

**Tests.** `vitest:overlay_dock` +1 (17), `vitest:note_snippet` +1 (9), `vitest:notebook_editor` +3 (a title from another device; the field back once the heading is gone and the text left; still hidden with the heading first). Each failed before ("Item", "Note", the field missing).

### R5. The AU-9 e2e was flaky (review b finding 3, coordinator item 2)

**Cause.** The test double-clicked the card's centre right after moving there. A small card's hover bar shows under the pointer a moment after it arrives and covers that centre, so the click landed on the bar, or not, by timing. That is why `openCard` aims around the bar.

**Change.** The test aims as `openCard` does: the harness waits for the card to stop moving and picks a point off its controls (`CARD_CONTROLS`, now exported). With R3 the second click no longer lands in the note either.

**Runs.** On the final build `web_notebook` passed 4 runs in a row (3 of 3 each), with the AU-9 test and the double-click test. Four passing runs don't prove the flake is gone, but its cause is removed.

### R6. Hand-built input left in this area's specs (review b findings 2 and 5, workflow finding 8a, coordinator item 3)

- `web_page_notebook` test 2: a real click in the page before ⌘V (was `page.focus`).
- Test 3: a real click on the tab before ⌥← (was `page.focus`); ⌘Z with no `blur()`.
- Test 6: the block menu by pointer (was `page.focus` and Enter); ⌘Z with no `blur()`.
- `caretAfterText`: a real click on the last letter's right half, then a check that the caret is right after the text (was a DOM selection).
- `web_page_text` `openTab`: a real click on the tab (was `click()` from JS). The coordinator's "page.focus before ⌘V" was in `web_page_notebook` test 2; `web_page_text` had none.
- `web_notebook`: a real click on the sheet's label before Escape (was `blur()`).

### R7. An emptied page name kept showing the old one (workflow finding 5)

**Root cause.** The tab-name hold set a typed name only when it was not empty.

**Change.** Emptied, a tab shows at once what the page then goes by: its first line, else "Untitled" (`NotebookTab.untitled`). The next rename starts from it.

**Test.** `vitest:notebook_block` +1 (13). It failed before (`['Packing', 'Days']`).

### R8. Library steps on the ⌘Z stack (workflow findings 4, 6 and 8b)

Done with a helper agent, on unit tests (no e2e: a native HTML5 drop can't run headless). Each new test failed before its change.

**A. Four steps on the ⌘Z stack didn't check the rows** (workflow finding 6, review b finding 4).
- The stack drop (both branches), the batch bar's Stack and `move_into` went on `offerUndo` in round 2 with no `stillDone` or `stillUndone`. A ⌘Z much later took cards out of whatever stack they were in by then, or put an item back in a collection another device had moved it out of.
- Also found: the drop's undo took out cards that were in the stack before the drop. "Added 2 items" for one new card, and the undo broke up a stack of two.
- Change: the drop adds and undoes only the cards it added (`takeOut`), with redo and both checks. Making a stack (the drop, the batch bar, the grid's menu) goes through `offerStackMade` (new `stacks/stack_undo.ts`): undo takes out only the cards it stacked, while they are still in it. It has no redo: the undo deletes the stack's row, and nothing makes a deleted stack live again. `move_into` checks the memberships both ways, with a new `memberHolds` in `undo.ts` (beside `tagHolds`).
- Tests: `vitest:stack_drop_undo` (new, 3), `vitest:batch_bar` +1, `vitest:move_into` +1 (6).

**B. Actions with no Undo at all, which ⌘Z skipped** (workflow finding 8b).
- The grid menu's Archive and the overlay dock's Favorite, Archive and Pin called `act()` and pushed no step, so a ⌘Z right after them undid an older, unrelated step.
- Change: new `organize/undoable.ts` (`flagWithUndo`, as the F, E and P keys do it; `collectWithUndo`; `tagWithUndo`) and `takeOutOfStacks`. Used by the dock (Favorite, Archive, Pin), the grid menu (Archive, Favorite, Pin, Add to collection, Remove from stack, Create stack), the batch bar (Favorite, Pin, Archive, Move to Trash, Add to collection, Remove from stacks, Tag) and a collection chip's remove (`CollectionsField`).
- Tests: `vitest:item_dock` +5 (20), `vitest:item_context_menu` +4 (10), `vitest:batch_bar` +2 (12), `vitest:item_chips` +1 (8). They use the real Organizer and Stacker on an offline account (new `src/test/library_app.ts`).
- Same mistake, left (not this change's files, or a product call): Restore in the Trash view has no Undo (should Restore offer Undo?); the hover bar's collection toggle; Home's Unpin button; the note pass's "Add to …?" chip; the stack sheet's "Set as cover"; the sidebar's Move up and Move down. Delete now and Empty Trash ask first and can't be undone, which is right.

**C. A library step undone by hand or by another device** (workflow finding 4).
- `undoEntry` dropped a step whose rows had changed without a word: the old toast kept its Undo, and a press did nothing.
- Change: the toast now says "Changed since, so nothing to undo" in its place (new string `undo.changed`), from its Undo or from ⌘Z.
- Tests: `vitest:undo` +1, and one test changed from "without a word" to "and says so" (18).
- Left open: the toast doesn't change by itself the moment the rows change while it shows. The stack doesn't know which toasts still show, and a check on every library change could race an undo in flight. A ⇧⌘Z that finds its rows changed is still dropped without a word.

### R9. Notes and trade-offs, not changed

- Workflow finding 7: right. The prod-copy shots for item 1 (`1a-nested-empty-1440.png`, `1b-outdented-1440.png`) are the same file and don't show the item, because the script pressed End. Item 1's claim on real data rests on the row count only; the seeded e2e checks the row's indent. Not run again on the prod copy, to avoid more changed rows there.
- Workflow finding 8c: moving the notebook's "+" to the head's far end is a design change. It keeps "+" from moving, but it is no longer beside the tabs. The user may want a say, as for the page tabs bar.
- Review b, notes: the open notebook tab is no longer bold, and while the pointer rests on the tabs a page's tab keeps its old name, even while its heading is typed below. Both are kept for now; the user may want a say.

### Still open

- R8 C: a library toast doesn't change by itself when its rows change while it shows; a ⇧⌘Z that finds its rows changed says nothing.
- R8 B: the same-mistake undo sites listed there, and whether Restore should offer Undo.
- R3: a double-click on a Home collection card, and the stack sheet.
- R1: `prefs/synced.ts` and `IconPicker` write late too (not my area).
- From round 2: "Set as the header" (`headerTarget.tsx`) still keeps its toast after ⌘Z; the page tabs bar's remote renames still move "+".
- R9: the design calls for the user.

### Runs

- Unit, the 15 files changed or added in this pass: 198 of 198 (`typing_rescue` 9, `note_saver` 2, `opening_click` 3, `notebook_editor` 44, `undo` 18, `page_view` 24, `notebook_block` 13, `overlay_dock` 17, `note_snippet` 9, `move_into` 6, `stack_drop_undo` 3, `batch_bar` 12, `item_context_menu` 10, `item_dock` 20, `item_chips` 8).
- Unit, the wider areas (`src/core/page`, `src/ui/notebook`, `src/ui/page/editor`, `src/ui/page/blocks`, `src/ui/library/organize`, `drag`, `stacks`, `src/messages` and the files above): 1,024 of 1,026 on a machine at load 50 to 73. Both failures were time limits: `page_view` passes alone, and `block_order` "thousands of pasted blocks" took 32.6 s against its 20 s budget (it took 4.6 s alone in round 2; nothing in this pass touches `core/page/editor.ts`).
- e2e, fresh build: `web_text_reload` (5), `web_notebook` (3), `web_page_notebook` (8), `web_page_text` (9), and `web_page_drag`, `web_featured_links` and `web_stacks`, which drive the undo sites changed: 41 of 42. The failure was `web_page_notebook` test 7 clicking "+" at a point measured in test 2, which test 6's pointer moves had scrolled away. It now measures "+" again; on the same build `web_page_notebook` then passed 8 of 8 and `web_notebook` 3 of 3, three times.
- Before the fixes, on the earlier build: `web_text_reload` 0 of 5 (`reload-before.txt`); the double-click test failed with "glue" selected (`specs-before-guard.txt`).
- One run hit `57014` (a statement timeout in the local database) during sign-in and ran nothing; it was run again.
- `tsc --noEmit -p web`: no errors. `eslint` and `prettier --check`: clean on all 41 files changed.
- Not done: the prod copy (R1 to R3 don't depend on the data, and runs there leave rows behind), the light theme, and the whole web unit suite.

### Files

- New: `ui/page/editor/typing_rescue.ts` and its test, `ui/library/organize/note_saver.test.ts`, `ui/kit/opening_click.ts` and its test, `e2e/web_text_reload.spec.ts`.
- New (helper agent): `ui/library/organize/undoable.ts`, `ui/library/stacks/stack_undo.ts`, `src/test/library_app.ts`, `ui/library/drag/stack_drop_undo.test.tsx`.
- Changed in my area: `ui/notebook/Notebook.tsx`, `ui/page/editor/RichText.tsx`, `ui/page/blocks/NotebookBlock.tsx`, `core/page/notebook.ts`; tests `notebook_editor`, `notebook_block`, `page_view`; specs `web_page_notebook`, `web_page_text`, `web_notebook`.
- Changed, shared, small edits: `ui/library/undo.ts` (the hand-on mark; the helper agent's `changed` and `memberHolds`), `ui/page/CollectionPage.tsx`, `ui/app/SignedIn.tsx` (starts `keepTyping`), `ui/library/organize/note_saver.ts`, `ui/library/Overlay.tsx`, `ui/library/Card.tsx`, `e2e/harness.ts` (`CARD_CONTROLS` exported), `messages/en.json` (`undo.changed`); tests `undo`, `overlay_dock`, `note_snippet`.
- Changed by the helper agent: `ui/page/move_into.ts`, `ui/library/drag/useStackDropTarget.ts`, `ui/library/organize/BatchBar.tsx`, `ItemContextMenu.tsx`, `ItemDock.tsx`, `CollectionsField.tsx`; tests `move_into`, `batch_bar`, `item_context_menu`, `item_dock`, `item_chips`.
- `data/drafts.ts` is used as it is (re-read; the board agent shares it). No migration.

### R10. Lines on one sort key came back reversed after "Move into notebook" and ⌘Z (coordinator, journey 6b)

Found by the harness agent's journeys: `e2e:web_journeys` 6b on the seed tab "Shelf ideas". The user's real "Bottom Closet" tab has 8 bullets on one key.

**Root cause** (their diagnosis, checked).
- Blocks are not restored (02 §7): an undone delete writes the block again under a new id (`apply`, `this.newId()`, increasing).
- Tied keys show in id order (`byKeyThenId`).
- `moveTextIntoNotebook` deletes each line in its own step, and an undo runs the steps in reverse. So the last line came back first, under the lowest new id, and the tie showed reversed.
- Worse than reversal: after a partial delete, the lines brought back sorted after the tied lines that stayed. Giving the new ids in the old ids' order would not have fixed that.
- A fix-up by key after the undo was tried and dropped. It rewrote a surviving line's key, which the redo left in place, so the next undo misplaced lines again (the property test caught it).

**Change** (`core/page/editor.ts`).
- A deleted block's inverse records the siblings it sat between at that moment: `at: { after, before }`, with blocks deleted earlier in the same edit already gone.
- Brought back, it goes right after the sibling that was before it (resolved through the alias), else right before the one after. Only it gets a key, and inside a tie also the tie's later blocks, through the same `plan()` that inserts use.
- The placing waits until all of the undo's ops have run (`applyAll`). The same undo puts back keys its edit wrote to those siblings: inserting the notebook inside the tie had rewritten the tie's later keys.
- The blocks go back in the order they were brought back (last deleted first). Each one's sibling has then either never left or is placed already, so the whole order is rebuilt as it was. This holds whatever keys tie or were rewritten since.
- `undo`, `redo` and the toast's `undoTagged` all go through `applyAll`.

**Sweep** (every path that brings blocks back or puts keys back).
- Undo of a multi-block delete, and of "Move into notebook": fixed.
- Undo of a move: the block keeps its id and gets its old key and parent back, so its place in a tie holds. Covered by the property test.
- Redo: replays the edit's own steps. An add's keys were made distinct when it was made, and the tie's rewritten keys are replayed with it. Covered.
- The toast's Undo (`undoTagged`): same path. Covered.
- Trash restore: blocks are never restored. A notebook's pages are items that keep their ids, and their order is their places' keys. Nothing to fix.
- Not changed: board nodes (their order is the board's), cover media (no order), and an add on a deleted computed id (a forward edit, placed by `plan`).

**Tests.**
- `vitest:block_order` +30 (129), property-style, seeded random pages. Each has a tab and the body, with runs of 1 to 4 lines on one key.
  - 24 cases: a multi-block delete, a move between the tab and the body, or "Move into notebook" of a random subset, taken in a random order. Then undo, redo and undo; the order shown matches each time. Every other notebook case is undone by its toast's Undo.
  - 6 cases: a delete, then lines into a notebook, undone twice and redone twice.
  - Before the fix, 10 of the first 12 delete and notebook cases failed. One showed "b1, b2" after "b3, b4" on one key. The move cases passed: a move keeps ids.
- `e2e:web_journeys` 6b in seed mode: it passes on a fresh build (`ties-journey-6b.txt`; the other 11 journeys skipped by the filter). It failed before the fix, as the harness agent found. The prod copy was not used.
- On the same build, this area's specs pass: `web_page_text` 9, `web_page_notebook` 8, `web_notebook` 3, `web_text_reload` 5 (25 of 25).
- Unit: `src/core/page`, `src/ui/notebook`, `src/ui/page/editor`, `src/ui/page/blocks`, `page_view` and `undo_toast`, 816 of 816 in 36 files. `tsc --noEmit` has no errors; `eslint` and `prettier --check` pass on `editor.ts` and `block_order.test.ts`.
