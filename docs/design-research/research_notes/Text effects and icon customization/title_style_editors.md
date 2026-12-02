# Title style editors: fonts, colors and text styles for page and collection titles

Research date: 2026-11-21. Notes for a "title style" editor on collection and project pages (dark, warm, editorial UI; React). Measurements marked "measured" were taken by the researcher with `curl` against live Google endpoints on 2026-11-21.

## What title and text styling do leading apps offer, and what does the picker UI look like?

### Takeaway
Productivity and notes apps offer a small, curated set of page-level font "voices" (Notion: 3, Craft: 4) in a menu or sidebar. Design tools (Framer, Canva) offer full font search with category filters plus effect presets. Deck tools (Gamma) use theme-level font pairs, usually 2 fonts (heading and body). No surveyed notes app lets the user style only the title separately from the page. That gap is an opening for a per-collection title style.

### Cited Findings
**Notion (page-level, 3 fonts)**
- Each page has three font choices, Default, Serif and Mono, picked from the `•••` menu at the top right of the page. The choice changes all text on the page, not only the title. — [Zapier](https://zapier.com/blog/how-to-change-font-in-notion/); [MakeUseOf](https://www.makeuseof.com/change-fonts-in-notion/)
- The same `•••` menu has a "Small text" toggle and a "Full width" toggle that shrinks the margins. — [Notion Help: Style & customize your page](https://notion.com/help/customize-and-style-your-content)
- Small text and page width are reported as unavailable on mobile (web and desktop only). — [Android Authority](https://androidauthority.com/how-to-change-font-notion-3316726) (third-party; not verified on the current app)
- Font settings are per page and do not carry over to new pages. Notion has no default setting for this. — [notion-enhancer GitHub issue #139](https://github.com/notion-enhancer/notion-enhancer/issues/139) (older community source)
- Third-party services (e.g. Super.so) exist mainly to give Notion-published sites more fonts than the built-in three. That suggests real demand beyond 3 options. — [Super.so blog](https://super.so/blog/how-to-change-notion-fonts-beyond-the-default-settings)

**Craft (page and text levels, 4 fonts, Style Gallery)**
- Craft styles at two levels, text and page. Text-level fonts are System (default), Serif, Mono and Rounded. Text colors are presets or custom shades, and there are highlight background colors. — [Craft Support: Styling](https://support.craft.do/en/write-and-edit/styling.md)
- Page-level style: document background and default text color, cover images (Unsplash or upload), backgrounds (solid, gradient, or full-page image with blur), separators (washi tape, lines, geometric shapes) and card styles. — [Craft Support: Styling](https://support.craft.do/en/write-and-edit/styling.md)
- UI placement. macOS: right-sidebar "Style" tab, plus a left-sidebar "Styles" panel with live previews in newer versions, the formatting toolbar and `Cmd+Shift+S`. iOS: `•••` > Page Style, the "Aa" icon on selected text, the block menu Style option and `/style`. Web/Windows: right-sidebar Style tab, toolbar and `/style`. — [Craft Support: Styling](https://support.craft.do/en/write-and-edit/styling.md)
- Custom font upload is not possible. A preferred style can be saved as the default per Space (set separately for each space). There is a Style Gallery of preset styles. In Japanese, Korean or Chinese, Serif, Mono and Rounded switch to typefaces made for that language. — [Craft Support (search summary of styling / default-styles pages)](https://support.craft.do/en/write-and-edit/styling/default-styles.md)

**Framer (design tool: full font picker)**
- The Font Picker has category tabs including Google Fonts, Fontshare and "Variable", which filters all web and custom fonts that support variable axes. Variable fonts can be animated with variants and interactions. — [Framer Updates: Variable fonts](https://www.framer.com/updates/variable-fonts)
- A March 12, 2025 update "brings previews to the new Open Source categories in the Font Picker". The same update covers Variable and OpenType properties and "Fit Text". — [Framer Updates: Open source font previews](https://www.framer.com/updates/open-source-font-previews)
- Framer's font-optimization help article: with "Auto", `font-display: swap` is applied, and Google Fonts subsetting is handled automatically. (The search snippet also said the article limits this to weights 300–800. That detail was not confirmed in the full text.) — [Framer Help: How fonts are optimized](https://framer.com/help/articles/how-are-fonts-optimized-in-framer)
- Framer's help docs disagree on the name of the Google tab ("Google" vs "Web"), which suggests the picker was reorganized over time. — [Framer Help (search results)](https://framer.com/help/articles/how-are-fonts-optimized-in-framer)

**Canva (full font search + effect presets)**
- Canva's help center groups text effects into Style (Echo, Splice), Colour (Hollow, Glitch, Neon) and Shape (Curve). Shadow and Lift are the other two presets, which makes 8 named effects: Shadow, Lift, Hollow, Splice, Echo, Glitch, Neon, Curve. — [Canva Help: Text effects](https://www.canva.com/help/text-effects/) (page returned 403 to the fetcher; contents from the search summary); [FontBundles tutorial](https://www.fontbundles.net/design-school/canva-tutorials/how-to-use-canva-text-effects)
- Controls per effect (third-party tutorial):
  - Shadow: offset, direction, blur, transparency, color.
  - Lift: intensity only.
  - Hollow: thickness.
  - Splice: thickness, offset, direction, color.
  - Echo: offset, direction, color.
  - Glitch: offset, direction, and a color pair.
  - Neon: intensity.
  - Curve: a single curve slider (positive or negative).
  Each preset therefore exposes only 1–4 sliders. — [FontBundles](https://www.fontbundles.net/design-school/canva-tutorials/how-to-use-canva-text-effects). Caution: the search-tool summary listed slightly different controls (e.g. "Lift: outline thickness, shadow offset"), so check against the live Canva UI.
- Gradient text: Shadow, Lift, Curve and Echo render gradients fully. Neon, Hollow, Glitch and Splice may show only the first gradient color, and Canva advises solid colors for complex effects. — [Canva Help: Text effects](https://www.canva.com/help/text-effects/)

**Gamma / Tome / Pitch (theme fonts)**
- Gamma themes allow only two fonts (heading + body). Users request a third level (title vs heading vs body) and per-heading color assignment, and staff acknowledged the requests without scheduling them. — [Gamma ideas board: three levels of font hierarchy](https://ideas.gamma.app/ideas/p/allow-three-levels-of-font-hierarchy-in-themes); [Gamma ideas: font hierarchy/color per heading](https://ideas.gamma.app/ideas/p/allow-three-levels-of-font-hierarchy-in-themes-color-assignment-per-heading)
- Tome's presentation product was reportedly sunset on April 30, 2025, and the team pivoted to an AI CRM (Lightfield). It is no longer a live reference. — [ChatSlide](https://www.chatslide.ai/articles/tome-ai-shut-down-what-happened); [Sacra](https://sacra.com/research/tome) (secondary sources; no first-party announcement found)

**Bear (notes app: OS fonts, themes)**
- The editor lets you pick any OS-installed font for Text, Headers and Code separately, and adjust font size, line height, line width, paragraph spacing and indent. — [Bear FAQ: Editor typography options](https://bear.app/faq/typography-options/)
- Two free themes (Red Graphite, High Contrast) and about 12+ Pro themes, chosen from Preferences > Themes on macOS. Themes are global, not per note. — [Bear FAQ: Free and Pro themes](https://bear.app/faq/about-free-and-pro-themes-in-bear/)

**Arc (Boosts: per-site restyling)**
- The Boosts toolbar changes background and font color, with controls for brightness, contrast and saturation. It can switch the font family, scale the page from 90% to 150%, and "Zap" elements away. Boosts are per site, can be shared, and have a code editor for custom CSS/JS. They are created from "+" > "Create new boost". — [Arc Help: Boosts](https://resources.arc.net/hc/en-us/articles/19212718608151-Boosts-Customize-Any-Website); [9to5Mac (May 2023)](https://9to5mac.com/2023/05/25/arc-browser-boost-web-editor/) (Boosts 2.0 dates from 2023)
- Arc is in maintenance mode. One search summary claimed a sunset date of December 22, 2026 attributed to Wikipedia, but this was not verified. — [Wikipedia: Arc (web browser)](https://en.wikipedia.org/wiki/Arc_(web_browser)) (unverified)

**Instagram Stories (preset "looks")**
- Five core story fonts: Classic, Modern, Neon, Typewriter, Strong. Each is a font plus a built-in treatment (e.g. Neon glows, Strong is a bold sans), cycled by tapping a single pill button. — [Picsart](https://picsart.com/blog/instagram-fonts/); [Social Media Examiner](https://www.socialmediaexaminer.com/how-to-use-instagram-type-mode-in-instagram-stories/)
- Newer sources report a larger set (e.g. Meme, Elegant, Directional, Literature, Signature, Editor, Bubble, Deco, Poster, Squeeze), but counts conflict across sources. — [Kapwing 2025](https://www.kapwing.com/resources/about-the-new-instagram-fonts); [Filmora](https://filmora.wondershare.com/basic-video-editing-tips/instagram-story-font.html)

### Inferences
- Two clear tiers exist:
  - "Voice" pickers: 3–5 named options shown as a segmented control or menu (Notion, Craft, Instagram), for non-designers.
  - Full font pickers: search, category tabs and variable filters (Framer, Canva), for designers.
- An editorial personal-library app fits best with a curated tier first: about 8–16 hand-picked Google families in named "looks", plus an optional "more fonts" search drawer.
- Notion and Craft name their options by category ("Serif", "Mono", "Rounded"), not by typeface. Instagram names options by mood ("Strong", "Modern"). Mood or role names are friendlier for presets. Show the real family name as secondary text.
- Effect presets succeed when each one is a single tap with 1–4 sliders of refinement (Canva). Do not expose raw CSS such as text-shadow offsets.
- Gamma's 2-font limit and the related user complaints suggest that separating "title" from "heading/body" is wanted. A title-only style object is a reasonable scope.

### Gaps
- Linear, Are.na, Cosmos, Milanote, Apple Notes/Freeform and Pitch: no sourced findings within the tool budget. From the researcher's background knowledge (unverified, needs checking): Linear and Are.na offer no per-page title fonts; Apple Notes has Title/Heading/Subheading paragraph styles but no font choice; Freeform has a text toolbar with font, size and color; Milanote has basic heading, bold and color formatting.
- The Canva effects help page returned HTTP 403, so the exact current control names come from secondary sources.
- The Craft title-specific options and the Style Gallery count were not confirmed.
- The exact Canva font library size and its font-picker UI (e.g. "Recently used", "Brand fonts" sections) were not sourced.

## Curated vs. full search, pairings, presets vs. free-form controls, per-page vs. global

### Takeaway
Consumer tools pair a curated default set with optional depth. Notes apps are global or per-page with no free-form controls. Design tools expose weight, size, spacing and effects. Presets carry most of the usage, and free-form sliders refine them.

### Cited Findings
- Notion: fixed 3-font set, set per page, no weight, color or size control beyond the "Small text" toggle. — [Zapier](https://zapier.com/blog/how-to-change-font-in-notion/); [Notion Help](https://notion.com/help/customize-and-style-your-content)
- Craft: fixed 4-font set plus color, highlight and page backgrounds. The default is saved per space and can be overridden per document. No custom fonts. — [Craft Support](https://support.craft.do/en/write-and-edit/styling.md)
- Bear: any OS font, set separately for headers vs text (a two-role "pairing"), global for the whole app. — [Bear FAQ](https://bear.app/faq/typography-options/)
- Gamma: theme-level heading/body pairing (2 fonts), applied to the whole deck. — [Gamma ideas board](https://ideas.gamma.app/ideas/p/allow-three-levels-of-font-hierarchy-in-themes)
- Framer: full search across Google Fonts, Fontshare and custom uploads, a Variable filter, and OpenType properties. — [Framer Updates](https://www.framer.com/updates/variable-fonts); [Framer Updates: open source previews](https://www.framer.com/updates/open-source-font-previews)
- Canva: free-form color/gradient and 8 effect presets with 1–4 sliders each. — [FontBundles](https://www.fontbundles.net/design-school/canva-tutorials/how-to-use-canva-text-effects)
- Arc: per-site free-form color with brightness, contrast and saturation, a font swap, and scale from 90–150%. — [Arc Help](https://resources.arc.net/hc/en-us/articles/19212718608151-Boosts-Customize-Any-Website)
- Google Fonts catalog popularity ranking (measured from `fonts.google.com/metadata/fonts`), top 25: Roboto, Open Sans, Google Sans, Inter, Montserrat, Poppins, Lato, Noto Sans JP, Arimo, Roboto Condensed, Roboto Mono, Oswald, Noto Sans, DM Sans, Playfair Display, Raleway, Nunito, Nunito Sans, Roboto Slab, Manrope, Rubik, Outfit, Plus Jakarta Sans, Merriweather, Figtree. Most are utilitarian sans faces, and only Playfair Display and Merriweather are editorial serifs. — [Google Fonts metadata endpoint](https://fonts.google.com/metadata/fonts) (measured)
- Catalog categories (measured): 1,961 families. Sans Serif 723, Display 474, Handwriting 359, Serif 354, Monospace 51. 567 families have variable axes. — [Google Fonts metadata endpoint](https://fonts.google.com/metadata/fonts) (measured)

### Inferences
- Popularity is a poor curation signal for an editorial look, because the top ranks are UI sans faces. Hand-curate instead, e.g. variable serifs with an optical-size axis (Fraunces, Newsreader, Literata, Playfair Display), display faces and one mono. Present each as a role-named "look" ("Editorial", "Gallery", "Typewriter", "Poster", "Hand").
- Recommended split:
  - Presets (look = font + weight + case + tracking + optional effect).
  - A limited "Adjust" panel for weight (variable slider), size step (S/M/L/XL, not pixels), letter-spacing, case (none/upper/small-caps), italic, color (palette swatches plus custom) and one effect.
  - Gradient, outline and shadow only as effect presets.
- Scope the style per collection/project, with an optional "set as default for new collections" action (the Craft pattern). This avoids Notion's "must set on every page" complaint.

### Gaps
- No sourced data on how often users change presets vs. free-form controls (no public usage stats found).
- No source on font-pairing UIs specifically (e.g. Canva's font combinations panel) was retrieved within budget.

## What makes preset "looks" work, how many options, and how previews are rendered

### Takeaway
Successful preset systems are small (5–8 named looks), named for a mood or effect rather than a technique, applied in one tap, and previewed live on the user's own text. Font lists preview each family name in its own face, and Google's `text=` parameter makes that cheap (measured: about 2 KB per preview font).

### Cited Findings
- Instagram ships 5 core looks (Classic, Modern, Neon, Typewriter, Strong). Each bundles font, case and treatment, and they cycle through a single button. — [Picsart](https://picsart.com/blog/instagram-fonts/)
- Canva ships 8 named effect presets (Shadow, Lift, Hollow, Splice, Echo, Glitch, Neon, Curve), grouped as Style, Colour and Shape, each with 1–4 sliders. — [Canva Help](https://www.canva.com/help/text-effects/); [FontBundles](https://www.fontbundles.net/design-school/canva-tutorials/how-to-use-canva-text-effects)
- Craft's newer left-sidebar Styles panel shows "live previews" of styles. — [Craft Support](https://support.craft.do/en/write-and-edit/styling.md)
- Framer added rendered previews for its Open Source font categories (March 2025). — [Framer Updates](https://www.framer.com/updates/open-source-font-previews)
- Google's CSS2 API `text=` returns a font file containing only the requested characters, "up to 90%" smaller. It can be specified only once per request and applies to all families in that request. — [Google Fonts CSS2 API](https://developers.google.com/fonts/docs/css2); [web.dev: An API for fast, beautiful web fonts](https://web.dev/articles/api-for-fast-beautiful-web-fonts)
- Measured: `css2?family=Fraunces&text=Fraunces&display=swap` returns 1 `@font-face` whose `unicode-range` covers only those letters. The WOFF2 is 2,124 bytes. The full variable Fraunces (opsz,wght) Latin file is 67,388 bytes, and static Playfair Display Latin is 21,880 bytes. — [Google Fonts CSS2 API](https://developers.google.com/fonts/docs/css2) (measured)

### Inferences
- Font-list previews: issue one `text=` request per family, with the family's own name as text, so each row costs about 2 KB. Lazy-load the requests as rows scroll into view (IntersectionObserver). This is required by the "once per request" rule and keeps a 50-row list at about 100 KB.
- Preset previews should render the user's actual collection title, not "Aa" or lorem ipsum. For long titles, request `text=` with the deduplicated characters of the title.
- Effects such as Canva's map to CSS: Shadow/Lift → `text-shadow`; Hollow → `-webkit-text-stroke` + `color: transparent`; Splice → stroke + offset shadow; Echo → multiple stacked `text-shadow`s; Neon → layered glow `text-shadow`; Glitch → two offset colored shadows; Gradient → `background-clip: text`. This mapping is the researcher's inference and was not sourced from Canva.
- Target 6–10 looks in a popover grid (2 columns, each tile rendering the title in that look), plus an "Adjust" disclosure. This matches the 5 (Instagram) to 8 (Canva) range.

### Gaps
- No primary source describes Canva's or Instagram's internal design rationale for the number of presets.
- Whether Framer's picker draws each family name in its own face was not explicitly confirmed by the fetched page.

## Loading Google Fonts on demand: API, subsetting, variable fonts, font-display, FOUT, Font Loading API, self-hosting, caching, metadata size

### Takeaway
Use the CSS2 API with variable axis ranges and `display=swap` for chosen title fonts, and `text=` subsets for picker previews. Gate rendering with `document.fonts.load()` to avoid a visible swap in the editor. Get the catalog from the Developer API or a trimmed self-built JSON (the public metadata endpoint is 2.7 MB raw and 154 KB gzipped). For GDPR, self-host or proxy the curated set, because a German court held that loading Google-hosted fonts leaks IP addresses.

### Cited Findings
**CSS2 API syntax**
- Variable ranges use `..`, e.g. `family=Crimson+Pro:wght@200..900`. Italic plus weight: `family=Crimson+Pro:ital,wght@1,200..900`. Multiple tuples are separated by `;` (`ital,wght@0,200..900;1,700`). Axes must be listed alphabetically, and tuples sorted and non-overlapping. Multiple families repeat `family=`. — [Google Fonts CSS2 API](https://developers.google.com/fonts/docs/css2)
- `display=` accepts `auto|block|swap|fallback|optional`. The docs recommend a non-`auto` value. — [Google Fonts CSS2 API](https://developers.google.com/fonts/docs/css2)
- The CSS2 URL has no `subset=` parameter. The legacy API's `subset` is ignored by browsers that support `unicode-range`. — [Google Fonts CSS2 API](https://developers.google.com/fonts/docs/css2); [Google Fonts getting started (legacy)](https://developers.google.com/fonts/docs/getting_started?hl=en)
- Measured caching: the CSS response has `cache-control: private, max-age=86400` (1 day). Font files on fonts.gstatic.com have `cache-control: public, max-age=31536000` (1 year) and `access-control-allow-origin: *`. — [Google Fonts CSS2 API](https://developers.google.com/fonts/docs/css2) (measured headers)

**font-display and FOUT/CLS**
- Behavior by value:
  - `block`: 2–3 s block period, then infinite swap.
  - `swap`: 0 ms block, infinite swap.
  - `fallback`: 100 ms block, 3 s swap.
  - `optional`: 100 ms block, no swap.
  
  Values can be mixed, e.g. `swap` for branding and `optional` for body. — [web.dev: Best practices for fonts](https://web.dev/articles/font-best-practices)
- Use `size-adjust` (with related descriptors) on the fallback to reduce swap layout shift. Preconnect to fonts.googleapis.com, and preconnect with `crossorigin` to fonts.gstatic.com. Inline `@font-face` and critical CSS. `preload` ignores `unicode-range`, so use it sparingly. Use WOFF2 (about 30% smaller than WOFF). Variable fonts replace several static files but can be larger than a single static style. — [web.dev: Best practices for fonts](https://web.dev/articles/font-best-practices)
- Self-hosting is not automatically faster: you take on subsetting, WOFF2 and CDN/HTTP2 yourself, and must check the license. — [web.dev: Best practices for fonts](https://web.dev/articles/font-best-practices)

**CSS Font Loading API**
- `document.fonts.load(font, text?)` takes a CSS font shorthand (e.g. `"italic 700 48px Fraunces"`) and optional sample text that narrows loading to faces whose `unicode-range` matches. It returns a Promise of loaded `FontFace` objects and "forces all the fonts given in parameters to be loaded". — [MDN: FontFaceSet.load()](https://developer.mozilla.org/en-US/docs/Web/API/FontFaceSet/load)

**Catalog and metadata**
- The official Developer API (`https://www.googleapis.com/webfonts/v1/webfonts?key=…`) returns JSON for all families with variants and subsets. It can sort by alpha, date, popularity, style count or trending, and filter by `family`. — [Google Fonts Developer API](https://developers.google.com/fonts/docs/developer_api)
- A `capability=VF` parameter that returns variable files and axis ranges is documented in third-party material; confirm it in Google's docs. — [gridaco/fonts (GitHub)](https://github.com/gridaco/fonts)
- Measured: the unofficial `https://fonts.google.com/metadata/fonts` returns 2,734,004 bytes uncompressed and 154,138 bytes gzipped, with keys `axisRegistry`, `familyMetadataList` and `promotedScript`. It lists 1,961 families, 567 with axes. Each entry includes category, subsets, axes, popularity, trending, dateAdded, designers and a per-family `size`. It is undocumented and may change. — [fonts.google.com/metadata/fonts](https://fonts.google.com/metadata/fonts) (measured)

**Privacy / GDPR**
- Landgericht München I, 20 Jan 2022 (3 O 17493/20): embedding Google-hosted fonts without consent transmitted visitors' dynamic IP addresses to Google, a GDPR violation. The court awarded €100 damages plus an injunction, threatened €250,000 per future violation, and noted the fonts could be self-hosted. This was a first-instance ruling, older than 2024. — [The Register](https://www.theregister.com/2022/01/31/website_fine_google_fonts_gdpr/); [activeMind.legal](https://www.activemind.legal/guides/ruling-google-fonts/); [The Hacker News](https://thehackernews.com/2022/01/german-court-rules-websites-embedding.html)

### Inferences
- Suggested loading architecture:
  1. Bundle or self-host the curated preset fonts as variable WOFF2 with Latin subsets, served from the app's own CDN (e.g. Cloudflare Pages). This avoids the GDPR concern for default looks and allows `<link rel=preload>` for the active collection's title font.
  2. For "More fonts" search, use the CSS2 API on demand, ideally through a same-origin proxy or Worker that rewrites gstatic URLs, so visitor IPs do not reach Google.
  3. Store a trimmed catalog JSON (family, category, axes, popularity), built from the Developer API at build time, which should be well under 100 KB gzipped. Do not fetch the 2.7 MB unofficial endpoint in the client.
- In the editor, apply a newly picked font only after `await document.fonts.load('700 48px "Family"', title)` resolves, keeping the old font visible meanwhile. This avoids a visible FOUT on each hover or click. On page view, use `display=swap` with a size-adjusted serif fallback, or `optional` for non-critical titles.
- Request only the axes the style uses, e.g. `wght@300..800` and `opsz` if present, rather than all axes. The measured full Fraunces opsz+wght Latin file is about 66 KB, compared with about 2 KB for a `text=` preview.
- The Google CDN no longer gives a shared cross-site cache benefit, because browsers partition the HTTP cache by top-level site (Chrome since v86, 2020). Self-hosting loses little on caching. This comes from background knowledge and was not retrieved this session; see [Chrome: HTTP cache partitioning](https://developer.chrome.com/blog/http-cache-partitioning).

### Gaps
- `capability=VF` and current Developer API quota limits were not verified on Google's own page.
- The publication or update date of the web.dev font best-practices article was not shown in the fetch.
- No 2024–2026 GDPR rulings beyond the 2022 Munich case were retrieved. Later rulings and the wave of "Google Fonts warning letters" in Germany were not researched.

## Keeping styled titles legible and accessible, and syncing across devices

### Takeaway
Store a small, declarative style object (family, weight, size step, tracking, case, italic, color token or hex, effect preset id plus 1–3 params) that syncs with the collection record. Run a contrast check against the page background at edit time, and let effects never be the only carrier of contrast.

### Cited Findings
- WCAG 2.x contrast minimum (1.4.3): 4.5:1 for normal text and 3:1 for large text (≥ 18pt regular or ≥ 14pt bold, roughly 24px / 18.66px bold). — [W3C: Understanding SC 1.4.3 Contrast (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) (standard reference, not fetched this session)
- Canva recommends solid colors for complex effects such as Neon and Glitch, and notes that several effects render only the first color of a gradient. That makes effect + gradient combinations unpredictable. — [Canva Help: Text effects](https://www.canva.com/help/text-effects/)
- Craft lets a style be saved as the default per space, a model for "default title style" plus per-document overrides. — [Craft Support](https://support.craft.do/en/write-and-edit/styling.md)
- Notion's per-page font settings do not carry over to new pages, a known user pain point. — [notion-enhancer issue #139](https://github.com/notion-enhancer/notion-enhancer/issues/139)

### Inferences
- Example style object, to store as JSONB on the collection row (around 200 bytes):
  `{v:1, preset:"editorial", family:"Fraunces", axes:{wght:600, opsz:96}, italic:false, size:"xl", tracking:-0.01, case:"none", color:{token:"accent-amber"} | {hex:"#E8C9A0"}, effect:{id:"echo", offset:3, color:"#5A3B2A"} | null}`.
  - Include a version number for migrations.
  - Store size as a step, not pixels, so the layout stays responsive.
  - Use theme tokens where possible so a dark/light switch keeps contrast.
  - Validate `family` against the curated or catalog allow-list on the server.
- Contrast rules:
  - Compute contrast of the fill color against the actual page or cover background (sample the cover image's average under the title, or require a scrim).
  - Require at least 3:1 for titles at ≥ 24px, and warn below 4.5:1 for smaller sizes.
  - For hollow/outline effects, check the stroke color and enforce a minimum stroke width.
  - For gradients, check the worst stop.
- Floor the minimum title size (e.g. 20–24px) and cap tracking and case transforms. Display and handwriting faces from Google's 474 Display and 359 Handwriting categories (measured) hurt legibility at small sizes. Flag them as "title only" and never use them for body or list text.
- Respect `prefers-reduced-motion` for any animated effect (e.g. glitch animation) and `forced-colors` (strip effects and use the system text color).
- Fallback chain for sync: if a device lacks the font (offline, or load failed), render the preset's declared category fallback (serif / sans / mono stack) at the same weight. Keep each preset's fallback in the style object or the preset table.

### Gaps
- No product documentation was found showing that Notion, Craft or Canva run automatic contrast checks on user-styled text.
- APCA (WCAG 3 draft) thresholds for display text were not researched.
