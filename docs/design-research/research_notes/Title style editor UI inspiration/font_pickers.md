# Font picker UI patterns for a small curated display-font set (~13 fonts, 400px popover)

Context: replace a 156px nested-scroll list (names set in their own face; selected row often scrolled out of view) inside a 400px title-style popover in a dark, warm, editorial personal-library web app.

Research note: 17 tool calls. Primary sources were reachable for Figma, Notion, Framer, Squarespace, Google Fonts, W3C APG and the Google Fonts CSS API. Canva official help gave little detail. I found no primary sources for Kittl, Adobe Express, Webflow, Craft, Bear, iA Writer, Apple Pages/Keynote, Wix or screen libraries (Mobbin/Refero) in this pass. The Viget performance article returned HTTP 429. Statements without a citation are labeled as inferences or gaps.

## How do leading products present fonts in their pickers?

### Takeaway
Large-catalog tools (Figma, Canva, Framer, Squarespace, Google Fonts) all use a searchable vertical list with source or classification filters, and they rely on live preview on the user's actual selection rather than on in-list specimens. Notion, which offers only a few options, has no list: it shows a handful of named style choices in the page menu. A 13-font curated set falls in between and does not need search.

### Cited Findings
**Figma (current font picker, launched June 2023 and carried into UI3)**
- You open the picker by clicking the font name in the right sidebar's Text section. The current font name sits at the top of that section, and the trigger itself shows the selection. — [Figma Help: Explore text properties](https://help.figma.com/hc/en-us/articles/360041308034)
- "Hover over a font name to preview it on any selected text layers." The preview happens on the canvas, not in the list. — [Figma Help](https://help.figma.com/hc/en-us/articles/360041308034)
- There is a search field ("search the font list by name") and a filter dropdown: All fonts, In this file, Popular, Used at [organization], Installed by you, Google fonts, Variable fonts. "Figma will remember the last font filter used per session." — [Figma Help](https://help.figma.com/hc/en-us/articles/360041308034)
- When the new picker launched in June 2023, it dropped the old behavior where pressing the arrow keys changed the canvas text live. Figma said "this change was intentional with the launch of Font picker." Users called it "a major downgrade" (version 116.10.9, June 27, 2023), cited Affinity's preview plus arrow-key switching as better, and asked for it back. The thread title is now marked "LAUNCHED", which suggests arrow-key preview later returned. — [Figma Forum thread](https://forum.figma.com/t/launched-preview-font-families-on-page-when-cycling-through-with-the-arrow-keys/46227/59)
- Users have long asked for classification filters (Serif / Sans-Serif) in Figma's picker. Search results did not confirm that Figma shipped them. — [Figma Forum: Filter fonts by classification](https://forum.figma.com/suggest-a-feature-11/filter-fonts-by-classification-18610); [Figma Forum: Feature request filter fonts](https://forum.figma.com/t/feature-request-filter-fonts/8763)
- A long-running forum thread asks for "Fonts displayed in their own font", so font names rendered in their own face were a frequent request at Figma. — [Figma Forum](https://forum.figma.com/t/fonts-displayed-in-their-own-font-font-previews-in-the-list/4383/42)

**Framer**
- The Oct 26, 2022 "Fonts update" added previews of web fonts in the picker, simplified the UI, and put web and custom fonts ahead of local fonts when designing sites. — [Framer Updates: Fonts update](https://www.framer.com/updates/fonts-update)
- The January 2026 update added "instant previews of fonts on hover": hovering over a font in the Font Picker shows it on the selected layer. — [Framer: January Update 2026](https://www.framer.com/updates/january-update-2026)

**Notion (page font)**
- The page font is chosen under `•••` (top right) → Appearance & layout, with three options: Default, Serif, Mono. The choice applies to the whole page. The same menu holds the Small text and Full width toggles. — [Notion Help: Style & customize your page](https://www.notion.com/help/customize-and-style-your-content)
- You cannot add custom fonts or change the global default. Only the three options exist. — [Zapier: How to change font in Notion](https://zapier.com/blog/how-to-change-font-in-notion/)
- Notion's help page does not say how the options are drawn, so it does not confirm "Ag" tiles. — [Notion Help](https://www.notion.com/help/customize-and-style-your-content)

**Canva**
- Canva's official Design School says the font menu opens from the toolbar once text is selected, and that the library includes "fonts used in your design" and Brand fonts available to your team. — [Canva Design School: Finding fonts and using text](https://www.canva.com/design-school/resources/finding-fonts-and-using-text)
- Third-party sources (not Canva) say the list puts document fonts, recently used, brand and recommended fonts first, followed by the alphabetical library. Starring a font creates a "Starred fonts" section at the top. — [Packt book excerpt](https://subscription-non-live.prod.packtpub.com/book/business-and-other/9781800569331/3/ch03lvl1sec15/text-effects-and-fonts); [Brenda Cadman: How to star fonts in Canva](https://brendacadman.com/how-to-star-fonts-in-canva/)
- Brand Kits set default heading and body fonts, which are role-based pairings. — [Canva Help: Brand fonts](https://www.canva.com/en_in/help/brand-fonts/)

**Squarespace (Site Styles)**
- The font selection panel sorts curated fonts by classification (Sans Serif, Serif, Slab Serif, Display, Script, Mono). A section at the top "displays the fonts currently used on your site." There is search over the full Google Fonts library (600+ families). Note: this source dates from June 3, 2014. — [Squarespace Newsroom: Curated Typography](https://newsroom.squarespace.com/blog/curated-typography)
- Current Site Styles (7.1) offers 60–70 prebuilt font packs, which are heading and body pairings. Clicking a pack previews it live on the site. Headings and Buttons can then be assigned individually under Global Text Styles. — [Squarespace font guide (sqspthemes)](https://sqspthemes.squarespace.com/blog/squarespace-font-guide-change); [Coyote Moon: How to change fonts in Squarespace 7.1 (2024)](https://coyotemoon.squarespace.com/blog/how-to-change-fonts-in-squarespace); [Squarespace Help](https://support.squarespace.com/hc/articles/206545327)

**Google Fonts (site)**
- The 2023 Material 3 redesign moved filters into a sheet. The filters are preview text, font size, language, technology, classification (Display, Handwriting, Monospace, Non text, plus Serif/Sans) and sort. — [9to5Google: Google Fonts Material 3 redesign (Sep 2023)](https://9to5google.com/2023/09/06/google-fonts-material-3-redesign/); [Material blog: 2023 Google Fonts redesign](https://m2.material.io/blog/2023-google-fonts-redesign)
- The 2016 redesign added a hover toolbar to edit sample text per family and an "Apply to all" action that shows the same text in every family. The team chose a grid as "the most versatile approach". A persistent bottom drawer shows the fonts you selected from anywhere in the directory. — [Google Design: Reimagining Google Fonts](https://design.google/library/reimagining-google-fonts)
- One review found that the preview-text input disappeared on small screens, which removes live preview there. — [SitePoint review](https://www.sitepoint.com/review-is-the-new-and-improved-google-fonts-better/)

**Microsoft Office (modern font picker)**
- The modern font picker shows the 10 most recently used fonts in reverse chronological order. — [Microsoft Support: Use the modern font picker in Office](https://support.microsoft.com/en-US/Office/fonts/use-the-modern-font-picker-in-office)

**Community component libraries**
- Shadcn Font Picker is built on shadcn Popover + Command (cmdk) + `react-window` virtualization, uses the Google Fonts API, and has ARIA combobox markup. — [shadcn-font-picker demo](https://shadcn-font-picker.vercel.app)
- shadcn.io has community "dialog font picker" and "command menu fonts" blocks with search, previews and categories. They are not affiliated with shadcn/ui. — [shadcn.io dialog-font-picker](https://www.shadcn.io/blocks/dialog-font-picker); [shadcn.io command-menu-fonts](https://www.shadcn.io/blocks/command-menu-fonts)
- Fonttrio (2026) is a shadcn registry of curated font pairings (trios) with a browsing UI. — [InfoQ: Fonttrio](https://www.infoq.com/news/2026/05/fonttrio-shadcn-fonts); [Fonttrio docs: browsing pairings](https://www.mintlify.com/kapishdima/fonttrio/guides/browsing-pairings)

### Inferences
- When a product has an artboard, the main preview is the user's own text in place: Figma's hover-on-canvas and Framer's 2026 hover preview. The list is for finding a font, and the canvas is for judging it. For Saver, the equivalent is to restyle the live collection-title preview at the top of the popover when a font option is hovered or focused, and to keep that change uncommitted until click or Enter.
- Notion shows that with very few options, the options can be named by role or character (Default / Serif / Mono) instead of by typeface. A 13-font set could pair each family name with a one-word character tag (for example "Classic serif", "Condensed", "Script") to help users who don't know the families.
- Squarespace's font packs and Canva's Brand Kit heading/body roles are the standard pairing pattern: pick a pair, preview it live, then fine-tune.

### Gaps
- No primary sources were retrieved for Kittl's picker. Kittl's feature page is marketing only: "1,400+ exclusive fonts", Monotype integration. — [Kittl fonts](https://www.kittl.com/features/fonts)
- I found no sources on Adobe Express, Webflow, Craft, Bear, iA Writer, Apple Pages/Keynote or Wix font pickers in this pass. From prior knowledge only, unverified: Apple's macOS Format > Font menus render each family name in its own face, and iA Writer offers a tiny fixed set (Mono/Duo/Quattro). Verify both before citing them.
- Mobbin and Refero are behind logins, and no Dribbble or Behance shots were described.
- I could not verify whether Notion draws its options as "Ag" tiles. Help docs do not describe the visuals. Checking in the live app or a screenshot is needed.
- Canva's "Recently used" and "Document fonts" sections are confirmed only by third parties.

## Tile grid vs. list vs. dropdown vs. carousel for ~10–20 options

### Takeaway
I found no source that compares these layouts directly for 10–20 fonts. The evidence points to a list for large catalogs (all the design tools) and a grid when you are comparing specimens (Google Fonts). With 13 items in a 400px popover, a compact two-column grid of short specimen tiles, or a list that fits without scrolling, would avoid the nested scroll entirely.

### Cited Findings
- Google Fonts chose a grid as "the most versatile approach" for showing families, using four columns on specimen pages and three for featured collections, with a consistent 40dp gutter. — [Google Design: Reimagining Google Fonts](https://design.google/library/reimagining-google-fonts)
- Figma, Framer and Canva all use a vertical, searchable list for catalogs of hundreds or thousands of fonts. — [Figma Help](https://help.figma.com/hc/en-us/articles/360041308034); [Framer Fonts update](https://www.framer.com/updates/fonts-update); [Canva Design School](https://www.canva.com/design-school/resources/finding-fonts-and-using-text)
- Notion offers three page-level options inside a menu, with no list or search. — [Notion Help](https://www.notion.com/help/customize-and-style-your-content)
- The W3C APG recommends Home/End for listboxes with more than five options and type-ahead for those with more than seven. A 13-item set falls in that range, whatever the visual layout. — [W3C ARIA APG: Listbox](https://www.w3.org/WAI/ARIA/apg/patterns/listbox/)

### Inferences
- Arithmetic, no source: at 13 options in a 400px popover with about 16px padding (368px of content), a two-column grid of 44–52px tiles takes 7 rows, roughly 340–380px with gaps. Three columns of about 116px take 5 rows, roughly 250–280px. A single-column list of 32px rows is 416px. A three-column grid with roughly 48px tiles fits 13 fonts with no internal scroll, which removes the "selected row scrolled out of view" problem.
- Each tile should show the family name set in its own face as the specimen, since display faces read best on real words. Alternatives are an "Ag" glyph or the first word or two of the actual collection title. For display or title fonts, the user's own title is more useful than "Ag". "Ag" works better for body-text choices like Notion's.
- A horizontal carousel hides most options and adds sideways scrolling inside a popover. It suits mobile bottom sheets better than a 400px desktop popover.
- A plain `<select>` dropdown cannot render each option in its own face reliably across browsers and adds another layer of disclosure. I would avoid it here.

### Gaps
- No usability study or design write-up compared grid and list for small font sets.

## How is the current selection kept visible?

### Takeaway
Products keep the selection visible in three ways: (1) the trigger or field always shows the current font (Figma), (2) a pinned top section lists fonts in use (Squarespace "fonts currently used on your site", Canva "fonts used in your design", Figma "In this file"), and (3) on open, focus goes to the selected option (W3C APG). Saver's current list does none of these reliably.

### Cited Findings
- Figma shows the active font name at the top of the Text section, and that name is the trigger. — [Figma Help](https://help.figma.com/hc/en-us/articles/360041308034)
- Squarespace's panel has a top section that "displays the fonts currently used on your site". — [Squarespace Newsroom](https://newsroom.squarespace.com/blog/curated-typography)
- Canva lists "fonts used in your design" in its library. Third parties say these appear first. — [Canva Design School](https://www.canva.com/design-school/resources/finding-fonts-and-using-text); [Packt excerpt](https://subscription-non-live.prod.packtpub.com/book/business-and-other/9781800569331/3/ch03lvl1sec15/text-effects-and-fonts)
- Figma has an "In this file" filter. — [Figma Help](https://help.figma.com/hc/en-us/articles/360041308034)
- W3C APG: "If an option is selected before the listbox receives focus, focus is set on the selected option." — [W3C ARIA APG: Listbox](https://www.w3.org/WAI/ARIA/apg/patterns/listbox/)
- Google Fonts keeps the user's selections in a persistent bottom drawer reachable from anywhere. — [Google Design](https://design.google/library/reimagining-google-fonts)

### Inferences
- For Saver: lay out all 13 options with no internal scroll so the selection is always on screen. Mark the selected option with more than color: a check glyph, a 1.5–2px accent ring, or a filled background. If scrolling ever returns (for example on mobile), call `scrollIntoView({block: 'nearest'})` on the selected option when the popover opens.
- The section header (for example "Title font — Fraunces") can repeat the current font name, so the selection stays readable even while previews change on hover.

### Gaps
- APG content I retrieved does not cover scrolling the focused or selected option into view. That guidance is on the APG keyboard-interface practices page, which I did not fetch.

## Previewing the user's actual text, and category grouping

### Takeaway
Live preview on the user's own text is the strongest 2023–2026 trend: Figma hover-on-canvas, Framer's January 2026 hover preview, Google Fonts' editable sample text with "Apply to all", and Squarespace's click-to-preview packs. The standard classification groups are Sans Serif, Serif, Slab Serif, Display, Script and Mono (Squarespace), and Display, Handwriting, Monospace, Serif and Sans Serif (Google Fonts). With 13 fonts, short group labels or tags help more than collapsible sections.

### Cited Findings
- Figma: hovering a font previews it on the selected text layers. — [Figma Help](https://help.figma.com/hc/en-us/articles/360041308034)
- Framer (Jan 2026): "instant previews of fonts on hover" on the selected layer. — [Framer: January Update 2026](https://www.framer.com/updates/january-update-2026)
- Google Fonts: you can edit the sample text (for example a company name) and apply it across all families with "Apply to all". — [Google Design](https://design.google/library/reimagining-google-fonts); [9to5Google (2023)](https://9to5google.com/2023/09/06/google-fonts-material-3-redesign/)
- Squarespace classifications: Sans Serif, Serif, Slab Serif, Display, Script, Mono (2014). — [Squarespace Newsroom](https://newsroom.squarespace.com/blog/curated-typography)
- Google Fonts classification filters include Display, Handwriting, Monospace and "Non text". — [9to5Google](https://9to5google.com/2023/09/06/google-fonts-material-3-redesign/)
- Users asked for live arrow-key preview to return to Figma. The 2023 removal drew strong complaints. — [Figma Forum](https://forum.figma.com/t/launched-preview-font-families-on-page-when-cycling-through-with-the-arrow-keys/46227/59)
- Pairing pickers: Squarespace font packs (heading and body, previewed live on click), Canva Brand Kit heading and body defaults, and Fonttrio's curated trios for shadcn. — [sqspthemes guide](https://sqspthemes.squarespace.com/blog/squarespace-font-guide-change); [Canva Help: Brand fonts](https://www.canva.com/en_in/help/brand-fonts/); [Fonttrio docs](https://www.mintlify.com/kapishdima/fonttrio/guides/browsing-pairings)

### Inferences
- For Saver: hovering or arrow-focusing a tile should restyle the large title preview at the top of the title-style popover (transient). Mouse-leave or Escape reverts it, and click or Enter commits. This gives each tile a large live specimen without making every tile big.
- Tile text: the font name in its own face is the compact default. A toggle or setting could swap it for the first word of the collection title.
- Grouping 13 fonts: two or three small inline labels (for example Serif · Sans · Display/Script) above grid rows, or a muted category word under each name. Filter chips that hide options are overkill at this size.
- Pairing: if Saver's title styles also set a body or label font, offer 3–5 named "pairs" as a row of chips above the grid, Squarespace-pack style, instead of a separate picker.

### Gaps
- I found no evidence on whether users prefer their own text or the font name as the tile specimen for small curated sets.

## Accessibility and performance

### Takeaway
Use single-select listbox semantics (or a radiogroup) with roving focus or `aria-activedescendant`, arrow, Home/End and type-ahead keys, and initial focus on the selected option. For performance, load only the 13 families, one weight each, and consider subsetting preview faces with the Google Fonts `text=` parameter or self-hosted Fontsource files loaded when the popover opens.

### Cited Findings
- APG single-select listbox: Up and Down move focus; Home and End are strongly recommended above five options; type-ahead is recommended, especially above seven options; `aria-selected="true"` goes on the selected option and `false` on the others; `aria-activedescendant` is an alternative to moving DOM focus; initial focus goes to the selected option. — [W3C ARIA APG: Listbox](https://www.w3.org/WAI/ARIA/apg/patterns/listbox/)
- Google Fonts CSS API: `text=` returns "a font file that's optimized for your request", subset to the listed characters (for example `family=Inconsolata&text=Hello`), and `subset=` is not needed with it. `display=` sets `font-display`, and a value other than `auto` "is usually appropriate". — [Google Fonts: Getting started](https://developers.google.com/fonts/docs/getting_started)
- Viget describes loading Google Fonts only when the picker first appears and requesting a single weight (400) for previews. The page returned 429, so this comes from the search snippet only. — [Viget: Performance loading font picker previews](https://www.viget.com/articles/performance-loading-font-picker-previews/)
- Remotion's font picker loads each font's module with a dynamic import only when it is selected. — [Remotion docs: font picker](https://www.remotion.dev/docs/font-picker)
- The shadcn font picker uses `react-window` virtualization and ARIA combobox markup for large catalogs. — [shadcn-font-picker](https://shadcn-font-picker.vercel.app)

### Inferences
- With 13 fonts there is no need for virtualization or search. A plain `role="listbox"` (or `role="radiogroup"` with radios, since it is a single choice) rendered as a CSS grid works if arrow keys move in 2D or left to right. In a grid, Left/Right/Up/Down should all move, and APG's grid guidance may suit better than its listbox pattern.
- Each option's accessible name should be the plain family name (plus category). The visual specimen is decorative.
- Fontsource (self-hosted) avoids third-party requests. Preloading only the 13 families at the weight used for titles when the popover opens keeps cost low. With `font-display: swap`, tiles may flash the fallback font on first open, so consider reserving tile size so the grid does not shift.
- Set `aria-live="polite"` sparingly. Announcing the hover preview is noise, but confirming the selection ("Title font: Fraunces") on commit is useful.

### Gaps
- I did not retrieve APG's grid pattern or the keyboard-interface focus-management page.
- I found no measured timing data for subset versus full font loads in pickers. The Viget article was unreachable.
