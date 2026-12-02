# Stacks reorder after "Show on top" (AU-2) and multi-link capture (AU-6)

Fixes for two findings of the 2026-11-29 audit (`audit.md`), plus a sweep for the AU-2 bug class (audit P8, "two lists, one index") in the rest of the web library.

## AU-2: a stack's reorder snaps back after "Show on top"

### Root cause

- The stack sheet shows its members **cover first**: `StackIndex.members` calls `withCoverFirst` (`web/src/core/stacks.ts:85`). `stack_key` orders them **without** the cover.
- `StackSheet.tsx` `commitMove` (was line 113) sent `next.indexOf(id)`, an index into the cover-first order.
- `Stacker.move(stackId, itemId, index)` (was `stacks.ts:257`) applied that index to `membersNow()`, which is sorted by `stack_key` without the cover.
- The audit's case: D, C, B, A with B as the cover shows B, D, C, A.
  - Alt+← on A sends index 2. Among D, C, B (stack order without A), index 2 is between C and B. The stored order becomes D, C, A, B, which still shows as B, D, C, A, so the move snapped back.
  - Alt+← on C then sends index 1. Among D, A, B, that is between D and A, which is where C already was, so nothing changed.
  - Pointer drags use the same `commitMove`, so they failed the same way.

### Fix

- **Ids instead of indexes across the boundary.** `Stacker.move(stackId, itemId, before: string | null)` moves the member before `before` (last when null) in the order the stack shows. The sheet sends the id of the member that now follows the moved one.
- **`planMove(stack, members, itemId, before)`**, a pure function in `core/stacks.ts`. It works out the shown order with `shownOrder` (the same order the sheet draws), applies the move to it, and writes:
  - If the cover stays first: only the moved member gets a new key, placed between its neighbours with the cover left out.
  - If another member is moved above the cover, or the cover is moved down: the cover is cleared and the stack is keyed to the order shown. Each of these makes a different member the top, and the user sees that member on top.
  - If no key fits (a keyless neighbour, equal keys, a key over 64 characters): the whole stack is renumbered.
- **Undo.** `move` returns a `StackMoveUndo` (the old keys and, when it changed, the old cover). `Stacker.restore` writes them back. In the sheet, ⌘Z or Ctrl+Z undoes moves one at a time; in the name field, ⌘Z still belongs to the field. Before this, a stack move had no undo. The `stack.moveHint` string now mentions it.

### Tests

- `vitest:stack_move`, new (see "Review fixes" for the cover and Undo rules that replaced the first version's):
  - Property test, 2000 seeded cases. Stack orders are random and include keyless members, equal keys and keys near the length limit. The cover can be none, a member, or an id that is not a member. Each case makes a random move. After the move, the order shown equals the intended order. Undo restores every key, the cover and the order exactly.
  - The audit's steps through the `Stacker` on an offline account: Show on top, Alt+← on A, Alt+← on C, Alt+← on C, then undo all three.
  - A member moved above the cover becomes the top, and Undo brings the cover back.
  - 40 random moves through the engine, then undo back to the start.
- `vitest:stack_ui`:
  - The Alt+→ assertion now expects a neighbour id, not an index.
  - New case: with a cover, Alt+← names the neighbour in the shown order, and ⌘Z calls `restore`.
- `vitest:stacks`: updated for the new `move` signature.
- `e2e:web_stack_cover`, new, all with real input in headless Firefox:
  - A real click on the tile, then a real click on "Show on top".
  - Alt+← twice. After each step, the test waits 1.2 s to check that the order holds and does not snap back.
  - A real pointer drag (A onto D), then ⌘Z.
  - Alt+← on a member above the cover.
  - The server row shows the cover cleared, and a reload shows the same order.

## AU-6: several links in the capture box save as one note

### Root cause

- `data/capture.ts` `captureUrl` (line 45) returns null for any text that contains whitespace. So two URLs, or "title + URL", failed it. `CaptureBar.tsx` then treated the text as a note, and ⌘↵ saved it as one note of raw text.
- The window-wide paste (`useCaptureDrop.ts` `onPaste`) used the same check, so a paste outside a field opened the bar with the text instead of saving it.
- The drop handler (`useCaptureDrop.ts:164`) kept only the first line of `text/uri-list`: `.split(/\r?\n/)[0]`. Every other dropped link was dropped without any message.

### Fix (`data/capture.ts`)

- New `captureLinks(text)` returns the links when the text is **only links**, otherwise null:
  - One or more http(s) URLs, one or several to a line. List markers (`-`, `*`, `•`, `1.`) and `<…>` around a URL are allowed.
  - Each URL may follow **one** line of other text. That line becomes the bookmark's `title`, which is what a share sheet's "Great lamp" + URL needs.
  - Anything else stays a note, as before: two lines of text in a row, text after the last URL, or words and a URL on the same line. This keeps a grocery list that ends with a recipe link a note.
- New `uriListLinks(list)` reads every link of a drop's `text/uri-list` and skips `#` comment lines.
- `CaptureInput` of kind `url` takes an optional `title`, which is written to `items.title`.

### Fix (UI)

- **Capture bar.** Text that is only links enters link mode:
  - The status says "Saves as 2 links, one bookmark each" (or "Saves as a link to …").
  - Enter or ⌘↵ saves one bookmark per URL.
  - The toast says "2 links saved".
  - The button says "Save 2 links".
- **Window paste.** Text that is only links is saved at once as bookmarks. This is the same one-shot rule as a lone URL.
- **Window drop.** Every link in a drop is saved.

### Tests

- `vitest:web_capture` (`data/web_capture.test.ts`):
  - What counts as links and what stays a note.
  - The uri-list comment lines.
  - One bookmark per link, with the title line saved as the title.
- `vitest:web_capture` (`ui/capture/capture_drop.test.ts`):
  - A drop of two links saves both.
  - A paste of two links, and a paste of "title + link", saves bookmarks.
- `capture_bar.test.tsx`: two links + Enter, then "title + link" + ⌘↵, gives three bookmarks with the right titles.
- `e2e:web_capture_links`, new, using a **real ⌘V** from the system clipboard:
  - In the sidebar field, two lines + Enter gives 2 bookmarks.
  - "Great lamp" + URL with ⌘↵ gives a bookmark titled "Great lamp".
  - Outside a field (after a real Esc), two links save at once.
  - Each case is checked on the server.
  - A native multi-link drop can't be finished in this harness (`dnd.json`), so the unit test covers it.

## Verification

- Unit tests, `vitest run` on the 8 files I touched: 96 passed. `src/ui/library/` with `organize`: 447 passed.
- `tsc --noEmit`: 0 errors. ESLint is clean on my files, and Prettier was applied to my files only. `tools/exclusions_check.py`: OK.
- e2e on port 5190:
  - `web_stack_cover`: 1 of 1 passed.
  - `web_capture_links`: 3 of 3 passed.
  - Regression run of `web_stacks` and `web_capture`: 12 of 12 passed.
- Before the fix, the failing run with the real gesture is the audit's `stack.json` (steps 3 and 4). The arithmetic above reproduces it exactly. I did not rebuild the old code to rerun the new spec against it: I did not stash or revert in the shared tree.

## Index-handoff sweep (UI → model)

| Handoff | UI computes index in | Model applies it to | Verdict |
|---|---|---|---|
| Stack sheet → `Stacker.move` | cover-first shown order | `stack_key` order | **Wrong (AU-2), fixed**: ids |
| Pinned strip (`ui/library/PinnedStrip.tsx`) → `Organizer.movePin` | a collection's pins, mapped through `library.index.pinned()`, which **drops rows with no `type`** | `pinnedNow()`, which keeps them | **Wrong, fixed.** New `movePinBeside(id, {before}/{after})`. `vitest:pin_move` shows the old index landing a pin back where it was. `movePin(index)` stays for the `organize` fixtures. |
| Sidebar tree drop and Move up/down → `moveCollection(id, index)` | `hierarchy.children(parent)` (library snapshot) | the same `Hierarchy` order over the store | Same order on both sides, but equal `sort_key`s made `between(k, k)` return `k+"V"`, which lands after both. **Fixed, see "Collection ties" below.** |
| Auctions priority ↑/↓ → `PlanEditor.setTier(id, tier, {index, order})` | the shown tier list | the `order` passed with the index | OK: the list travels with the index. |
| Page tabs (`core/page/tabs.ts` `moveBlock(…, {index}, blocks(ids))`) | the list passed | the same list | OK: passed together. |
| Page dnd `moveBlock(…, {index: to}, shown)` and `moveItems(…, order)` | the shown list | `visibleSiblings` / `visibleOrder` passed | OK: passed together. |
| **Report, not mine:** `ui/page/CollectionPage.tsx:170-182` `insert` | `now.blocks.findIndex(focused)+1` | `ed.addBlock(kind, props, place)` **without** `visibleSiblings`, so it is applied "as stored now" | At risk wherever the shown blocks differ from the stored children (frozen blocks, the Cards tab). `Position.after` exists: pass `{after: focused}`. |
| **Report, not mine:** `ui/page/BlockList.tsx:253`, `editor/EmptyLine.tsx:11`, `editor/BlockSelection.tsx:249` | `{parent, index}` from the shown list | `addBlock` without `visibleSiblings` | Same risk. Owners: the page editor agents. |
| **Report, not mine:** `core/page/notebook.ts:161` `moveItems([id], {block, index}, order)` and `NotebookBlock.onMove(id, index)` | the notebook's shown pages | the `order` passed | Looks consistent. Worth a property test with the same generator. |

## How this slipped through

- **Features tested only on their own** (audit H1). The cover and the reorder each had tests. None set a cover and then reordered. The sheet's unit test even asserted the index it sent (`move('s1','a',1)`), so it fixed the bug in place as expected behaviour.
- **The two orders lived in two files.** `withCoverFirst` is private to the model, and the sheet drew its order from `StackIndex.members`. Neither side could see that the other applied the index to a different list. The new code gives both one function, `shownOrder`. No index crosses the boundary any more.
- **Single-URL fixtures** (audit H2). Every capture test used one bare URL. No test pasted two URLs, a share sheet's "title + URL", or a multi-link drop. The drop handler's `[0]` looked deliberate.
- **Synthetic paste** (H3, P9). The capture specs built `ClipboardEvent`s by hand. A real ⌘V works in the harness and is now used.

## Collection ties (follow-up)

- **Bug:** `Organizer.moveCollection` (`core/organize.ts` ~243) placed the collection between its new neighbours' keys. When those keys were equal, `between(k, k)` fell back to `k + "V"`, which sorts after both. A collection dropped among tied siblings, or moved up between two of them, landed past them.
- **Order:** siblings are ordered by (sort_key, id), as ADR-0018 §1, `tools/fixtures/collection-tree-cases.json` and SaverCore's `orderedCollections` define it. There is no `seq` tie-break, because every write bumps `seq` (`0005_write_path.sql`), so a rename would move a collection among its tied siblings. Ids are uuid7, so on each device they grow in the order they are made.
- **Fix:** this reuses the page editor's approach: `assignKeys` and the untie pass in `core/page/editor.ts` `plan`.
  - The moved collection gets a key between its neighbours.
  - When keys tie anywhere among the siblings, only the **later** members of each tie get new keys between their neighbours, in order. The first of each tie keeps its key.
  - The siblings are renumbered only when no key fits. Keys that are unchanged are not written.
- **Undo:** `moveCollection` returns the keys it replaced on the other siblings. The sidebar move (`ui/library/collection_moves.ts`) passes them to `placeCollection(id, parent, key, siblings)`. The move's Undo (toast or ⌘Z) therefore restores every key exactly. Redo re-keys the same way. Move up and Move down in the sidebar menu now land where expected.
- **Tests:** new `vitest:collection_ties`:
  - A collection dropped among three tied siblings lands at its place. Only B and C are re-keyed; A keeps "V". `placeCollection` with the returned keys restores every key.
  - Move up between two tied siblings works.
  - A tie elsewhere among the siblings is fixed by re-keying only its later member.
  - When nothing ties, only one row is written.
  - The sidebar move's Undo through `moveCollectionTo` restores the keys and the order.
  - Before the fix, the first case gave A, B, C, D (no move) instead of A, D, B, C.
  - `organize.test.ts` (the fixture driver) awaits the new return value. `organize`, `hierarchy` and `sidebar_tree` pass.

## Review fixes

I checked each point of the independent review against the code. All five were correct.

1. **Undo could revert a newer change.** `Stacker.restore` used to write back the old keys and cover unconditionally. `StackMoveUndo` now records `{was, now}` for each key and for the cover. `restore` writes a key back only while the member still holds `now`, and the cover only while it is still `now`. A key or cover set since the move, on this device or another, stays. Test: `stack_move` "Undo keeps a newer change".
2. **Sheet ⌘Z.**
   - It now does nothing when the key comes from inside `input`, `textarea` or `[contenteditable]`.
   - It does nothing when the target is outside the sheet's own node. React portals bubble through the React tree, so the Promote dialog over the sheet used to reach it.
   - It does nothing while a member is being dragged.
   - Test: `stack_ui` "leaves ⌘Z to the name field and to a dialog opened over the sheet". I confirmed it fails when the containment check is removed.
3. **The first member is the one on top.** A member moved into first place becomes the cover. Moving the cover down makes the new first member the cover. The cover is no longer silently cleared. With no cover set, stack order alone still decides what is on top. Undo restores the previous cover under rule 1. The property test now asserts after every move that the cover equals the first member of the intended order. The `Stacker` test and `e2e:web_stack_cover` step 7 now expect D as the server's cover.
4. **Renumber skips no-op writes.** The stack renumber only writes keys that change. The property test asserts that no planned key equals the member's current key.
5. **Capture.**
   - `captureUrl` drops trailing `. , ; : ! ?`, and a `)` unless it closes a `(` in the URL. Wikipedia's `Foo_(bar)` is kept.
   - `captureLinks` and `uriListLinks` keep each URL once per batch, at its first position and with the first title given.
   - A window paste or drop now offers Undo through the library's undo stack (`offerUndo`, the AU-4 work), in the toast and on ⌘Z. Undo moves the saved items to Trash, and Redo restores them. Before this, the toast had no Undo.
   - Tests: `web_capture` (punctuation, duplicates) and `capture_bar.test.tsx` (the toast's Undo puts both bookmarks in Trash).

Verification after both rounds:
- Unit tests: `ui/library`, `ui/capture`, `stack_move`, `stacks`, `pin_move`, `collection_ties`, `organize`, `hierarchy` and `web_capture` all pass.
- `tsc --noEmit`: clean. ESLint and Prettier are clean on my files.
- e2e on port 5190, rerun after the Docker VM restart at 07:15: 16 of 16 passed. That is `web_stack_cover` 1, `web_capture_links` 3, and `web_stacks` plus `web_capture` 12.
