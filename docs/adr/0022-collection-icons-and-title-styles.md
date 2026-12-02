# ADR-0022 — Collection icons and styled titles

Status: Accepted 2026-11-21 (user direction, 2026-11-21: "lets think of ways to make sidebar icons for projects more visual clear … maybe we add in custom icons, svgs, etc.", "for projects lets add the ability to edit the text more stylized. custom fonts (GOogle fonts), colors, styles, etc." and "Could have cool intro animatiosn like this: https://inkbleed.framer.website or this https://svg-draw.framer.website/"; then, on the mockups (Design artifact "Saver title and sidebar mockups"): "I like the Saverr, home, everything, collections for A, then the parent ones I like C. Icon picker is good. Incorporate [the Wada colour dataset] to easily select nice color combo;s. Stylized titles Editor is a good start. everything else is good"). WP-10.71 and WP-10.72. Amends ADR-0013 §3 (page props), ADR-0015 §2 (one identity) and ADR-0018 §2 (the sidebar tree).

## Context
- **The sidebar can't tell collections apart.** Each row leads with a 9 px dot in the look's accent (R-48). Nested rows look the same as their parents, a folded parent hides what it holds, and the folded rail shows the first eight collections as dots, children included.
- **The title has one look.** A collection page's title takes the page font (`default`, `serif`, `mono`, `rounded`; ADR-0013 §3). The user wants named faces, colours and effects, and intros like the ink-bleed and draw-on demos.
- **Where things can be stored.** The `collections` table holds `name`, `parent_id` and `sort_key` only. A new column there means a migration, the sync engine's entity spec, the scenario fixtures, the Python and Swift drivers and the Mac (§1.1 of `07`). The collection's page block already carries its whole look in `block_props`: a map field merged per top-level key, validated on read, at most 64 KiB, with unknown keys kept by older builds. The Mac ignores page blocks.
- **The CSP** allows `font-src 'self'` and `img-src 'self' blob: data:`. The Google Fonts CDN is not reachable, and `collection_media` accepts only raster covers (no SVG, no `icon` role).
- **Colour.** The user keeps a converted copy of Sanzo Wada's *A Dictionary of Color Combinations* (the Wada Picker, `~/Desktop/color/data/build/wada.json`: 171 colours, 348 classic and 72 seasonal palettes).

## Decision

### 1. Two page props, no migration
- **`icon`** on the collection's page block: `{kind:'glyph', name} | {kind:'emoji', value} | {kind:'letters', value} | {kind:'image', src, mono?}`, each with optional `fg` (`#rrggbb`) and `bg` (`#rrggbb`, or null for a tile tinted from `fg`).
- **`title_style`**: `{look?, font?, weight?, tracking?, case?, italic?, color?, gradient?, effect?, intro?}` (ranges in WP-10.72). The whole object is one key, so the last writer wins.
- **Validated on read** in `web/src/core/page/identity_props.ts`, called from `core/page/style.ts` (`readIcon`, `readTitleStyle`). Invalid fields are dropped; a non-hex colour is dropped but the icon kept; an unknown kind reads as no icon. Writing null clears a key. A preset pick (`presetPatch`) touches neither.
- **Absent means today.** No `icon` gives a default (§2); no `title_style` gives today's title exactly.
- **Written from outside the page** (the sidebar, the rail, the picker) by `writeCollectionProps` (`web/src/data/collection_props.ts`), which runs a throwaway `PageEditor` so the same `ensurePageRow` and `lowerSeedVersions` apply: a collection without a page row gets one, seeded with its legacy look. Those writes are not on a page's undo stack. On the page, the title style is written with `run(ed => ed.setStyle(...))`, so Undo reverses it.
- **The Mac and the extension** see nothing new: page blocks are already ignored there, and no synced table changes.

### 2. Icons
- **Kinds.** A Lucide glyph by kebab name (`^[a-z0-9-]{1,48}$`), an emoji (1–16 UTF-16 units), 1–3 letters, or an uploaded image.
- **Default.** A glyph chosen from the collection's name by keyword (about 120 keywords to 56 glyphs, deterministic), else a monogram of one or two letters. Colours default to the look's accent (R-48) on a tinted tile.
- **Uploaded images are data URIs inside the prop**, `data:image/svg+xml;base64,` or `data:image/png;base64,`, at most 24 KiB, so the page block stays well under 64 KiB and sync needs nothing new. SVG is sanitized with DOMPurify's SVG profile (no scripts, `foreignObject` or external references) before it is stored; PNG, JPEG and WebP are downscaled to 96 × 96 and stored as PNG. A stored SVG is never trusted: it is drawn only through `<img src>` or, for a one-colour SVG (`mono`, at most one distinct fill or stroke colour), as a CSS mask filled with `fg`. Never as inline markup.
- **Bundle.** The 56 default glyphs are imported one by one; any other glyph comes from `lucide-react`'s dynamic imports (one lazy map chunk, then that icon), and the monogram shows until it arrives or for an unknown name.
- **The tile colour pair is the icon's own.** The selected row's wash, Home cards, piles and film rolls keep the look's accent (R-48).

### 3. Title fonts
- **Thirteen curated families, all self-hosted** from `@fontsource` packages (OFL 1.1, exact versions, at least 14 days old): Newsreader, Instrument Sans, JetBrains Mono and Nunito (already bundled), Fraunces (SOFT, WONK and opsz axes), Bodoni Moda, Instrument Serif, DM Serif Display, Gloock, Bricolage Grotesque, Space Grotesk, Syne and Caveat.
- **Loaded on first use.** Each family's CSS is a dynamic import, so Vite emits its woff2 files as hashed assets on the site (`font-src 'self'` holds). `ensureTitleFont` waits for `document.fonts.load` before the title swaps, and every surface that shows a style loads its font.
- **No remote catalogue.** A "more fonts" list from Google would need a CSP change and a third-party request per view; it is not offered.
- **Title only.** The style has its own classes and variables; `--page-title-font`, body text and headings are unchanged.

### 4. Wada colour combinations
- `tools/wada_export.py` (standard library) converts the Wada Picker's `wada.json` into the compact, committed `web/src/data/wada.json` (`colors: [hex, name][]`, `palettes: {id, colors, month?}[]`). CI has no access to `~/Desktop`, so the generated file is committed; its pytest compares it with a fresh export when the source is present.
- `web/src/data/wada.ts` loads it lazily (its own chunk) and offers icon pairs that reach 3:1 against each other, title combos whose every stop reaches 3:1 on the page ground, and the palettes of a month.
- Provenance: Sanzo Wada, *A Dictionary of Color Combinations* (1933; the author died in 1967; public domain), converted from the book's CMYK to sRGB by the user's Wada Picker pipeline. Recorded under "Data" in `web/THIRD_PARTY_NOTICES.md`. The same folder's `collections.json` (from mymind, personal use only) is not used.

### 5. Motion and contrast
- **Intros** (ink bleed, ink drying, word rise, underline draw, blur in) play once per page view per collection per tab session, once more after a change from the editor, never while the title is being edited, never on cards or in the sidebar, and not at all under reduced motion (the final frame shows). They are the one exception to R-55's three durations.
- **Contrast** of a title colour or of every gradient stop is checked at 3:1 on the page ground (large text). Below it the editor warns and offers a fix; it does not block.

## Consequences
- **No server, sync or Mac change**, and nothing to apply on hosted Supabase. The cost is that icons and title styles are web-only until the Mac reads page blocks.
- **An icon or a title style is bounded by the page block's 64 KiB.** An uploaded icon uses at most 24 KiB of it.
- **Bundle.** The fonts and the Wada data are lazy chunks. With Lucide's dynamic map reachable, Vite emits about 1,800 small per-icon chunks; the service worker precaches nothing, so the cost is the file count. A curated catalogue chunk is the fallback.
- **Old builds** drop nothing: unknown page props are kept, and they draw the dot and the plain title.

## Alternatives considered
- **A `collections.icon` column (or an icon table).** A migration, the entity spec, scenarios and the Swift driver, for data only the web shows.
- **Icons as `collection_media` uploads.** The table refuses SVG and has no `icon` role; it would need a migration and a signed URL per sidebar row.
- **Google Fonts by URL.** Blocked by `font-src 'self'`, and a request to Google on every page view.
- **Inline SVG icons.** A sanitizer bug would become script in the sidebar; an image or a mask cannot run.
- **One big icon pack in the main bundle.** Every Lucide icon in the first load, for a picker opened rarely.
