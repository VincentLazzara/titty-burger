# Round 2: layout and touch targets (2026-11-29)

Three items were still open after round 1 (`layout-hover.md`, "Same pattern elsewhere" 2 to 4, and AU-10 in `audit.md`). The user's words: "other stuff should resize too to optimal layout".

Nothing here needs a migration. Nothing was committed, pushed or deployed.

## 1. Short rows that still left the line empty (L2 leftovers)

### Root cause

Round 1's `fillLine` (`core/page/layouts.ts`) fills a short line of tiles at one height. Three layouts never went through it, or went through it with a rule that stopped them:

- **Masonry** (`masonryRow`) and the library's own cards in "Everything else" (`items/geometry.ts`) placed fewer cards than columns at the column width. The other columns stayed empty. On the user's library, "3D Printing Ideas" shows three notes and a fourth column of nothing (930 px of row, 693 used). Round 1 left masonry out on purpose: a note's height depends on its width, and geometry.ts only sized notes at the base column width.
- **Rows of only products or lots.** `fillLine` treated every `fixed` tile (a catalog plate) as "only grows, at most 1.25×". With no other tile on the line to take the rest, the line stopped at 1.25× and stayed at the left.
- **Collection card blocks.** `tree.css` gave the card a fixed 196, 248 or 320 px width. Each block is its own line, so a card left most of a wide line empty (765 px at 1440).

### Change

- **Masonry: `shortColumns`** (new, `layouts.ts`). With fewer cards than columns, the cards share the row in fewer, wider columns:
  - They grow together toward the width, at most 1.25×.
  - A line still short widens them in equal shares:
    - Words lay out again at the new width and are never cropped, up to twice the column width.
    - A picture keeps its grown height and is cropped as covers are, no wider than 2:1 or its own proportion.
    - Plates widen last.
  - What is left after every cap stays at the right.
  - A lone picture that would take less than 60% of the row is a feature card, as in `fillLine`.
- **Notes in masonry.** `LayoutItem.heightAt` (new): geometry.ts passes a note's height at any width (`tilePaperFrame`), so a wider note is exactly as tall as its words.
- **Library cards in "Everything else"** go through `shortColumns` too:
  - Notes are words.
  - Products and lots are plates.
  - Photos and pages are pictures. `Card` already fits its face to a shorter box.
  - Only a photo's card can be a feature card. Other cards carry their own words, so the words beside them would repeat. `ItemField`'s `Cell` draws that feature: the `Card` whole at `mw`, with `FeatureWords` beside it.
- **Plates in `fillLine`** now widen last instead of never. A plate's picture is contained on it (`Plate`, `fit="contain"`), so a wider plate crops nothing. A lone plate is a feature card: its plate square, its words beside it. A row that chose a shape still keeps it.
- **Collection card blocks** (`tree.css`):
  - The card takes the block's width, as the bento's lone card does.
  - Its size sets its height as a share of the width, within limits: S a quarter (120 to 200 px), M a third (150 to 300 px, the bento banner), L 2.4ths (190 to 400 px). It is never a thin strip.
  - Its words and prints scale with it. The bento's container rules now cover `.page-collection-block` too.
  - Without container queries it falls back to the old heights.

### Tests

- `vitest:item_layouts` (`ui/page/items/item_layouts.test.ts`), 50 tests. 26 are new or rewritten, and 24 of them failed before the change. The 2 that passed are invariants: "keeps a catalog tile square in a row that chose a shape" and "leaves a masonry with a card for every column as it was".
  - "a short row of only products or lots", 10 tests, all failing before:
    - Row, Two rows and Gallery of 2 or 3 plates at 700, 900 and 1100 px fill to the edge, plates at most 2:1.
    - The rest stays at the right when 2:1 cannot reach the edge.
    - A lone plate is a feature card (a plain tile on a phone).
  - "a short masonry line", 14 tests, 13 failing before:
    - 2 or 3 pictures fill on one line: never smaller than their column, at most 1.25× high, at most 2:1.
    - Notes share equal columns, as tall as their words.
    - Notes widen at most to twice the column.
    - The crop numbers: a portrait and a landscape at 1100 px come out as 646 × 440 and 440 × 220.
    - A lone picture is a feature card. A lone note never is.
    - A chosen shape only grows.
    - A full masonry is unchanged.
    - Plates widen after pictures.
  - The round-1 tests "keeps a catalog tile square…" and "leaves a masonry row at its columns" encoded the gap. They are replaced by "keeps a catalog tile square while the other tiles can take the room, then widens it" and "keeps a catalog tile square in a row that chose a shape".
- `vitest:short_masonry` (new), 7 tests:
  - "Everything else" with 3 notes at 930 and 1100 px, and 2 notes at 700 px, fills the width. Each card is its natural height at its new width.
  - A lone photo is a feature card.
  - A lone note is not.
  - A full masonry is unchanged.
  - A natural masonry row sizes a note to its words at the width it gets.
  - Without the fix, 5 of the 7 fail. I checked this by running a copy of the file from my scratch folder with `shortColumns` mocked to `null`, not by reverting files.
- `vitest:page_items`, 1 new test (30 in the file): a lone photo in "Everything else" renders `[data-feature]`, with the library `Card` under 60% of the row, its height uncropped and its words beside it. It failed before the `Cell` change.
- `vitest:catalog_tiles` and `vitest:tile_fit`: one test each now states the new rule. A plate is square in a row that scrolls, and widens alike in a short row. A picture in a short masonry may be cropped up to 2:1, never narrower than itself.
- `e2e:web_short_rows` (new), 4 tests, at 1440 and 390 px:
  - A masonry row of a portrait and a landscape, a row of a product and two lots, and "Everything else" with three notes each go edge to edge (one line where there is room). The catalog row's plates are at most 2:1.
  - A lone collection card spans its line, 150 to 300 px high. Before the CSS change: 765 px empty at 1440 and 110 at 390.
  - Two real pointer drags (press, 24 moves, release) reorder the masonry row and the catalog row. At every step after the lift, the row's height and top stay the same and the main pane does not scroll. The placeholder reaches the end before the release, the drop lands there, and the row is still edge to edge.

### Verification on real data

The local prod copy, `look-prod-copy.spec.ts` with `LOOK=1 LOOK_ORIGIN=http://localhost:5205`, light and dark, 1440 and 390 px. Shots are in `/private/tmp/claude-501/saver-e2e/r2-layout-shots/`.

- **"3D Printing Ideas"** (`before/` vs `after-dark/`, `after-light/`). Before: three notes, 219 px each, and an empty fourth column. After: three columns of 300 px across the row. Each note is one line shorter. At 390 px it is a 2-column masonry, as before.
- **A user task on "Purchasing"**, with real input (`prod-task-2/`, `log.json`):
  - Insert a row from the Insert panel and type its name.
  - Drag two products into it with the real pointer. One row: two plates of 500 × 250 (2:1), 1014 of 1014 px.
  - Turn it into Masonry from the block menu, with the keys in the submenu. Two plates of 500 × 304, edge to edge.
  - Reorder it with a real drag. The row's height stays 304 px on all 25 samples while the cards swap. The order is swapped after the drop.
  - At 390 px: one column of 358 px.
  - Then the row was deleted. "Everything else" holds its 7 cards again.
  - A first attempt failed in the menu and left the test row behind. A cleanup run deleted it. `page_blocks` shows no live row on Purchasing.
- Collection card blocks are not in the user's library. They are checked on seeded data only (`e2e:web_short_rows`). I did not add one to the Apartment page, because the other agents check its bento.

### How it slipped through

- Round 1's report listed these three as "Same pattern elsewhere" and left them. Its tests encoded the gap: "leaves a masonry row at its columns" and "keeps a catalog tile square… (stays at the left)".
- No test had a masonry, a catalog-only row or a collection card block with fewer items than fill a line. The real "3D Printing Ideas" page was never shot.

### Dragging in a filled row

`fillLine` and `shortColumns` are order-independent:

- `fillLine`: the line's height comes from the sum of proportions.
- `shortColumns`: the columns are equal shares.

So a reorder inside a short row never changes its height. `e2e:web_short_rows` and the Purchasing task both measure this with a real pointer. A card dragged out to another row still lets the row it left lay itself out again, as in round 1. `dnd/hold.ts` keeps the page's height, and `e2e:web_collection_page` (its "undo reverses a move" drags out of a 3-card filled row) passes.

### Same pattern elsewhere

The kind of mistake: a few items sized to a fixed column or card, not to the room the line has.

- **Fixed:** masonry rows, "Everything else" and read-down sections (they use the same `restLook`), catalog-only lines in Row, Two rows and Gallery, and collection card blocks.
- **Already fine:** List and Links (full width), and Bento and the subcollection bento (round 1).
- **Kept by design:**
  - The Pile (three cards).
  - An opened Pile (`openStack`): fixed-width cards in wrapping lines.
  - The compact film strip (F10).
- **Not fixed, not my area:**
  - The library's own Masonry and Grid with fewer cards than columns (`ui/library/layout.ts`, a short search result).
  - Justified's last row, which stays at the left by design (07 §4.4).
  - Home's collection strip with fewer top-level collections than columns (`CollectionStrip.tsx` sets `--strip-cols` from the width, not the count). The user has eight, so it does not show for them.

## 2. FolderStack's IntersectionObserver

### Root cause

`useNear` in `ui/home/FolderStack.tsx` observed with the window as the root and `rootMargin: '900px 0px'`. Inside `.main-scroll`, the scroller's clip comes first, and a margin on the window's root never reaches past it. So on a touch screen, a folder's picture strip loaded only once the folder was on screen. It is the same mistake media.tsx had (`picture_near`).

### Change

The root is `el.closest('.main-scroll')`: the main scroller when the stack is in it, else the window.

### Tests

`vitest:folder_near` (new), 2 tests, written as `picture_near` is:

- In the main scroller, the root is `.main-scroll` with the 900 px margin. This failed before the change, with `root: undefined`.
- Outside it, the root is the window.

`vitest:folder_stack` still passes (20).

### Verification

This is a unit test only. Proving the margin in e2e needs a folder stack that starts between 844 and 1744 px down a phone page. The seeded pages do not have one, and I did not build one.

### How it slipped through

The round-1 fix to media.tsx did not sweep the other observers.

### Every IntersectionObserver in `web/src` and its root

| Site                                                 | Root                        | Margin    | State                                                                                       |
| ---------------------------------------------------- | --------------------------- | --------- | ------------------------------------------------------------------------------------------- |
| `ui/library/media.tsx:545` (pictures)                | `.main-scroll`, else window | 1200px    | fixed in round 1                                                                            |
| `ui/home/FolderStack.tsx:144` (folder strips)        | `.main-scroll`, else window | 900px 0px | fixed here                                                                                  |
| `ui/page/blocks/BoardBlock.tsx:92` (whiteboard)      | `.main-scroll`, else window | `margin`  | fixed by the whiteboard agent this round                                                    |
| `ui/page/style/TitleStyleEditor.tsx:577` (font rows) | window                      | none      | fine. With no margin, the scroller's clip is what we want: a font loads when its row shows. |
| `ui/look/ShaderCanvas.tsx:121` (pause offscreen)     | window                      | none      | fine, for the same reason                                                                   |

## 3. AU-10: touch targets under 24 px on a phone

### Root cause

These controls were sized to their words or icon, with no minimum hit area for a finger:

- The cards' home tags ("In UI Inspo") were 20 px high.
- A page's path link ("Apartment", "Flat") was 12.5 px words, 18 px high and as narrow as the name.
- The read-down headings were 22 px.
- A row's subtitle field was 20 px.
- The sidebar's fold chevron was 16 × 16. On a phone it is in the drawer.
- Auctions' "Ended" toggle was 23 px.
- "Insert a block here" was 22 px, drawn at 0.7 (15 × 15) until hovered. On a screen that cannot hover it never shows, but it still took a tap: a tap between two lines opened a menu from nothing.

The audit's "Library 14 × 14" did not reproduce on this build. A walk of the Organization page at 390 px, with and without touch, finds no control with that name.

### Change

The phone rules are at the end of `tree.css`, under `@media (max-width: 767px), (hover: none)`. The rules for classes styled in `styles.css` name a parent too, so they win whatever order the files load in.

- Home tags: 24 px high, at least 24 wide.
- The path link and "…": inline-flex, at least 24 × 24.
- Read-down headings: at least 24 high.
- The row subtitle field: at least 24 high.
- The fold chevron: 24 × 24 about the same centre (`top: 3px`, `margin-left: -4px`), in the indent before the icon.
- The gap "+": 24 × 24.
- Under `(hover: none)`, the hidden "+" takes no taps. The block in use offers Insert above and below in its menu (26 × 28), and the page's Insert button stays.
- `AuctionsView.tsx`: `max-md:min-h-6` on the "Ended" toggle. It is a one-class edit in a file no round-2 agent owns.
- The desktop look is unchanged. The same probe at 1440 px with a mouse on the real library still measures the chips at 55 × 20, the chevron at 16 × 16, the path link at 64 × 18 and the subtitle at 20 px.

### Tests

`e2e:web_touch_targets` (new), 4 tests. Firefox runs as a touch screen at 390 × 844: `ui.primaryPointerCapabilities` and `ui.allPointerCapabilities` are 1, a coarse pointer that cannot hover.

- The first test asserts that set-up: `(hover: none)` and `(pointer: coarse)` match, and the width is 390. A run without it fails, never passes silently.
- The second test walks Home, Auctions, Read later, All collections, Images and four collection pages:
  - a page with tabs, a row and text;
  - a child, which shows its path;
  - a parent without tabs, which reads down;
  - a plain page.

  It scrolls each main pane to the end and measures every visible button, link, field, tab, checkbox, switch, radio, menu item and option. Any under 24 px in either direction fails, named with its route, label, size and class. A control hidden until hover counts. What takes no tap is skipped: `pointer-events: none`, `inert`, `aria-hidden`, and `.sr-only` text. It also asserts that the walk met the controls that were small (the home tags, the path link, a read-down heading, the subtitle field, the tabs), so it cannot pass by measuring nothing.

- The third test is a block in use, after a real tap on a text line. Its handle and menu show and are at least 24 px. Every hidden "+" takes no taps.
- The fourth test is the sidebar's drawer, opened by a real tap on "Show the sidebar". Every row, chevron and button is at least 24 px, and the chevrons were measured.
- Before the CSS: 11 small controls on the routes and 2 chevrons in the drawer (`r2-layout-touch1.log`). After: 4 of 4 pass.

### Verification on real data

The same walk on the prod copy at 390 px as a touch screen, over Home, Auctions, Read later, All collections, Images, Organization, Apartment and Purchasing:

- Before: "In UI Inspo 55 × 20", "In Organization 81 × 20" and five more chips, "Ended 93 × 23", "Apartment 64 × 18", "Insert a block here 15 × 15", "Row subtitle 144 × 20", and "Bathroom 88 × 22", "Wall Decor 95 × 22" and "Organization 109 × 22".
- After: none. The only entry left is the block selection's 1 × 1 `.sr-only` textarea, which takes no tap.

### How it slipped through

- Nothing measured target sizes. The phone e2e checks sideways scroll and layout, not hit areas.
- Headless Firefox runs as a mouse that hovers, so a hover-only control is invisible to every spec. It still takes taps on a phone.

### Same pattern elsewhere

The kind of mistake: a control sized to its icon or words, with no 24 px floor on touch. A CSS scan for controls under 24 px:

- **Fixed:** the 7 above.
- **Not fixed. They are not on the walked routes, and no test reaches them yet:**
  - The search chips' "×" (`.sb-chip-x`, 18 × 18, in a 24 px chip) and the smart-rule chips' "×" (`.smart-chip-x`, 18 × 18). Both are in `home.css`. A probe that typed into the phone search did not produce a chip, so I have no failing test yet.
  - The Customize panel's swatches (`.style-dot` 18, `.page-swatch-dot` 14, `.style-image-check` 18, in `styles.css`).
  - The title style editor (`.ts-*`).
  - The notebook's handle (`.nb-handle`, 22 × 28): the notebook agent's area.
  - The list view's tags (`.list-tag`, 22 high, `layout.css`).
- **Decorations, not controls:** `.sb-dot`, `.sb-rail-dot`, `.page-title-dot`, `.countdown-dot`, and the `svg` sizes.

## Checks

- `npx tsc --noEmit -p web`: clean.
- `eslint` and `prettier --check` on every file I changed: clean.
- `vitest run` of `src/ui/page`, `src/ui/home`, `src/core/page`, `src/ui/auctions`, `src/ui/views` and `src/ui/library`: 129 files, 1755 tests pass.
- The full web suite: 3119 of 3121 pass, 1 skipped. The one failure is `vitest:e2e_gestures`, on the harness agent's temporary `e2e/zz_r2_harness_base.ts` and `zz_r2_old_helpers.ts`, not on my specs.
- e2e on `E2E_PORT=5205`, `E2E_OUT=/private/tmp/claude-501/saver-e2e/r2-layout`:
  - `web_short_rows` 4/4 and `web_touch_targets` 4/4.
  - Specs my changes touch: `web_subcollection_bento`, `web_page_drag` (it drops on a collection card block), `web_collection_page`, `web_folders` and `web_nested_page`, 30 of 30.
  - `web_auctions` and `web_read_later`: pass.

## Files

- `web/src/core/page/layouts.ts`: `shortColumns`, `spread`, `LayoutItem.heightAt`, plates widen last in `fillLine`.
- `web/src/ui/page/items/geometry.ts`: notes' `heightAt`, library cards through `shortColumns`.
- `web/src/ui/page/items/ItemField.tsx`: a library card's feature box.
- `web/src/ui/home/FolderStack.tsx`: the observer's root.
- `web/src/styles/tree.css`: collection card blocks, and the phone touch targets.
- `web/src/ui/auctions/AuctionsView.tsx`: one class.
- Tests:
  - `item_layouts.test.ts`, `short_masonry.test.ts` (new), `page_items.test.tsx`, `catalog_tiles.test.tsx`, `tile_fit.test.tsx`
  - `ui/home/folder_near.test.tsx` (new)
  - `e2e/web_short_rows.spec.ts` (new), `e2e/web_touch_targets.spec.ts` (new)

`docs/dev-plan/progress.md` is not updated here. The integration round records this round's evidence.

## Review fixes (2026-12-01)

An independent review checked this work (scratch and shots in `/private/tmp/claude-501/saver-e2e/r2-layout-review/`). It found one serious regression, four medium findings and four low ones. I checked each one myself. The real ones are fixed at the root, each with a test seen failing first. Three parts are rejected, with the reason. Usage limits cut this step off twice, so it was finished over three sittings.

All e2e here use real input: pointer presses and moves in steps, `page.touchscreen.tap`, real keys. None calls the harness's `click()`. "Pre-fix build" means the build the review used (the tree on 2026-12-01 at 02:17, before these fixes), served on my own port.

### R1 (high). A card dragged out of a short masonry row made the drop target flip

- **Checked.** On the pre-fix build I dragged the lamp from the two-card masonry row "Pair" onto the second card of "Shop" with a real pointer, then rested for 2 s. The placeholder changed rows 12 times while the pointer did not move. With another release timing, the review saw the card move into the subcollection.
- **Root cause.** A drag's preview reflowed the rows above the pointer:
  - The card leaving "Pair" made that row lay itself out again: two cards were 405 px high, the one card left a 203 px feature card.
  - The rows below rose under the still pointer, and the full-width collection card block came under it and took the drop.
  - The placeholder went back to "Pair", the row grew back, and so on.
  - `dnd/hold.ts` held only the page's total height, so nothing kept a row from getting shorter during a drag.
- **Change.** `hold.ts` now also holds each field of the page for the drag: a row's cards, "Everything else" and a read-down section. That is ItemField's root, now marked `data-field`. A field may grow during a drag but never get shorter, so what is below a row the card left stays still. It reads every height, then writes them all: one layout.
- **Tests.**
  - `vitest:page_drag_hold`: 1 new test. It failed first (`4px` where `405px` was expected).
  - `e2e:web_short_rows` › "a drag out of a short masonry row" › "keeps the rows below still under a resting pointer and drops where it aimed" (new). It drags in 30 steps and rests 2 s. While the pointer rests, the placeholder must stay in "Shop", the rows must not move, and no subcollection may light up. The card must land in "Shop".
  - That test failed on the pre-fix build in 5 of 5 runs: 3 on the placeholder, 2 on the lifted card's size (R5). It passes on the current build.
- **Pattern sweep.** The mistake is a drag preview that changes the size of what is above or under the pointer. Only one drag in the web app reorders a live preview: the page's (`PageDnd`), and it now holds every field. The board only takes drops, and the library's cards drag natively, with no live reflow.

### R2 (medium). AU-10 was marked fixed, but was not

- **Checked.** At 390 px on a touch screen, these were still too small:
  - the to-do box, 18 × 18;
  - the size sliders' thumbs, 14 × 14;
  - in an open item, the chips' "×" (20 × 20), a collection's name link (18 px high) and the source link (18 px high).
- **Root cause.** The walk could not see them:
  - Its selector left out `role="slider"`.
  - Its seed had no to-do, and it never opened an item.
  - The pattern sweep scanned CSS, so it missed controls sized with Tailwind classes (`size-3.5`, `size-5`).
- **Change.** In `tree.css`'s phone block, these keep their look and take a tap 24 × 24 px about their centre. The hit area is drawn by `::after`, as Switch draws one. It applies to `.page-todo-box`, `[role="slider"]`, `[data-chip] :is(a, button)` (tags, collections and the search chips) and `[data-overlay-meta] a`.
- **Tests.** `e2e:web_touch_targets` now measures where a tap lands. A small box passes only when taps 11.5 px from its centre, each way, land on it (`elementFromPoint`).
  - It measures sliders and splitters.
  - Its seed has an open to-do and a done one.
  - A new test opens an item by a real tap and walks its dialog.
  - It asserts that it met the to-do, a slider, the chips' "×" and name link, and the source link.
  - Before: 4 small controls on the routes (the to-do and three slider thumbs) and 6 in the open item. After: 5 of 5 pass.
- **Real data.** I walked the prod copy at 390 × 844 as a touch screen with the same measure, with a scratch spec since deleted. It covered Home, Auctions, Read later, All collections, Images, all 11 of the user's collection pages and an open item from UI Inspo. Nothing is too small. The slider thumbs pass by their hit area on 7 pages: the same 7 the review found. The audit's "Library 14 × 14" was most likely such a thumb.
- **The measure itself.** The first prod walk flagged one thumb on Design Feeds. It sat 3 px above the main pane's top edge, under the phone's top bar, so part of its hit area was outside the pane. A tap there cannot reach it, and that says nothing about its size. The walk now measures a control only where its probes are inside every pane that scrolls it. It skips `display: contents`, which clips nothing (the overlay's columns on a phone). The walk meets the control again further down.

### R3 (medium). The drag tests passed without the fix

- **Agreed.** A reorder keeps a row's cards, so the row's height is the same in any build. The two new drag-out tests change the row's card count, and both fail on the pre-fix build (R1, R5).

### R4 (medium). A lone photo's feature card said its title twice

- **Checked.** In "Everything else", the feature card drew the whole library card, with its title in a glass pill on the photo. The words beside it said the title again: "Monstera by the windowMonstera by the window".
- **Root cause.** The feature branch drew the library `Card`, which carries its own words, so the words appeared twice. Its height also counted the words under the picture.
- **Change.**
  - `geometry.ts` gives the card its picture's own shape (`own`), and `shortColumns` sizes the feature box at that shape.
  - `ItemField` draws the picture alone, as a row's feature card does (`Tile` with `wordsBeside`), and the words once beside it.
- **Tests.** `vitest:page_items`: 2 tests (the Home face and a plain face). They failed first: the name and note appeared twice, and the shape was off by 0.12. They pass now.

### R5 (medium). The lifted card was drawn distorted

- **Checked. The cause is in this area, not another.** `LiftedCard.tsx` has not changed since the round 2 base. There were two causes:
  - A feature card's cell spans the line. The lift took the cell's box, so a lone card lifted as a banner about 1060 px wide.
  - In R1's loop, the card's place changed rows every 50 to 100 ms, between a 594 px row and a 240 px row. LiftedCard eases its size from the old place to the new one, so it never got there. A probe of the same easing held it at up to 2.475 times its place, which draws its badges about 100 px across.
- **Change.**
  - R1's fix ends the loop.
  - A feature card lifts, and holds its place, at its picture's size. In `ItemField`, the draggable's width is `mw`, and its placeholder is that wide while it moves.
- **Tests.**
  - `e2e:web_short_rows` › "lifts a feature card at the size of its picture, not of its line" (new). It failed first, at 1059 px against a 350 px limit, and passes now.
  - The resting-pointer test also checks that, after 1 s at rest, the card in the hand is at most 1.15 times its place. On the pre-fix build it failed at 547 and 678 px against a 213 px place.
- The upside-down frame did not come back in any run. The current build's shot is `/private/tmp/claude-501/saver-e2e/r2-layout-c/short-rows-drag-out.png`.

### R6 (low). Two pictures filled the line by cropping

- **Fixed.** A short line of pictures alone now shares one height, as a justified row does (`oneHeight` in `layouts.ts`):
  - It is no taller than twice the tallest picture in its column.
  - No picture is narrower than three quarters of its column. A portrait beside a panorama falls back to equal columns.
  - A line still short then widens the pictures at that height.
  - A portrait and a landscape now show whole, side by side at one height, with no hole under the shorter one (the test "shows a portrait and a landscape whole, side by side at one height"). `e2e:web_short_rows` still finds the seeded pair edge to edge on one line.
- **Tests.** `vitest:item_layouts`: 5 tests. They failed first against the fixer's `layouts.ts`, run through a scratch alias config, since deleted. They pass now.

### R7 (low). Collection card blocks are full-width banners

- **Kept, as a design choice.** A lone card on a line fills it, by the same rule as the bento's lone child. Its size (S, M, L) sets its height, within limits.
- The drop target across the whole line was part of R1. R1's fix keeps it from coming under a pointer at rest.
- **Still open:** a run of collection blocks one after another could share one line. That needs the block list's flow in `BlockList.tsx`, outside this area, and a design decision.

### R8 (low). Inserting between blocks on a touch screen

- **Fixed:** the block menu's "Insert below" list opened cut off at the left at 390 px.
  - `kit/menu.tsx`: a submenu is no wider than the room on the side it opens to, and its words wrap.
  - `e2e:web_touch_targets` › "a block in use…" opens it with real taps and checks that it is on screen. It failed first (left edge at −40 px) and passes now.
- **Rejected:** that the hidden "+" takes no taps on a screen that cannot hover. That screen never shows it, and a tap between two lines opened a menu from nothing. The block's menu inserts above and below, and the page's Insert button inserts after the block in use.
- **Rejected:** that the phone rules also apply to a narrow desktop window. Below 768 px the app is in its phone layout (the sidebar is a drawer), and WCAG 2.5.8 applies whatever the pointer.
- **Not changed:** a block shown on every tab has no Insert above or below in its menu. That was already so before round 2, on every screen.

### R9 (low). FolderStack's fix had only a unit test

- **Fixed.** `e2e:web_folders` › "on a touch screen a folder below the fold gets its strip before it is scrolled to" (new). On a touch screen at 390 × 844, after a reload and with no scrolling, a folder that starts below the fold, less than 800 px down, must get its picture strip.
  - It asserts its own setup: such a folder exists, and nothing scrolled.
  - On the round 2 base build the folder got no strip in 8 s. Now it does.
  - The spec needs its Customize test first: run alone with `-t`, the touch browser opens before the Folders choice has synced.

### Checks

- Unit tests: `item_layouts`, `short_masonry`, `page_items`, `catalog_tiles`, `tile_fit`, `folder_near`, `folder_stack` and `hold`, 8 files, 177 tests pass. `vitest:e2e_gestures`: 69 of 69 pass.
- `tsc --noEmit` on `web`: 0 errors. `eslint` and `prettier --check` on every file changed here: clean.
- e2e on `E2E_PORT=5205` and `E2E_OUT=/private/tmp/claude-501/saver-e2e/r2-layout-c`, on a fresh build of the current tree:
  - `web_short_rows`, `web_touch_targets` and `web_folders` together: 22 of 22.
  - `web_short_rows` alone, twice more: 6 of 6 each time.
  - `web_touch_targets` after the measure's change: 5 of 5.
- The other page-drag specs (R1 holds every field in every page drag): `web_page_drag`, `web_collection_page`, `web_nested_page`, `web_page_cards_tab`, `web_rail_drop` and `web_stack_out`, 39 of 39.
- Prod copy:
  - The touch walk above.
  - `LOOK=1` shots at 1440 and 390 px, light and dark, of Apartment, 3D Printing Ideas and Purchasing, on a build with all of these fixes (`/private/tmp/claude-501/saver-e2e/r2-layout-apply/prod-*`). 3D Printing Ideas' three notes fill the line at 1440. At 390 they are two columns, which is not a short line.
  - No drag on the prod copy, so as not to move the user's items.

### Still open

- The smart-rule chips' "×" (`.smart-chip-x`, 18 × 18, `home.css`) has no hit area yet. The search chips' "×" has one through `[data-chip]`, but no test makes a search chip.
- A run of collection blocks sharing one line (R7).
- Insert above or below for a block shown on every tab (R8).
- Outside this area, as before: the Customize swatches, the title style editor's controls, the notebook's handle and the list view's tags.

### Files changed in this step

- `web/src/ui/page/dnd/hold.ts` and `hold.test.ts`.
- `web/src/ui/page/items/ItemField.tsx`: `data-field`, the feature card's picture alone, and its lift width.
- `web/src/core/page/layouts.ts`: `oneHeight`, and a feature box at the picture's own shape.
- `web/src/ui/page/items/geometry.ts`: `own`.
- `web/src/styles/tree.css`: the hit areas.
- `web/src/ui/kit/menu.tsx`: a submenu's width.
- Tests: `item_layouts.test.ts`, `page_items.test.tsx`, `e2e/web_short_rows.spec.ts`, `e2e/web_touch_targets.spec.ts` and `e2e/web_folders.spec.ts`.
