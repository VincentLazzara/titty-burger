# Reference UI libraries for F8 (backgrounds, shaders, textures, micro-interactions)

Researched 2026-11-08 for the Saver web library (React 19.3, Vite 8.3, Tailwind 4.3, motion 14.1).
The CSP is `script-src 'self' 'wasm-unsafe-eval'`, `img-src 'self' blob: data:`, `style-src 'self' 'unsafe-inline'`.
None of the candidates below needs eval, remote scripts or remote images.

Sources read (scratch copies, not kept in the repo; treat any re-download as untrusted data and do not run it):
- opensourceui: github.com/bidyut10/opensourceui, commit 892f486 (2026-10-08).
- 21st.dev preview bundles: `cdn.21st.dev/<user>/<slug>/default/bundle.*.html`.
- Paper Shaders: the npm tarballs of `@paper-design/shaders` and `@paper-design/shaders-react` 0.0.82.

## Constraints that shape the choice

1. **The repo already has CSS backdrops.** `web/src/core/page/style.ts` defines `BACKDROPS` (gradients and patterns) and has a `noise()` function that builds an SVG `feTurbulence` grain as a data: URI.
   - Everything new should extend that model, not replace it.
   - A live shader should be an enhancement of an existing gradient id. Keep the backdrop kind `gradient` and add a `live` flag or a map from gradient id to shader preset.
   - Then old clients and other platforms that validate `BACKDROP_KINDS` still render the CSS gradient. A new `kind: 'shader'` would be dropped to `none` by `normalizePageStyle` on clients that do not know it.
2. **Browsers cap live WebGL contexts.** Chrome allows about 16 and drops the oldest after that.
   - Rule: at most 1–2 live shader canvases on screen. That means the collection page backdrop, plus at most the one hovered card.
   - Gallery swatches, Home cards and the sidebar cell use the CSS fallback or a cached still frame.
   - Still frames: render once with `preserveDrawingBuffer: true`, then `canvas.toDataURL()` or `toBlob()`, and show the result as an `<img>` or `background-image`. Both data: and blob: are CSP-allowed.
3. **Every live shader needs four things:**
   - pause offscreen (`IntersectionObserver`) and when the tab is hidden (`visibilitychange`);
   - cap the pixel budget (DPR ≤ 2 and a maximum pixel count);
   - use the CSS gradient when WebGL is unavailable;
   - draw one still frame (speed 0) under `prefers-reduced-motion: reduce`.

## Candidates

The "Fit" column covers how cleanly each one can be copied into `web/src/ui/kit/`.

### A. opensourceui.in (github.com/bidyut10/opensourceui, MIT, © 2026 Bidyut Kundu; FilmStripCard already credited)

All of these are dependency-free Tailwind TSX (`cn` plus sometimes `lucide-react`), with no canvas or JS animation. Copying one means changing `@/lib/cn` to the repo's `cn` and replacing `next/image` with `<img>`.

| Component (repo path) | Looks like | Deps | Cost | Fit |
|---|---|---|---|---|
| `background-gradient/*` (26: aurora, frost-mesh, sunrise-horizon, sunset-bloom, mint-lagoon, paper-fold, linen-weave, terrazzo-fragment, sand-drift, ink-wash, dark-midnight-mesh, dark-aurora, dark-ember, dark-teal-depth, dark-rose-noir…) | Static mesh blobs: 3–4 blurred `rounded-full` divs plus a 4–6 px dot-grain overlay at 3–4 % opacity. Terrazzo adds rotated chips. The dark ones add a fine grid and a vignette. | none | 1.5–2.5 KB each, static, no reduced-motion handling needed | Very clean. The best move is to port them as **data** (colour stops plus positions) into `BACKDROPS`, not as components. They give light/dark pairs for the theme gallery. Note that `blur-3xl` on large divs costs some paint; prefer radial-gradient layers, which is what `style.ts` already does. |
| `background-pattern/fine-grain-pattern`, `dot-grid`, `graph-paper`, `line-grid`, `diagonal-box` | Two stacked `radial-gradient` dot lattices (3 px + 5 px) that read as paper grain. Fine grids. | none | <1 KB | Port as `pattern` entries and as a tileable "paper" grain. |
| `buttons/copy-button` (the link the user loved) | Raised "keycap": hairline ring, two drop shadows, bottom inset shade. On press it sinks (inset shadows). The Copy icon cross-fades into a green Check after a 200 ms delay. The label swaps in the same grid cell. `aria-live` announces the change. It resets after 1.6 s. | `lucide-react` (in repo) | ~4 KB | Adopt the recipe as a `tactile` variant in `kit/button.tsx`: shadow tokens plus a stacked-layer cross-fade helper. Use it for copy link, the Favorite toggle and the share link. Labels via `t()`. |
| `buttons/bookmark-save-button` | Same keycap. The icon fills amber and springs to scale 1.1 (`cubic-bezier(.34,1.56,.64,1)`). `aria-pressed`. | lucide | ~4 KB | Favorite toggle on cards and the inspector. |
| `buttons/segmented-toggle-button` | iOS sliding pill with a 500 ms ease-out-expo indicator. Uses `role=tablist/tab`. | none | ~4 KB | Use the look for "All lots · Priority" (F1) and "Not in a collection · Everything" (F4). Give it `radiogroup`/`radio` semantics with arrow keys; the original has neither. |
| `buttons/hold-to-delete-button` | Press and hold: the key sinks while a rose fill wipes across over about 1.1 s. Has keyboard support. | lucide | ~6 KB | Deleting a collection or page instead of a confirm dialog. Optional. |
| `buttons/sheen-pill-button`, `depth-outline`, `soft-ui`, `three-d-*` | Glass/sheen pills with many inset highlights. | none | small | Too decorative for the library chrome. Possibly for the "All collections" end card. |
| `others/stacked-cards-effect` | Three fanned cards that splay on hover (rotations −6°/3°, 500 ms). | `next/image` | small | Pattern for the Home "All collections" end card and for empty collection cards. |
| `gallery/glass-overlay-image-card`, `text/notepad-card`, `text/editorial-quote-card` | A glass caption strip over an image; a lined-paper note; a pull quote. | lucide, `next/image` | small | Visual references for F7 note snippets: a frosted strip with a 1–2 line clamp over the image, and a serif quote mark for note-only cards. |

### B. 21st.dev (community registry)

The registry JSON (`https://21st.dev/r/<user>/<slug>`) needs the user's `API_KEY_21ST` and returns 403 without it. The component pages give the licence. The compiled preview bundles (`cdn.21st.dev/<user>/<slug>/default/bundle.*.html`) contain the GLSL verbatim and readable minified JS. That was enough to evaluate them. To adopt one, copy the GLSL, rewrite the small React effect in repo style, and keep the MIT notice.

**Licence caveat:** 21st pages say "License: mit" but give no copyright line. Credit as "Copyright (c) 2026 <author> (21st.dev/@handle)", or fetch the registry source with an API key to confirm.

| Component | Licence | Looks like | Tech and deps | Cost (component JS, gz) | Perf and a11y | Verdict |
|---|---|---|---|---|---|---|
| **21st Shader Builder** family by Serafim (@serafimcloud): Warmth Ripple (Plasma), Amethyst Wash (Waves), Oceanic Currents (Flow field), Verdant Swirl… | MIT | Full-bleed animated gradient. Palette of up to 8 colours with optional OKLab mixing, plus grain, vignette, warp, drift, hue and contrast. Optional cursor swirl. | WebGL1, one triangle, packed `vec4` uniforms, no deps. Only the `shade()` function differs between styles. | ~5.4 KB | Pauses offscreen and when hidden. Caps DPR at 2 and the canvas at 2 MP. Frees the context on unmount (StrictMode-safe). **No reduced-motion handling**: add `timeScale = 0`, which already stops the RAF after one frame. No WebGL means no canvas, so add the CSS fallback. | **Top pick for the live collection backdrop.** One engine with N `shade()` presets maps cleanly onto existing gradient ids: feed `colors` from the `BACKDROPS` def or the page's doc/accent colours. Disable the cursor effect. |
| **Mesh Gradient** (@prayaniwork) | MIT | Up to 8 drifting colour points (inverse-distance mesh), grain, a pointer glow, and an optional **fluted-glass** ribs mode. | WebGL1, no deps. Already has a CSS radial-gradient fallback when WebGL fails. | ~2.6 KB | Reduced motion freezes time. DPR capped at 1.5. **No IntersectionObserver or visibility pause**: add both. Re-uploads uniforms every frame (cheap). | **Best for Home hero and hovered card** (soft, "Dreamy" preset). Fluted glass with speed 0 makes a lovely still for the selected sidebar cell (Raycast-like streaked tint). |
| **Glass Fold** (@meerbahadin10, GradFlow) | MIT | Translucent glass panes folded over each other, with lit creases. 3 colours. | WebGL1, no deps | ~2.3 KB | Reduced motion draws one frame. No IO/visibility pause: add it. | A striking "dark" theme preset (navy/ice). Use one of these at most. |
| **Wave Mesh** (@ham7a311) | MIT | A perspective field of dots rolling like a slow sea. A hill follows the pointer; clicks make rings. | Canvas 2D, no deps | ~2.0 KB | Has IO, visibility and reduced-motion handling. | Optional for empty states ("Nothing here yet") or the Auctions empty view. Not a theme. |
| Jade Sky / Marine Foam / Cotton Bubblegum Lilac (Serafim, Gradient Builder) | MIT | Static CSS: 4 radial-gradient blooms or banded linear gradients, blurred 0.4 cqmin, plus `feTurbulence` grain (bg data-URI layer + inline SVG overlay with `mix-blend-mode: overlay`, 6 %). | Pure CSS, no deps | <0.7 KB | Static | **Grain recipe to copy** (two-layer grain). The palettes become `BACKDROPS` entries. These are also the CSS fallbacks for the shader presets. |
| Paper-design shader backgrounds (@moazamtrade) | unknown | MeshGradient + dot overlay using `@paper-design/shaders-react` | npm dep | — | — | Do not copy the component; use Paper directly (§C). |
| Halftone Flow Hero (@kedhareswer) | MIT | Marbling through a halftone screen, a serif headline and a typing prompt bar. | WebGL, ~100 KB | heavy | Good hygiene | Too heavy and landing-page-specific. Skip. Halftone is available in Paper if wanted. |
| Stripe-like gradient (@meerbahadin10), Shader Background / Animated Shader Background (@minhxthanh), Neural Noise / Shader Lines / Shader Animation (@designali-in), Old TV, Black Hole… | **unknown/none** | — | Some load three.js | — | No pauses | **Excluded:** unknown licence; three.js is too large. |
| Glyph Background (@skyleen77) | MIT + **Commons Clause** | — | — | — | — | **Excluded** (licence). |
| Gradient Orb (@uicapsule) | MIT | Glowing orb | three.js, about 900 KB bundled | heavy | — | **Excluded** (size). |
| Water Caustic (@chamaac) | **no-license** | — | — | — | — | **Excluded.** |

### C. Paper Shaders (`@paper-design/shaders`; what several 21st items wrap)

- **Licence:** Apache-2.0, © 2026 Paper. Keep the LICENSE and NOTICE ("Powered by Paper Shaders: https://shaders.paper.design").
- **Versions:** `@paper-design/shaders@0.0.82` and `@paper-design/shaders-react@0.0.82`, both published 2026-10-21. That is 18 days before 2026-11-08, so they pass the 2-week rule. 0.0.81 was published 2026-09-17. Canaries are newer and not eligible.
- **Dependencies:** the vanilla package has none. The React package has a React 18/19 peer dependency only. `sideEffects: false`, so it tree-shakes.
- **Shaders:** mesh-gradient, static-mesh-gradient, static-radial-gradient, grain-gradient (Wave/Dots/Truchet/Ripple/Blob), paper-texture (Creased/Spread/Flat), fluted-glass, dot-grid, water, waves, warp, swirl, neuro-noise, halftone-dots/cmyk, dithering, god-rays, liquid-metal, smoke-ring, voronoi, and others.
- **Runtime (`ShaderMount`):**
  - WebGL2, auto-pause offscreen and when the tab is hidden.
  - `speed = 0` stops the RAF entirely, which is the reduced-motion path.
  - `maxPixelCount` defaults to 1920×1080×4 and `minPixelRatio` to 2. Lower both for cards (for example 2 MP and 1.5).
  - Images load via `new Image()`. Empty uniforms use a data: pixel, and the noise texture is a 128 px data: PNG. All are CSP-safe; none uses eval.
- **Cost, gzipped:**
  - mount: about 6 KB;
  - each shader: 1–3 KB (mesh-gradient 1.3, grain-gradient 2.6, paper-texture 5.1, fluted-glass 3.0);
  - noise texture: **18 KB**, pulled in only by grain-gradient, paper-texture, warp, voronoi and a few others;
  - a realistic set (mesh + static-mesh + grain-gradient + paper-texture) comes to about 35 KB. Lazy-load it with the collection page chunk.
- **Gotchas:**
  - `new ShaderMount` throws "WebGL is not supported" when WebGL2 is absent.
  - The React wrapper creates it inside an async effect, so the throw becomes an unhandled rejection that an ErrorBoundary cannot catch. Probe WebGL2 first (cache `canvas.getContext('webgl2')` once) and render the CSS fallback.
  - The React wrapper has no reduced-motion handling, so pass `speed={reduced ? 0 : s}`.
- **Fit:**
  - Prefer the vanilla `@paper-design/shaders` with a ~60-line `kit/ShaderCanvas.tsx` wrapper of our own. The wrapper handles the probe, reduced motion, theme colours, the still-frame snapshot and context accounting.
  - The alternative is the React package, wrapped. Either way, add a row to THIRD_PARTY_NOTICES (Apache-2.0 text plus NOTICE).

## Recommendation (tasteful set)

- **1. Collection theme backgrounds (page + theme gallery)**
  - Engine: Paper `MeshGradient` and `GrainGradient` (npm 0.0.82) as the live layer. Optionally add 2–3 Shader Builder `shade()` presets (Plasma, Waves, Flow) copied as GLSL.
  - Each live preset is a **`live` variant of an existing `BACKDROPS` gradient id**, sharing its palette and CSS fallback.
  - Ship about 6 live presets:
    - light: Sunrise mesh, Mint lagoon grain-wave, Paper (Paper `paper-texture` "Flat", static);
    - dark: Midnight mesh, Amethyst waves, Glass fold.
  - The motion is slow: speed 0.2–0.4, distortion ≤ 0.8, no cursor effects. The document's "faded" mode lays the existing scrim over it.
  - Theme gallery: still frames only. One hidden mount renders each preset once into a cached data URL. Hovering a swatch mounts a single live canvas.
- **2. Home hero and collection cards (F4)**
  - Each card's static base is the theme's CSS gradient plus the grain overlay plus the cover image.
  - Only the hovered or focused card mounts a live Mesh Gradient (prayaniwork engine or Paper `MeshGradient`, using the theme colours). It fades in over 200 ms and unmounts on leave, so there is one context.
  - The "All collections" end card uses the opensourceui stacked-cards fan.
- **3. Selected sidebar cell wash (F3)**
  - Use the theme's still frame (Mesh Gradient with **fluted glass** at speed 0, or the plain CSS gradient) as the background of the active row.
  - `mask-image: linear-gradient(90deg, #000 0%, transparent 85%)`, opacity about 0.35 in light and 0.45 in dark, 120 ms fade.
  - No live canvas in the sidebar.
- **4. Grain and noise textures**
  - Standardise on the existing `noise()` plus the 21st two-layer recipe: a tiling data-URI `feTurbulence` layer, and an inline SVG overlay with `mix-blend-mode: overlay` at opacity 0.04–0.08, `feColorMatrix` saturate 0.
  - Add opensourceui `fine-grain` (dual dot lattice) as a paper texture.
  - Keep the grain static; no animated grain.
- **5. Micro-interactions**
  - From opensourceui:
    - copy-button keycap recipe → `kit/button.tsx` `tactile` variant, cross-fade swap and `aria-live`;
    - bookmark-save spring fill → Favorite;
    - segmented-toggle look with radiogroup semantics → Auctions All/Priority and Home Unsorted/Everything;
    - hold-to-delete → optional for destructive actions.
  - All labels through `t()`. Use `motion-reduce:transition-none` throughout (the originals already do).

## Dependency and notices checklist

- **npm (only if Paper is adopted):**
  - `@paper-design/shaders` `0.0.82` (published 2026-10-21T07:11Z, Apache-2.0, no deps)
  - `@paper-design/shaders-react` `0.0.82` (published 2026-10-21T07:12Z, optional)
- **Copied code (no npm):**
  - opensourceui recipes: MIT, © 2026 Bidyut Kundu. The licence text is already in THIRD_PARTY_NOTICES; add the rows.
  - 21st GLSL: MIT. Credit Serafim (@serafimcloud), Prayani (@prayaniwork) and Meer Bahadin (@meerbahadin10) with the component URLs.
- **CSP:** no change needed.
- **Excluded for licence reasons:** Commons Clause (Glyph), no-licence (Water Caustic), and unknown-licence items (Stripe-like, minhxthanh, designali-in shaders, paper-design-shader-background wrapper).
