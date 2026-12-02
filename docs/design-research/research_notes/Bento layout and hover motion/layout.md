# Bento layout: cards that fill the width, no horizontal scroll

Research notes, 2026-11-29. Scope: the collection page in the React 19 + Vite web app (plain CSS, Radix UI). There are three sections: **Subcollections** (today a horizontal scroller of ~500×350 cover/gradient cards), **Rows** (titled item rows, some with only 1–2 cards), and **Everything else** (mixed saved items).

Confidence key: **[v]** = verified against a source this session. **[k]** = prior knowledge, not re-checked this session (confirm before you rely on an exact version or size).

---

## 1. Pure-CSS options in late 2026

| Technique | Support | What it gives a bento |
| --- | --- | --- |
| `repeat(auto-fit, minmax(min(100%, X), 1fr))` | All browsers, years [k] | `auto-fit` collapses empty tracks, so 1–2 items **stretch to fill the row**. `auto-fill` keeps the empty tracks, which is the gutter you see today on the 1-card "Projects" row. This is the one-line fix for item rows. |
| `grid-template-areas` / `grid-template` per item count | All [k] | Hand-designed templates for 1, 2, 3, 4 and 5 items. Gives the most control and the most "designed" look. You need one template per count. |
| Quantity queries: `:has(> :last-child:nth-child(N))`, `:nth-last-child()` | `:has()` is Baseline since Dec 2023 (Firefox 121) [k] | Picks a template by child count in pure CSS [v: nerdy.dev, ishadeed, frontendmasters, css-tip]. Also gives **parity** (`:last-child:nth-child(odd)`) and **mod-N** (`:nth-child(4n+2)`) checks, so you can fill a partial last row. |
| `data-count` attribute set by React | All | Same effect as quantity queries, but easier to read and test, because React already knows `n`. Preferred here. |
| Container size queries + `cqi` units | Baseline 2023 [k] | The layout responds to the **section's** width, not the viewport (the sidebar and inspector change the width). Row height can scale with `clamp(…, 16cqi, …)`. Adam Argyle's Neue Bento also uses `container-type: size` aspect-ratio queries for a landscape vs portrait switch [v]. |
| Container style queries (`@container style(--x: y)`) | Chrome 111+, Safari 18+; Firefox lagged [k, verify] | Not needed. `data-*` attributes do the same job everywhere. |
| `grid-auto-flow: dense` + span patterns | All [k] | Fills holes automatically, but visual order no longer matches DOM/tab order (an a11y problem). Avoid it for a small set with a fixed order. Explicit templates are better. |
| `subgrid` | Baseline 2023 [k] | Lines up the title and meta rows of cards across a row (`grid-template-rows: subgrid; grid-row: span 3`). Polish, not a layout strategy. |
| `display: grid-lanes` (native masonry) | **Safari 26.4+ stable (March 2026)** [v: web.dev March 2026, WebKit]. Chrome and Firefox: not confirmed stable this session. Secondary sources say they are behind flags or in progress [v: dev.to, unverified primary]. Check caniuse.com/css-grid-lanes. | Waterfall packing of items with different heights. It suits **Everything else**, not the subcollection bento, because masonry does not span rows into a hero. Use it as progressive enhancement: put it in `@supports (display: grid-lanes)` over a normal grid. A polyfill exists (Simon Willison) [v]. |
| `sibling-count()` / `sibling-index()` | Chromium (shipped ~Chrome 138, 2025) [k]; Safari/Firefox not confirmed | Lets CSS compute spans from the count (`calc()` / `if()`). Chromium-only, so it is a nice-to-have at most. |
| `field-sizing` | Form controls only | Not relevant to card layout. |
| `aspect-ratio` | Baseline 2021 [k] | Gives the hero a fixed shape (`aspect-ratio: 3/1` for a lone board). With `flex-grow: var(--ar)` it also builds CSS-only justified image rows (see §4c). |
| Flex-wrap with `flex: 1 1 <basis>` (justified rows) | All | **Every row always fills the width** at any container width, and the last row's items grow. This works best when card **height is fixed** and covers are `object-fit: cover`, so a wide card just shows more of the image or gradient. |

**Best "N items always fill the row" behaviour:** explicit per-count `grid-template` areas for 1–5 (React sets `data-count`), plus a parity/mod rule that makes the last item(s) span to close any partial row for 6+, all inside a container query. Flex justified rows are the simplest fallback that always fills.

---

## 2. JS layout libraries / algorithms

Sizes and versions are approximate [k] unless marked.

| Library | Status 2026 | Size (gzip) | SSR / React 19 | Resize behaviour | Fit for 1–12 boards |
| --- | --- | --- | --- | --- | --- |
| **react-photo-album** (Igor Danchenko) | Active; v3.6.x README current [v] | ~4–6 kB per layout [k] | README says React 18+ [v]. SSR via `defaultContainerWidth` / breakpoints [k]. No explicit React 19 statement found, so check peer deps. | ResizeObserver. Layout is flexbox + `calc()`, no absolute pixel positions [v], so a resize doesn't cause layout thrash. Separate `rows.css` import in v3 [v]. | Good for **photo** rows/masonry when item width/height are known. Poor for 1–2 items: the rows layout does not stretch an under-full last row to the width. Not a bento (no hero spans). |
| **flickr/justified-layout** | Dormant since ~2020; algorithm stable [k] | ~2–3 kB [k] | Pure function (aspect ratios in, boxes out), so it runs anywhere | You re-run it on ResizeObserver. Absolute boxes. | Fine for image rows; needs aspect ratios. Overkill for boards. |
| **Linear partition** (classic justified-gallery DP) | An algorithm, not a library | ~40 lines | Pure | Re-run on resize | Implement it yourself if you ever want weighted "fill every row" with a hero weight. Not needed now. |
| **masonic** (jaredLunde) | Slow / unmaintained since ~2023 [k] | ~10 kB+ [k] | React 19 untested [k] | Virtualized, measured, absolutely positioned | Only for thousands of items. Overkill. |
| **react-masonry-css** | Unmaintained since ~2020, but trivial code [k] | ~1.5 kB [k] | Works. Peer-dep warnings are possible. | No measurement. Round-robins items into columns. | Masonry only. Breaks reading order. Superseded by `grid-lanes`. |
| **Muuri** | Unmaintained (0.9.x, ~2021) [k] | ~25 kB+ [k] | Imperative DOM, which fights React | Absolute positions, animates re-layout | Poor fit. |
| **react-grid-layout** | Maintained (v2 TS rewrite 2025) [k] | ~15–20 kB+ with drag deps [k] | OK | Dashboard grid with drag/resize | Only if users should **hand-arrange** the bento. Not for automatic layout. |
| **Pretext** (chenglou, 2026) | New, popular [k] | Small [k] | Pure TS | Measures multiline text height without DOM reflow | Useful later for virtualized masonry of **text/note cards** in Everything else. Not needed for a bento. |
| Bento "generators" (bentogrids-style sites, Figma kits) | n/a | n/a | Output static `grid-template-areas` | n/a | Reference for templates only. Don't add them as a dependency. |

**Verdict:** no library is needed for the subcollection bento or item rows. If Everything else ever needs true justified photo rows, react-photo-album is the only maintained, small, React-friendly option.

---

## 3. Bento patterns in well-designed products

These are observed patterns (from memory of the products, not cited documents) [k]:

- **Apple** (product pages, WWDC "bento" slides): one dominant tile plus a ring of smaller tiles. Tiles differ in **both** spans. Uneven column ratios (2:1, 3:2) read as editorial. On phones it collapses to one column, keeps the hero first, and drops the spans.
- **Linear / Raycast** marketing: 2–3 column bentos. A wide tile (2 columns) alternates with a tall tile (2 rows). Consistent gutters and radius. On tablet it goes to 2 columns, on phone to stacked cards.
- **Pinterest board covers**: the classic **1 big + 2 small stacked** collage for a board's thumbnail. The profile board grid is a uniform auto-fill grid.
- **Notion gallery**: fixed card size (S/M/L), auto-fill, left-aligned. It *does* leave a right-hand gutter with few cards. This is the thing to avoid.
- **Are.na**: uniform square blocks, auto-fill. **Cosmos / mymind**: masonry (waterfall) for mixed media. That is the right model for Everything else, not for boards.
- **Google Photos / Flickr**: justified rows (fixed row height, widths by aspect ratio). Every row fills.
- **Readymag**: freeform, per-page art direction. It is not an automatic layout.

### Count-based templates (desktop, container ≥ ~720px)

| n | Template | Note |
| --- | --- | --- |
| 1 | Full-width hero, ~3:1 (min-height ~220px) | A banner, not a giant square |
| 2 | `3fr 2fr` side by side, one tall row | Asymmetric reads editorial. Halves also work. |
| 3 | Big left (2 rows) + 2 stacked right, `3fr 2fr` | Pinterest/Apple classic |
| 4 | Big left (2 rows) + 2 small top-right + 1 wide bottom-right (`2fr 1fr 1fr`) | Avoids a plain 2×2 |
| 5 | Big left 2×2 + 2×2 small (`2fr 1fr 1fr`) | The canonical bento |
| 6+ | 4-column grid. Hero spans 2×2. The rest flow 4 per row. The last row's items span to close the row. | Never a scroller |

**Tablet / phone (container < ~720px):** two equal columns. With an **odd** count the hero spans both columns (1 → full, 3 → hero + 2, 5 → hero + 2×2), so the rows are always full. With an even count all cards are halves. Below ~360px, one column.

---

## 4. Recommendation

### (a) Subcollection bento: CSS grid + per-count templates, `data-count` from React

- React renders `<div className="bento" data-count={n <= 5 ? n : 'many'} data-rem={n > 5 ? (n - 5) % 4 : undefined}>`. `:has()` versions are shown in comments if you want pure CSS.
- Cards keep **fixed row heights**. Covers use `object-fit: cover`, and gradients scale at any size. So any span is safe.
- **No `grid-auto-flow: dense`**, so DOM order, tab order and visual order stay the same. The hero is the first board in the user's priority order.
- For more than 12 boards, keep the same grid (it just grows rows). Optionally show the first 9 or 13 (the counts that fill exactly: 5 + 4k) and a "Show all N" toggle that expands in place. Never a scroller.

```css
/* Subcollections bento */
.subcollections { container: subs / inline-size; }

.bento {
  --gap: 12px;
  --row: clamp(140px, 14cqi, 220px);          /* row unit scales with section width */
  display: grid;
  gap: var(--gap);
  grid-template-columns: 1fr 1fr;              /* phone/tablet default */
  grid-auto-rows: var(--row);
}
.bento > * { min-width: 0; min-height: 0; }

/* Narrow: odd count -> hero spans both columns, so rows are always full */
.bento:has(> :last-child:nth-child(odd)) > :first-child { grid-column: 1 / -1; }
.bento[data-count="1"] > :first-child { grid-row: span 2; }

@container subs (width < 360px) {
  .bento { grid-template-columns: 1fr; }
}

/* Wide: designed templates for 1-5 */
@container subs (width >= 720px) {
  .bento > :nth-child(1) { grid-area: a; }
  .bento > :nth-child(2) { grid-area: b; }
  .bento > :nth-child(3) { grid-area: c; }
  .bento > :nth-child(4) { grid-area: d; }
  .bento > :nth-child(5) { grid-area: e; }

  .bento[data-count="1"] { grid-template: "a" calc(var(--row) * 1.6) / 1fr; }
  .bento[data-count="2"] { grid-template: "a b" calc(var(--row) * 1.6) / 3fr 2fr; }
  .bento[data-count="3"] { grid-template: "a b" var(--row) "a c" var(--row) / 3fr 2fr; }
  .bento[data-count="4"] { grid-template: "a b c" var(--row) "a d d" var(--row) / 2fr 1fr 1fr; }
  .bento[data-count="5"] { grid-template: "a b c" var(--row) "a d e" var(--row) / 2fr 1fr 1fr; }
  /* pure-CSS alternative: .bento:has(> :last-child:nth-child(3)) { ... } */

  /* 6+: 4 columns, hero 2x2, then 4 per row; close the last row */
  .bento[data-count="many"] { grid-template-columns: repeat(4, 1fr); }
  .bento[data-count="many"] > * { grid-area: auto; }
  .bento[data-count="many"] > :first-child { grid-column: span 2; grid-row: span 2; }
  .bento[data-rem="1"] > :last-child { grid-column: span 4; }                /* 6, 10: wide banner */
  .bento[data-rem="2"] > :nth-last-child(-n+2) { grid-column: span 2; }     /* 7, 11 */
  .bento[data-rem="3"] > :last-child { grid-column: span 2; }               /* 8, 12 */
  /* pure CSS: .bento:has(> :last-child:nth-child(4n+2)) > :last-child { grid-column: span 4 } etc. */
}
```

Optional polish: animate template changes with a View Transition (`document.startViewTransition`) when boards are added or removed. Give each card a `view-transition-name`. This is what Neue Bento does [v].

### (b) Item rows with few items: `auto-fit` + card-level container queries + row packing

1. **Switch `auto-fill` to `auto-fit`** so 1–2 cards stretch:
   `grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));`
2. **Make stretched cards look intentional.** Each card is its own container. When the card is wide it switches to a **horizontal "feature" layout** (media left, text right, capped media height), so a lone Projects card becomes a banner instead of a 1200px-tall image.
3. **Row packing (optional):** put the Rows section itself in an `auto-fit` grid of ~460px tracks. A row with ≥3 items spans the full width. Rows with 1–2 items sit **side by side**, so two tiny rows share a line instead of each leaving a gutter.
4. Use `subgrid` so titles and meta line up across a row.
5. For rows with many items, wrap them (no scroller). If a row should stay to one line, render the first k items and a "See all" link. Don't hide wrapped items with `grid-auto-rows: 0`, because they stay focusable.

```css
.rows { display: grid; gap: 32px 24px;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 460px), 1fr)); }
.row:has(.row-items > :nth-child(3)) { grid-column: 1 / -1; }   /* big rows take the full line */

.row-items { display: grid; gap: 16px;
             grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr)); }

.item-card { container: card / inline-size; }
.item-card__inner { display: grid; grid-template-rows: auto 1fr; }
.item-card__media { aspect-ratio: 4 / 3; object-fit: cover; }
@container card (width > 520px) {
  .item-card__inner { grid-template: "media body" / minmax(0, 5fr) minmax(0, 4fr); align-items: stretch; }
  .item-card__media { aspect-ratio: auto; height: 100%; max-height: 320px; }
}
```

### (c) Everything else: native masonry where it ships, a normal grid elsewhere

```css
.everything { display: grid; gap: 16px;
              grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
.everything:not(:has(> :nth-child(4))) {           /* few items: let them stretch */
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); }
@supports (display: grid-lanes) {                    /* Safari 26.4+; others when they ship */
  .everything { display: grid-lanes; }
}
```

CSS-only justified image rows are an alternative when width/height are known. Each item gets `style="--ar: 1.5"`:
`.jrow { display: flex; flex-wrap: wrap; gap: 8px } .jrow > * { flex: var(--ar) 1 calc(var(--ar) * 200px); aspect-ratio: var(--ar) }`.
Add `.jrow::after { content: ""; flex: 999 }` to stop the last row from blowing up.

### Why this and not a library

- Zero new dependencies. No measurement and no ResizeObserver, so there is no layout thrash. The browser re-flows on resize.
- Works in every current browser. `grid-lanes` is the only progressive enhancement, and it falls back to a normal grid.
- Order is the same in the DOM, for the keyboard and on screen. Templates are deterministic, so you can snapshot-test them in Playwright at 3–4 container widths × n = 1…8.

---

## Sources

Verified this session:
- WebKit, *Introducing CSS Grid Lanes*: https://webkit.org/blog/17660/introducing-css-grid-lanes/
- WebKit, *When will CSS Grid Lanes arrive?*: https://webkit.org/blog/17758/when-will-css-grid-lanes-arrive-how-long-until-we-can-use-it/
- web.dev, *New to the web platform in March 2026* (Safari 26.4 `display: grid-lanes`): https://web.dev/blog/web-platform-03-2026
- caniuse, CSS Grid Lanes: https://caniuse.com/css-grid-lanes
- Grid Lanes demos: https://gridlanes.webkit.org/ · Polyfill: https://tools.simonwillison.net/grid-lanes-polyfill
- dev.to, *CSS Grid Lanes complete guide 2026* (secondary claim: Chrome/Firefox behind flags): https://dev.to/bean_bean/css-grid-lanes-masonry-layout-is-here-a-complete-guide-for-2026-4686
- Adam Argyle, *Neue Bento layouts with grid, :has() and container queries*: https://nerdy.dev/neue-bento-layouts-with-grid-has-and-container-queries
- Ahmad Shadeed, *Conditional CSS with :has and :nth-last-child*: https://ishadeed.com/article/conditional-css-has-nth-last-child/
- Frontend Masters, *Quantity queries are very easy with CSS :has()*: https://frontendmasters.com/blog/quantity-queries-are-very-easy-with-css-has/
- Piccalilli, *Content-aware components using :has(), grid and quantity queries*: https://piccalil.li/blog/making-content-aware-components-using-css-has-grid-and-quantity-queries/
- css-tip, *Quantity queries using :has()*: https://css-tip.com/quantity-queries/
- Stefan Judis, *Quantity query with nth-last-child*: https://www.stefanjudis.com/snippets/the-css-quantity-query-with-nth-last-child/
- react-photo-album: https://github.com/igordanchenko/react-photo-album · https://www.npmjs.com/package/react-photo-album · README 3.6.2: https://cdn.jsdelivr.net/npm/react-photo-album@3.6.2/README.md

Prior knowledge, not re-checked this session:
- MDN `repeat()` auto-fit vs auto-fill: https://developer.mozilla.org/en-US/docs/Web/CSS/repeat
- MDN container queries: https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_containment/Container_queries
- MDN `sibling-count()`: https://developer.mozilla.org/en-US/docs/Web/CSS/sibling-count
- flickr/justified-layout: https://github.com/flickr/justified-layout
- masonic: https://github.com/jaredLunde/masonic · react-masonry-css: https://github.com/paulcollett/react-masonry-css · Muuri: https://github.com/haltu/muuri · react-grid-layout: https://github.com/react-grid-layout/react-grid-layout · Pretext: https://github.com/chenglou/pretext
