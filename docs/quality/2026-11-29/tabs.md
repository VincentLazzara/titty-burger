# Page tabs: where the cards live, and blocks on every tab

The user, 2026-11-29: "Card Pinning and Tabs — Why are ALL cards always pinned to bottom? We need to make a tab. Or an option to have them in an expandable folder. Or in a gallery. But they should not be in todo. Or overview. We should be able to have them in their own tab, rename that tab Pins or Ideas etc. if we want to. And not have it frozen in every page. I'd rather it be the whiteboard." Earlier: "Would like to have whiteboard be pinned, tabbed overview / to do change the todo items / notes. AKA choose ones to have frozen."

## Root cause

- `web/src/ui/page/CollectionPage.tsx:449-450` (at HEAD) rendered `<RestSection />` and `<ReadDownSections />` unconditionally inside the single tab panel. Switching tabs changed only `<BlockList />`.
- `web/src/ui/page/controller.ts:92` (`pageContainers`) always added the `REST` container to the tab's containers. So "Everything else" was also in every tab's selection order, arrow-key geometry and overlay next/previous.
- The design decision behind it: WP-10.15 (commit `c5ad375`) treated "Everything else" as page-level ("all unrowed ones go beneath the rows", 2026-11-07). In the model, a tab is a container of blocks only. Items live in rows (places) or in "Everything else", which has no block, so it had no tab to belong to. `RestSection.tsx:6` says so: "Whether the collection has items, and rows, is the whole page's". `RestSection.tsx:73` (audit #35) hid the "Everything is in a row." line under empty tabs. That fixed the symptom and left the cards where they were.

## Model chosen

The model has three parts (`web/src/core/page/tabs.ts`). None of them needs a migration: everything lives in `block_props` JSON.

1. **Cards tab = a `tab` block with `cards: true`.** It is renamed, reordered and dragged like any tab, and it can hold blocks of its own, such as a heading or a Pile row. A page with tabs and no such block shows a **derived** "Cards" tab, last. Nothing is written until the user edits it: renaming it, moving it, starting to write in it, or moving a block to it. That edit writes the block first, in the same transaction and undo step. Existing pages such as Organization get the tab with no migration and no write on view.
   - Why a real block: a page-style-only pseudo-tab could not hold blocks or rows, and reordering it among real tabs would need a parallel key scheme.
   - If two devices each create a Cards tab block, the first one in tab order holds the cards and the other is an ordinary tab.
2. **`cards_place` page-style key** (`'tab'` by default, `'every'` or `'first'`; validated in `style.ts`). `'every'` is the old behaviour ("frozen"). `'first'` is what "Remove tab" does: the cards go under the first tab. While the cards are elsewhere, a Cards tab block that is empty is hidden. Choosing "In a tab of their own" again brings it back with its name and place.
3. **`frozen: true` on any block** ("Show on every tab" in the block menu, shown only on tabbed pages). Frozen blocks render in a group at the top of every tab, above that tab's own blocks, in page order. Reasons for the top: the block never moves when the user switches tabs, the tab bar stays under the head, and the same element stays mounted, so a whiteboard does not reload (the e2e test checks this). A frozen block has no drag handle and no move or insert items. A page without tabs ignores all three parts.

**Folder and gallery:** the existing row layouts already cover both. "Gallery" (`grid`) is in the row and Everything else layouts. "Pile" (`stack`) is a collapsed stack with "Show all N cards", which works as an expandable folder. Because the Cards tab is a real tab, rows with these layouts can go in it. No new block kinds.

## Changes

- New files:
  - `core/page/tabs.ts`
  - `ui/page/FrozenBlocks.tsx`
  - `ui/page/CardsPlace.tsx`: the "Own tab / Every tab / Under Overview" menu next to the card size
- `style.ts`: `cards_place`
- `controller.ts`, `context.tsx`: `tabs`, `cardsHere`; own blocks without the frozen ones; `REST` and the read-down sections only where the cards show
- `CollectionPage.tsx`: the tab panel, and inserting into the derived tab
- `TabsBar.tsx`:
  - the derived chip
  - Cards tab menu: Rename / Show on every tab / "Remove tab, cards go to “Overview”"
  - ⌥←/→ through `moveTabTo`, with focus kept
- `BlockList.tsx`: "Show on every tab"; "Move to tab" includes Cards; `TabEmpty` is not shown on the Cards tab
- `PageDnd.tsx`: tab drags and block-on-tab drops through the helpers
- `RestSection.tsx`, `MoveToRow.tsx`: "Everything else" order taken from the page when its section is on another tab
- `en.json`: 11 keys
- `styles.css`: `.page-frozen`

## Tests

- `vitest:page_tabs`: 11 tests, pure layout plus the real `PageEditor` (one undo step each).
- `vitest:page_cards_tab`: 12 tests. Its main test fails with the old unconditional `<RestSection />`; I checked this.
- `vitest:page_shell`: tab tests updated (Cards in the list, arrow/Home/End wrap, ⌥ move through tx).
- `e2e:web_page_cards_tab`: 6 tests. It covers:
  - an Organization-shaped seed
  - Cards tab only
  - keys
  - renaming to "Pins" writes `{cards:true,name:'Pins'}`
  - the frozen whiteboard is the same element on every tab
  - every tab and back, with focus restored
  - reload

## Verification

- `pnpm --filter @saver/web exec vitest run src/ui/page src/core/page src/messages src/ui/library`: 1463 passed. The 10 failures belong to other agents' work in progress: `board_dock` and missing `page.board.*` keys. Later, `page_view` "dock" fails because another agent added a dock button.
- `tsc`: no errors in my files.
- eslint and prettier: clean on the files I touched.
- `exclusions_check` and `coverage.py`: OK.
- The e2e test passed 2 times in a row (6/6).
- Prod copy, Organization (`01a2253f-7da0-7000-bcf6-3560fcefca78`), screenshots in `/private/tmp/claude-501/saver-e2e/tabs-shots/`:
  - `before-*`: the cards under Overview, To Do, Notes and Bottom Closet.
  - `after-*`: tabs Overview / To Do / Notes / Bottom Closet / Cards; only Cards shows the 20 cards.
  - `after-frozen-To_Do`: the whiteboard above "Phase 1" after "Show on every tab". I then unfroze it, and the board's `block_props` are byte-identical to before.

## How this slipped through

- Tab tests checked the ARIA tab list, never what each panel holds.
- No e2e seed had a page with tabs and items.
- The audit #35 fix suppressed text under empty tabs instead of questioning where the section lives.
- Tabs were designed as block containers, and nobody asked whose tab "Everything else" belongs to.

## Same pattern elsewhere

- `ReadDownSections` was also on every tab. It now moves with the cards.
- `ChildrenStrip` ("Subcollections") still shows on every tab, above the blocks. It could take the same "Show on every tab" choice.
- `PageHeader` `tabStats` still counts "Everything else" on every tab ("20 items" on To Do), so it reads as the collection's count.
- InfoPanel "Tabs" counts tab blocks only.
- ADR-0013 §3 and `07-web-library-design.md` do not yet describe `cards`, `frozen` and `cards_place`. I did not edit docs or progress.

## Review fixes

An independent review raised six findings. I checked each one before changing anything, and all six held.

1. **Two offline devices made two "Cards" tabs.**
   - Confirmed: each device wrote a random id.
   - The Cards tab block's id is now computed from the collection: `ids.ts` `cardsTabId` = uuidv5(`NS_COLLECTION_PAGE`, `<collection>:cards-tab`). So two offline writes land on one row, and `block_props` merges per key.
   - `editor.addBlock` (and the matching transaction call) takes `{ id }`. If that id is a tombstone, it falls back to a new id, because rows are not restored.
   - `tabLayout` takes the collection id. If several tabs are flagged as Cards tabs, the one with the computed id wins, else the first. Only that one is named "Cards". Another flagged tab shows as "Untitled tab", and its flag is removed on its next rename.
2. **"Show on every tab" on nested blocks.**
   - The menu's checkmark now reflects whether the page actually draws the block on every tab (`tabs.frozen`), not just the flag.
   - The toggle is offered only for the body's and a tab's own blocks (`canFreeze`).
   - Rows may be frozen: a "pinned" row of cards on every tab is useful, and their cards stay in the selection and arrow-key order.
3. **Deleting a tab with its blocks deleted its frozen blocks.**
   - Confirmed: they were tombstoned with the tab.
   - `deleteTab` now moves frozen blocks to the end of the body first, all in one undo step.
   - The confirm text counts only the blocks that will be deleted.
   - "Remove tab" on the Cards tab with "delete blocks" uses the same path.
4. **The Subcollections strip and the header count showed on every tab.**
   - The strip now shows only where the cards are (`ctl.cardsHere`). It sits below the blocks shown on every tab, so those keep their place. A page without tabs still shows it first.
   - `tabStats` counts "Everything else" only on the tab that shows the cards, plus rows of blocks shown on every tab. To Do now reads "0 items" and Cards "3 items".
5. **Older builds.**
   - `updateBlock` writes only the keys that change. `block_props` is a map field merged per key: `MAP_FIELDS` in `extension/src/sync/merge.ts`, and `app_private.map_fields('page_blocks')` in migration 0024. Older builds also write style per key. So an older build's edits keep `cards`, `frozen` and `cards_place`.
   - What an older build shows:
     - the cards under every tab;
     - a written Cards tab as an ordinary tab, named, or "Untitled tab" if never named;
     - no derived tab at all;
     - frozen blocks only in their own tab.
   - What an older build cannot be made to do: its "Delete tab and its blocks" still deletes frozen blocks inside that tab.
6. **No drop target for cards on another tab.**
   - Confirmed: the "Everything else" section is not drawn there.
   - Tab chips that show the cards, seen from a tab that does not, are marked `rest`. For a card drag, `PageDnd`'s collision check tries those chips first, and the chip lights up.
   - Dropping a card there moves it to the end of "Everything else". A card from a subcollection section is featured there instead.
   - This is kept separate from the dnd agent's pointer-target fallback.

**Tests**

- `vitest:page_tabs`: 15 tests; 4 new:
  - the computed id is the same on two devices, and a tombstone falls back to a new id
  - one Cards tab only
  - `canFreeze`
  - `deleteTab` keeps frozen blocks, with undo
- `vitest:page_cards_tab`: 16 tests; 4 new:
  - a surplus flagged tab is "Untitled tab", and renaming strips its flag
  - delete keeps frozen blocks, and the confirm count is right
  - the header count follows the tab
  - the strip shows only with the cards
- `vitest:page_polish`: `tabStats` test for "Everything else" only where the cards are.
- `e2e:web_page_cards_tab`: 7 tests, 2 runs green.
  - A real pointer drag takes a card from a To Do row onto the Pins chip. The chip lights up, the card's `collection_places.block_id` becomes null, and the Pins tab row has the computed id.

**Remaining failures in the broad run are not mine**

- `page_editor` "renumbers … keys tie": another agent's key-planning rewrite in `editor.ts`.
- `style_hero`: Style panel.
- `tsc`: `ui/library/drag/pointerTargets.ts`.

## The `e2e:web_collection_page` regression

The spec failed 4 of 5 on the shared tree. My tabs work and the title bar are not the cause: the failing page has no tabs, and nothing covers the header. `elementFromPoint` returns the row header's own button.

**What happens.** I measured the drag step by step. When the preview adds Tiles to the "Best of Lisbon" row, the row's strip shrinks from 292 px to 242 px. This comes from the short-row fill in `layouts.ts` `fillLine`: a lone card grows to 1.25×, and two cards do not. The page is scrolled to its bottom (`scrollTop` 174), so the browser clamps the scroll to 124. The whole page moves down 50 px under the pointer, and the drop meant for the header misses it.

**The fix** is in the drag layer, not the layout, and the spec is unchanged:
- New `ui/page/dnd/hold.ts`: `holdPageHeight` sets `min-height` on `.page-root` to its height at drag start.
- `PageDnd.tsx` calls it in `onDragStart` and lets it go in `reset()`.
- The page can still grow during a drag, but it can no longer get shorter and scroll under the pointer.

**Tests**
- `vitest:page_drag_hold`: 2 tests.
- `e2e:web_collection_page`: 5/5 on a fresh build.
- `e2e:web_page_cards_tab`: 7/7 in the same run.
