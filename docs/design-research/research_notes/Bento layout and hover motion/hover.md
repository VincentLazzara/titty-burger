# Sidebar row hover motion: research notes

2026-11-29. The question: how to make sidebar collection rows more fun on hover ("animated icons, animated
text, maybe different per board, with a delay so sweeping past many rows only animates the last one")
without making the sidebar feel noisy.

Each source is tagged **[checked]** (looked at in this session) or **[memory]** (known before this session,
not re-checked today). Re-check [memory] items before quoting numbers.

## 0. What the repo already has (checked in `~/Developer/saver/web`)

- **`motion` is already a dependency** (`"motion": "14.1.0"` in `web/package.json`). It is used in
  `PageHeader.tsx`, `PageBackdrop.tsx`, `CollectionPage.tsx`, `TabsBar.tsx` and `TextBlock.tsx`
  (`motion/react`, `useReducedMotion`). So "should we add motion?" is already settled. The real question is
  whether the sidebar should use it. It should not (see §6).
- Motion tokens are in `web/src/styles.css`: `--dur-fast 120ms`, `--dur 200ms`, `--dur-slow 360ms`,
  `--ease-out cubic-bezier(0.22,1,0.36,1)`, `--ease-spring cubic-bezier(0.34,1.56,0.64,1)`,
  `--ease-press`. A comment there calls this "one motion vocabulary (R-55)".
- Row markup is in `web/src/ui/library/Sidebar.tsx`: `<a class="sb-row" aria-current>` holds the mark
  (`.sb-mark > .ci-tile`), the label `<span>`, an optional badge, and `.sb-count`.
- `web/src/ui/look/CollectionIcon.tsx` renders `.ci-tile[data-variant][data-kind]`, where the kind is
  glyph, emoji, text or image. Lucide glyphs load lazily via `GlyphMark name=…`. Letters and emoji are drawn
  by CSS from `data-text` (`.ci-text::before`, `data-len` 1–3; see `styles/identity.css`). The tile does not
  expose the glyph name yet, so a `data-glyph={icon.name}` attribute is needed.
- `web/src/styles/sidebar_icons.css` already has a hover ring on the tile and a press `scale(.92)`.
- The default and keyword glyphs (`identity_props` KEYWORD_GLYPHS / `look/glyphs.ts`): amphora, armchair,
  baby, bath, bed-double, bike, book-open, bookmark, box, briefcase, building-2, cake, camera, car,
  chef-hat, clapperboard, coffee, disc-3, dumbbell, flower-2, footprints, frame, gamepad-2, gavel, gem,
  gift, hammer, heart-pulse, house, image, lamp, laptop, layout-grid, lightbulb, map-pin, mountain, music,
  notebook-pen, palette, paw-print, plane, shirt, shopping-bag, sofa, sprout, star, tent, toy-brick,
  tree-palm, trophy, utensils, watch, wine. Any other Lucide name can also be picked, so any catalogue needs
  a fallback.
- Note: the repo also uses Tailwind utilities (`@tailwindcss/vite`, `cn(...)` with `pl-7`, `size-[15px]`)
  next to its plain CSS files. The recommendation below is plain CSS in `sidebar_icons.css`.

## 1. Animated icon libraries and approaches

| Option | What it is | License | Weight / fit | Verdict for Saver |
| --- | --- | --- | --- | --- |
| **lucide-animated** (pqoqubbw/icons) | Copy-paste React components (shadcn-style registry) that redraw Lucide icons with Motion animations; imperative `startAnimation/stopAnimation` via ref | MIT [checked] | Built on `motion` (already installed). Covers ~350–470 icons, not all ~1,700 Lucide icons. Each icon is its own component. | Useful **as a reference** for per-icon motion ideas. Using it in Saver would mean replacing the lazy `GlyphMark` and would only cover part of the picker. Do not adopt it wholesale. |
| **Lucide Motion** | Says it animates all 1,711 Lucide icons | License not confirmed [checked] | New; did not evaluate | Watch it. It is the only option claiming full coverage. |
| **itshover** (itshover.com) | Animated hover icons for React/Next, Motion-based, shadcn registry | README says both "MIT" and "Apache-2.0" [checked]. Both are permissive, but confirm before use. | Own icon set; not a 1:1 Lucide match | Inspiration only. |
| **animate-ui** icons | shadcn-style animated components, including Lucide-style icons with `animateOnHover` | MIT [memory] | Motion-based | Same tradeoff as lucide-animated. |
| **Lordicon** | Lottie-based animated icon set, `<lord-icon>` element | Free tier requires attribution; paid removes it [memory] | Lottie player plus JSON per icon; its own visual style | No. The style clashes with Lucide strokes and the runtime is heavy. |
| **useAnimations** | About 80 Lottie micro-icons for React | MIT [memory] | Needs `lottie-web` (tens of kB gzipped) | No. The set is too small and the style differs. |
| **Lottie / dotLottie** | After Effects animations exported as JSON | MIT runtime [memory] | Heavy runtime; needs a designer pipeline | Overkill for 22 px tiles. |
| **Rive** | State-machine vector animation | Runtime MIT; editor is paid [memory] | WASM runtime of a few hundred kB | Overkill. Good for a mascot, not for nav glyphs. |
| **Pure CSS on lucide-react SVGs** | `@keyframes` on the `<svg>`, or on child `path`/`circle` with `transform-box: fill-box` | n/a (Lucide is ISC [memory]) | 0 kB JS | **Chosen.** Covers every Lucide glyph through a few archetypes plus a fallback. |

**Pure CSS on Lucide, the mechanics:**
- lucide-react renders `<svg class="lucide lucide-<kebab-name>">` with plain `path`/`circle`/`rect`
  children. You can target them as `.ci-tile svg > path:nth-child(2)`. Child order is defined by Lucide's
  source SVG and can change between Lucide versions, so per-child animations should stay rare and be
  covered by a visual test.
- `transform-box: fill-box; transform-origin: center | bottom` makes a child path rotate or scale around
  its own box instead of the SVG viewport origin (MDN `transform-box`) [memory].
- Stroke "draw-on": set `pathLength="1"` on each child, then `stroke-dasharray: 1; stroke-dashoffset: 1 → 0`.
  CSS cannot set `pathLength` and lucide-react passes props only to the `<svg>`, so a ref effect has to set
  the attribute on the children (or use `getTotalLength()`). It works, but it is the most fragile
  technique, so keep it for "pen/notebook" glyphs or skip it.
- Prefer animating the **whole `<svg>`** (an HTML-level box, composited) over child paths. Animating SVG
  child transforms often runs on the main thread. That is fine for one 14 px icon at a time, but it is a
  reason to keep child animations rare [memory: web.dev high-performance animations].

## 2. Animated text on hover

| Treatment | How | Reads as | Notes |
| --- | --- | --- | --- |
| Letter stagger / wave | split into `<span>`s, `animation-delay: calc(var(--i) * 30ms)` | **Gimmicky** in nav you scan many times a day; fine for one hero heading | A11y: put the name on the parent (`aria-label` or an `sr-only` copy) and `aria-hidden` on the letter spans. Some screen readers (VoiceOver/Safari) read inline spans letter by letter. GSAP SplitText (v3.13+) does this automatically with `aria: "auto"` [memory]. |
| Text roll (label slides up, duplicate slides in from below) | two stacked copies in an `overflow:hidden` line box, `translateY(-100%)` | **Polished** on buttons/CTAs; busy on 30 rows, and clashes with `truncate` | Very good for **monogram tiles** (1–3 letters, already drawn from `data-text` via `::before`). Add an `::after` copy and you get a roll with no DOM change. |
| Variable-font weight shift | `font-variation-settings: 'wght'` transition | Nice, but **causes layout shift**: wider glyphs re-truncate the label and jiggle the count | Instrument Sans has `wght` (and `wdth` [memory]) but no grade (`GRAD`) axis, so you cannot get a weight change without a width change. Skip it. |
| Underline draw | `background-size: 0 → 100%` on a gradient underline | Polished for inline links; redundant on a row that already highlights its background | Skip. |
| Scramble / decode | JS swaps random characters | Gimmicky, hard to read, and noisy if the text is in a live region | Skip. |
| **Micro-nudge** | label `translateX(2px)`, count fades from muted to full | **Polished, quiet**; reads as "this row responds" | **Chosen**, delayed the same way as the icon. |

Rule of thumb (Emil Kowalski, "You don't need animations" [memory]): the more often someone sees an
interaction, the less it should animate. The sidebar is seen hundreds of times a day, so the delight goes
in the small tile (the collection's "face") and the text stays calm.

## 3. Hover intent: animating only the row the pointer stops on

- **jQuery hoverIntent** (Brian Cherne) [memory]: it polls the pointer every `interval` (default
  **100 ms**) and fires "over" only when the pointer moved less than `sensitivity` (default **6 px**)
  since the last poll, i.e. it has nearly stopped. There is also a `timeout` before "out" (default 0).
  This is the origin of the technique.
- **Amazon mega-dropdown / menu-aim** (Ben Kamens) [memory]: a different problem (moving diagonally toward
  a submenu, solved with a "safe triangle"), but the same idea: decide by the pointer's path, not just by
  `:hover`. Linear and macOS submenus use safe triangles. **I found no published hover-delay numbers for
  Stripe, Linear or macOS.** Treat any specific figures you see online as folklore.
- **NN/g, "Timing guidelines for exposing hidden content"** [memory]: about 0.3–0.5 s before revealing
  hidden content on hover. That is for revealing content (menus, tooltips). A decorative micro-animation
  can start much sooner.
- **The arithmetic for Saver:** rows are about 28–32 px tall. A flick at ~1,000 px/s crosses a row in ~30 ms.
  A scan at ~400 px/s takes ~75 ms per row. A deliberate slow approach at ~150 px/s takes ~200 ms.
  **A 140 ms delay** filters out flicks and scans and still feels instant when you stop on a row.
- **Modern equivalents:**
  1. **Pure CSS `animation-delay` inside `:hover`**: `.sb-row:hover svg { animation: x 480ms 140ms both }`.
     If the pointer leaves before 140 ms, the animation is removed before anything visible happens, so you
     get hover intent for free. The drawback: leaving mid-animation **snaps** the icon back.
  2. **CSS `transition-delay` on the hover state only**: `.sb-row:hover .label { transition-delay: 140ms }`
     with no delay on the base state. Enter is delayed, leave is immediate. Good for the label nudge.
  3. **A tiny JS settle timer** (one per sidebar, event delegation): `pointerover` re-arms a 140 ms timer for
     the row under the pointer, and leaving or switching rows cancels it. On fire it sets `data-play` on that
     row, and `animationend` removes it. So the animation **always finishes** (no snap), plays **once per
     visit**, and never runs on two rows at once. An optional velocity gate (skip arming while the pointer
     moves faster than ~0.5 px/ms) is the modern hoverIntent, but the timer alone is usually enough.
  - The delay also stops animations when the list **scrolls under a still pointer**, which a plain `:hover`
    animation would trigger.
- **`@starting-style`** [memory, MDN] animates first render or `display:none →` entry. It does not apply to
  hover. Use it for revealing child rows or the flyout, not for this.

## 4. A different motion per board, without chaos

- Give each collection its own animation **through its glyph**. The same icon then moves the same way in
  the sidebar, the rail and the flyout, which builds recognition ("the sofa plops", "the frame swings").
- Keep **one vocabulary**: about seven archetypes (verbs), not 50 bespoke animations. All share
  `--ease-spring`/`--ease-out`, one duration band (**420–560 ms**), one small amplitude (≤ 2 px translate,
  ≤ 12° rotate, ≤ 1.12 scale), play **once**, never loop, and always **end at identity**.
- Choose the transform origin from the object: things that sit on the floor settle from the bottom, hanging
  things swing from the top, round things spin from the center. This is what makes it feel crafted rather
  than random.
- **Unmapped glyphs** get one fallback verb (the "hop"). Do not hash names into random verbs, because then
  a renamed collection would change how it moves.

## 5. Accessibility, input and performance

- **`prefers-reduced-motion: reduce`**: no keyframes. Keep the background change and the existing tile
  ring, and turn the label nudge into a color change. Put all keyframes inside
  `@media (prefers-reduced-motion: no-preference)`. The JS hook also checks `matchMedia` so it never sets
  `data-play`. (Josh Comeau, MDN [memory])
- **Keyboard parity**: `:focus-visible` on a row arms the same 140 ms settle timer, so holding an arrow key
  or Tab through rows does not fire every one, and stopping on a row plays it.
- **Touch**: put hover motion inside `@media (hover: hover) and (pointer: fine)`, and in JS act only on
  `pointerType === 'mouse'`. Otherwise sticky `:hover` after a tap replays the animation. Touch users still
  get the "arrival" play when a row becomes active (§6).
- **Performance**: animate only `transform`/`opacity`. Use no permanent `will-change` on ~50 rows; at most
  one row animates at a time, so it is not needed. React does not re-render: the hook only toggles a DOM
  attribute.
- Tiles are `aria-hidden` and decorative. The link's name stays the collection name, and nothing here
  changes the accessibility tree.

## 6. Recommendation for Saver

**Delay:** `--hover-intent: 140ms` (new token next to `--dur-*`). Apply it to the icon animation and to the
label nudge. The background highlight stays immediate, so the pointer always gets feedback.

**Engine:** pure CSS keyframes and one ~40-line delegation hook (`useRowSettle`) on the sidebar `<nav>`.
`motion` is already installed, but per-row `motion` components or lucide-animated icons would put React
state and JS animation on ~50 rows where CSS does the job for 0 kB. Keep `motion` for page transitions
where it is already used.

**Icon catalogue** (one shared duration band of 480 ms; `--glyph-anim` is set per glyph):

| Verb | Motion | Origin | Glyphs |
| --- | --- | --- | --- |
| `settle` (plop) | squash 1.08×0.9, rise −1.5 px, settle | bottom | sofa, armchair, bed-double, tent, house, building-2, box, toy-brick |
| `swing` | rotate −10° → 7° → −3° → 0, decaying pendulum | **top** (hangs from a nail) | frame, image, layout-grid, hash, lamp, watch, map-pin |
| `sway` | rotate ±6° then settle, like being set down | bottom | amphora (vase), flower-2, sprout, tree-palm, wine, trophy |
| `drip` | the whole glyph dips 1.5 px, then a child "drop" falls and fades (or the glyph squishes vertically if no child is targeted) | bottom | bath, coffee, utensils, chef-hat, cake |
| `spin` | rotate 0 → 200° → 180° with overshoot (half turn), or a full 360° for disc-3 | center | palette, disc-3, gem, lightbulb (scale glow instead of spin) |
| `nudge` | translateX +2.5 px → −0.5 px → 0 (forward motion) | center | car, bike, plane, footprints, shopping-bag, briefcase, paw-print |
| `pop` | scale 0.9 → 1.12 → 0.97 → 1 | center | star, gift, heart-pulse, music, camera, gamepad-2, baby, shirt, dumbbell, gavel, hammer |
| `hop` (**fallback**) | translateY −2 px → 0.5 px → 0 | bottom | any other Lucide name, and an unknown name rendered as its monogram |
| `roll` (text) | `::before` and an `::after` copy slide up one line in a clipped tile | n/a | **monogram** tiles ("P", "UI") |
| `tilt-pop` | scale 1.14 + rotate −8° → settle | center | **emoji** tiles |
| `zoom` | inner image scale 1.08 → 1 (tile clips) | center | **uploaded image** tiles |

Optional extra: pen and notebook glyphs (notebook-pen, book-open, bookmark, clapperboard) could use stroke
draw-on (`pathLength=1` set from a ref). It looks lovely but is the most fragile technique, so add it last.
Until then they use `pop`.

**Text:** the label moves `translateX(2px)` and the count goes from muted to full color, both with the same
140 ms entry delay and immediate exit. No letter splitting, no weight shift.

**Active / selected row** (`aria-current="page"`): hovering the active row does **not** replay its
animation; it already has emphasis, and replaying would look jittery when you return to it. Instead it plays
**once on activation**: on click, with no delay, it doubles as the press feedback after the existing
`scale(.92)`. This also gives touch users the personality.

**Not now:** a hovered collection playing its animation as a drop target while you drag an item over it
("the sofa catches it"). It is a natural extension of `data-play`, but it belongs in drag-and-drop work.

### Implementation sketch

`CollectionIcon.tsx`: add `data-glyph={icon.kind === 'glyph' ? icon.name : undefined}` to `.ci-tile`.

`sidebar_icons.css`:

```css
:root { --hover-intent: 140ms; --glyph-dur: 480ms; }

/* The verb each glyph uses (one vocabulary; the fallback is hop). */
.ci-tile               { --glyph-anim: glyph-hop;    --glyph-origin: 50% 100%; }
.ci-tile:is([data-glyph='sofa'],[data-glyph='armchair'],[data-glyph='bed-double'],[data-glyph='tent'],
  [data-glyph='house'],[data-glyph='building-2'],[data-glyph='box'],[data-glyph='toy-brick'])
                       { --glyph-anim: glyph-settle; --glyph-origin: 50% 100%; }
.ci-tile:is([data-glyph='frame'],[data-glyph='image'],[data-glyph='layout-grid'],[data-glyph='lamp'],
  [data-glyph='watch'],[data-glyph='map-pin'])
                       { --glyph-anim: glyph-swing;  --glyph-origin: 50% 0%; }
.ci-tile:is([data-glyph='palette'],[data-glyph='disc-3'],[data-glyph='gem'])
                       { --glyph-anim: glyph-spin;   --glyph-origin: 50% 50%; }
/* …sway, drip, nudge, pop likewise; [data-kind='emoji'] → glyph-tilt-pop; text → roll. */

@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) {
  .sb-row[data-play] .ci-tile svg {
    transform-origin: var(--glyph-origin);
    animation: var(--glyph-anim) var(--glyph-dur) var(--ease-out) both;
  }
  .sb-row[data-play] .ci-tile[data-kind='text'] .ci-text::before,
  .sb-row[data-play] .ci-tile[data-kind='text'] .ci-text::after {
    animation: glyph-roll 420ms var(--ease-out) both;
  }
  .sb-row .sb-label { transition: transform var(--dur) var(--ease-out); }
  .sb-row:hover .sb-label,
  .sb-row:focus-visible .sb-label { transform: translateX(2px); transition-delay: var(--hover-intent); }
}

@keyframes glyph-settle { 30% { transform: translateY(1px) scale(1.08, .9) }
                          60% { transform: translateY(-1.5px) scale(.96, 1.05) } }
@keyframes glyph-swing  { 20% { transform: rotate(-10deg) } 45% { transform: rotate(7deg) }
                          70% { transform: rotate(-3deg) } }
@keyframes glyph-spin   { 70% { transform: rotate(200deg) } 100% { transform: rotate(180deg) } }
@keyframes glyph-hop    { 40% { transform: translateY(-2px) } 70% { transform: translateY(.5px) } }
@keyframes glyph-roll   { to { transform: translateY(-100%) } }  /* ::after is the same text, placed at top:100% */
```

Notes on the sketch: keyframes with no `0%`/`100%` frame start and end at identity. `glyph-spin` ends at
180°, so the shape must look the same after a half turn; otherwise use 360°. `.sb-label` is a new class on
the label span.

`useRowSettle.ts` (delegated, no re-renders; React 19-safe; testable with fake timers):

```ts
export function useRowSettle(nav: RefObject<HTMLElement | null>, delay = 140) {
  useEffect(() => {
    const root = nav.current;
    if (!root) return;
    const fine = matchMedia('(hover: hover) and (pointer: fine)');
    const reduce = matchMedia('(prefers-reduced-motion: reduce)');
    let timer = 0;
    let pending: HTMLElement | null = null;
    const play = (row: HTMLElement) => { if (!reduce.matches) row.setAttribute('data-play', ''); };
    const arm = (row: HTMLElement | null) => {
      if (row === pending) return;                       // moving inside the same row: once per visit
      clearTimeout(timer);
      pending = row;
      if (!row || row.hasAttribute('data-play') || row.getAttribute('aria-current') === 'page') return;
      timer = window.setTimeout(() => pending === row && play(row), delay);
    };
    const rowOf = (t: EventTarget | null) => (t as Element | null)?.closest<HTMLElement>('.sb-row') ?? null;
    const onOver = (e: PointerEvent) => { if (e.pointerType === 'mouse' && fine.matches) arm(rowOf(e.target)); };
    const onLeave = () => arm(null);
    const onFocus = (e: FocusEvent) => { const r = rowOf(e.target); if (r?.matches(':focus-visible')) arm(r); };
    const onClick = (e: MouseEvent) => { const r = rowOf(e.target); if (r) { clearTimeout(timer); play(r); } };
    const onEnd = (e: AnimationEvent) => { if (e.animationName.startsWith('glyph-')) rowOf(e.target)?.removeAttribute('data-play'); };
    root.addEventListener('pointerover', onOver);
    root.addEventListener('pointerleave', onLeave);
    root.addEventListener('focusin', onFocus);
    root.addEventListener('click', onClick);
    root.addEventListener('animationend', onEnd);
    return () => { clearTimeout(timer); /* remove the five listeners */ };
  }, [nav, delay]);
}
```

Caveats:
- `pointerover` on a non-row area (headers, guide lines) resolves `null`, which cancels the timer. That is
  the behavior you want.
- The roll animates two pseudo-elements and fires two `animationend` events. Only the first removes
  `data-play`, which is fine because both end together.
- Tests: in Vitest with fake timers, hover row A, advance 60 ms, hover row B, advance 140 ms, and expect only
  B to have `data-play`. Also check that reduced motion means no `data-play`, and that a click plays
  immediately. Keyboard e2e: arrowing through rows quickly plays only the last one.

## Sources

- lucide-animated (pqoqubbw/icons), MIT, Motion-based: https://lucide-animated.com ·
  https://github.com/pqoqubbw/icons [checked]
- Lucide Motion ("all 1,711 Lucide icons"): https://www.producthunt.com/products/lucide-motion [checked]
- itshover (license listed as both MIT and Apache-2.0): https://itshover.com · https://github.com/Nani-LM10/itshover [checked]
- Motion bundle size (`m` + LazyMotion from ~4.6 kB; `useAnimate` mini is ~2.3–3.3 kB, sources differ):
  https://motion.dev/docs/react-reduce-bundle-size · https://motion.dev/docs/react-lazy-motion [checked]
- animate-ui: https://animate-ui.com [memory]
- Lordicon (free tier needs attribution): https://lordicon.com [memory]
- useAnimations: https://react.useanimations.com [memory]
- Rive: https://rive.app · Lottie: https://airbnb.io/lottie [memory]
- Lucide license (ISC): https://lucide.dev/license [memory]
- jQuery hoverIntent (interval 100 ms, sensitivity 6 px): https://briancherne.github.io/jquery-hoverIntent/ [memory]
- Ben Kamens, "Breaking down Amazon's mega dropdown": https://bjk5.com/post/44698559168/breaking-down-amazons-mega-dropdown [memory]
- NN/g, timing for exposing hidden content: https://www.nngroup.com/articles/timing-exposing-content/ [memory]
- Emil Kowalski, "You don't need animations": https://emilkowal.ski/ui/you-dont-need-animations [memory]
- GSAP SplitText (`aria: "auto"`): https://gsap.com/docs/v3/Plugins/SplitText/ [memory]
- MDN: `transform-box` https://developer.mozilla.org/en-US/docs/Web/CSS/transform-box ·
  `pathLength` https://developer.mozilla.org/en-US/docs/Web/SVG/Attribute/pathLength ·
  `prefers-reduced-motion` https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion ·
  `hover` media feature https://developer.mozilla.org/en-US/docs/Web/CSS/@media/hover ·
  `@starting-style` https://developer.mozilla.org/en-US/docs/Web/CSS/@starting-style [memory]
- Josh Comeau, reduced motion in React: https://www.joshwcomeau.com/react/prefers-reduced-motion/ [memory]
- web.dev, high-performance CSS animations: https://web.dev/articles/animations-guide [memory]
