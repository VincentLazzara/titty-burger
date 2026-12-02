# Dragging cards between places (2026-11-29)

User report: "Bug: can't drag from organization to any other folder/grouping" (the Organization page, a subcollection of Apartment, with its cards in masonry). Checked on the local copy of the real library (`make prod-copy`). In that copy Organization is `01a2253f-7da0-7000-bcf6-3560fcefca78`. The id in the brief (`…-a126-a18d116c7437`) does not exist locally; its last segment belongs to Art Ideas.

## Root cause

The app has two drag systems and nothing connected them.

- A collection page's cards drag with dnd-kit, using pointer events. They are `useDraggable` cells (`web/src/ui/page/items/ItemField.tsx:645`), not `draggable=true`, so the browser never fires a drag event for them.
- The page's `DndContext` wraps the page only (`web/src/ui/page/CollectionPage.tsx:402`). The sidebar is outside it.
- Sidebar rows, rail tiles, Home cards, piles and folders accept only native HTML5 drops that carry `application/x-saver-items` (`web/src/ui/library/drag/useCollectionDropTarget.ts:90-120`).
- Over the sidebar, dnd-kit finds no droppable, so `PageDnd.onDragEnd` gets `e.over === null` and returns (`web/src/ui/page/dnd/PageDnd.tsx:424`). The only feedback is dnd-kit's screen-reader line, "Draggable item … was dropped".
- The same gap affected collection card blocks on a page (ADR-0018 §4). Their dnd-kit zone is disabled outside the children strip (`subDrop.ts:23`; only `Nested.tsx:87` provides the context), and they never get native events.
- The plan made this a known gap: R-28 (`docs/dev-plan/07-web-library-design.md:54`) and WP-10.24 put "dragging from a collection page to the sidebar" out of scope.

Reproduced on the prod copy (Organization → sidebar Bathroom, real pointer drag): the card lifted, the row never lit (`data-drop-over` null), and the membership stayed 0 → 0.

## Fix

There is now one drop-target abstraction that both systems use.

- `web/src/ui/library/drag/pointerTargets.ts` (new) is a registry of collection drop targets for pointer drags.
  - `useCollectionDropTarget` registers every target under a `useId` key, which the element carries as `data-drop-key`. Every sidebar row (nested too), rail tile, rail flyout row, Home card, pile, folder and collection card block is covered without touching those components.
  - `dropTargetAt(x, y)` uses `document.elementsFromPoint`. It sees through the lifted card and respects clipping and scroll.
  - `PointerDropSession` lights one target at a time.
- `PageDnd` asks the registry only when dnd-kit has no page zone under the pointer. Page rows, headers and subcollection cards keep priority.
  - While a target is hovered, it lights it with the same wash, accent ring and label as a library drag, and it drops on it at release.
  - It also checks the target once more at release, in case the pointer moved in under one frame.
- Drop semantics match the library drag (R-28): **add** the items that are not members yet, with "Added N items to X" and Undo.
  - Exception: a collection **below** the page receives the page's own items as a **move** ("Move to X", Undo via `moveIntoSubcollection`), as its subcollection card already did. Otherwise the items would show twice (own items plus read-down). This is decided in `outsideDropMode`.
  - Items from a read-down section are added, not moved, because they are not the page's to take out.
- `LiftedCard` gains `aside`. Over an outside target the card shrinks to a token of at most 96 px below-right of the pointer. Before this, the full-size card covered the row it was about to drop on (seen on real data).
- No changes to `Sidebar.tsx`, `CollectionPage.tsx` or `en.json`. The existing strings `drag.addTo`, `drag.added` and `page.sub.moveInto` are reused.

## Tests

- `vitest:page_to_collection` (new, 4 tests) drives dnd-kit's own pointer sensor in jsdom: press, moves past 6 px, release.
  - From Organization's page, the nested row Apartment > Bathroom > Sink lights "Add to Sink". Home lights nothing.
  - The drop adds with Undo.
  - A selection dropped on a row below the page moves ("Move to Bathroom").
  - A release over a non-collection does nothing.
  - `outsideDropMode` cases are covered.
  - All 3 behaviour tests fail on the old code.
- `vitest:drag_lift`: added "waits beside the pointer as a small token".
- `e2e:web_page_drag` (new, 4 tests) uses real Puppeteer mouse gestures in Firefox, with its own seeded data:
  - A page card moves over Home (nothing lit), then onto the nested Sink row: it lights "Add to Sink", the server membership is added, and Undo removes it.
  - A ⌘-selection of 2 dropped on the Bedroom row moves into Bedroom.
  - A page card dropped on a subcollection card in the strip moves into it.
  - A page card dropped on a collection card block moves into it.
  - On a HEAD build, 3 of the 4 fail. The strip-card path already worked.

## Verification

| Check | Command | Result |
|---|---|---|
| Unit tests for my files | `pnpm --filter @saver/web exec vitest run src/ui/page/dnd src/ui/library/drag` | 27/27 pass |
| Related unit tests (sidebar, home, rail, stacks, views, blocks) | same runner | 146/146 pass |
| Full web unit suite, HEAD plus only my changes (isolated snapshot) | `vitest run` | 2534 pass, 7 fail. Cutout, effects and web_session fail on pure HEAD too. `folder_stack` passes alone (20/20), so it was a load flake. |
| Full web unit suite, shared working tree | `vitest run` | 2828 pass, 22 fail, all in other agents' in-progress files (board dock, notebook paste, `no_native_titles`, cutouts). The same files pass on HEAD plus my changes. |
| Typecheck | `tsc --noEmit` | Clean for my files. Remaining errors are in others' files (`zz_audit_*`, RichText, TabsBar, `row_settle`). |
| Lint and format | eslint, prettier | Clean for my files |
| e2e regression | `web_collection_page`, `web_nested_page`, `web_board`, `web_stacks`, `web_nested_sidebar`, `web_folders`, `web_organize`, `web_page_drag` | 40 tests. One `web_board` pen-stroke sampling flake (3 points instead of more than 5) passed on rerun and passes on HEAD. |

The e2e runs used an isolated snapshot (HEAD plus my files) on port 5185. Other agents' unfinished files (a missing `pastedBlocks` export, a missing `page_notebook.css`, a missing `core/page/tabs` import) kept breaking the shared build.

Real data (prod copy, Organization → Bathroom row): the row lit with Bathroom's accent ring, and the card waited as a token beside the pointer. The toast said "Added 1 item to Bathroom". The membership went 0 → 1, and Undo took it back to 0. The copy was left as it was.

## Drag matrix

Real gestures on seeded data, HEAD build compared with the fixed build.

| Source | Target | Before | Now | Evidence |
|---|---|---|---|---|
| Page card (dnd-kit) | Row, Everything else, reorder, row header | works | works | `e2e:web_collection_page` |
| Page card | Subcollection card or folder in the strip | works (move) | works | `e2e:web_nested_page`, `e2e:web_page_drag` |
| Page card | Collection card block (ADR-0018 §4) | **broken** | works (move) | `e2e:web_page_drag` |
| Page card | Sidebar row, top-level or nested | **broken** | works (add; move if below the page) | `e2e:web_page_drag`, prod copy |
| Page card | Rail tile (folded sidebar) | **broken** | works | real-gesture matrix |
| Page card | Rail flyout child row | broken | should work (same hook) | not exercised |
| Page card | Board on the page | works | works | real-gesture matrix |
| Page card | Home, Everything and other nav entries | nothing | nothing (correct) | `e2e:web_page_drag`, matrix |
| Page card | Tab | nothing | nothing | Not defined: items live in rows, and Everything else spans tabs |
| Page card | Chip inside a folder (grandchild) | not reachable | not reachable | Corrected in review: page folders get no chips (only All collections draws them). If chips are ever drawn on a page, the topmost rule picks the chip (`vitest:pointer_targets`). |
| Page card | Another app (`text/uri-list`) | no | no | **Gap** by design: dnd-kit carries no DataTransfer |
| Pinned strip tile (native) | Reorder pins | works | works | |
| Pinned strip tile | Sidebar row, Home card | **broken** | works (fixed in review) | `vitest:pinned_drag` |
| Library card (native) | Sidebar row, rail, Home card, pile, folder, chip | works | works | `e2e:web_stacks`, `web_folders` (synthetic events) |
| Library card | Card, to make a stack | works | works | `e2e:web_stacks` (synthetic) |
| Stack sheet member | Sidebar row | no | no | **Gap**: `StackSheet.tsx:425` cancels native drag in favour of its own pointer reorder |
| Block handle (dnd-kit) | Reorder, or onto a tab | works | works | `e2e:web_collection_page`. The tab path is under active edit by another agent. |
| Tab | Reorder tabs | works | works | |
| Insert preset | Between blocks | works | works | e2e inserts by click only |
| Sidebar collection row (native) | Nest or reorder, Collections head | works | works | `e2e:web_nested_sidebar` (synthetic) |
| Desktop files | Window capture, cover band, board (refused), icon picker | works | works | |

Library grids and collection pages never show together, so library card → page targets does not apply.

## How this slipped through

- Each drag system was tested on its own. dnd-kit drags (page) were tested only against page targets with real pointer gestures. Native drags (library, sidebar) were tested only with synthetic `DragEvent`s dispatched in the page (`web_stacks`, `web_nested_sidebar`).
- No test crossed from one system to the other. The plan explicitly deferred the crossing (R-28, R-59, WP-10.24 "Out of scope"), and no test recorded that deferral as a known gap.
- The harness cannot drive native drops with a real mouse. A probe on a blank page under Puppeteer/WebDriver BiDi in this Firefox delivered `dragstart`, `dragenter` and `dragover` on mouse up, but never `drop` or `dragend`. That is why native tests are synthetic. Synthetic events also skip the question "does this source fire native events at all", which is exactly what failed here.
- Collection card blocks reused `CollectionCard`, whose dnd-kit zone only turns on inside the children strip. No test dropped a page card on a block.

## Same pattern elsewhere

Other seams between two interaction systems:

- **Pinned strip** (native, its own MIME) → collection targets: broken (above).
- **Stack sheet** (custom pointer reorder) → sidebar: no way out. It could call `dropTargetAt` on release in the same way.
- **Folder chips** inside a folder: not drawn on pages (corrected in review). Subcollection cards now go through the registry, topmost first.
- **Board** (`BoardBlock` `useDndMonitor` with its own rect hit test) is a third, separate hit-test path for page drags. It could register with the same registry.
- **Capture overlay** (window native listeners) ignores in-app drags by a `dragstart` flag; dnd-kit drags never trip it. That is correct today, but nothing tests it.
- **Keyboard**: ⌥-arrow moves stay inside the page. "Move to" and "Add to collection" in the menus cover the sidebar.

## For the coordinator

- Docs still say this is out of scope: `07-web-library-design.md` R-28 and R-59, `22-phase-10.md` WP-10.24 "Out of scope", and `21-decisions-and-risks.md:1155`.
- `PageDnd.tsx` is being edited at the same time by the tabs agent (`core/page/tabs`). My hunks are separate from theirs.

## Review fixes (2026-11-29)

An independent review raised six points. I checked each against the code before changing anything.

1. **Covers didn't block the drop.** Confirmed: `dropTargetAt` walked down the element stack past non-targets, so a scrim, sheet, menu or toast over a row still let the row take the drop.
   - Now only the topmost element counts, after skipping the lifted card (`[data-lifted]`) and dnd-kit's overlay box (`DRAG_LAYER_CLASS`, passed to `DragOverlay`).
   - The target is the nearest `[data-drop-key]` around that element.
   - A target is ignored when one of its ancestors is `[inert]` or `[aria-hidden="true"]` (behind a modal). Hidden parts inside a row (a folded row's preview tiles) still count.
   - Test: `vitest:pointer_targets` (stacked elements, overlay, scrim, aria-hidden, inert, chip in folder, session).
2. **Reverse z-order.** Confirmed: dnd-kit's rect-based `over` won whenever it was set.
   - `PageDnd` now asks the registry first. A collection target on top takes the drop.
   - dnd-kit's zone counts only when the topmost element is inside the page document (`[data-page]`), both while hovering and at release. A flyout, sheet or sidebar drawn over a page row no longer drops into that row.
   - Subcollection cards in the strip now go through the same registry. `useSubDrop` adds no dnd-kit zone and its `sub:` branches are gone, so there is one path for collection targets.
   - Test: `vitest:page_to_collection`. A page row whose rect spans the whole window loses to a sidebar row, and to a scrim or a modal over a row. It still takes a drop when the page is on top.
3. **Undo after a move.** Checked: `collection_places` rows are never deleted when a membership is removed (`organize.setMembership` only clears `featured`; migration 0025 says places are never deleted). So Undo puts items back with their row and sort key. No snapshot is needed.
   - Test: `e2e:web_page_drag` "Undo after a move puts the items back in their row, in their order". Two of three items in a named row are moved to Bedroom, then Undo; the row reads the same three in the same order, and Apartment's memberships return on the server.
   - Limit: items never placed in "Everything else" are ordered by membership time, so Undo may change their place in that section.
4. **Wasted hit tests, and the page's own row.**
   - The hit test now reruns only when the pointer moves, a view scrolls, or 250 ms pass (for a flyout or toast appearing under a resting pointer). Release always reads afresh.
   - The page's own collection (its sidebar row) is never lit and takes nothing.
5. **Accessibility.**
   - The lifted card and the token are `aria-hidden`; they are a picture of the card.
   - A live region of `PageDnd`'s own (`data-drag-live`, assertive) says "Over Sink. Let go to add 1 item." or "… move 2 items into it.", then "No longer over Sink.", once per target, like dnd-kit's zone lines.
   - dnd-kit's own `onDragOver` line is muted while a collection is lit or the page isn't on top. Its `onDragEnd` line is muted after a drop outside the page, because the toast (`role=status`) gives the result.
   - New strings: `page.drag.overAdd`, `page.drag.overMove`, `page.drag.offCollection`.
6. **Test gaps.** Added to `vitest:page_to_collection`: Escape mid-hover (row unlit, nothing written; also in `e2e:web_page_drag`), a release before the next frame (the release reads what is under the pointer), a grandchild row ("Move to Sink"), and the page's own row.

Also fixed: **PinnedStrip** (`web/src/ui/library/PinnedStrip.tsx`) now writes the library's card payload on `onDragStart` (`writePayload`, `setActiveDrag`) and clears it on `onDragEnd`. A pin can now be dropped on a sidebar row or a Home card (`vitest:pinned_drag`). It still reorders from its own state.

Still open: **StackSheet** members can't be dragged out (`StackSheet.tsx:425` cancels native drag in favour of its own pointer reorder). Another agent is editing that file. The fix is to call `dropTargetAt` on release of its reorder, as `PageDnd` does.


Verification of the review fixes (shared working tree, port 5185, rerun after the Docker VM restart at 07:15):

- Unit: 21 files, 143 tests pass (dnd, drag, home, rail, sidebar tree, stacks, views, blocks).
- Typecheck and eslint are clean for my files.
- `e2e:web_page_drag`: 6/6.
- `web_nested_page`, `web_board` and `web_page_cards_tab` pass.
- `web_collection_page` fails 4 of 5 on the shared tree, and fails the same way with my hit-test rule switched off in a copy of the tree. So the cause is other in-progress work, not this fix. At the row header's drop point the page's sticky `page-titlebar` is on top, and the drop lands elsewhere (likely the new Cards-tab zone in the title bar). This needs a look from the title/tabs owners.
