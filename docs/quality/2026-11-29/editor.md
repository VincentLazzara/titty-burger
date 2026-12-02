# Page text blocks: paste, Enter and Backspace, nesting, selecting several blocks (2026-11-29)

Group: Editor (E1–E4 in `../2026-11-29-first-use.md`), plus audit items AU-5, P8 and P10 (`audit.md`).

The user's words: "Extremely infuriating bug. This should have been caught. Can't paste notes without the whole thing borking. This happens even if I try different areas. The whole text thing is so messed up." "WHY IS EVERY LINE A NEW LINE." "When adding, hitting enter caused a bunch of blank space that I had to delete each row one by one." "Would like to drag select text, edit all of them together."

## E1 (critical): a multi-line paste interleaves with the list below

**Root cause.** `web/src/core/page/editor.ts:885` (`containerIds`, at HEAD) read a container's order from `getPage()`, the page React last drew. Every insert, move, split and merge called it: `:1019` add, `:1101` move, `:1233` duplicate, `:1454` split, `:1480` merge. Inside one edit (one Dexie transaction), the page drawn never contains the blocks the edit has just written. RichText's paste (`RichText.tsx:655–665` at HEAD) placed line k at `index + k`. Each count ran against a list without the lines already placed, so line 2 landed after the first old block, line 3 after the second, and so on. The result was pasted, existing, pasted, existing, exactly what the recording shows.

Two more symptoms of the same cause:

- **Tied keys.** On the real data, all 8 bullets in the user's "Bottom Closet" tab have the same sort key `l`. A paste into a one-block tab counted every line against `[Closet]`, so each got `between('V', null)`. Ties sort by id, and our uuid7 ids grow as a device makes them, so these 8 still show in paste order (checked on the copy). The next insert there, though, renumbered the whole tab (see Review fixes 1).
- **Queued edits.** An edit that queues behind another before the page is redrawn sees the same stale page, so fast inserts tie too. Undoing a delete then writes the blocks back under new ids, and the id tie-break moves them to the end. `block_order.test.ts` reproduced this.

The code already worked around this lag in one place: `deleteBlock`'s `body.push(child)` (`:1181`).

**Fix, at the source (`editor.ts`).**

- `siblingOrder()` (`:963`) gives the order an index counts in. It is the order this edit has already left the container in (`Ctx.orders`, kept up to date by add, move, delete and duplicate), else the view the caller passes, else the blocks as stored now. It never uses the page as drawn.
- Split and merge find their container and neighbours the same way.
- `Position` gains `after` and `before`, a neighbour's id that wins over `index` (`indexIn`, `:976`). This is the audit's rule P8: pass neighbour ids across the UI→model boundary. RichText (paste, slash menu, `---`, Enter at the start of a line) and the block selection now pass ids. The index the UI drew is only a fallback.

**Tests.**

- `vitest:block_order` (new, 93 cases, property-style with seeded random pages). It inserts 2 to 8 blocks at random places in the body or a tab, with hidden blocks and blocks in other tabs. The new blocks must stay together and in order, the old blocks must keep their order, other containers must not change, and one undo must restore everything. It also covers two pastes queued before a redraw, splitting three times in one edit, deleting many blocks then undoing (on fast-typed pages too), inserting after a delete in the same edit, and placing by neighbour id. Before the fix, 36 of 46 cases failed. The cases that passed were the ones with nothing after the paste point.
- `vitest:page_text_flow` (new, 15 tests). It uses the real `PageEditor` on an offline account, the real `BlockList` and `TextBlock` editors, and redraws the page from stored rows 15 ms after each edit. The fixture has the Notes-tab shape. Cases: the user's exact paste, a paste into mid-text, and to-do and numbered lists pasted at the start of their first item (the audit's "x1, x2, t, x3one" repro).
- `e2e:web_page_text` (new, 7 tests, Firefox). It puts text on the system clipboard and pastes with real ⌘V / Ctrl+V. It checks the order on the page, on the server and after a reload.

## E2 (high): paste keeps structure

**Root cause.**

- `extensions.ts:313` (HEAD) sent a paste to the page only if its plain text had a line break. Everything else went to ProseMirror's default, which squeezes HTML into one paragraph.
- `markdown.ts:46` read each line separately, with no inline marks, no nesting, no code fences and no HTML.
- The model had no nesting at all.
- "Closet" stayed in the empty bullet's style, because the first line's style applied only when the target was body text.

**Fix.**

- New `paste.ts` reads plain text as Markdown: `#` to `####` (deeper levels become strong), bullets, numbers, `- [ ]` / `[x]`, quotes (their lines joined), fenced code (one block, lines kept, code mark), `---`, indented continuation lines, and nesting from indentation (tabs or spaces).
- It keeps inline `**`/`__`, `*`/`_` (but not inside `snake_case`), `~~`, `==`, backticks, `[text](url)`, `<url>` and bare URLs. Only http(s) and mailto links are kept.
- It reads rich clipboard HTML when that HTML carries structure: chat apps' `p/ul/ol/li/pre/blockquote/h*`, Google Docs' styled spans and `aria-level` (and its wrapping `<b style="font-weight:normal">`), task-list checkboxes and tables. Otherwise the plain text is used, so a code editor's colored `<div>`s don't count.
- A short line right above a list becomes that list's `heading`.
- Pasted into an empty line, the first block brings its own style. Pasted into an empty list item, plain lines become items of that list. Pasted mid-text, the text splits around the paste and the spaces at its edges are kept.
- New text prop `indent` (0–4) for list items: drawn by `TextBlock` with disc, circle and square bullets; Tab and Shift-Tab change it; Enter keeps it; numbering counts per level (`model.ts` `numberRuns`).

**Tests.** `vitest:page_paste` (18), `page_text_flow` (the chat-app HTML paste, mid-text split), `e2e:web_page_text` (rich answer: heading, nesting, numbers, bold).

## E3 (high): Enter and Backspace

**Root cause.** Enter in an empty item already left the list. Backspace in an empty list item took two presses: `doMergeText` (`editor.ts:1474` at HEAD) first changed it to body text, and only the second press merged it.

**Fix.** Backspace at the start of an empty block deletes it and puts the caret at the end of the line above, in one press, whatever the block's style. A nested item moves out a level first, on both Enter and Backspace. A non-empty styled block still becomes body text first, as in Notes, Docs and Notion. **This is a deliberate deviation from the brief:** a non-empty block does not merge on the first press. Body text merges up as before.

**Tests.** `block_order` (nesting and empty-block cases), `page_text_flow` (Enter → empty bullet → Enter → plain line → one Backspace, caret at the end above), `e2e:web_page_text` (the same with real keys).

## E4 (high): selecting several blocks

**Root cause.** Each line is its own TipTap editor, and browsers confine a drag selection to one editing host. Selecting across lines was impossible, and no block-selection model existed. `page_selection.test.ts` covers card selection only.

**Fix.** New `BlockSelection.tsx`, wired into `BlockList`:

- A drag from one block into another, Shift-click, Shift-↑/↓ at a block's edge, or ⌘A twice selects blocks.
- Delete or Backspace removes them in one undo step.
- ⌘C and ⌘X copy Markdown and HTML (`copy.ts`, which `paste.ts` reads back).
- Typing or ⌘V replaces them.
- Tab, ⇧Tab, ⌘B and ⌘I edit them all together.
- The arrows, Esc or a click end the selection.
- While blocks are selected, the focus sits in a hidden field holding the Markdown, so the browser's own copy and paste work and screen readers hear "3 blocks selected".

**Tests.** `page_text_flow` (5 tests) and `e2e:web_page_text` (a real mouse drag across three blocks, ⌘C read back from the clipboard, Backspace, ⌘Z).

## AU-5 / P10: Tab, and keys typed while a line saves

**Root cause.** `RichText.tsx:868` `tab()` returned false outside the slash menu, so the browser moved focus to the block's buttons. While a split was saving, `HELD_KEYS` swallowed Tab and `handlePaste` dropped pastes (`:150`, `:170`). A multi-line paste held nothing at all.

**Fix.**

- Tab never leaves a line. In a list item it nests, as in the notebook.
- Esc leaves the line for the block's drag handle.
- Tab, Shift-Tab and pastes made while an edit lands are recorded (`KEY.tab`, `KEY.paste` with the clipboard) and replayed where the caret lands.
- A multi-line paste now holds keys until it lands.

**Tests.** `page_text_flow` (Enter→Tab→"child"; Enter→paste; Tab in a plain line), `e2e:web_page_text` (real fast typing: Enter, Tab, "child" with no pauses becomes a nested to-do; Tab then typing in a plain line).

## Verification

- `pnpm --filter @saver/web exec vitest run <file>`: block_order 93, page_paste 18, page_text_flow 15, rich_text 29, all passed. `src/core/page`: 541 passed.
- The whole web suite: 2849 passed, 21 failed, all outside this area: board dock and block (board work in progress), `no_native_titles` (BoardBlock, NotebookBlock), cut-out and effects timings, and `page_view`, which passes on its own (33 of 33).
- tsc and eslint report nothing in my files. `make coverage` and `make exclusions` pass.
- `E2E_PORT=5181 E2E_OUT=… vitest --config vitest.e2e.config.ts e2e/web_page_text.spec.ts`: 7 passed.
- Real data (local prod copy, Organization → Notes, 1440 px): the empty line between "Under the Sink" and "Pantry" got a "Closet" heading and its 8 bullets in order. "Pantry" and its items were untouched. One ⌘Z put the copy back: the line is empty again, the tab has 42 live blocks, and all new rows are deleted (checked in the local DB).

Notes for the coordinator:

- The `indent` key extends ADR-0013 §3's text props. It is additive and the server doesn't validate it, but 07 / ADR-0013 should list it.
- The user's own section labels are bold body text, while the heading rule makes `heading`.

## How this slipped through

- **Paste.** The only test, `rich_text.test.tsx` "pastes lines as blocks", used a one-block page and a mocked editor. It asserted `{ index: 1 }` and `{ index: 2 }`, which is true while the bug exists. Nothing ran the real editor with blocks after the paste point. The page tests build more than 5 blocks in 5 of 667 cases, and no e2e opened a tab or pasted into a page.
- **Order.** No test inserted twice in one edit. The model tests redrew the page after every call, which the UI doesn't do inside one edit.
- **Gestures.** Pastes were synthetic, and two specs worked around "Firefox clipboardData is empty" instead of using real ⌘V, which works.
- **Backspace and Tab.** Tests checked that each handler was called. No test counted presses or typed at speed.
- **What would have caught it.** Property tests of multi-inserts against a live store, a seam test with the real editor and a redraw lag, and an e2e that pastes the user's notes into a Notes-shaped page. All three are now in the suite.

## Same pattern elsewhere

- **`deleteBlock` with `keepChildren`** (`editor.ts:1181` at HEAD) tracked the order by hand with `body.push`. `Ctx.orders` now covers it.
- **`moveItems`** plans all items in one list (correct), but filters by `getPage().rowOf`. `placeItems` already has to skip that check with `shownOnly = false`.
- **Moves from the UI pass an index plus the list drawn:** `TabsBar.tsx:65`, `PageDnd.tsx:450–470`, BlockList's move up and down. These are single moves, so they're safe now, but they're candidates for `after` / `before`.
- **`organize.ts:243–255` `moveCollection`** has no tie handling. `between(k, k)` returns `k+'V'`, so a collection dropped between two tied siblings lands after both. `createCollection` and `setCollectionParent` on two devices produce exactly such ties. `stacks.move` handles this case with `spread`.
- **AU-2 (stacks)** is the same index-across-two-orders bug: `StackSheet.commitMove` against `Stacker.move`.

## Review fixes (2026-11-29)

1. **Tied keys.** Checked first; the brief was partly wrong.
   - **Order:** the 8 tied bullets in "Bottom Closet" do not show in random order. `uuid7()` is monotonic per device (`extension/src/sync/hlc.ts:65`), so `(sort_key, id)` is creation order. The local DB listing by that key is exactly paste order. The first report's "random id order" was my mistake (that query ordered by `sort_key` alone).
   - **`seq`:** not used as a tie-break. It is the row's *last-change* sequence (`0005_write_path.sql:438,652` set it on every write), so typing in one tied bullet would move it to the end of its group.
   - **What was wrong:** a tie made `plan()` renumber the whole container.
   - **Fix (`editor.ts` `plan`):** before falling back to `spread()`, mark the later blocks of each tie (and any key out of order) as moving and key them between their neighbours in the order shown. Only those blocks are written, in the same undo step.
   - **Tests:** `block_order` "shows tied blocks in the order they were made, and an edit there keeps it, writing only them" uses the user's V + l×8 shape (an insert writes 7 tied blocks plus the new one, not the head or the first of the tie; one undo puts the ties back). Two `page_editor` cases were updated from "renumber all" to "re-key only the tied".
2. **A remote insert in the middle of a paste can't happen.** `Store.transaction` is `rw` over all tables (`extension/src/sync/db.ts:95`), so a pull's write waits for the edit to commit, and `Ctx.orders` ends with that transaction. This is now documented on `placeIn`.
3. **Stale ids in a view.** `placeIn` drops ids from a passed view that are deleted or now in another container, and shifts the view-counted index to match. Every path that removes or moves a block in an edit calls `forget()` (delete, move, and through them merge and keep-children). Test: "leaves out a block the view still shows after it went or moved". A moved block in another tab is not re-keyed.
4. **Heading rule.** The user's clipboard had "Closet" directly above the list, with no blank line, so a rule that needs a blank line would miss their case. New rule: a body line with no marker, at most 40 characters and six words, that ends in no punctuation but a colon, followed by **two or more** list items (one is enough after a colon). Tests: "Buy milk" above one item, a long line, a line ending in ")", and a line between list items all stay body; "Pantry:" above one item becomes a heading.
5. **Huge pastes.**
   - New `tx.addBlocks()` places all pasted blocks with one key plan: `insertKeys` spreads `keysBetween(lo, hi, n)` between the two neighbours, two reads whatever the container's size. Single inserts use the same fast path, falling back to the full plan only on ties or long keys. RichText and the block selection use it.
   - Test: 3,000 blocks give 3,000 creates, no re-keys, distinct keys of at most 4 characters.
   - `inlineMarkdown` uses sticky regexes (no `slice(i)`) and remembers delimiters with no close. A 60,000-character line of unmatched marks and 5,000 lines each parse within their time budgets.
   - Pastes stop at 2,000 blocks with a toast (`page.paste.truncated`). Test: 2,005 lines give 2,000 blocks plus the toast. Overflow into a notebook is not wired up; the toast suggests it.
6. **One indent limit:** `MAX_TEXT_INDENT` in `core/page/model.ts`, used by `numberRuns`, `actions.ts` and `paste.ts`.
7. **Checked with new tests:**
   - A drag that starts on a block's handle doesn't select blocks, and neither does a drag inside one block.
   - Undo then redo of a paste gives back the same order and keys; the ids are new (rows aren't restored, 02 §7) and `resolve()` follows them.
   - Keys typed during two quick splits each land once, in their own new line.

**Index handoff (the stacks agent's sweep).** `BlockPlace` gains `after` / `before`, and `placeAt(shown, parent, index)` turns a shown index into neighbour ids. These now use it:
- `CollectionPage.insert`: after the focused block, else after the last one shown; the Cards-tab path too.
- BlockList: insert gaps, insert above and below, move up and down.
- EmptyLine: nothing is shown in that tab, so it places first.
- BlockSelection: before the first selected block.

`page_view` and `empty_line` expectations were updated to the new positions.

**Verification.**
- `vitest run src/core/page src/ui/page`: 1,154 passed. That includes block_order (97), page_text_flow (18), rich_text (30) and page_paste (19).
- tsc and eslint report nothing in the files touched. `make coverage` and `make exclusions` pass.
- `e2e:web_page_text`: 7 of 7 on a fresh build, run after the 07:15 Docker restart.

**Seam fix: blocks that own their pointer** (found by the whiteboard agent). BlockSelection's capture-phase handler ran before the board saw a press. A Shift-click on a board element counted as a block range (from the board, which BlockShell had just focused), so the board block got selected and Delete would have deleted it; a marquee that left the board started a block selection too.
- **Fix:** one opt-out attribute, `data-own-pointer`, checked once (`OWN_POINTER` in `BlockSelection.tsx`). BlockShell sets it on every block that isn't text or a divider (board, notebook, row of cards, link, collection), and any embedded surface can set it too.
- **Kept:** a Shift-click on any block's drag handle still grows the range.
- **Unit tests** (`page_text_flow`, 3): a Shift-click on board elements selects no blocks and takes no focus; a marquee from the board selects no blocks; a Shift-click on the board's handle selects the range.
- **e2e** (`web_page_text`, now 8): in Firefox with real Excalidraw, a marquee that leaves the board and a Shift-click on its second rectangle select no blocks; Delete deletes both rectangles (server node rows) and the board block stays.
