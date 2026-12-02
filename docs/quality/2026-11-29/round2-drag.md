# Drag and drop, round 2 (2026-11-29)

Round 1 (`dnd.md`) left three drag gaps open: a stack sheet's members could not leave the stack, the rail flyout's rows had no test, and a page card carried nothing to another app. This round closes them and puts every drag source × drop target pair in one table (below).

Every e2e here does the real gesture in Firefox: press, pointer moves in steps, release, real keys. Headless Firefox never finishes a native HTML5 drop. Where that matters the spec says so, and a unit test covers the drop.

One correction to round 1. Round 1 wrote that a native drag in this harness delivers `dragstart`, `dragenter` and `dragover` "on mouse up". In this Firefox they come during the gesture. Only `drop` and `dragend` never come. So a native drag can be shown up to the drop: a rail tile opens its flyout and a row lights. `e2e:web_rail_drop` checks exactly that, and fails if a drop ever arrives.

## 1. Stack sheet members can be dragged out of the stack

### Root cause

- The sheet reordered its members with its own pointer code. It never asked the pointer drop-target registry (`ui/library/drag/pointerTargets.ts`) what was under the pointer. It also cancelled the native drag of a member's picture (`StackSheet.tsx`, the `onDragStart` at the old line 489), so neither drag system could leave the sheet.
- The sheet is a Radix modal. Radix sets `pointer-events: none` on the body (inline), hides the rest of the app with `aria-hidden` (its `hideOthers`), and covers everything with the scrim. So even a hit test from the sheet would find the scrim, and the registry rejects targets behind `aria-hidden`.

### The change

- **Out past the edge.** A member dragged past the sheet's box leaves the reorder. The sheet and its scrim step aside: they fade out and stop taking the pointer (`data-aside`, `styles/stacks.css`). A root attribute (`data-stack-out`) gives the body its pointer events back for that drag only, with an `!important` rule over Radix's inline style. The member waits beside the pointer as a token of at most 96 px (`.stack-token`, a portal on the body, `data-lifted`, `aria-hidden`).
- **Same targets as everything else.** The sheet asks `dropTargetAt(x, y, { throughModal: true })`. That option looks past what the open modal hid (elements Radix marked `data-aria-hidden`), but never past `inert` or `aria-hidden` the app set itself. A target lights as it does for a page card ("Add to Lisbon trip", or "Move to Bedroom" for a collection below the page under the sheet: the same `outsideDropMode`, now in `pointerTargets.ts`). The page's own collection takes nothing.
- **What a release does.**
  - On a collection: the member leaves the stack and joins that collection (added, or moved in from the page under the sheet). Toast: "Took 1 item out of Lamps and added it to Sink".
  - Anywhere else outside the sheet: it only leaves the stack. Toast: "Took 1 item out of Lamps".
  - Already in that collection: "Took 1 item out of Lamps. It is in Bathroom already".
  - Escape while it is out: the sheet comes back, nothing is written.
  - A stack left with one member goes (R-26), and the sheet closes.
- **One Undo for both.** `Stacker.takeOut` returns what `Stacker.putBack` needs (`core/stacks.ts`). Undo writes back only what still holds what the take wrote: a member stacked elsewhere since stays there. A stack that went is made again with its members in their order, its name and its cover. `ui/library/stacks/take_out.ts` makes one step of the library's undo stack out of the take and the membership change. The toast's Undo and ⌘Z in the sheet undo the same step (the sheet's ⌘Z list now holds moves and these steps, newest first).
- **"Remove from stack"** now goes through the same step, so it offers Undo too. Before, its toast had none.
- **The toast's Undo no longer closes the sheet.** A real press on the toast is a press outside the modal, and Radix dismissed the sheet. The sheet's `onInteractOutside` now ignores presses in `.toast-stack`. Found by the e2e once the harness's `click` pressed for real; the old `el.click()` never pressed anything.
- **Strings:** `stack.drag.out`, `stack.outAdded`, `stack.outMoved`, `stack.outAlready`, `stack.putBack`; `stack.moveHint` says a member can be dragged out.

### Tests

- `vitest:stack_take` (new, 6): take out and put back in place; the cover goes back on top; a dissolved stack comes back with its name, cover and order; Undo keeps a newer change; nothing to take; and a property test of 120 seeded cases (random sizes, keyless and equal keys, covers, takes): the members left keep their order, one Undo restores the order shown.
- `vitest:stack_drag_out` (new, 8): past the edge the sheet steps aside and the sidebar row behind the modal lights; Escape writes nothing; a drop on the row takes out and adds, and the toast's Undo and ⌘Z each put both back; a drop on a collection it is in only takes out; a drop elsewhere takes out with Undo; a dissolved stack closes the sheet; Remove offers Undo; a press on a toast keeps the sheet open, a press elsewhere still closes it. All 7 drag tests failed before the change (no `takeOut`, nothing stepped aside); the toast test failed before its fix ("called 1 times").
- `vitest:pointer_targets` (+1, 7): `throughModal` sees past the modal's own hiding, not past inert or the app's own `aria-hidden`. It failed before the option existed.
- `vitest:stack_ui` (11): Remove now calls `takeOut`.
- `e2e:web_stack_out` (new, 5), real gestures on seeded data:
  - A member dragged inside the sheet, then onto the Lisbon trip row: the sheet steps aside, only that row lights, the server shows the member out of the stack and in Lisbon trip, the sheet comes back with two. A real press on the toast's Undo puts it back with its key (`G`) and out of Lisbon trip, and the sheet shows three in the old order.
  - Onto the grid below the sheet: out of the stack only; a real ⌘Z puts it back (key `H`). The focus stays in the sheet.
  - Escape while it is out: nothing lit, nothing written, all three stay.
  - Over Apartment's page: a member onto the Bedroom row moves in ("Move to Bedroom"); the next onto Bathroom's card in the children's strip, behind the sheet, moves in; the stack goes and the sheet closes; Undo makes the stack again and puts the member back in Apartment.
  - A stack's cell on the page onto a sidebar row (item 4 below).
- `e2e:web_rail_drop` "a stack member dragged out of its sheet onto a flyout row" (item 2).
- `e2e:web_stack_cover` (1) still passes: the reorder inside the sheet is unchanged.

### How it slipped through

- The sheet was its own drag island. Round 1 listed it and left it, because another agent was editing the file.
- Its only Undo test pressed the toast's button with `el.click()`, which sends no pointer. A real press closed the sheet.
- "Remove from stack" had a test that it removed, none that it could be undone.

## 2. The rail flyout's rows, driven by real gestures

### Root cause (two bugs, both found by the new e2e)

- **The flyout never opened during a page card drag.** dnd-kit's overlay box (`.drag-layer`, the size of the card) follows the pointer and took every pointer event. The rail tile never heard `pointerenter`, so its 150 ms hover intent never started. The registry's hit test skipped the box (`topAt`), which is why the tile itself still lit and took drops, but nothing that opens on hover could open. Seen in the e2e: `elementFromPoint` at the pointer was `DIV.drag-layer`, `pointer-events: auto`, 502 × 126 px.
- **After a pointer drop the flyout stayed open.** Its rows closed the menu from a wrapper around the native `onDrop` only. A pointer drop goes through the registry's `drop`, which never called it, so the menu stayed open under the resting pointer.

### The change

- `.drag-layer { pointer-events: none }` (`styles.css`): the lifted card is a picture, and the pointer goes through it, as the hit test already did. While a page card is dragged (`data-card-drag` on the root, set by `PageDnd`) the cursor stays a grab and the page's cards keep their hover bars down, so passing over them shows nothing new.
- `useCollectionDropTarget(id, { onDropped })` calls `onDropped` after a drop either way in. The registry's targets gain `landed()`, for drops their caller makes itself (a move into a page's child in `PageDnd`, a stack member taken out in `StackSheet`). The flyout's rows use `onDropped` and close after any drop.

### Tests

- `vitest:rail_flyout_drop` (new, 2): a library card's native drop on a grandchild row adds it and closes the menu; a pointer drag finds the parent, a child and a grandchild row in the registry, lights "Add to Sink", drops, and the menu closes. The pointer test failed before the change (the menu was still there).
- `e2e:web_rail_drop` (new, 5), sidebar folded to the rail:
  - A page card onto a leaf tile (Office) joins it; Undo.
  - A page card rests on Apartment's tile, the flyout opens mid-drag, the card moves into it and onto the grandchild row Sink: "Add to Sink", the server has it, the menu closes. Failed before the change (the flyout never opened).
  - A page card of Apartment onto the Bedroom row: "Move to Bedroom", and the menu closes. Failed before the change.
  - A stack member out of its sheet onto the Sink row: out of the stack, into Sink.
  - A library card's native drag: the flyout opens, Sink lights "Add to Sink", and the page receives exactly `dragstart`, `dragenter`, `dragover`. Native drop not run; the drop is `vitest:rail_flyout_drop`'s.

### How it slipped through

- No test drove a flyout row, so nobody saw that a page drag can't hover anything. Round 1's matrix said "should work (same hook)".
- The menu's "close after a drop" was wired to the native event, and only native drops were in mind when it was written.

## 3. A page card dragged out of the browser carries its link (with ⌥)

### Judgement

- **A drag that turns native when it leaves the window: not possible.** Only the browser starts a native drag, at the start of a gesture on a draggable element. No script can start one later, or turn a pointer drag into one.
- **Making page cards draggable always: not sound.** The browser would start its own drag on every press and fire `pointercancel`, and dnd-kit would lose the gesture. Inputs inside draggable elements also can't select text in Firefox.
- **A native drag handle: already there, partly.** The hover bar's "Open the source" is a link. A press on a link is no dnd-kit drag (`refuses`), so the browser drags the link to another app. It carries only the link, no item ids, so a sidebar row ignores it.
- **A modifier key: sound, and done.** With ⌥ (Alt) held, `pointerStartsDrag` says no and dnd-kit never starts. `PageDnd`'s `nativeCardDrag` makes the card under the press draggable for that gesture only and writes what a library card's drag writes (`payload.ts`): `application/x-saver-items` for the app's own collection targets, `text/uri-list` and `text/plain` for another app. A selected card takes the selection; a stack's cell takes its members in view. `dragend`, or a release without a drag, takes `draggable` off again. A plain drag is unchanged.
- Limits: an ⌥-drag reaches the app's collection targets by the native path, so it always adds, never moves into a page's child as a pointer drag does. It can't reorder on the page (that is dnd-kit's). The stack sheet has no ⌥-drag. The gesture is not shown in the UI yet; the screen reader instructions still mention only ⌥-arrow moves.

### Tests

- `vitest:page_native_drag` (new, 5): ⌥ stops a dnd-kit start; a plain press leaves the card not draggable; an ⌥-press makes it draggable and its `dragstart` carries the ids, the link and the text; `dragend` takes it off; a selection travels; a stack's cell carries both members and both links; an ⌥-click that never drags leaves the card as it was. The first three failed before the change.
- `e2e:web_page_drag` "⌥-drag" (new): a plain drag lifts the card (dnd-kit) and starts no native drag; with ⌥ held (a real key), the same press and moves lift nothing, and the browser's `dragstart` carries `application/x-saver-items`, `text/plain` and `text/uri-list` = the bookmark's address. The drop into another app is not run (WebDriver can't drop into another app; headless Firefox never finishes a native drop).

### How it slipped through

Round 1 wrote it down as a gap "by design: dnd-kit carries no DataTransfer". Nobody checked whether a gesture could choose the native path at its start.

## 4. Every drag source × drop target

### A bug the table found: a page's stack cell carried its top member only

- **Root cause.** In "Everything else" a stack draws as one cell, its top member's (`RestSection`, R-25). `PageDnd` took the dragged ids from the cell's item and the selection, so a stack's cell dropped on a sidebar row added one item. The library's stack tile drags every member (`StackCard`), so the same gesture did two different things.
- **Change.** `PageDnd` reads the stack a cell stands for (`data-stack`) and, for a drop outside the page, carries every member in view (`outIds` on the drag; `stackMembersInView`). The live region counts them ("Let go to move 2 items into it"). The ⌥-drag of a stack's cell carries every member and link too. Inside the page the cell still moves as its top member (R-25), unchanged.
- **Tests.** `vitest:page_to_collection` "a stack's cell takes every member in view outside the page" (failed before: "move 1 item"); `vitest:page_native_drag` "a stack's cell carries every member in view and their links"; `e2e:web_stack_out` "a stack's cell on a page, dropped on a sidebar row, takes every member there" (both members join Office, "Added 2 items to Office", they stay stacked).
- **How it slipped through.** Round 1's matrix had no row for a page's stack cell: it listed sources by drag system, not by what a cell stands for.

### The table

"Works" means the drop does what the target says. "n/a" means the two are never on screen together, or the source is not an item. Native drops are not run headless: those rows have a unit test and, where marked, a real-gesture e2e up to the drop.

| Source | Target | Works? | Test |
|---|---|---|---|
| Library card (native) | Sidebar row, any depth | yes (add) | `vitest:drag_to_collection` (native drop not run) |
| Library card | Rail tile | yes | `e2e:web_rail_drop` lights it (real gesture, drop not run) |
| Library card | Rail flyout row | yes | `e2e:web_rail_drop` flyout opens, row lights (drop not run); `vitest:rail_flyout_drop` drop |
| Library card | Home card, pile, folder, chip | yes | `vitest:drag_to_collection`, `e2e:web_folders` (synthetic, allowlisted) |
| Library card | Another card (make a stack, 500 ms hold) | yes | `vitest:stack_ui`, `e2e:web_stacks` (synthetic, allowlisted) |
| Library card | Another app | yes (link) | `payload.ts` writes `text/uri-list` (drop not run) |
| Library card | The open stack sheet ("drag into the open stack", R-26) | **no** | The sheet is modal: no grid card can be dragged while it is open. Listed, see Open |
| Library stack tile | Collection targets, a card, another app | yes (every member) | `useItemDragSource` with the members (no test of its own: Open) |
| Pinned strip tile | Sidebar row, Home card; reorder pins | yes | `vitest:pinned_drag`, `vitest:pin_move` |
| Page card (dnd-kit) | Rows, Everything else, row header, Cards tab | yes | `e2e:web_collection_page`, `e2e:web_page_cards_tab` |
| Page card | Sidebar row, any depth | yes (add; move if below the page) | `e2e:web_page_drag` |
| Page card | Rail tile | yes | `e2e:web_rail_drop` (new) |
| Page card | Rail flyout row | **was broken, fixed** | `e2e:web_rail_drop` (new, 2), `vitest:rail_flyout_drop` |
| Page card | Subcollection card, collection card block | yes (move) | `e2e:web_page_drag`, `e2e:web_nested_page` |
| Page card | Board on the page | yes | `e2e:web_board` |
| Page card | Another card (make a stack) | no, by design | A page drag onto a card reorders. "Create stack" in the menu covers it |
| Page card | Home, Everything, nav entries, tabs of other pages | nothing (correct) | `e2e:web_page_drag` (Home) |
| Page card | Another app | **was no, now with ⌥** | `e2e:web_page_drag` ⌥-drag (drop not run), `vitest:page_native_drag` |
| Page card with ⌥ (native) | Sidebar row, rail, flyout, collection cards | yes (add) | Same native targets as a library card (drop not run) |
| Page card with ⌥ | Page rows | no, by design | ⌥ is the way out of the app; a plain drag reorders |
| Page stack cell | Collection targets outside the page | **was top member only, fixed: every member in view** | `vitest:page_to_collection` (+1), `e2e:web_stack_out` (new) |
| Page stack cell | Page rows | top member only | By design (R-25: its top member stands for it). Listed |
| Page stack cell with ⌥ | Another app | yes (every member's link) | `vitest:page_native_drag` |
| Stack sheet member | Reorder in the sheet | yes | `e2e:web_stack_cover` |
| Stack sheet member | Sidebar row | **was no, fixed** | `e2e:web_stack_out`, `vitest:stack_drag_out` |
| Stack sheet member | Rail tile, flyout row | **was no, fixed** | `e2e:web_rail_drop` (flyout row) |
| Stack sheet member | Subcollection card on a page | **was no, fixed** | `e2e:web_stack_out` |
| Stack sheet member | Home card, folder, collection block | **was no, fixed** (same registry) | `vitest:stack_drag_out` covers the path; no e2e of these three |
| Stack sheet member | The grid or page behind (out of the stack) | **was no, fixed** | `e2e:web_stack_out` |
| Stack sheet member | A place in a page row | **no** | A release over the page takes it out of the stack only. Open |
| Stack sheet member | Another card or stack tile | **no** | Stack targets take native drops only; a release there takes it out only. Open |
| Stack sheet member | Board on the page | **no** | The board hears page drags only; a release takes it out only. Open |
| Stack sheet member | Another app | **no** | Pointer drag; no ⌥ path in the sheet. Open |
| Block handle (dnd-kit) | Reorder, onto a tab | yes | `e2e:web_collection_page` |
| Tab (dnd-kit) | Reorder tabs | yes | `e2e:web_page_cards_tab` |
| Insert preset (dnd-kit) | Between blocks | yes | No drag test (inserts are clicked in e2e). Open |
| Sidebar collection row (native) | Nest, reorder, Collections head | yes | `e2e:web_nested_sidebar` (synthetic, allowlisted) |
| Notebook page tab (native, own type) | Reorder pages | yes | Not checked this round (notebook's own) |
| Hover bar "Open the source" (a link) | Another app | yes (browser default) | Not tested |
| Hover bar link | Sidebar row | nothing | It carries no item ids. Listed |
| Files or links from another app | Window capture, cover band, board, icon picker, report | yes | `vitest:capture_drop` and others (native drop not run) |

Keyboard paths: "Move to" and "Add to collection" in a card's menu; ⌥ and the arrows inside a page and inside the sheet; "Remove from stack" (with Undo now) in the sheet.

## Pattern sweep

| Kind of mistake | Sites | Fixed |
|---|---|---|
| A drag surface with its own pointer code that never asks the shared drop-target registry | Stack sheet (fixed). Board (`BoardBlock` `useDndMonitor` and its own rect test): only page drags reach it. Notebook page tabs, tabs bar, block list, cover reposition (`PageHeader`): not item drags, n/a | Sheet fixed; board listed |
| What the drag draws under the pointer takes the pointer's events | dnd-kit's `.drag-layer` (fixed, it also covers the block and preset overlays). The sheet's lifted card and token were already `pointer-events: none` | Fixed |
| A side effect after a drop wired to the native `onDrop` only | Rail flyout rows (fixed). The other wrappers of a target's `onDrop` (`Sidebar.tsx` collection drags, `FolderStack` `stopPropagation`) have no after-drop effect | Fixed |
| A drop made by its caller that the target never hears of | `PageDnd`'s move into a child, the sheet's take-out (both now call `landed()`) | Fixed |
| A source that never makes a native drag, so nothing can leave the browser | Page cards (⌥, fixed); page stack cells (⌥, fixed); stack sheet members (listed); block handles, tabs, presets (not items, n/a) | Partly |
| One cell standing for many items carries only the top one | Page stack cell to an outside target (fixed), with ⌥ (fixed); in-page moves (by design, listed); the stack cell's hover bar acts on the top member, in the library's tile too (menu, not a drag, listed) | Partly |
| A press on a toast's action dismisses the open modal | Stack sheet (fixed). Every `DialogContent` in `ui/kit/dialog.tsx` has the same Radix rule: Settings, Attention, Bench, Smart rule, Name, Confirm, Sign out, Report a problem, Style gallery, title style. It bites only where a toast with an action shows while the dialog stays open; not checked one by one (not this area) | Sheet fixed; kit listed |
| An action whose toast offers no Undo | "Remove from stack" (fixed). "Add to stack" (a card dropped on a stack tile) undoes with `remove`, which loses a member's earlier stack (listed) | Partly |

## Verification

- Unit: the 7 files above (48 tests), and 29 files, 233 tests around them (stacks, drag, page dnd, rail, sidebar tree, Home, views, page view and shell, undo). All pass.
- e2e on my port (`E2E_PORT=5204`, own build): `web_stack_out` 5/5, `web_rail_drop` 5/5, `web_page_drag` 7/7 (the ⌥-drag is new; selections are real ⌘-clicks now, which paid the spec's entry in `e2e/synthetic-gestures.json`, so I removed it).
- Regression run, 14 specs on one build: `web_page_drag`, `web_stack_out`, `web_rail_drop`, `web_stack_cover`, `web_stacks`, `web_collection_page`, `web_nested_page`, `web_folders`, `web_nested_sidebar`, `web_organize`, `web_board`, `web_page_cards_tab`, `web_collection_icons`, `web_capture`: 71 of 72 pass. The one failure is `web_organize` "a tag added on the Mac reaches the browser": the harness's new real `click` finds the sidebar's tag row covered by a card picture (`img.img-fade`) after Escape. No drag runs in that test; it is for the harness and overlay owners.
- Final run on a fresh build after the last change (the stack cell's members): `web_page_drag`, `web_stack_out`, `web_rail_drop`, `web_stack_cover`, `web_collection_page`, `web_board`: 6 files, 25 of 25 pass.
- `tsc --noEmit`, ESLint and Prettier: clean on my files. `src/e2e_gestures.test.ts` (the real-gestures rule) flags only another agent's scratch files (`zz_r2_*`), none of mine.
- Before-fix runs: the unit tests above failed first, as noted. The e2e for item 2 failed on the shared tree before its fix, with the probe above. I did not rebuild the old code for the other new specs (no reverts in a shared tree): their first assertions need code that did not exist.

### On the prod copy (real input, `.prod-copy` account, my own build on port 5204)

- **A page card onto a rail flyout row, 1440 px.** Sidebar folded, a card dragged from a child collection's page onto its parent's rail tile: the flyout opened mid-drag, the card moved into it, "Wall Decor" lit "Add to Wall Decor", the drop added it, the toast said "Added 1 item to Wall Decor", and the flyout closed. A real press on the toast's Undo took it out again (the server shows the membership added and deleted 2 s later).
- **A stack member out of its sheet, 1440 px.** The copy has no stacks, so the check made one from real cards (⌘-click, Create stack). Dragged past the sheet's left edge onto the Apartment row: the sheet faded away, the row lit "Add to Apartment", the token waited beside the pointer. The release said "Took 1 item out of Stack of 2 and added it to Apartment", and the stack of two went, closing the sheet.
- **The same at 390 px.** On a stack of three real cards: past the sheet's bottom edge (the sheet fills the width but a 16 px gutter, so the bottom and top are the ways out), the sheet stepped aside and the live region said "Out of the stack. Let go to take it out, or press Escape to keep it." The release left two in the sheet with "Took 1 item out of Stack of 3". A real press on the toast's Undo put the member back in its place with the sheet still open (the toast fix, on real data).
- **The copy was put back.** The first check pressed the wrong toast's Undo (two showed), and two runs stopped early, so they left three stacks and one membership in Apartment. I removed them through the sync engine signed in as the copy's account (`Stacker.unstack`, `Organizer.setMembership`), and checked the server: no live stack, no stacked item, the Apartment membership deleted. What stays: tombstones of those stack and membership rows, and device rows for the test browsers and the clean-up. Those runs also picked three of another agent's fresh notes (created on the copy minutes before) as stack members; they are unstacked again.
- Seen, not chased: on Home, a stack made with "Create stack" once took several seconds to show as a tile, and once did not show within 60 s after a reload, though the server had it. Not drag code; for the stacks or Home owners.
- Screenshots (a supplement): `sheet-out-1440.png`, `sheet-out-390.png`, `flyout-drop-1440.png`, kept out of the repo.

## Open

- A stack member can't be put at a chosen place in a page row: over the page it only leaves the stack, and shows in "Everything else" by its own order. Doing it needs the page's slot logic (`PageDnd`, `order.ts`) reachable from the sheet, and one Undo across the page's edit stack and the library's.
- A stack member can't go into another stack, onto a board, or out of the browser: those targets hear native drags or page drags only. A release there only takes it out of the stack.
- R-26's "drag into the open stack" can't happen: the sheet is modal, so no grid card can be dragged while it is open.
- The ⌥-drag has no visible hint, and `page.drag.instructions` doesn't mention it.
- Other modal dialogs (`ui/kit/dialog.tsx`) still close on a press on a toast's action; check each that shows a toast with an action while it stays open.
- "Add to stack" (a card dropped on a stack tile) undoes with `Stacker.remove`, which loses a member's earlier stack; `takeOut` and `putBack` would fit.
- No test of their own: the library stack tile's drag (every member), the Insert panel's preset drag.
- `web_organize` fails on the shared tree (above), not in drag code.

## For the coordinator

- Shared files touched, each by a small edit: `web/src/messages/en.json` (the `stack.*` strings), `web/src/styles.css` (the `.drag-layer` block after `.page-lifted`), `web/src/styles/stacks.css` (after `.stack-lifted`), `web/e2e/synthetic-gestures.json` (the `web_page_drag.spec.ts` entry removed).
- `outsideDropMode` moved to `pointerTargets.ts`; `PageDnd` re-exports it.
- Docs to update in the integration round: R-28 in `07-web-library-design.md` still says "Not covered: dragging a member out of a stack sheet, and a page card dropped on another app".

## Review fixes (2026-12-01)

An independent review checked this area and found four medium and four low problems. Each one was checked again here, then fixed at its root with a test that failed first. One was fixed only in part (6, below), and one was judged and left as is (part of 7). No finding was rejected outright.

### 1. A page's stack cell took a member that sits in a row (medium, fixed)

- **Root cause.** `stackMembersInView` kept every member of the stack found in the page's lookup, and the lookup holds the items of every container, the rows too. The cell stands only for the members in "Everything else" (`RestSection` `collapseRest`). A member placed in a row is drawn there as its own card, but it went with the cell. The cell said 2 and the drop added 3. In "move" mode (onto a child of the page) it would also have taken the row's card off the page.
- **Change.** `PageDnd` reads what the cell stands for with the same `collapseRest` that draws it (`stackCellMembers`). The plain drag and the ⌥-drag both use it.
- **Tests.** `vitest:page_to_collection` now has a third member in the page's row. It failed first ("move 3 items"). `vitest:page_native_drag` has the same for the ⌥-drag (it failed first). `e2e:web_stack_out` "a stack's cell takes only the members it stands for: one placed in a row stays" (new): on Bedroom's page, the cell says 2, the live region says "Let go to add 2 items", 2 join Office on the server, the row's member does not.

### 2. In the stack sheet, the first ⌘Z after the toast's Undo did nothing (medium, fixed)

- **Root cause.** The sheet keeps its own list of what ⌘Z undoes (reorders and take-outs). The toast's Undo takes a take-out off the library's undo stack, but the sheet's list kept it. The next ⌘Z popped that dead step, `libraryUndo.undoStep` returned false, and the key was used up.
- **Change.** `LibraryUndo.has(step)` (one small method in `undo.ts`). The sheet skips steps that are no longer on the library's stack, so the key goes to the step before.
- **Tests.** `vitest:stack_drag_out` "⌘Z after the toast's Undo undoes the step before it" (failed first: `restore` never called). `e2e:web_stack_out` "⌘Z after the toast's Undo undoes the reorder before it, at the first press" (new): a real reorder, a real drag out, a real press on the toast's Undo, then one real ⌘Z puts the keys back to F, G, H on the server.
- A step that `stillDone` drops still uses up the key, as in the library's own ⌘Z: its toast says it changed. That is deliberate.

### 3. The e2e "real press on the toast's Undo" did not press anything (medium, fixed)

- **Root cause.** The specs pressed Undo with the harness's `click()`, which calls `el.click()` unless `E2E_REAL_CLICK=1`. It sends no pointer and moves no focus, so the fix it was meant to prove (Radix's press outside) was never exercised in `make test-web-e2e`.
- **Change.** Every Undo press in this area's specs is a real one now (`press`, the pointer travels to the button, then down and up): `web_stack_out` (a helper picks the toast that says what was done, as a person reads it), `web_rail_drop`, `web_page_drag`. `web_rail_drop`'s "Fold the sidebar" is a real press too. No spec of this area calls `click()` any more.

### 4. Focus fell to the page when a take-out dissolved the stack (medium, fixed)

- **Root cause.** Round 2 closes the sheet when a take-out leaves one member (R-26). On close, `returnFocus` looked for the stack's tile, which is gone, so the focus landed on the body. "Remove from stack" is reachable by keyboard, so a keyboard user lost their place. Unstack had the same gap.
- **Change.** When the stack goes, the sheet notes the member left (for Unstack, the one on top). On close it waits, up to about a second, for that member's own card (outside any stack's tile) and focuses it. It leaves a focus someone put elsewhere meanwhile.
- **Two more bugs the real gestures found on the way.**
  - The first fix read the member left after the take-out. The e2e still saw the body: the library reads the take-out before the membership write that follows it is done, so the sheet's order shown was already empty. The sheet now reads the member left before it writes (and Unstack reads the top member before it unstacks). The unit test now models that early read, and it failed before this second change.
  - Return on the corner's "Remove from stack" opened the item instead. The member's key handler took every Return that bubbled up to it and cancelled the button's press, so the keyboard could not take a member out at all. This was in the code before round 2. Now Return opens the item only when the member itself has the focus. The same mistake was in the library's stack tile: Return or Space on its card's hover bar (Favorite, Add to collection, More) opened the stack. `StackCard` now leaves a key on a control inside the tile to that control, as the grid's own shortcuts already do (`organize/shortcuts.ts`, "in-card").
- **Tests.** `vitest:stack_drag_out` "when the stack went, the focus goes to the member left" (failed first: the body had it). `vitest:stack_ui` "Return on a control inside a member presses that control" and "Return or Space on a control inside the tile presses that control" (both failed first). `e2e:web_stack_out`: after the drag that dissolves Apartment's stack, the focus is on the hook's card. "Remove from stack by keyboard on a stack of two" (new): real Tabs to the corner button, a real Return, and the focus is on the other member's card.

### 5. The table cited a test that drags nothing onto a board (low, fixed)

- `e2e:web_board` adds its item through "Add from collection". The row now cites `e2e:web_page_drag` "a page card dropped on a whiteboard on its page adds it there once" (new). A real pointer drag of Office's note onto Office's board: the board says `data-drop="over"`, the cursor over the canvas is a grab, the server gets exactly one element, and the note stays Office's.
- New row: a page stack cell dropped on a board adds its top member only (`BoardBlock` reads `data.itemId`). That matches the rule inside the page (R-25: a cell moves as its top member). Listed, not changed: the board is the whiteboard area's.

### 6. Undoing a take-out that dissolved a post stack made a manual stack (low, fixed in part)

- **Checked.** Two claims hold. Undo made a manual stack with the post's handle written in as a fixed name ("@lumen"), and its link and origin were lost. The same was true of Unstack's Undo, which also showed "Stack of N" in place of the handle. One claim does not hold. A new save of the same post does not go to the deleted row: `extension/src/acquire/save.ts` `postStackFields` sees the tombstone and saves the image unstacked.
- **Root cause.** The snapshot kept `stackName(stack)` (the label shown) in place of the stack's own fields.
- **Change.** The snapshot keeps the stored name, the origin and the post's link (`stackOrigin`). `Stacker.create` takes `origin` and `sourceUrl`, so the stack made again is a post stack that shows its handle. The sheet's Unstack does the same.
- **Not possible.** The post's own id. The server restores items only (`0005_write_path.sql`: a `restore` of any other entity is refused), so a deleted stack row can't come back, and a migration is out of scope. The stack made again has a new id.
- **Tests.** `vitest:stack_take` "a post stack that went comes back a post stack" (failed first), and the dissolved snapshot's fields. `vitest:stack_ui` "Unstack of a post stack, undone, makes a post stack again" (failed first).

### 7. The drag layer's `pointer-events: none` was only half covered (low, fixed in part)

- **Cursor (fixed).** The grab cursor came from what the overlay drew (`.page-lifted`, `.page-insert-chip`). The overlay takes no pointer now, so a block, tab or preset drag showed whatever was under the pointer, such as an I-beam over text. `PageDnd` now sets the root's `data-card-drag` for every page drag, not only a card's. `vitest:drag_cursor` (new, 3: block, tab, preset; all failed first). `e2e:web_page_drag` "a block moved by its handle keeps the grab cursor" (new, real handle drag).
- **Video hover previews (fixed).** A video card a page drag passed over started its preview. `Video.tsx` ignores a pointer that comes in with a button held. `vitest:video_face` "stays a poster when the pointer comes in carrying a drag" (failed first).
- **Listed, not changed.** `board/offsets.ts` refreshes the board's offset on `pointerenter` and `pointermove`. A page drag now reaches it, and it refreshes at most once each time the canvas has moved. That file is the whiteboard area's. A home card in a strip shows its hover look under a drag, and the notebook's tab strip keeps its tab names while the pointer is over it: both are harmless. A pile row (`ItemField`, layout "stack") fans out on `mouseenter` under a drag as it does under a hover, which shows its places. Left as is, not measured.
- The card lift the reviewer looked for did not reproduce: the reorder's placeholder takes the slot under the pointer.

### 8. A member that crossed the sheet's edge was out for good (low, fixed)

- **Root cause.** The out branch of the sheet's pointer move never looked back at the sheet, and out began at the edge itself.
- **Change.** Out begins 12 px past the edge (`OUT_SLACK`), so a hand that overshoots a little keeps reordering. Back over the sheet, the member is a reorder again: the sheet comes back, nothing outside is lit, and the live region says "Back in the stack". Out needs 12 px past the edge and back needs only the edge, so a wobble on the edge does not flip it.
- **Not over what is drawn there.** The first version came back anywhere over the sheet's box, and `e2e:web_rail_drop` caught it: a rail flyout opened mid-drag lies partly over the sheet's box, so the member came back before it reached the Sink row. Now it comes back only over what the open sheet covers (the app behind its modal, which Radix marks `data-aria-hidden`), and not over a collection that takes the drop there. A flyout opened since, or a target, keeps it out. A target behind the sheet's box can still be reached only from its edge: crossing plain page content inside the box brings the member back first. That is the price of the way back.
- On a phone, a swipe on a member still drags it (members have `touch-action: none`, as before round 2). A swipe that comes back over the sheet before it ends now keeps the member. One that ends outside takes it out, with Undo.
- **Tests.** `vitest:stack_drag_out` "comes back into the reorder when the pointer comes back over the sheet", "a few pixels past the edge is not out yet" and "stays out over a target drawn where the sheet was" (all three failed first). `e2e:web_stack_out` "a member that crosses the sheet's edge and comes back is a reorder again" (new, real gesture: 40 px out, then back to the middle, and the server still has it stacked).

### The table, corrected

| Source | Target | Works? | Test |
|---|---|---|---|
| Page card | Board on the page | yes (adds one element; the card stays where it is) | `e2e:web_page_drag` "a page card dropped on a whiteboard…" (new) |
| Page stack cell | Collection targets outside the page | yes: the members the cell stands for, not one placed in a row (fixed twice) | `vitest:page_to_collection`, `e2e:web_stack_out` (2) |
| Page stack cell | Board on the page | top member only (as inside the page, R-25) | Not tested. Listed |
| Page stack cell with ⌥ | Another app | yes: the cell's members and their links | `vitest:page_native_drag` |
| Stack sheet member | The grid or page behind (out of the stack) | yes, and back over the sheet it is a reorder again | `e2e:web_stack_out`, `vitest:stack_drag_out` |

These rows replace the ones of the same pair in the table above. The others stand.

### Pattern sweep

| Kind of mistake | Sites | Fixed |
|---|---|---|
| A list of undo steps kept beside the library's stack and never checked against it | The stack sheet's `undos` (fixed). The page's own edit stack is a separate stack (`core/page/editor.ts`), and the library watches it rather than copying it. No other component keeps library steps | Fixed |
| A container's key handler takes Return or Space that bubbled up from a control inside it | The sheet's members and the library's stack tile (fixed). The library grid already leaves them to the control (`shortcuts.ts`). A page's stack cell (`ItemField` `keyStack`, a capture handler on the cell) has the same mistake: Return on its card's hover bar opens the stack. Listed: `ItemField.tsx` is being changed by the layout area | Partly |
| State read after an await that the library's live read may have changed | The sheet's member left and top member (fixed). Unstack's ids and cover were already read before | Fixed |
| A dialog's close returns the focus to something the action removed | Stack sheet on a dissolving take-out and on Unstack (fixed). "Delete stack and items…" sends the members to the Trash, so there is no card to focus: left to the page. Promote goes to the new collection's page | Partly |
| A snapshot for Undo that keeps what is shown, not what is stored | `takeOut`'s dissolved snapshot and the sheet's Unstack (fixed). Rename keeps the stored name (already right) | Fixed |
| An e2e that presses with `click()` (`el.click()`) where the fix depends on a real press | This area's specs (fixed). Other areas' specs still call `click()`; the harness lists them (`round2-harness.md`) | This area fixed |
| A hover handler that fires under a drag now that the drag layer lets the pointer through | Video previews (fixed), the cursor (fixed); board offsets, strip hover, notebook tab hold, pile fan (listed above) | Partly |

### Verification

- Unit, on the shared tree after the last change: 20 files, 183 tests pass (`stack_take`, `stacks`, `src/ui/library/stacks/`, `src/ui/library/drag/`, `rail_flyout_drop`, `rail_flyout`, `src/ui/page/dnd/`, `video_face`, `undo`, `page_items`, `nav`). The gesture rule (`src/e2e_gestures.test.ts`) passes, 67 of 67.
- e2e on port 5204, fresh build: `web_stack_out` (9), `web_rail_drop` (5) and `web_page_drag` (9), 23 of 23. Again on the same build: 23 of 23.
- Nearby specs on the same build: `web_stack_cover`, `web_stacks`, `web_folders`, `web_collection_page`, `web_nested_page`, `web_nested_sidebar`, `web_page_cards_tab` and `web_board`, 8 files, 44 of 44.
- `tsc --noEmit` is clean. ESLint and Prettier are clean on every file changed here.
- Each new unit test failed first, as noted above. The new e2e tests were not run against the old code: no reverts on a shared tree.
- Not checked on the prod copy this time. These fixes are about stacks, and the copy has none. Making one would write to it.
- Shared files changed by these fixes, each with one small edit: `web/src/ui/library/undo.ts` (`LibraryUndo.has`) and `web/src/messages/en.json` (`stack.drag.back`). `web/src/ui/faces/Video.tsx` also has a small edit (a pointer that comes in with a button held starts no preview).
- No scratch spec is left (`web/e2e/zz_drag_focus.spec.ts` is deleted). The `zz_r2_*` files there belong to the harness area.
