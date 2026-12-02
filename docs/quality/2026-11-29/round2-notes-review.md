# Round 2 review: page text and notebooks (2026-11-29)

An independent review of `round2-notes.md`. I changed no product code or tests. My scratch specs and their logs are in `/private/tmp/claude-501/saver-e2e/r2-notes-review/b/` (`zz_review.spec.ts.txt`, `zz_au9.spec.ts.txt`, `log-3.json`, `log-5.json`, `run.txt`, PNGs).

My runs used `E2E_PORT=5292` and `E2E_OUT=/private/tmp/claude-501/saver-e2e/r2-notes-review/b/dist`, not 5212. Another agent was running e2e on 5212 with my `E2E_OUT` (its `run1.log` and `mut/` are in the same folder). Its `--emptyOutDir` rebuild wiped my build in the middle of my first run. I told the coordinator.

Findings, most severe first.

## 1. HIGH: what is typed just before a reload or a tab close is lost (page text and notes)

The coordinator added this one; the search-capture agent found the cause. I reproduced it myself with real gestures: a real click, real keys, then `page.reload()`, a real navigation that fires `pagehide`.

**Evidence** (headless Firefox, seeded data):

| Where                              | Typed          | Reload after the last key | On screen before         | After reload | On the server / the Mac |
| ---------------------------------- | -------------- | ------------------------- | ------------------------ | ------------ | ----------------------- |
| Page text line                     | " fastzero"    | 171 ms                    | "Alpha line fastzero"    | "Alpha line" | "Alpha line"            |
| Page text line                     | " fastquarter" | 430 ms                    | "Alpha line fastquarter" | "Alpha line" | "Alpha line"            |
| Page text line (control)           | " slowcontrol" | 1,678 ms                  | kept                     | kept         | kept                    |
| Notebook page on a collection page | " nbzero"      | 182 ms                    | shown                    | lost         | lost                    |
| Notebook page on a collection page | " nbthree"     | 489 ms                    | shown                    | lost         | lost                    |
| Library note in the overlay        | " ovzero"      | 205 ms                    | shown                    | lost         | lost                    |
| Library note in the overlay        | " ovthree"     | 501 ms                    | shown                    | lost         | lost                    |

Logs: `log-5.json` (page text), `run.txt` (notebook block), `log-3.json` (overlay note).

Typing at 430, 489 and 501 ms was lost too, though the save timer (400 or 450 ms) had already fired. A save that is still running when the page goes is lost as well, so the risk window is the save delay plus the time the write takes.

**Cause.** In Firefox, an IndexedDB (Dexie) write started in `pagehide` is dropped on a reload or close. Only localStorage survives.

- `web/src/ui/page/editor/RichText.tsx`: `SAVE_DELAY_MS` is 400 (line 70). `flush` on `pagehide` and `visibilitychange` (lines 339-347) writes through Dexie, so it saves nothing.
- `web/src/ui/notebook/Notebook.tsx` `NoteSaver`, 450 ms (`note_saver.ts`): it flushes only on unmount and blur (lines 229-235) and has no `pagehide` handler. A reload doesn't unmount React, so nothing runs at all.

**Same pattern, not run:**

- `Notebook.tsx:666`, the title field's own `NoteSaver`.
- `prefs/synced.ts:298` (300 ms), flushed on `pagehide` by `SignedIn.tsx:153`.
- `CaptureBar`, `ReportProblem` and the board are already rescued through `data/drafts.ts` (see `round2-board.md`, item 5).

**Fix direction.** Reuse the localStorage rescue that `data/drafts.ts` `rescue()`/`load()` already has (`vitest:draft_rescue`); don't write a second helper.

- On `pagehide`, write the pending edit to localStorage at once: the block id or item id, the text, and its base version (the block's `block_props.doc` field version, or the note's head revision).
- On the next load, apply it only if the row still has that base. A newer version from another device must win. For a note, a stale base becomes a conflicting revision; it is never dropped.
- Tests: a vitest like `draft_rescue`, and an e2e that types for real and calls `page.reload()` within 100 ms, for page text, a notebook block and an overlay note.

**How it slipped through.** No e2e reloads within the save delay. RichText's comment "A page closed or hidden while typing still writes" was never tested with a reload.

## 2. MEDIUM-HIGH: ⌘Z right after "Move into notebook" does nothing

Item 3 is claimed fixed for ⌘Z. That holds only after the focus leaves the text.

**What I did** (`log-3.json`, `move-1-after-cmdz.png`):

1. Real clicks: a line's "•••", then "Move 5 lines into a notebook", then "New notebook".
2. The focus lands in the new page's editor (`aria-label="Ideas, page 1 of 1"`, Tiptap).
3. A real ⌘Z straight away: nothing happens. The lines stay moved and the toast still reads "Moved 5 lines into a new notebook [Undo]".
4. Only after a click outside the text does ⌘Z undo the move. The toast then reads "Undone: Moved 5 lines into a new notebook" with no Undo, which is correct.

**How the tests missed it.** `e2e:web_page_notebook` test 6 and the fixer's prod-copy journey both run `document.activeElement.blur()` by script before ⌘Z. They never press ⌘Z where a person's focus is. The brief rules this out twice: "⌘Z undoes what the toast's Undo offers" (seams) and "never ... a `focus()` walk" (real gestures).

**Compare** the notebook page delete. Its focus stays on "Page actions", and a real ⌘Z with no blur brings the page back; the toast reads 'Restored “Second”' with no Undo (`log-5.json`). That part of item 3 is right.

**Fix direction.** When the notebook editor's own history is empty, pass ⌘Z on to the page's stack, as an empty tag field already passes it to the library (`undo.ts`, rule 1). Or don't put the caret in the moved page. Test it with a real ⌘Z right after the menu click.

## 3. MEDIUM: the AU-9 e2e is flaky

`web_notebook` › "a note whose first line is a heading opens with that heading as its title (AU-9)" timed out at `web_notebook.spec.ts:233`, waiting for the h1 "Groceries".

**Runs:**

- The 3-spec run (`web_page_text`, `web_page_notebook`, `web_notebook`) on my own port: it failed 1 of 2 clean runs (`specs.txt` failed, `specs2.txt` passed).
- It also failed in the run that the port collision tainted.
- An exact copy of the spec passed 2 of 2 alone (`nbcopy1.txt`, `nbcopy2.txt`).
- A replay with diagnostics passed 4 of 4, at 1440 and 390 px (`au9-log.json`).

I didn't find the cause. The test double-clicks with `page.mouse` at a point measured right after `scrollIntoView`; `openCard` uses the harness's `press()` instead. The fixer's "36 of 36" was one run. The behaviour itself is right: in every run that opened the note, the first block was h1 "Groceries" with no title field.

## 4. LOW-MEDIUM: four steps now on the ⌘Z stack don't check that the rows are unchanged

`offerUndo` now records four steps that the toast alone used to undo:

- `useStackDropTarget` ×2
- `BatchBar` Stack
- `move_into.ts`

**Before:** only their toast could undo them, for a few seconds.
**Now:** ⌘Z reaches them at any time later, but none has `stillDone` or `stillUndone`.

`undo.ts` promises: "A step undoes only what is still as the action left it". Comparable steps do check (`take_out.ts`, `StackSheet` ×2, `trash.ts`, `shortcuts.ts`).

**What can go wrong:**

- `stacker.remove(fresh)` takes the items out of whatever stack they are in now.
- `move_into`'s undo puts the items back in `from` even if they were moved on since, for example by another device.

The stack drops also have no `redo`, so ⇧⌘Z can't bring them back.

## 5. LOW: real-gesture gaps in the specs the fixer didn't list

- `web_page_notebook` tests 3 and 6 run `document.activeElement.blur()` by script before ⌘Z. This is what hid finding 2.
- Test 2 uses `page.focus(EDITOR)` before its ⌘V. A real click in the page, then moving the pointer to "+", would do.
- The fixer did list `caretAfterText` and the other `page.focus` calls.

## 6. LOW: AU-9 pattern sweep misses

**Missed:** the overlay dialog's `aria-label` for an untitled note that starts with a heading is "Item" (`Overlay.tsx:191`): `displayTitle` ignores the body. Every run of my replay showed it.

**Listed but still visible:** at 390 px the details sheet right under the note shows an empty "Note" title placeholder. It is in the fixer's own `au9-390.png` (`Overlay.tsx:548`).

## 7. Notes (trade-offs, not bugs)

- The open notebook tab is no longer bold, to keep tab widths fixed. That is a visual change; the user may want a say.
- While the pointer rests on the tabs, a page's tab keeps its old name, even while its heading is typed below.

## Checked and right

**Item 1.**

- The root cause is right: in `doMergeText` the empty-block delete ran before the nested outdent.
- The change and the unit tests are sound. `block_order` and `page_text_flow` pass.
- `e2e:web_page_text` passed 9 of 9 in both clean runs.
- RichText's Enter (it moves an empty nested item out first) and Tab and Shift-Tab still match.

**Item 2.**

- "+" sits after the spacer, so it stays at the right end however wide the tabs or the save line get. `e2e:web_page_notebook` passed 8 of 8 in both clean runs.
- In the page tabs bar, picking a tab widens it by 21 px (`data-menu-room`), but the clicked tab still covers the pointer either way. I agree that this is fine.

**Item 3** (with real ⌘Z):

- Archive with E: the toast becomes "Undone: Archived 1 item" with no stale toast left. ⇧⌘Z brings back "Archived 1 item [Undo]" (`log-3.json`).
- Notebook page delete: see finding 2.
- `web_page_drag`, `web_featured_links` and `web_stacks` passed 17 of 17.

**Item 4.**

- In real Firefox at 1440 and 390 px the note opens with h1 first and no title field.
- `Notebook` is keyed by the item's id (`Notebook.tsx:135`), so `headed` is worked out again for each note.

**Item 5.** It is a real ⌘V of a PNG from the system clipboard, and it passes.

**Unit tests.**

- The fixer's 324 of 324 reproduced in the 13 files.
- Nearby files: 111 of 112. The one failure is `e2e_gestures`, flagging other agents' scratch files (`zz_r2_harness_base.ts`, `zz_r2_old_helpers.ts`).

**Static checks.** `tsc --noEmit -p web` now has 0 errors. `eslint` and `prettier --check` are clean on the 23 changed files.

## Not done

- The prod copy was not used. The loss on reload doesn't depend on the data.
- The light theme was not checked.
