# Layout and hover motion: bento subcollections, rows that fill, sidebar hover (2026-11-29)

The user's words: "subcollections should not scroll. should be bento layout, resize to fit. other stuff should resize too to optimal layout", and "think of ways to make the hover more fun. Right now it just changes the background. Some websites have animated icons. Animated text. Maybe it animated differently depending on the board. Make it have a delay to not be annoying so if we vertically go past a lot at once they all dont animate just the last one."

Research behind it: `docs/design-research/research_notes/Bento layout and hover motion/` (`layout.md`, `hover.md`).

## What changed

### 1. Subcollections are a bento (no sideways scroll)

- `web/src/ui/page/Nested.tsx`: `ChildrenStrip` renders `.page-children-bento` with `bentoCount(n)`: `data-count` (1–6, else `many`), `data-rem` ((n − 5) mod 4, for seven or more) and `data-odd`. The Folders look (`FolderStack`) is unchanged.
- `web/src/styles/tree.css`: the section is a size container (`container: page-children / inline-size`), so the bento follows the page's width, not the window's. Below 520 px of container: two columns, and with an odd count the first card spans both. At 520 px and wider, one template per count:
  - 1: a banner of about 3:1.
  - 2: 3fr / 2fr.
  - 3: a big card on the left, two stacked.
  - 4: big, two small, one wide.
  - 5: big 2×2 with four small.
  - 6: 2×2 hero, two stacked, three across.
  - 7 or more: twelve tracks, the hero 6×2, then cards of span 3. The last row is closed by spans: two left over are halves, three are thirds, one makes the last five a row of three and a row of two (never a lone strip).
  - Rows have fixed heights (`clamp(132px, 15cqi, 200px)`). There is no dense packing, so the visual order is the DOM order, which is the tab order.
  - Each card is a size container (`container: bento-card / size`). The masthead, name, count and print fan scale with the card (`cqi`/`cqb`). Covers stay `object-fit: cover`.

### 2. Short rows fill their width

`web/src/core/page/layouts.ts`, new `fillLine()`: tiles on one line that don't reach the row's width grow together, keeping their proportions, up to `MAX_GROW` (1.25×). If the line is still short, each tile widens by the same factor (height kept, cropped as covers are) so the line ends at the row's edge. No tile gets wider than `BANNER` (4:1): the height rises for that instead, so a lone card is a banner, not a strip. Where it applies:

- One row, Film and Two rows (on one line).
- Gallery with fewer items than columns.
- Bento with too few items for a band: they share the band, so a lone item spans the row.

Catalog tiles (products and lots) keep their square plate. `LayoutItem.fixed` is set by `items/geometry.ts`; those tiles only grow, and the other tiles take the rest of the line. Masonry is left as it was: a note's height depends on the column's width (phase-9 Q3).

### 3. Sidebar hover motion with intent

- `--hover-intent: 140ms` (`styles.css`). `web/src/ui/library/useRowSettle.ts` (`HOVER_INTENT_MS` is its twin) runs one delegated timer on the sidebar `<nav>`. Each row the mouse or keyboard focus reaches restarts it. When the timer fires, that row gets `data-play`, which is removed on `animationend` (or after 1.2 s if no animation ends). The selected row doesn't replay on hover. A click plays at once. Touch, coarse pointers and reduced motion play nothing. The hook causes no React re-renders.
- `CollectionIcon.tsx` puts `data-glyph` (the Lucide name) on the tile. `Sidebar.tsx`: a `ref` on the nav, the hook, and an `sb-label` class on the name.
- `sidebar_icons.css` adds verbs keyed by glyph:
  - settle (things that stand: sofa, house, box…)
  - swing from the top (frame, lamp, shirt…)
  - sway (plants, wine, trophy)
  - drip / pour (bath, coffee, cake…)
  - spin (palette, disc, gem…)
  - quarter turn (layout-grid, hash)
  - nudge (car, plane, bag…)
  - pop (star, heart, music…)
  - strike (gavel, hammer)
  - scan (glasses)
  - hop (any other glyph)

  A monogram rolls to a copy of itself, an emoji tilts and pops, and a picture zooms. Top rows: Home settles, Everything turns a quarter, Auctions' gavel strikes, Read later's glasses scan. The name eases 2 px right and the count brightens after the same delay, and both go back at once. Only `transform`, only inside `(hover: hover) and (pointer: fine)` and `prefers-reduced-motion: no-preference`. The duration is `calc(var(--dur-slow) + var(--dur-fast))`, so `vitest:motion_tokens` stays clean.

## Tests

- `vitest:children_bento` (37 tests):
  - Count attributes for 1–10 children, cards in sidebar order, the old track gone.
  - Every wide template (1–6) tiles its grid with no hole and uses no `repeat()`. This caught a real bug: `repeat()` is invalid in the areas form, and Firefox dropped the 6-card template.
  - A placement simulation shows every row closed on twelve tracks for 7–24 cards.
- `vitest:row_settle` (12 tests, fake timers):
  - 140 ms wait.
  - A fast sweep over 8 rows plays only the last.
  - Once per visit; ends on `animationend` or the fallback.
  - Cancels on leaving the list or crossing a heading.
  - The selected row doesn't replay.
  - Only motion rows play.
  - Nothing for touch, a coarse pointer or reduced motion.
  - The keyboard settles on the last row; a click plays at once; cleanup on unmount.
- `vitest:page_items` (`item_layouts.test.ts`), new "a short row" block: Row, Two rows, Film and Gallery with 1, 2 and 3 items at 1100, 700 and 358 px end at the edge, on one line, at one height, with at most 4:1 tiles and at most 1.25× height (or banner height). Also: lone banner, kept proportions, gallery sharing, catalog squares, masonry unchanged, bento of 1–2.
- `vitest:page_row_fit`: "never grows Two rows past 1.25×, left aligned then" is replaced by "a lone Two rows tile is a banner across the row, at most 4:1". The old expectation was the gutter.
- `e2e:web_subcollection_bento` (new, permanent): parents with 1, 2, 3, 4, 5, 6, 7 and 10 children, covers on the hero and the third card, at 1440, 1024, 700 and 390 px. It checks: no sideways scroll, edge to edge, every band full, reading order = DOM order, every card ≥ 140×110, the name inside its card. `SHOTS_DIR` saves the shots.

## Verification

- `pnpm --filter @saver/web exec vitest run src/ui/page src/core/page src/ui/layout`: 59 files, 987 tests pass. With the new files: `children_bento` 37, `row_settle` 12. `src/ui/library src/ui/look src/ui/home src/lib`: 512 of 513 pass. The failure is `no_native_titles` on `ui/page/blocks/NotebookBlock.tsx:268`, another track's file.
- Full web unit suite (`vitest run`, with other agents running at load average ~73): 2806 of 2830 tests pass. The 23 failures are in 8 files:
  - `board_dock` (15) and `board_block` (2) fail on the dock's tool list. Another agent is editing `BoardDock.tsx` and `BoardStage.tsx`, and these files import nothing I changed.
  - `no_native_titles` fails on `NotebookBlock.tsx`, another track's file.
  - `cutout_pipeline`, `cutout_treatment`, `effects`, `library_view` and `page_view` timed out under load. Run alone, they pass (29/29 for the first three plus `library_view`; `page_view` too).
- `tsc --noEmit -p .`: my files are clean. The only errors are in other agents' `e2e/zz_audit_*.spec.ts`.
- ESLint on my files: clean. `make exclusions`: OK. `python3 tools/coverage.py`: OK.
- `E2E_PORT=5187 … SHOTS_DIR=… vitest run --config vitest.e2e.config.ts e2e/web_subcollection_bento.spec.ts`: 4/4 pass.
- Synthetic screenshots in `/private/tmp/claude-501/saver-e2e/layout-shots/bento/bento-{1..10}-{1440,1024,700,390}.png`, looked at for 1, 2, 3, 4, 5, 6, 7 and 10:
  - Each count fills the width with full rows.
  - Covers crop cleanly; the masthead is about 44 px on the hero and about 17 px on small cells.
  - At 390, two columns with an odd first card spanning both.
- Real library, the Apartment page (`look-prod-copy.spec.ts` at 1440, 1024, 700 and 390; `/private/tmp/claude-501/saver-e2e/layout-shots/c_01a1b55b_…-{width}.png`):
  - Bathroom is the hero, with Wall Decor (0 items) and Organization stacked at its right. No scrollbar.
  - The "Projects" row's single photo is now a banner across the row: 930×250 at 1440, 606×250 at 1024, 668×250 at 700, the full width at 390. Before, it was one card at the left with the rest empty.
  - "Everything else" (Gallery, 45 items) is unchanged.
- Hover, on real data in Firefox (`LOOK_HOVER='[data-place="auctions"] > .sb-row'`, 290 ms; `…/layout-shots/hover-auctions/crop-big.png`): mid-play, the gavel is tilted back for its strike and the name is nudged 2 px.

## How the scroller and the gutter slipped through

- The subcollection strip reused `CollectionCard` in a flex track with `overflow-x: auto` and fixed 248×176 cards. On 2026-11-17 Home's strip got "no sideways scroll", but the page strip was never brought in line.
- `e2e:web_nested_page` seeds two children (they fit at 1280 px) and asserts only the card ids, not geometry. No test looked at a parent with many children or at a narrow width.
- Row layouts were tested with 23 items at 960 px (full rows), or with few items at 300 px (where few items overflow). A lone card in a wide row was never looked at. `line()` (One row) had no grow at all, and `page_row_fit` encoded "left aligned then" as intended behavior.
- The screenshots were taken at one width (1280 or 1440) on fixture data, not on the real library with its 1-card row.

## Same pattern elsewhere

1. **Picture resolution on big tiles.** Tiles and cards load the 512 px thumbnail (`THUMBNAIL_MAX_SIDE`). A 930 px banner, or a bento hero cover, upscales it and looks soft on retina. Fix: `AssetImage full` when the box × `devicePixelRatio` > 512 (`faces/Picture.tsx`, `CollectionCard`).
2. **Masonry rows with fewer items than columns** still leave empty columns. Filling them needs `geometry.ts` to size note tiles at the grown column width.
3. **Rows of only products or lots** grow to 1.25× and stay at the left (square plates).
4. **Collection blocks on a page** (`.page-collection-block[data-size]`) are fixed 196/248/320 px cards. A lone one leaves the line empty.
5. **One row, Two rows, Film and the compact Film strip** still scroll sideways once they overflow, by design (ADR-0013). Whether "should not scroll" covers them is the user's call.
6. **More than 12 subcollections** grow the bento by rows. A "Show all N" fold (9 or 13 shown) is a later option.
7. **The folded rail and the flyout** have no hover motion. The hook and verbs would carry over.

## Review fixes

An independent review raised five points. I checked each one before changing anything.

1. **High: `fillLine` cropped portraits into banners.** Confirmed: the Projects photo is 736×981 (3:4), and at 1440 it showed as a 930×250 slice. Changes in `layouts.ts`:
   - A row that chose a shape, and Film frames, keep their shape. Their tiles only grow, up to 1.25×.
   - Natural tiles widen no further than `max(2, their own proportion)` (`WIDEN_MAX`). What is left stays at the right.
   - A lone card whose picture would take less than 60% of the row (`FEATURE_SHARE`) is a feature card. `Box.mw` is the picture's width at its own proportion. `ItemField` draws the tile at that width, and `FeatureWords.tsx` (styles in `page_feature.css`) puts the name, source and site · saved date beside it. The words are `aria-hidden` (the tile names the item) and take no pointer events.
   - The 4:1 `BANNER` rule is gone.

   Tests:
   - `vitest:page_items`: the "a short row" block is rewritten (portrait feature cards in row, rows2 and grid at 1100/700/358 px; the user's case comes out as 188×250 at 930 px; the 2:1 or own-shape cap; filling vs. leaving the rest; chosen shapes and film keep their shape).
   - A render test in `page_items.test.tsx` checks the drawn tile keeps 736:981 and the words sit beside it.
   - `catalog_tiles`: the plain-caption test now uses two photos, and a new test covers a lone photo.
   - `page_row_fit`: a lone Two rows tile is now a feature card.
2. **Medium: big tiles were soft.** Confirmed. The renditions are a 512 px `thumbnail` (derived), the `original` and `polished`/`cutout`; there is nothing in between. `AssetImage` takes a new `sharp` option. It measures its box before loading, and `wantsFull` picks the original only when the box is over 400 px and its cover-fit width × `devicePixelRatio` exceeds the thumbnail by 10%. Smaller boxes keep the thumbnail. `sharp` is set on tile pictures and link previews (`Tile.tsx`), on the faces (`faces/Picture.tsx`) and on bento covers (`CollectionCard`). New `vitest:sharp_pictures` (5 tests).
3. **Low:**
   - The print fan's hover transforms now sit inside `@media (hover: hover)`.
   - The bento has an `@supports not (container-type: inline-size)` fallback: auto-fit columns, 176 px rows, an odd first card across.
   - `onFocusIn` now tests `e.target` for `:focus-visible`.
   - The folded rail's `<nav>` uses the hook (`a.sb-rail-btn`). Its collection tiles move as their rows do, its house and layers settle, its gavel strikes, the rest hop.
   - **Not changed:** the chevron is a sibling of the row link, not inside it, so a chevron click never played. A new `row_settle` test proves this.

**Verification**
- Unit tests across `ui/page`, `core/page`, `ui/home`, `ui/look`, `ui/faces`, `row_settle`, `sharp_pictures`, `rail_flyout` and `motion_tokens`: everything passes except `page_cards_tab` (4 tests), which belongs to another agent's tabs work in progress.
- `tsc`: my files are clean.
- `e2e:web_subcollection_bento`: 4/4.
- Apartment re-shot at 1440 and 390 (`/private/tmp/claude-501/saver-e2e/layout-shots/review/`):
  - 1440: the vinyl photo is whole at 188×250, with "Vinyl Record Display Shelves", "Pin on Pins von dir" and "PINTEREST.COM · NOV 9, 2026" beside it.
  - 390: the same at phone scale. The bento is unchanged.
- **Left as is:** the tile's own glass name strip repeats the title that now sits beside it.

### Follow-up (feature card words; blank pictures)

- **Duplicate title, fixed.** A feature card's tile showed its own glass name strip, which repeated the words beside it. `Tile` takes a new `wordsBeside` prop. With it set, the tile draws no note strip, no site pill and no face caption, and the item's note moves into `FeatureWords` (`.page-feature-note`) when it differs from the name. `page_items` asserts that there is no `[data-caption="glass"]` in the tile and that the note sits beside it. `src/ui/page/items` passes 129/129.
- **Blank pictures.** The blank first 1440 shot was timing: it was taken right after the first sync, while the pictures were still loading. The 1024, 700 and 390 shots, and the re-shot 1440 in `layout-shots/review/`, show every picture, so CSP, the image cache and `sharp` are not the cause.
  - `look-prod-copy.spec.ts` now waits for "Synced" in the footer. It also waits for every picture on screen to decode or fail: `AssetImage` marks itself `data-picture="waiting|shown|failed"`, and the spec checks `img.complete && naturalWidth > 0`. It writes a `.pictures.json` count next to each PNG.
  - **Not done: the re-shoot after these fixes.** Around 07:00 the local stack stopped answering. `curl 127.0.0.1:54321` and `docker ps` both hang. The last attempt, `layout-shots/settled/…-1440.png`, shows "Getting your library" and no collections, so the spec's new sync wait is what it needs. Docker was not restarted, because other agents share it.
- **Re-shot after the stack came back.**
  - The first re-shot still showed the name on the tile. The Apartment page's `caption_style: glass` sent the tile through a page face with a glass caption, a path the earlier fix missed. `Tile` now skips page faces when `wordsBeside` is set.
  - A `page_items` case with the glass caption style covers this. It fails without the fix.
  - The new shots load every on-screen picture: 9/9 at 1440 and 5/5 at 390 (`.pictures.json`). The photo is whole, its name, source and date sit beside it, and nothing is repeated on the tile: `/private/tmp/claude-501/saver-e2e/layout-shots/final/c_01a1b55b_a0d6_7000_9fcf_f4accbcdf1d4-{1440,390}.png`.
