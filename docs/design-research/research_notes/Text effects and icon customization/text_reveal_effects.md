# Text reveal animations and text effects for web UIs (2025–2026): catalog for collection and project titles

Scope: effects for large serif display titles in a dark, warm, editorial personal-library app (React + Tailwind + Vite). The title can be edited inline. Research date: 2026-11-21.

Method note: I could not render the two Framer reference sites, so I downloaded their HTML and shipped JS bundles and read the component source. Everything stated about those two sites comes from that source, not from guesses about how they look.

## 1. How do ink-bleed / ink-spread reveals work? (inkbleed.framer.website and svg-draw.framer.website)

### Takeaway
Ink Bleed is a pure SVG-filter effect applied to live HTML text. Each word, or each letter, gets its own filter chain: `feTurbulence` → `feDisplacementMap` → `feGaussianBlur` → an alpha threshold (`feComponentTransfer`/`feFuncA`) plus a faint "halo" copy. A `requestAnimationFrame` loop eases blur, displacement and threshold down to zero, and the filter is removed once each word settles. SVG Draw is a different technique: the classic `stroke-dasharray`/`stroke-dashoffset` draw-on, run with CSS transitions, applied to pasted SVG paths. It also has a `clip-path: inset()` wipe mode. It cannot draw live text; the text must first be converted to paths.

### Cited Findings

**Ink Bleed (https://inkbleed.framer.website), from its HTML and the `shared-lib.D1gBq4Am.mjs` component bundle**
- The page title is "Ink Bleed" and the meta description is "Text that soaks in like ink on paper." The demo headline is "Every word leaves a mark." in Noto Serif, 96px, weight 400, `letter-spacing: -0.03em`, `line-height: 1.05em`, colour `rgb(27,26,23)` on white. The caption reads "Hover a word to wet the ink again." The component's default font is `'Libre Caslon Text', Georgia, serif`. — [Ink Bleed](https://inkbleed.framer.website)
- Filter markup, one per split unit, with a unique seed per unit (`seed = index*7+3`). The filter region is enlarged (`x="-40%" y="-60%" width="180%" height="220%"`) so the bleed is not clipped: `<feTurbulence type="fractalNoise" baseFrequency="0.08" numOctaves="2" seed="3" result="noise"/><feDisplacementMap in="SourceGraphic" in2="noise" scale="0" xChannelSelector="R" yChannelSelector="G"/><feGaussianBlur stdDeviation="0"/><feComponentTransfer result="halo"><feFuncA type="linear" slope="0" intercept="0"/></feComponentTransfer><feComponentTransfer result="ink"><feFuncA type="linear" slope="1" intercept="0"/></feComponentTransfer><feMerge><feMergeNode in="halo"/><feMergeNode in="ink"/></feMerge>`, all with `color-interpolation-filters="sRGB"`. — [Ink Bleed](https://inkbleed.framer.website)
- Animation: a rAF loop computes `u = 1 − eased progress` for each unit and writes filter attributes on every frame:
  - turbulence `baseFrequency = 9*grain/fontSize`
  - displacement `scale = u*roughness*fontSize/60`
  - blur `stdDeviation = u*spread*fontSize/100`
  - ink alpha `slope = 1+u*16`, `intercept = −u*6`. This is a steep alpha threshold that turns the blurred, displaced blob into hard-edged ink, the same idea as the "gooey" filter.
  - halo alpha `slope = u*halo*1.1`, a soft "wet edge".

  Opacity ramps from 0 to 1 over the first 12% of each unit's duration. When a unit finishes, its inline style becomes `filter: none`, so settled text costs nothing to render. — [Ink Bleed](https://inkbleed.framer.website)
- Settings and defaults: split `word` or `letter` (default word); Bleed (spread) 12; Roughness 10; Fiber Size (grain) 1 ("Higher = finer paper fibers"); Wet Edge (halo) 0.5; duration 1.6s; delay 0.2s; stagger 0.14s.
  - Order: forward, reverse, from center, or random. Random uses a seeded LCG shuffle, so the order is stable.
  - Easing: "Soak" `1−(1−t)^3`, "Slow Dry" `1−(1−t)^5`, "Smooth" (cubic in-out), linear.
  - Trigger: inView, through IntersectionObserver at threshold 0.35, or on load, or on hover. There are optional replay, loop and loop-pause settings.
  - "Hover Wet" re-bleeds a word under the cursor over 1.1s at strength 0.55.
  - Font size is fluid by default (`scale 9%` of container width, clamped to 36–120px, tracked with ResizeObserver). — [Ink Bleed](https://inkbleed.framer.website)
- Accessibility and reduced motion in the source:
  - The wrapper heading (default tag `h1`) gets `aria-label={text}`, and every word and letter span is `aria-hidden`.
  - `matchMedia('(prefers-reduced-motion: reduce)')` is checked once. If it matches, there is no animation: units render at `opacity: 1; filter: none`.
  - The effect is also disabled on the Framer editing canvas.
  - The text is split on `/\s+/`, and words are laid out as `inline-flex` spans with `column-gap: 0.24em` instead of real space characters. — [Ink Bleed](https://inkbleed.framer.website)

**SVG Draw (https://svg-draw.framer.website), from the `shared-lib.BeoaO9Rq.mjs` component bundle**
- The component is named "SVG Draw". Its input: "Paste any SVG code — from Figma, Illustrator, an icon set or JSX." Modes are `draw` and `wipe`. Fit options are contain, cover and stretch (mapped to `preserveAspectRatio`). The default stroke colour is `#F1E6D8`, a warm cream, and the default stroke width is 2. — [SVG Draw](https://svg-draw.framer.website)
- Draw mode:
  - It collects `path, line, polyline, polygon, circle, ellipse, rect`, skipping anything inside `defs, clipPath, mask, symbol, pattern, marker`, and calls `getTotalLength()` on each.
  - It sets `stroke-dasharray: len (len + 2*gap)` and `stroke-dashoffset: len + gap`, where `gap = max(1, strokeWidth) + 1`, with `stroke-linecap: round` and `stroke-linejoin: round`.
  - It then sets a CSS `transition: stroke-dashoffset <duration> <easing> <delay + i*stagger>` and moves the offset to 0, adding `will-change: stroke-dashoffset` only while the transition runs.
  - "Fill After" ("For filled art: trace the outline, then bring fill back") fades the fill in with a 400ms transition after the stroke finishes.
  - Order can be document order, longest-first or reverse. A "Reverse" setting draws in the other direction. — [SVG Draw](https://svg-draw.framer.website)
- Wipe mode transitions `clip-path` from, for example, `inset(0% 100% 0% 0%)` to `inset(0% 0% 0% 0%)`. — [SVG Draw](https://svg-draw.framer.website)
- Easing presets are GSAP-named cubic-béziers: `power1.out` `cubic-bezier(0.26,0.46,0.45,0.94)`, `power2.out` `(0.22,0.61,0.36,1)`, `power3.out` `(0.16,1,0.3,1)`, `expo.out` `(0.19,1,0.22,1)`. — [SVG Draw](https://svg-draw.framer.website)
- The trigger is an IntersectionObserver with a `rootMargin` derived from a "start at" setting, plus a 4-second fallback timer. With `prefers-reduced-motion: reduce`, the final state shows immediately. The pasted SVG is parsed against an allowlist of elements and attributes. That allowlist includes `text`, `tspan` and `textPath`, but those are not in the drawable-element query, so live SVG text is not drawn. — [SVG Draw](https://svg-draw.framer.website)

### Inferences
- The Ink Bleed recipe moves straight over to React. Render one hidden `<svg><defs>` holding N filters, and drive the attributes from a Motion `animate()` `onUpdate` callback or from rAF. Its main strengths are that it runs on **live, editable HTML text** (no path conversion), that it ends at `filter: none`, and that it already reads as "ink on paper", which suits a serif editorial title. On a dark theme it needs a warm off-white or amber ink colour instead of near-black. The threshold produces hard edges, so it works for light-on-dark as well.
- The gap-padding trick in SVG Draw (`len + gap` rather than `len`) is there to hide the round-cap dot that otherwise shows at offset = length. This is a known gotcha (see section 2).
- Laying words out with `column-gap` instead of real spaces probably drops the spaces when a user copies the visual text. A port should keep real space characters (for example `&nbsp;`, or plain text nodes between spans). This is my reading of the code, not a tested result.

### Gaps
- I could not view either site rendered, so these notes describe the techniques from code, not the visual result.
- Neither site states any performance measurements.

## 2. How are SVG stroke "handwriting" draw-on effects built? (opentype.js, stroke-dasharray, single-line / Hershey fonts)

### Takeaway
Draw-on needs **path geometry**. Live HTML text cannot be stroke-drawn. The pipeline is font file → glyph outlines (opentype.js `getPath()` or a Hershey/single-line font's stroke data) → `<path d>` → `stroke-dasharray`/`stroke-dashoffset` animated from path length to 0, using CSS, Motion `pathLength`, or GSAP DrawSVG (now free). Regular display serifs are *outline* fonts, so drawing them traces both sides of every stem, which looks like a double-line "engraving" outline and not a pen. A true handwriting look needs single-line (monoline) fonts or hand-authored centerline strokes.

### Cited Findings
- The technique: set `stroke-dasharray` and `stroke-dashoffset` to the path length, then animate the offset to zero. You can compute the length once and hardcode it to avoid JS. Calligraphy fonts with uneven stroke widths are hard to animate this way. — [CSS-Tricks](https://css-tricks.com/?p=320370)
- Gotchas: strokes can flicker when the offset equals the stroke length, and round line caps interact badly with dashoffset. — [strokesvg](https://github.com/zhengkyl/strokesvg). (SVG Draw works around this with an extra gap; see section 1.)
- Hershey fonts: the `hersheytext` npm package ships Hershey glyph data as JSON, and each character's path string can go directly into an SVG `<path d>`. — [hersheytext (npm)](https://npmjs.com/package/hersheytext); [hersheytextjs](https://www.github.com/techninja/hersheytextjs); background at [Evil Mad Scientist wiki](https://wiki.evilmadscientist.com/Hershey)
- Single-line font collections exist in SVG 1.1 font format and as single-line TTFs. The TTF renderer uses opentype.js to parse fonts. — [p5.plotSvg single-line SVG fonts](https://raw.githubusercontent.com/golanlevin/p5.plotSvg/main/examples/plotSvg_svg_font_text/README.md); [p5 single-line TTF fonts](https://raw.githubusercontent.com/golanlevin/p5-single-line-font-resources/main/p5_single_line_ttf_fonts/README.md)
- The Tegaki handwriting tool uses opentype.js to extract glyph path commands as the first stage of its pipeline. — [Tegaki docs (via Algolia DocSearch index)](https://docsearch.algolia.com/mcp/docs/repo/gkurt/tegaki). This is an indirect index URL; verify against the project repo.
- GSAP is now 100% free, including commercial use and all formerly paid "bonus" plugins: SplitText, MorphSVG, DrawSVG, ScrambleText and others. Webflow made the announcement and it shipped with GSAP 3.13. — [Webflow blog](https://webflow.com/blog/gsap-becomes-free); [GSAP 3.13 release notes](https://gsap.com/blog/3-13/)
- Codrops published "From SplitText to MorphSVG: 5 Creative Demos Using Free GSAP Plugins", which covers the now-free plugin set. — [Codrops](https://tympanus.net/codrops/?p=93244)

### Inferences
- **Recommended path for the app:** keep the editable title as live HTML text, and use draw-on only as a one-off flourish. Three ways to do that: (a) draw a decorative underline, flourish or ornament path under the title, which needs no font conversion and fits editorial design; (b) convert the title to paths with opentype.js in the browser when the title is saved, cache the `d`, animate the outline-draw, then crossfade to the real HTML text, with the SVG `aria-hidden`; (c) use a single-line font for a "signature" sub-label. Option (b) re-runs whenever the title changes, and opentype.js adds a font-parsing dependency (its bundle size was not checked in this session).
- An outline draw of a high-contrast serif such as Fraunces or a Caslon traces each glyph's contour. With a hairline stroke in muted gold, followed by a fill fade ("Fill After", as in SVG Draw), it reads as an engraved or letterpress reveal, which fits the brief. It does not read as handwriting.
- Reduced-motion fallback: show the filled final state with no draw.

### Gaps
- I did not verify opentype.js's current version, bundle size or maintenance status in 2026.
- I did not check DrawSVG's own doc page this session. Its free status is confirmed through the release notes and the Webflow announcement.
- I found no source that compares single-line font quality for editorial or serif looks. Most single-line fonts are plotter or engineering styles; Hershey includes some script and Gothic faces.

## 3. Kinetic typography: per-letter/word staggers, blur-in, scramble/decode, typewriter, variable-font axis animation

### Takeaway
Splitting text and staggering `opacity` and `transform` is the cheap, standard baseline. The tools are GSAP SplitText (free, rewritten in v3.13 with built-in masks and ARIA), Motion+ `splitText` (paid), or a hand-rolled split. Blur-in is the defining 2024–2026 trend, but per-letter blur is costly. Scramble and typewriter rewrite text nodes, which triggers layout. Variable-font axis animation (Fraunces `SOFT`/`WONK`/`opsz`, Recursive `CASL`/`slnt`/`MONO`, Roboto Flex) interpolates in every engine, but `wght`/`wdth` changes reflow the text.

### Cited Findings
**Splitting libraries**
- GSAP SplitText splits text into chars, words and lines. v3.13 was a "Major rewrite … half the size, 14 new features!" Options and defaults:
  - `autoSplit` (default false): re-splits when fonts load or the width changes; put animations in `onSplit()` so they are reverted and time-synced on each re-split.
  - `mask: "lines"|"words"|"chars"`: wraps each piece in a clipping element for reveals.
  - `aria` (default `"auto"`): `aria-label` on the parent, `aria-hidden` on the pieces.
  - `deepSlice`: true. `propIndex`: false, and when enabled adds CSS variables such as `--word: 1`. `smartWrap`: false. `reduceWhiteSpace`: true.
  - `revert()` restores the original innerHTML.

  The docs warn that splitting can shift kerning (they suggest `font-kerning: none; text-rendering: optimizeSpeed`), that `text-wrap: balance` interferes with splitting, that SplitText is not for SVG `<text>`, and that there is no built-in reduced-motion handling. — [GSAP SplitText docs](https://gsap.com/docs/v3/Plugins/SplitText/)
- Motion's `splitText` is a small utility (about 0.7kb) that returns `chars`, `words` and `lines` arrays to pass to `animate(..., { delay: stagger(0.03) })`. It is part of **Motion+** (paid), not the free `motion` package. — [Motion split-text docs](https://motion.dev/docs/split-text); [Motion text animation guide](https://motion.dev/docs/text-animation)
- Motion's text-animation guide covers:
  - split and stagger (with `stagger()` `from: "center"` and `ease`)
  - clipped line reveals (`overflow: hidden` lines, words animate `y: ["120%","0%"]`)
  - rolling-label hover
  - scramble (`ScrambleText`/`scrambleText`, Motion+)
  - typewriter (`Typewriter`/`typewriter`, Motion+, "natural" variable cadence)
  - `AnimateNumber` (Motion+)
  - scroll word reveal with `useTransform`

  For line splitting, run after `document.fonts.ready`. — [Motion text animation guide](https://motion.dev/docs/text-animation)
- Third-party options: Griffo, a React `SplitText` component built on Motion's `animate`/`stagger`, and Anime.js's own `splitText`. — [Griffo docs](https://www.mintlify.com/dimicx/griffo/api/motion/split-text); [Anime.js text examples](https://www.mintlify.com/juliangarnier/anime/examples/text-animations)

**Blur-in, scramble, typewriter: performance notes from Motion**
- `transform` and `opacity` are the cheapest properties to animate on split text. Splitting is a one-time cost. Scramble and typewriter update `innerText`, which triggers layout: use a monospace font for scramble to reduce text jumping, and `contain: layout` for typewriter. "Blurring many character-sized layers is expensive … blurring one root layer is cheaper." — [Motion text animation guide](https://motion.dev/docs/text-animation)
- GSAP ScrambleText (now free) is listed under the Text plugins alongside SplitText. — [Webflow blog](https://webflow.com/blog/gsap-becomes-free); [GSAP 3.13](https://gsap.com/blog/3-13/)

**2025–2026 trend signals (Codrops)**
- Codrops' 2025 text work included a "Blurry Text Reveal on Scroll" tutorial, 3D circular text with Three.js shaders and `msdf-text-utils` (Feb 2025), an interactive text effect in Three.js and GLSL (Mar 2025), a guide to pairing responsive HTML text with WebGL rendering (Jun 2025), a WebGPU/TSL text-destruction effect (Jul 2025), and "Creating 3D Scroll-Driven Text Animations with CSS and GSAP" (Oct 2025). A "Scroll-Driven Dual-Wave Text Animation with GSAP" followed in Jan 2026. — [Codrops 2025 year in review](https://tympanus.net/codrops/2025/12/29/2025-a-very-special-year-in-review/); [Codrops Blurry Text Reveal](https://tympanus.net/codrops/?p=76992) (that page returned 403 to my fetch, so I could not confirm its contents)

**Variable-font axes**
- Fraunces has four axes: Weight `wght`, Optical Size `opsz`, Softness `SOFT` (described as controlling the "wetness" or "inkiness" of the letterforms) and Wonky `WONK`. Google Fonts lists opsz 9–144 (default 14), SOFT 0–100 (default 0) and WONK 0–1, a binary axis with default 0. Older READMEs gave different defaults, so verify against the live specimen. WONK swaps in leaning n/m/h (Roman) and flagged b/d/h/k/l (Italic), and is applied automatically above opsz 18. Fraunces is OFL-1.1, by Undercase Type. — [Google Fonts Fraunces](https://fonts.google.com/specimen/Fraunces/about); [googlefonts/fraunces](https://github.com/googlefonts/fraunces)
- Recursive axes: `slnt` −15..0 (auto cursive at −14), `wght` 300..1000, and `CASL`, `CRSV` and `MONO` each 0..1. MONO switches proportional to fixed width; CASL runs from linear to casual. Sources disagree on CRSV's default. — [recursive.design](https://www.recursive.design/singlefile); [CSS-Tricks on Recursive](https://css-tricks.com/?p=317559)
- `font-variation-settings` overrides `font-weight` and similar properties wherever they sit in the cascade, and `"wght"` maps to `font-weight`. — [MDN font-variation-settings](https://developer.mozilla.org/en-US/docs/Web/CSS/font-variation-settings)
- `font-variation-settings` interpolates only when both endpoints list the same axes. — [WPT interpolation test](https://chromium.googlesource.com/external/w3c/web-platform-tests.git/+/HEAD/css/css-fonts/animations/font-variation-settings-interpolation.html)
- Custom axes need uppercase four-letter tags. Variable-font animation can be driven per character through Splitting.js CSS variables. — [CSS-IRL](https://css-irl.info/variable-font-animation-with-css-and-splitting-js/); see also [Val Head, Animating variable fonts with CSS](https://valhead.com/2020/11/15/animating-variable-fonts-with-css/)
- Google Fonts has a knowledge article on styling type with variable fonts. — [Google Fonts Knowledge](https://fonts.google.com/knowledge/using_type/styling_type_on_the_web_with_variable_fonts) (not fetched)

### Inferences
- **Best fit for the brief:** Fraunces itself. Its `SOFT` axis is literally an "ink wetness" control. A title can settle from `SOFT 100` plus slightly heavier `wght` to `SOFT 0`, alongside an opacity/blur-in. This "ink drying" reveal is on-theme and runs on live editable text. Combined with Ink Bleed (section 1), the two read as one metaphor. Animating `SOFT` and `opsz` should not change advance widths much; `wght` will. This is my inference and not measured. Lock the container width or animate only `SOFT` to avoid reflow jitter.
- Word-level stagger (5–8 words in a title) is far cheaper than char-level stagger and reads as calmer and more editorial. Per-char stagger suits short, one- or two-word titles.
- Scramble/decode and typewriter have a terminal or tech feel that clashes with a warm editorial look. If used, scramble works better as a subtle hover on metadata labels (in a monospace face) than on serif titles.
- Mask-line reveal (lines slide up from `overflow: clip`) is the classic editorial magazine motion and costs little: transform only.

### Gaps
- I found no measured data on the per-frame cost of animating `font-variation-settings` in browsers. My search returned only After Effects documentation. Whether a given axis changes glyph advances must be tested per font.
- Roboto Flex's axis list (`GRAD`, `XOPQ`, `YOPQ`, `XTRA`, `YTUC` and others) was not verified this session.

## 4. Text fills: gradient and image clip text, mesh gradients, grain/noise, duotone, outline/stroke, layered/extruded shadows, glow, "liquid glass"

### Takeaway
`background-clip: text` (gradient, image, animated gradient) is established cross-browser but needs fallbacks and contrast checks. It pairs well with a subtle animated warm gradient (amber → ochre → bone) and an SVG `feTurbulence` grain overlay for print texture. "Liquid glass" refraction (SVG displacement through `backdrop-filter: url()`) is **Chromium-only**. Safari ignores it and Firefox silently renders nothing, so it is not suitable as a core title treatment.

### Cited Findings
- `background-clip: text`: "The background is painted within (clipped to) the foreground text." The property has been available across browsers since July 2015 ("Some parts of this feature may have varying levels of support"). The text must be transparent or semi-transparent for the effect to show. MDN's accessibility guidance:
  - check contrast between the background colour and the text placed over it;
  - add a fallback `background-color` in case the image does not load;
  - use `@supports` to provide an accessible alternative where `background-clip: text` is not supported. — [MDN background-clip](https://developer.mozilla.org/en-US/docs/Web/CSS/background-clip)
- Liquid glass: the SVG-filter version relies on `backdrop-filter: url(#filter)`, which only Chromium supports. Firefox supports `backdrop-filter: blur()` but not SVG filters through `backdrop-filter`, and it accepts the declaration as valid, so `@supports` checks pass and then nothing renders. Safari ignores it. Workarounds: apply the SVG filter through the regular `filter` property, which works in Chrome and Firefox but not Safari, or fall back to `backdrop-filter: blur(14px) saturate(200%)`. — [DEV: Liquid glass on the web, 6 ways](https://dev.to/devyatov/liquid-glass-on-the-web-6-ways-to-build-it-with-css-and-svg-3m07); [Mozilla Connect idea thread](https://connect.mozilla.org/t5/ideas/support-svg-filters-in-backdrop-filter-for-advanced-glass/idi-p/98453); [WebKit bug 313914](https://bugs.webkit.org/show_bug.cgi?id=313914); [ekino / Medium](https://medium.com/ekino-france/liquid-glass-in-css-and-svg-839985fcb88d)
- Ink Bleed's filter shows that `feTurbulence` `fractalNoise` with a font-size-relative `baseFrequency` reads as "paper fibers". The same primitive can be reused as a static grain overlay. — [Ink Bleed](https://inkbleed.framer.website)

### Inferences
(General front-end knowledge, not re-verified with sources this session. Treat these as starting points to test.)
- **Gradient text on dark:** a slow, looping `background-position` shift on a 200%-wide linear gradient (muted gold `#C9A45C` → amber → warm bone) is cheap if it runs once, or very slowly. Repainting text is not compositor-only, so avoid fast loops on huge text. Always set a solid `color` fallback and keep the darkest gradient stop at WCAG contrast against the background. In practice, check the *lowest-contrast* stop.
- **Animated "mesh" gradients:** layered `radial-gradient`s whose positions and colours are animated through `@property`-registered custom properties, clipped to text. `@property` reached cross-browser support around mid-2024 (Firefox 128). That date is from memory; verify on caniuse. The heavier alternative is a canvas or WebGL shader behind clipped text, or a `mix-blend-mode` mask.
- **Grain/noise:** an inline SVG `feTurbulence` as a `background-image` data URI, or a tiny tiled noise PNG, layered over the clip-text gradient or placed over the whole hero at low opacity with `mix-blend-mode: overlay`/`soft-light`. A static grain costs almost nothing; animated grain (shifting the seed or position every frame) is a continuous repaint, so avoid it.
- **Duotone:** for image clip text, use an SVG `feColorMatrix`/`feComponentTransfer` duotone (dark brown → amber) on the cover image before clipping. Alternatively apply `filter: grayscale(1)` plus a `mix-blend-mode` colour layer.
- **Outline/stroke text:** `-webkit-text-stroke` (works across browsers but still prefixed) with `color: transparent` gives a hollow serif. `paint-order: stroke fill` keeps the stroke outside the glyph so thin serifs are not eaten. A trend move: hollow outline title → fill wipe on reveal (background-clip gradient sweeping in). Thin serifs at small sizes lose legibility when outlined, so use this only at display sizes.
- **Layered or extruded shadows:** stacked `text-shadow`s (for example 6–12 offset copies in progressively darker amber) create a letterpress or extruded "book spine" look. Each shadow adds paint cost, and animating `text-shadow` repaints on every frame. Use it as a static treatment, not an animated one.
- **Glow:** `text-shadow: 0 0 24px rgb(201 164 92 / .35)` is a soft candlelight glow that fits warm and dark. Animating a glow "pulse" repaints, so do it once on reveal or not at all.
- **Fit for this aesthetic:** strong fits are a warm gradient clip, static grain, subtle glow, letterpress shadow and a hollow-to-fill wipe. Weak fits are liquid glass (cool, Apple-UI feel and Chromium-only) and saturated rainbow mesh gradients.

### Gaps
- MDN's compatibility table for the `text` value did not come through in my fetch, so I could not confirm whether `-webkit-background-clip: text` is still needed in Safari in 2026. Ship both the prefixed and unprefixed declarations to be safe.
- I fetched no primary 2025–2026 source specifically on animated mesh-gradient text or `-webkit-text-stroke` status.

## 5. Which effects can run live on user-editable (inline-edit) text, and which need pre-rendered paths? (catalog)

### Takeaway
Everything that works on HTML text (filters, clip text, shadows, split-and-stagger, variable axes, scramble) can follow live title edits. Stroke draw-on of the glyphs themselves needs path data (opentype.js at edit time or pre-rendered). WebGL/MSDF text needs a font atlas and a canvas layer. The safe pattern is to **play the reveal only in read mode**. Entering edit mode reverts to a single plain text node, for example SplitText's `revert()`, because split spans and `contenteditable` do not mix.

### Cited Findings
- SplitText's `revert()` restores the original innerHTML, and `autoSplit` with `onSplit()` re-splits and re-syncs animations when the width or fonts change. — [GSAP SplitText docs](https://gsap.com/docs/v3/Plugins/SplitText/)
- Ink Bleed splits the `text` prop in React and renders spans on every render, so changing the text produces new filters and spans. — [Ink Bleed](https://inkbleed.framer.website)
- SVG Draw only draws geometry elements (`path`, `line`, `rect` and so on), not `<text>`. — [SVG Draw](https://svg-draw.framer.website)
- Codrops' 2025 WebGL text pieces pair responsive HTML text with WebGL rendering, or use `msdf-text-utils` font atlases. — [Codrops 2025 review](https://tympanus.net/codrops/2025/12/29/2025-a-very-special-year-in-review/)

### Inferences
Catalog. The cost and fit ratings are my judgments built from the cited mechanisms.

| Effect | Build | Live on editable text? | Runtime cost | Reduced-motion fallback | Fit (dark, warm, serif) |
|---|---|---|---|---|---|
| Word stagger fade/rise | split + Motion `animate`/`stagger`, or GSAP SplitText | Yes (re-split on save) | Low: transform/opacity | Instant, or a 150ms opacity fade | Good |
| Mask line reveal (slide up from clip) | SplitText `mask:"lines"` or Motion `y:"120%"→0` | Yes; line split must re-run on resize | Low | Instant | Excellent (magazine) |
| Blur-in (word or whole title) | `filter: blur()` + opacity | Yes | Medium per word, high per char on big text; blur the root layer | Opacity only | Good, if subtle |
| **Ink bleed** (turbulence + displacement + threshold) | SVG filter chain per word + rAF | Yes | High during the ~1.6s + stagger; zero after (`filter:none`) | Static text | Excellent (on-metaphor) |
| Fraunces `SOFT`/`wght` "ink drying" | `font-variation-settings` transition | Yes | Medium; `wght` reflows | Final axis values | Excellent |
| Outline glyph draw-on → fill | opentype.js `getPath` → `<path>` dash animation, or DrawSVG | No: needs paths regenerated per edit | Low to medium | Filled final | Good (engraved look) |
| Handwritten/signature draw | Hershey/single-line font paths | No: pre-rendered or generated | Low | Static | Niche (subtitles, flourishes) |
| Flourish/underline draw | static decorative `<path>` + dashoffset | Yes (independent of text) | Very low | Static | Excellent |
| Clip-path wipe | `clip-path: inset()` transition | Yes | Low to medium | Instant | Good |
| Scramble/decode | GSAP ScrambleText / Motion+ `ScrambleText` | Yes | Layout on every tick | Final text | Poor (tech feel) |
| Typewriter | Motion+ `Typewriter` / CSS `steps()` | Yes | Layout on every tick | Full text | Weak to fair |
| Gradient clip text (static or slow shift) | `background-clip:text` | Yes | Low static; repaint if animated | Static gradient | Good (amber/gold) |
| Animated mesh gradient fill | `@property` radial layers, or a shader | Yes (CSS); canvas needs sync | Medium to high when looping | Static | Fair |
| Grain overlay | `feTurbulence` data URI / PNG + blend | Yes | Very low static | Same (static) | Excellent |
| Hollow outline → fill | `-webkit-text-stroke` + clip wipe | Yes | Low | Filled | Good |
| Letterpress/extruded shadow | stacked `text-shadow` | Yes | Static ok; animated repaints | Static | Good |
| Glow | `text-shadow` blur | Yes | Static ok | Static | Good (candlelight) |
| Liquid glass | `backdrop-filter:url(#svg)` | Yes | High; Chromium-only | Blur fallback | Poor |
| WebGL/MSDF shader text | Three.js + msdf atlas | Partial: needs atlas and a sync layer | High (GPU, bundle size) | HTML text | Overkill |

- Editing pattern: while `isEditing`, render plain text (one text node, no filters or splits). On blur or save, store the value and replay the reveal at most once, preferably a quieter variant such as a short ink settle. Re-running path generation (opentype.js) on every keystroke is unnecessary; do it on save.

### Gaps
- I did not test how SplitText or Motion `splitText` behave on an element with `contenteditable` set. The revert-before-edit pattern is the conservative assumption.

## 6. Performance: layout vs. compositor-only properties, filter cost on large text, play once vs. loop

### Takeaway
Animate `transform` and `opacity` by default. Filters (blur, SVG turbulence/displacement) and `text-shadow`/`background-position` changes repaint on every frame, and the cost grows with the pixel area of large display text and with the number of layers. Text-content changes (scramble, typewriter) and `wght`/`wdth` changes trigger layout. For titles, **run once per page view, when the title enters view**, remove filters and `will-change` afterwards, and do not loop.

### Cited Findings
- `transform` and `opacity` run on the compositor and are the cheapest properties for split text. `innerText` updates trigger layout. Blurring many character layers is expensive because the layers overlap and enlarge GPU work; blurring one root layer is cheaper. Profile with Chrome's Performance panel. — [Motion text animation guide](https://motion.dev/docs/text-animation)
- Ink Bleed rewrites five filter attributes per word per frame during the reveal. It then sets `filter: none` and stops touching the DOM for that word, and it starts only on IntersectionObserver entry (threshold 0.35). Looping is opt-in (default off). — [Ink Bleed](https://inkbleed.framer.website)
- SVG Draw sets `will-change: stroke-dashoffset` only for the duration of each transition and clears it afterwards. — [SVG Draw](https://svg-draw.framer.website)
- Animations from GSAP SplitText `autoSplit` should go in `onSplit()` so re-splits on resize revert and re-sync them. — [GSAP SplitText docs](https://gsap.com/docs/v3/Plugins/SplitText/)
- A Webflow user reported that selected GSAP plugins load on every page even when only some pages use them. This is Webflow-specific; in Vite, tree-shaking or importing per route avoids it. — [Webflow blog / forum via search](https://webflow.com/blog/gsap-becomes-free)

### Inferences
- The filter region in Ink Bleed is about 180% × 220% of each word's box. At 96–120px type this is a large rasterised area per word. Word-level splitting keeps it to a handful of filters, while letter-level splitting on a long title multiplies the cost. Prefer word split, cap the stagger so the whole reveal finishes in under about 2.5s, and consider skipping the effect on low-power devices (`navigator.hardwareConcurrency`, or a "reduce effects" setting).
- Bundle cost for a Vite app: Motion is likely already a dependency; GSAP core plus SplitText is an extra dependency. Motion's `splitText` is about 0.7kb but paid. A hand-rolled word split (map over `title.split(' ')`) is trivial and free, which is all a word stagger or ink bleed needs.
- Gradient shimmer, grain shifting, glow pulsing or any looping effect on the title competes with reading. Reserve loops for empty states or loading.

### Gaps
- I found no published frame-time benchmarks for `feTurbulence`/`feDisplacementMap` on large text across Chrome, Safari and Firefox. Engines differ in whether SVG filters are GPU-accelerated. This needs on-device profiling, especially in Safari.

## 7. Accessibility: reduced motion, selectable and screen-reader-readable text, contrast on gradient text

### Takeaway
Keep one real text source. Either put `aria-label` on the heading and `aria-hidden` on the split pieces (the GSAP SplitText default, Motion `splitText` and Ink Bleed all do this), or keep a visually hidden real copy. Do not stop at `aria-label`: keep real spaces so selection and copy work, and keep the element a real heading. Under `prefers-reduced-motion: reduce`, skip the reveal and show the final state, or fall back to a short opacity fade. Neither GSAP SplitText nor Motion's text guide handles this automatically. Check gradient text contrast at its weakest stop and provide a solid fallback colour.

### Cited Findings
- GSAP SplitText `aria: "auto"` (the default) adds `aria-label` to the split element and `aria-hidden` to the pieces, so screen readers do not read text letter by letter. Nested semantics such as links are lost. For nested content, use `aria: "none"` plus a visually hidden duplicate. When splitting a main `<h1>`, keep `aria: "auto"` and make sure the title and description meta tags are set, or search results may show fragments. The docs do not mention reduced-motion handling. — [GSAP SplitText docs](https://gsap.com/docs/v3/Plugins/SplitText/)
- Motion `splitText` moves the original string to the container's `aria-label`. `Typewriter` handles `aria-label` automatically. Rolling labels keep both copies `aria-hidden` and put the accessible name on the button. `RollingTextButton` animates on focus as well as hover. The guide does not cover reduced motion. — [Motion text animation guide](https://motion.dev/docs/text-animation)
- Ink Bleed: `aria-label` on the heading, `aria-hidden` spans, and a `prefers-reduced-motion` check that disables the animation entirely. — [Ink Bleed](https://inkbleed.framer.website)
- SVG Draw: under `prefers-reduced-motion` it shows the final state immediately. — [SVG Draw](https://svg-draw.framer.website)
- `background-clip: text`: check contrast, add a fallback `background-color`, and use `@supports` to provide an accessible alternative. — [MDN background-clip](https://developer.mozilla.org/en-US/docs/Web/CSS/background-clip)

### Inferences
- In React with Motion, `useReducedMotion()` or `<MotionConfig reducedMotion="user">` is the usual hook point. These APIs exist in Motion but were not re-verified in this session's fetch. GSAP's equivalent is `gsap.matchMedia()` with a `(prefers-reduced-motion: reduce)` query. A good reduced-motion variant for titles is "no transform, no filter, opacity 0→1 over 150–200ms", or simply no animation.
- `aria-label` on a non-interactive heading is announced by most screen readers, but support for `aria-label` on generic or heading elements varies. A visually hidden span holding the real text plus an `aria-hidden` animated copy is the most robust pattern. Unverified; test with VoiceOver and NVDA.
- Path-converted titles (opentype.js) must never be the only copy of the text. Overlay the SVG `aria-hidden` and keep the HTML heading in the DOM, which also keeps the text selectable and findable with Ctrl/Cmd-F.
- Dark theme contrast: muted gold `#C9A45C` on near-black `#141210` is high contrast. Darker amber stops such as `#8A6A2F` may fall below 4.5:1 for body text, though large-title thresholds (3:1) are more forgiving. Run each gradient stop through a contrast checker. These hex values are illustrative, not measured.
- Settle every animation within about 1–2s, and never animate the title while the user is editing it, to avoid motion during interaction (WCAG 2.3.3 "Animation from Interactions" is AAA but is good practice).

### Gaps
- I fetched no primary WCAG or web.dev page this session. The WCAG references are from general knowledge.
- I did not verify screen-reader behaviour for `aria-label` on `h1`/`h2` against current 2026 VoiceOver/NVDA/JAWS releases.

## 8. 21st.dev catalog

Source: [21st.dev community, Text components](https://21st.dev/community/components/s/text), fetched 2026-11-21. Each component's page lists its description, creation date, npm dependencies and demo usage code. The component's own source is gated: the page says "The component's own source comes with a free account", and the registry endpoint (`/r/<user>/<slug>`) returns `"Authentication required"`. So the build details below come from each page's description, dependency list and usage demo, not from reading the implementation.

### Takeaway
21st.dev's text catalog, described on the page as "95 text components" (152 entries including demo variants), is almost entirely React + Tailwind + Motion/Framer Motion. GSAP, Remotion, a Paper shaders package and dependency-free SVG/CSS appear occasionally. Most entries are SaaS or AI-chat flavoured: shimmer "Generating…", scramble, cyberpunk. The ones that fit a dark, warm, editorial library are:
- the blur-in and word-stagger family (Text Effect, Text Reveal, Soft Blur In, Text Blur Reveal, Whisper Text)
- Vertical Cut Reveal (a clip-path line wipe)
- Fluid Ink Morph, a feTurbulence ink dissolve, the same family as inkbleed.framer.website
- Scroll Fill Headline (a serif headline that fills "from pale to ink")
- the hand-drawn mark family (Animated Signature, Text Scribble, Annotated Text, Draw Random Underline)
- Proximity Type (variable-font weight)

Almost every one takes `children`, `text` or `words` as a prop, so it re-renders from the current title string. None is built for `contenteditable`, so the "plain text while editing, animate in read mode" pattern still applies.

### Cited Findings
The catalog page's meta description reads: "Enhance readability with 95 text components for React, utilizing Tailwind CSS for beautiful typography in Next.js apps." — [21st.dev Text](https://21st.dev/community/components/s/text)

**Reveal and entrance (stagger, blur, mask)**

| Component (author, created) | What it does (page description) | Built on (listed deps) |
|---|---|---|
| [Text Effect](https://21st.dev/@ibelick/components/text-effect) (Julien Thibeaut / motion-primitives, 2024-10-24) | "animate text content with various effects… per character or per word… custom variants or preset animations". The demo uses `per='char'` or `'word'`, `preset='fade'` or `'slide'`, and `as='h3'`. | framer-motion |
| [Text Reveal](https://21st.dev/@cnippet-dev/components/text-reveal) (Cnippet, 2026-07-14) | "Reveals text word-by-word, character-by-character, or line-by-line with smooth staggered entrance animations". The demo uses `as="h1"`. | motion |
| [Vertical Cut Reveal](https://21st.dev/@cnippet-dev/components/vertical-cut-reveal) (Cnippet, 2026-07-09) | "reveals each character, word, or line with a vertical clip-path wipe and configurable stagger" (`splitBy`, `staggerDuration`). | motion |
| [Blur In](https://21st.dev/@dillionverma/components/blur-in) (Dillion Verma / Magic UI, 2024-12-04) | "blurs in the text" (prop `word`). | framer-motion |
| [Blur Fade](https://21st.dev/@dillionverma/components/blur-fade) (Magic UI, 2024-10-10) | "Blur fade in and out animation". Wraps any children, including `h2`, with `delay` and `inView`. | framer-motion |
| [Soft Blur In](https://21st.dev/@educalvolpz/components/soft-blur-in) (Edu Calvo, 2026-07-15) | "Per-character… soft blur and gentle upward motion for an Apple keynote-style hero title entrance". | motion |
| [Text Blur Reveal](https://21st.dev/@wensity/components/text-blur-reveal) (Wensity Labs, 2026-09-13) | "headline… blurs and fades in word by word or letter by letter as it scrolls into view". | framer-motion |
| [Blurred Stagger Text](https://21st.dev/@preetsuthar17/components/blurred-stagger-text) (Preet Suthar / HextaUI, 2025-05-01) | "A stagger effect for text with a blur filter". | motion |
| [BlurTextAnimation](https://21st.dev/@xubohuah/components/blur-text-animation) (Kain Xu, 2025-08-11) | "Elegant blur animation… cinematic transitions". | none listed |
| [Word Fade In](https://21st.dev/@dillionverma/components/word-fade-in) (Magic UI, 2024-12-03) | "fades in word by word". | framer-motion |
| [Whisper Text](https://21st.dev/@kauasodreas/components/whisper-text) (Kauã, 2025-06-22) | "scroll-triggered… reveals words with a smooth, staggered fade and slide… soft and delicate entrance". | gsap |
| [Text Generate Effect](https://21st.dev/@manuarora700/components/text-generate-effect) (Manu Arora / Aceternity, 2024-12-03) | "fades in text on page load, one by one". The demo shows `duration={2}` and a `filter={false}` prop, which by its name toggles blur. | framer-motion |
| [Gradual Spacing](https://21st.dev/@dillionverma/components/gradual-spacing) (Magic UI, 2024-12-03) | "gradual spacing between letters". | framer-motion |
| [Shutter Text](https://21st.dev/@dev.shejanmahamud/components/shutter-text) (2026-07-24) | "reveals each character with a shutter-style sliced blur effect, triggered on load, scroll, click, or hover". | none listed; tags say framer-motion |
| [Split text (Motion)](https://21st.dev/@motiondotdev/components/motion-split-text) (Motion, 2026-08-19) | "Headline words spring in from opacity 0 and y 10 with a 0.05 stagger, rebuilt from the official Motion splitText example using motion/react". | motion |

**Ink, fill and gradient**

| Component | What it does | Built on |
|---|---|---|
| [Fluid Ink Morph](https://21st.dev/@arihantcodes_1f7b8c4d/components/ink) (Arihant Jain, 2026-07-08) | "dissolves in from a fluid, ink-like turbulence and settles into crisp letters while shifting color". Tagged "SVG Filter, Morph, Ink". | framer-motion |
| [Scroll Fill Headline](https://21st.dev/@sajad/components/scroll-fill-headline) (Sajad, 2026-11-18) | "A two-line serif headline whose words fill from pale to ink as you scroll, with optional photo objects… drifting… A quiet statement section". | motion, clsx, tailwind-merge |
| [Text Gradient Scroll](https://21st.dev/@bundui/components/text-gradient-scroll) (Bundui, 2024-12-05) | "smooth color transitions that change as the text is scrolled… created using Tailwind CSS and Framer Motion". | framer-motion |
| [Text Shimmer](https://21st.dev/@ibelick/components/text-shimmer) (motion-primitives, 2024-10-24) | "Shimmer effect on text… adjust the duration and the spread". Colours come from `[--base-color]` and `[--base-gradient-color]` CSS variables. The demo text is "Generating code...". | framer-motion |
| [Text Shimmer Wave](https://21st.dev/@ibelick/components/text-shimmer-wave) (motion-primitives, 2025-01-06) | Per-character shimmer wave with the same CSS variables. | framer-motion |
| [Animated Shiny Text](https://21st.dev/@anurag-mishra22/components/animated-shiny-text) (Anurag Mishra, 2025-01-20) | "Animated Shiny Text" (no further description). | framer-motion |
| [Animated Gradient Text](https://21st.dev/@bundui/components/animated-text/animated-gradient-text) (Bundui, 2025-08-01) | Gradient text animation; the demo text is "Thinking...". | motion |
| [Dia Text Reveal](https://21st.dev/@soralabs/components/dia-text-reveal) (soralabs, 2026-07-15) | "reveals with a gradient sweep and chromatic wash, with optional multi-phrase cycling". | motion |
| [Liquid Text](https://21st.dev/@glasscn/components/liquid-text) (glasscn, 2026-07-10) | "heading text filled with a flowing liquid smoke shader revealed through a text-shaped mask". | @paper-design/shaders-react (WebGL) |
| [Svg Text](https://21st.dev/@sean0205/components/svg-text) (Sean Hello / ReUI, 2025-06-25) | "text with animated SVG backgrounds". | none listed |
| [Rainbow Text Effect](https://21st.dev/@designali-in/components/rainbow-text-effect) (Ali Imam, 2025-08-19) | "rainbow shadow effect". | none listed |
| [Text Hover Effect](https://21st.dev/@manuarora700/components/text-hover-effect) (Aceternity, 2024-12-03) | "animates and outlines gradient on hover, as seen on x.ai". | framer-motion |
| [Outline Text](https://21st.dev/@arunachalam/components/outline-text) (2025-06-23) | "large outlined text that adapts to light/dark mode". | none listed |

**Hand-drawn, handwriting and highlighter**

| Component | What it does | Built on |
|---|---|---|
| [Animated Signature](https://21st.dev/@dqnamo/components/signature) (dqnamo, 2026-07-02) | "self-draws any path with a stroke-dashoffset reveal — configurable path, viewBox, size, stroke width, duration, delay, and easing — and respects reduced-motion preferences. Dependency-free; color follows currentColor." | none |
| [Hand Writing Text](https://21st.dev/@kokonutd/components/hand-writing-text) (Kokonut UI, 2025-01-20) | "A nice svg hand written text" (props `title`, `subtitle`). | framer-motion |
| [Handwriting Signature Footer](https://21st.dev/@kedhareswer/components/signature-pen-footer) (2026-10-30) | "a white stylus writes one word in flowing script stroke by stroke… Built-in single-stroke script glyphs, no fonts or images". | none |
| [Text Scribble](https://21st.dev/@wensity/components/text-scribble) (Wensity Labs, 2026-09-23) | "draws a hand-drawn scribble, underline, or strike-through mark over inline text when it enters the viewport, on hover, or on mount". | none |
| [Annotated Text](https://21st.dev/@iamtoribryan/components/annotated-text) (Tori Bryan, 2026-10-20) | "draws a hand-sketched mark (underline, circle, highlight, box, bracket, strike, cross or arrow) on a word or phrase, plus sticker-style chips". | motion, class-variance-authority |
| [Draw Random Underline](https://21st.dev/@osmosupply/components/draw-random-underline) (osmosupply, 2025-07-30) | Random hand-drawn underline on hover. | gsap |
| [Inline Highlight](https://21st.dev/@kapishdima/components/inline-highlight) (KapishDima, 2026-04-13) | "Animates one word inside a sentence from a base color to a brand color". | remotion, @remotion/player |

**Scramble, typing and glow**

| Component | What it does | Built on |
|---|---|---|
| [Hyper Text](https://21st.dev/@harshjadhavconnect/components/hyper-text) (Harsh Jadhav, 2026-07-10) | "scrambles and cycles through random characters before revealing the final text on hover or load". Tagged "Cyberpunk". | none listed |
| [Scramble Hover](https://21st.dev/@danielpetho/components/scramble-hover) (Daniel Petho / fancy, 2024-12-30) | Scrambles on hover (`scrambleSpeed`, `maxIterations`, `useOriginalCharsOnly`, `characters`). | framer-motion |
| [Scramble text (Motion)](https://21st.dev/@motiondotdev/components/motion-scramble-text) (Motion, 2026-08-19) | "scrambles through random characters when transitioning between words… using motion/react". | none listed |
| [Special Text](https://21st.dev/@tom_ui/components/special-text) (2026-03-09) | "Animated text with scramble effect". | motion |
| [Matrix Text](https://21st.dev/@kokonutd/components/matrix-text) (Kokonut UI, 2025-02-28) | "Matrix Text Animation". | motion |
| [Typer](https://21st.dev/@soralabs/components/typer) (soralabs, 2026-09-23) | "reveals a string character-by-character, with each glyph flickering through randomized filled-pill, accent, and outline states". | none listed |
| [Glow Text Reveal](https://21st.dev/@hyperiux/components/glowing-text) (Hyperiux, 2026-09-03) | "Terminal-style typewriter… each character ignites in a bright glow on arrival, then settles into a legible afterglow" (`textColor`, `glowColor`). | none listed |
| [Motion Blur Text](https://21st.dev/@asanshay/components/motion-blur-text) (2026-07-10) | "directional motion blur using layered text shadows". | none |
| [Neon Hello](https://21st.dev/@louisstudios/components/neon-hello) (Louis Studios, 2026-11-06) | "A glass neon tube writes hello in flowing rainbow light". Tagged WebGL. | none listed |

**Morph, rotate and flip**

| Component | What it does | Built on |
|---|---|---|
| [Text Morph](https://21st.dev/@ibelick/components/text-morph) (motion-primitives, 2024-10-24) | "morphing shared letters between words, creating fluid transitions". The demo swaps a button label between "Continue" and "Confirm". | framer-motion |
| [Morphing Text](https://21st.dev/@dillionverma/components/morphing-text) (Magic UI, 2024-12-23) | Cycles through a `texts` array with a morph. | none listed |
| [Container Text Flip](https://21st.dev/@manuarora700/components/container-text-flip) (Aceternity, 2025-06-22) | Flips through a `words` array inside a container. | motion, clsx, tailwind-merge |
| [Flip Text](https://21st.dev/@dillionverma/components/flip-text) (Magic UI, 2024-12-03) | "Text flipping character animation". | framer-motion |
| [Text Rotate](https://21st.dev/@danielpetho/components/text-rotate) (fancy, 2025-01-29) | "switches the rendered text from a list". | motion |
| [Text Roll](https://21st.dev/@ibelick/components/text-roll) (motion-primitives, 2025-01-17) | "rotates each character". | motion |
| [Sliced Text](https://21st.dev/@kokonutd/components/sliced-text) (Kokonut UI, 2026-07-10) | "splits into two horizontal halves and slices apart on hover". | motion |
| [Text Disperse](https://21st.dev/@efferd/components/text-disperse) (Efferd, 2025-08-24) | "scatters each letter in unique directions" on hover. | framer-motion |
| [layered text](https://21st.dev/@xubohuah/components/layered-text) (Kain Xu, 2025-08-15) | "Layered text with 3D perspective and smooth hover animations". | gsap |

**Particles, variable fonts, numbers**

| Component | What it does | Built on |
|---|---|---|
| [Magic Text Reveal](https://21st.dev/@jatin-yadav05/components/magic-text-reveal) (Jatin Yadav, 2025-06-01) | "particle-based… disperses text into animated particles and reforms on hover". | none listed |
| [Particle TextEffect](https://21st.dev/@designali-in/components/particle-text-effect) (Ali Imam, 2025-08-15) | Particle text; click restarts it. | none listed |
| [Proximity Type](https://21st.dev/@rmahammad/components/proximity-type) (Mehi, 2026-09-22) | "each character's font weight chases the pointer's distance with smoothed lag, glowing and spacing out near the cursor and gently breathing when idle". Tagged "Variable Font". | none |
| [Number Flow](https://21st.dev/@barvian/components/number-flow) (Maxwell Barvian, 2024-10-25) | "transition, localize, and format numbers. Dependency-free. Accessible." | @number-flow/react |

- Only Animated Signature's description states reduced-motion support ("respects reduced-motion preferences"). No other description I read mentions it. — [Animated Signature](https://21st.dev/@dqnamo/components/signature)

### Inferences
Fit and live-editability below are my judgments. They are based on each component's description, its props in the usage demo and the mechanisms in sections 1–7. I did not read the source code.

| Component | Fit for a dark, warm, editorial title | Works on live, editable text? |
|---|---|---|
| Text Effect (`per='word'`, fade or blur variant) | **Strong**: flexible, takes `as="h1"`, word mode is calm | Yes; children string re-splits on change |
| Text Reveal / Split text (Motion) | **Strong** | Yes |
| Vertical Cut Reveal (line or word, clip-path) | **Strong**: magazine-style line wipe; restyle from the demo's blue uppercase to serif | Yes |
| Soft Blur In / Text Blur Reveal / Blurred Stagger | **Good**; prefer word mode over per-character blur on large serif (cost, see section 6) | Yes |
| Whisper Text | Good (adds GSAP) | Yes |
| Fluid Ink Morph | **Strong**: same family as Ink Bleed; recolour to amber or bone | Probably yes (SVG filter on HTML text); check the source |
| Scroll Fill Headline | **Strong**: already serif and "pale to ink"; better suited to long-form statement sections than titles | Yes |
| Text Gradient Scroll | Good for collection descriptions, not titles | Yes |
| Text Shimmer / Shimmer Wave / Animated Shiny/Gradient Text | Fair: warm gold shimmer via `--base-color` works, but it reads as an "AI is thinking" loader and loops | Yes |
| Dia Text Reveal (gradient sweep plus chromatic wash) | Fair: tone the chromatic wash down to an amber sweep | Yes |
| Liquid Text (shader fill) | Fair to weak: heavy WebGL dependency, looping | Yes in principle; a WebGL canvas behind a text mask |
| Outline Text / Text Hover Effect (gradient outline) | Good as a hollow display treatment; the x.ai hover is SVG text | Outline: yes. Hover effect: SVG `<text>`, so yes but not selectable as HTML |
| Animated Signature / Hand Writing Text / Signature Footer | Good for flourishes and a "curated by" signature | **No** for arbitrary titles: they draw supplied paths or built-in glyphs |
| Text Scribble / Annotated Text / Draw Random Underline | **Strong** as underline, circle or highlight accents under a title (marginalia feel) | Yes: they decorate an HTML span |
| Inline Highlight | Weak: pulls in Remotion | n/a |
| Hyper Text / Scramble Hover / Scramble (Motion) / Special Text / Matrix Text / Typer | Weak: cyberpunk or terminal tone | Yes, but rewrites text nodes |
| Glow Text Reveal | Fair: a typewriter with warm afterglow could read as candlelight; terminal tone by default | Yes |
| Motion Blur Text | Fair (layered text-shadows) | Yes |
| Text Morph / Morphing Text | Text Morph is good for live **title rename** feedback, morphing old title to new; Morphing Text cycles a list | Text Morph: yes, it is designed for changing `children` |
| Container Text Flip / Flip Text / Text Rotate / Text Roll / Sliced Text / Text Disperse / layered text | Weak to fair: playful landing-page hovers | Yes |
| Particle effects / Neon Hello | Weak: canvas or WebGL, not selectable | No |
| Proximity Type | Good on a variable serif (Fraunces `wght`/`SOFT`) as a subtle hover; idle "breathing" loops | Yes, though weight changes reflow |
| Number Flow | Good for item counts on collection cards | n/a (numbers) |

- Lineage: many entries are re-hosted from known libraries: motion-primitives (ibelick), Magic UI (dillionverma), Aceternity (manuarora700), fancy (danielpetho), Kokonut UI. In a Vite (non-Next.js) app they paste in as plain React and Tailwind files. `"use client"` directives are harmless there.
- Expect the entries listed as `framer-motion` to need an import change to `motion/react` if the app is on the current `motion` package. This is inferred from the dependency lists and not verified in source.

### Gaps
- I could not read any component source (account-gated), so build specifics are unverified. That includes whether Fluid Ink Morph uses feTurbulence plus feDisplacementMap, whether Text Effect sets `aria-label`/`aria-hidden`, and which components check `prefers-reduced-motion`.
- I did not watch the preview videos, so visual quality is unassessed.
- The coordinator's list named "sparkles", "aurora text" and "flip words". None appeared under those names in the `s/text` listing. The closest matches are Container Text Flip (Aceternity's flip), Dia Text Reveal and Animated Gradient Text. Magic UI's Sparkles Text, Aurora Text and Aceternity's Flip Words may exist elsewhere on 21st.dev or in those libraries' own docs; I did not check.
