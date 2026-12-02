# Text-style preset galleries and text effect / intro animation pickers

Research notes for redesigning Saver's title-style popover. The popover is dark, warm and editorial. Its current problems:
- 8 preset cards in a 2-column grid truncate the user's title ("APARTM…").
- Edited presets lose their selection and show no "edited" state.
- Effects are text chips with no heading.
- Intro animations are text chips with no preview and no replay.

Method note: Canva's help centre (canva.com/help/*, canva.com/learn/*) and fontbundles.net returned HTTP 403 to the fetch tool. Canva details therefore come from search-result snippets of those pages and third-party tutorials, and are marked as such. Several Apple and Microsoft help pages were also only partly readable. Claims that come from general product knowledge and were not verified in this session are listed only under Inferences or Gaps, never under Cited Findings.

## 1. How do products present style presets ("looks") — thumbnail content, sizing, layout, selected/modified states, revert?

### Takeaway
Most tools preview a preset by applying it live to the user's own selected object, either on hover in a gallery (Office Live Preview) or when an effect is picked (Keynote, Canva). The thumbnails are generic samples, not the user's text. I found no documented first-class "modified preset" state in these consumer tools. Figma users must detach a style to change it, and they complain about this, which shows the gap is real.

### Cited Findings
- **Office (PowerPoint/Word) Live Preview.** Hovering a style in a gallery shows the selected object with that style applied, "without committing any change". Moving off the thumbnail reverts it, and "previewing styles does not modify your original shape" — [Indezine, PowerPoint 365 Live Preview](https://www.indezine.com/products/powerpoint/learn/interface/365/live-preview.html)
- Live Preview can be turned off under File > Options > General > "Enable Live Preview". Indezine suggests this for older computers that lag — [Indezine](https://www.indezine.com/products/powerpoint/learn/interface/365/live-preview.html)
- **WordArt Styles gallery.** It holds about 20 ready-made styles plus a "Clear WordArt" option. A style applies to the whole text object even when only part of the text is selected — [Indezine, WordArt Styles in PowerPoint 2010](https://www.indezine.com/products/powerpoint/learn/textandfonts/wordart-styles-in-ppt2010.html); [Indezine, WordArt Styles in PowerPoint 2013](https://www.indezine.com/products/powerpoint/learn/textandfonts/2013/wordart-styles.html)
- In PowerPoint 2007, Live Preview was limited to certain galleries such as Themes, Fonts and Quick Styles — [Indezine, Live Preview (new features)](https://www.indezine.com/products/powerpoint/learn/newfeatures/livepreview.html)
- **Instagram Stories.** Meta replaced "the outdated single button toggle" with "a much simpler text style picker, which allows users to easily browse all the style choices". Each style is paired with its own animation: Classic uses a word-by-word reveal, and Typewriter and Literature use character-by-character reveals with a blinking cursor — [Meta Engineering, Building text animations for Instagram Stories (2022)](https://engineering.fb.com/2022/07/18/developer-tools/building-text-animations-for-instagram-stories/)
- Meta's rule was consistency: "all styles have decorated and non-decorated versions". A style and its background "decoration" are two separate axes on one preset — [Meta Engineering](https://engineering.fb.com/2022/07/18/developer-tools/building-text-animations-for-instagram-stories/)
- On Instagram, the user picks one of the font styles along the bottom of the screen, then taps a separate "animate" button. Depending on the style, the text flashes or appears letter by letter — [Elite Daily](https://www.elitedaily.com/p/heres-how-to-get-animated-text-in-instagram-story-to-spice-up-your-posts-61516248)
- Instagram's font list (Modern, Classic, Typewriter, Strong, Meme, Elegant, Directional, Literature, and so on) is the same across Reels and Stories, with 15 options at the time of writing — [Kapwing (2025)](https://www.kapwing.com/resources/about-the-new-instagram-fonts)
- **Figma text styles.** A style cannot be modified locally, for example by adding underline or superscript. Users detach the style to make the change, and "Select all with same text properties" or "Reset text style" is how they reattach. This is a long-running community complaint — [Figma Forum: Support modifying type details without detaching style](https://forum.figma.com/t/support-modifying-type-details-without-detaching-style/32829); [Figma Forum: styles get detached at random](https://forum.figma.com/ask-the-community-7/styles-applied-to-text-layers-or-component-instances-get-detached-at-random-19898)
- When a Figma style's properties change, every object using that style updates automatically — [Figma Help, Styles in Figma Design](https://help.figma.com/hc/en-us/articles/360039238753-Styles-in-Figma-Design)
- **Adobe Express text effects.** These are generative (Firefly) and Premium-only. A row of ready-made effect prompts sits under "Text effects", the prompt text can be edited in the panel, and a "fit" control offers Tight, Medium and Loose for how closely the effect follows the glyphs — [Adobe Express guide to AI text effects](https://www.adobe.com/express/learn/blog/guide-to-ai-text-effects-from-adobe-express); [Adobe Learn: Generative AI text effects](https://www.adobe.com/learn/express/web/generative-ai-text-effects-guide)
- **Adobe Express Shape.** Under Text > Shape, users pick a basic or decorative shape behind the text, then refine fill colour, size and opacity — [Adobe Learn: Make text stand out](https://www.adobe.com/learn/express/web/make-text-stand-out)

### Inferences
- Office, Keynote and Canva all show a preset on the user's real title in the canvas, not inside the thumbnail. The thumbnail only has to identify the look, using a short sample such as "Aa", "Ag" or the style name set in that style. For Saver, this argues for compact tiles with a fixed sample word (or the style name) at a size that always fits. The user's full title then previews live in the page header behind or beside the popover, on hover or focus. This fixes "APARTM…" by design, because nothing tries to fit a long title into a card.
- If the tiles must show the user's title, two approaches avoid truncation. One is to auto-fit the font size to the tile width, the way Canva's text boxes do. The other is to show only the first word or two, clipped with a fade mask instead of an ellipsis. A one-column list of full-width rows, one look per row, also works for 8 presets in a popover.
- Figma's detach pain suggests a better model for Saver: keep the preset's identity after edits. Show the preset as selected with an "Edited" or dot marker, plus a one-click "Reset to [preset]". Office's hover-then-revert pattern lets users compare without committing.
- Instagram treats style and decoration as separate axes. That supports splitting Saver's control into "Look" (preset: type, colour, case) and separately labelled "Effect" and "Intro" rows, each with an explicit "None".

### Gaps
- I could not verify how Canva's Text Styles or font-combination panel renders thumbnails (sample text vs. the user's text), or how Kittl, Gamma, Pitch, Notion, Craft or Framer present theme or style galleries. Those pages were not fetched within the tool budget, or were blocked. Screen libraries (Mobbin, Refero) need a login and were not accessed.
- Unverified from general knowledge: Keynote's Format > Text paragraph-style menu (Title, Subtitle, Body…) shows an "Update" button when the selected text differs from its paragraph style. That would be a direct "modified state + update/revert" precedent, but I did not confirm it from Apple's guide in this session.
- Unverified: Gamma and Pitch theme pickers show theme cards in a grid, each previewing a heading and body sample in the theme's colours. Not confirmed with sources.

## 2. Effect pickers — thumbnail tiles with the effect applied, then sliders revealed for the chosen effect

### Takeaway
Canva is the reference pattern. It shows a grid of effect tiles grouped under headings (Style, Color, Shape). Picking a tile reveals only that effect's controls (Offset, Direction, Blur, Transparency, Color, or Intensity) directly beneath the grid, and "None" removes the effect. Adobe Express does the same for shadows: preset tiles, a settings icon on the chosen tile, and a "Custom" option that exposes blur, angle and distance.

### Cited Findings
- **Canva groups effects into three categories.** Style: Drop, Glow, Echo, Outline, Background, Splice. Color: Hollow, Glitch, Neon. Shape: Curve. This comes from a search snippet of Canva's help page, which blocked direct fetching — [Canva Help: Text effects](https://www.canva.com/help/text-effects/) (also at [canva.com/help/article/text-effects](https://www.canva.com/help/article/text-effects/))
- **Effect names conflict between sources.** The task brief's names (Shadow, Lift, Hollow, Splice, Echo, Glitch, Neon, Curve) match the older, widely documented Canva set. The help-page snippet above lists Drop, Glow, Outline and Background instead of Shadow and Lift, which suggests Canva renamed or regrouped effects around 2024–2025. Treat the exact list as version-dependent — [Canva Help (snippet)](https://www.canva.com/help/text-effects/); [Design Bundles tutorial](https://designbundles.net/design-school/canva-tutorials/how-to-use-canva-text-effects)
- Canva Glitch and Splice expose Offset, Direction and Color controls. Offset is the distance of the duplicate from the main text, and Direction is the angle at which it sits — [FontBundles Canva text-effects tutorial](https://www.fontbundles.net/design-school/canva-tutorials/how-to-use-canva-text-effects) (from a search snippet; the page returned 403)
- Canva Shadow exposes Offset, Direction, Blur, Transparency and Color — [Design Bundles tutorial](https://designbundles.net/design-school/canva-tutorials/how-to-use-canva-text-effects) (from a search snippet)
- Canva Neon exposes only an Intensity control — [FontBundles](https://fontbundles.net/design-school/how-to-use-canva-text-effects) (from a search snippet)
- **Adobe Express shadows.** Go to Text > Effects, pick a shadow preset, then open its settings icon to change text and shadow colour. Choosing "Custom" exposes blur, angle and distance — [Adobe Help: Add shadow effects to text](https://helpx.adobe.com/express/web/create-and-customize-text/add-shadow-effects-to-text.html)
- **Office Text Effects.** WordArt gallery thumbnails live-preview on hover. The gallery includes an explicit "Clear WordArt" escape — [Indezine WordArt 2013](https://www.indezine.com/products/powerpoint/learn/textandfonts/2013/wordart-styles.html)

### Inferences
- A direct pattern for Saver's effects (None, Outline, Extrude, Soft shadow, Ink):
  - Give the section a heading ("Effect").
  - Lay out 5 square tiles in one row, with "None" first. Each tile renders "Aa" in the current title font with the effect applied, and the effect name sits underneath.
  - When a non-None tile is selected, reveal one or two sliders below the row. Outline gets Weight. Extrude gets Depth and Direction. Soft shadow gets Offset, Blur and Strength. Ink gets Bleed.
  - Keep the reveal in place, without opening a new panel. That matches Canva's progressive disclosure and keeps the popover short when the effect is None.
- Canva shows only one effect's controls at a time, which implies effects are mutually exclusive in its model. Saver can use a radio-group (`role="radiogroup"`) for the tiles.
- If a preset sets an effect, the effect tile shows as selected. Changing the effect slider then marks the preset "Edited", as described in section 1.

### Gaps
- I could not get primary-source confirmation of the current Canva tile visuals: whether each tile shows "Ag" or "Aa", and whether tiles sit 3 or 4 per row. Canva's help pages blocked fetching. From general knowledge (unverified), Canva tiles are square, about 3 per row in the side panel, with a sample glyph pair, and the selected tile gets a purple ring.
- Canva's "Lift" controls (Intensity) and "Hollow" controls (Thickness) were not documented in the sources I found.

## 3. Animation pickers — how previews play (hover, loop, on select), replay, reduced motion

### Takeaway
Three preview models are common:
1. **Hover-to-preview tiles.** Canva Animate: each tile loops its animation while hovered.
2. **Play-on-select plus a Preview button.** Keynote: choosing an effect plays it once on the real slide, and a Preview button replays it.
3. **Timeline products.** CapCut and Descript: In, Out and Loop tabs, with a duration slider and per-unit ("Animate by") controls.

Web component libraries (Magic UI) expose `once` and `startOnView` props but usually no replay UI. Reduced motion is rarely mentioned in product docs.

### Cited Findings
- **Canva Animate.** Select the element, click Animate, and hover over an option to preview it. This is confirmed in search snippets of Canva's help page — [Canva Help: Animate designs](https://www.canva.com/help/animate-designs/)
- Canva text animation names include Typewriter (a letter-by-letter, left-to-right reveal), Ascend (text moves up into place one word at a time) and Rise (the whole text block moves up into place) — [Design Bundles: How to animate text in Canva](https://designbundles.net/design-school/canva-tutorials/how-to-animate-text-in-canva); [Squarespace blog tutorial](https://grapefruit-silver-4eeh.squarespace.com/blog/how-to-animate-text-in-canva)
- Canva's animation lists differ between sources. Some list "Rise Up" and "Wipe", which suggests the set changes over time — [graphicdesignresource.com](https://graphicdesignresource.com/?p=13859)
- **Keynote (Mac).** In the Animate sidebar, click Build In, click "Add an Effect", then choose an animation. "A preview of the animation plays." The user clicks Preview to see it again. Build In, Action and Build Out are buttons across the top of the sidebar — [Apple Keynote User Guide: Animate objects onto and off a slide](https://support.apple.com/guide/keynote/tanf96d92cb6/mac); [Apple Keynote: Animate objects](https://support.apple.com/en-gb/guide/keynote/tan72234bb6/mac)
- I found no source for hover-to-preview in Keynote's effect list — [same Apple pages](https://support.apple.com/guide/keynote/tanf96d92cb6/mac)
- **Framer Text Effects.** Users add a Text Effect and choose whether Framer animates the layer, lines, words or characters. They choose presets or create custom effects with Scale, Blur and Offset, then set stagger, duration, delay and easing. Triggers are Appear, Layer In View and Section In View. Framer advises previewing "with the final copy and at narrow widths where line breaks change" — [Framer Academy: Text Effects](https://www.framer.com/academy/lessons/text-effects)
- Framer's native docs do not mention a built-in "replay" toggle. Third-party Framer components add one:
  - Mask Text Reveal "resets and re-triggers every time the element scrolls back into view" — [Framer Marketplace: Mask Text Reveal](https://www.framer.com/marketplace/components/mask-text-reveal/)
  - GSAP Wavy Text has a Replay setting that appears only when the trigger is Layer in View — [GSAP Wavy Text](https://www.framer.com/marketplace/components/gsap-wavy-text)
  - SplitReveal Text supports hover and tap replay triggers — [SplitReveal Text](https://www.framer.com/marketplace/components/splitreveal-text/)
  - Split Text Animation offers a visibility threshold and replay control — [Split Text Animation](https://www.framer.com/marketplace/components/split-text-animation/)
- **Descript.** Select a text layer, then click Animation, which offers In, Out or Custom.
  - Presets shared with visual layers: Blur, Fade, Scale, Slide, Spin, Wipe.
  - Text-only presets: Appear, Reveal, Pop, Bounce, Pulse, Glitch, Flicker, Wave, Wiggle.
  - With "Animate text" enabled, text layers also get Block reveal, Feathered slide, Glow slide and Stretch.
  - "Animate by" (Character, Word, Line or Paragraph) is hidden for whole-layer effects such as Glow slide and Stretch. Duration and easing live in the Properties panel, not in the picker.
  - [Descript Help: Text animations](https://help.descript.com/effects-animations-transitions/text-animations)
- **CapCut.** Select the text, open the Animation tab, and choose In, Out or Loop. The three can be stacked. A Duration slider sets how long the animation runs, separate from how long the text layer stays on screen. These come from third-party guides, and names vary by version — [capcutguide.com](https://capcutguide.com/capcut-text-animation/); [autoae.online](https://autoae.online/blog/how-to-do-text-animation-in-capcut-pc)
- **Magic UI TextAnimate (React).**
  - Presets include `blurInUp`, `blurIn`, `slideUp`, `scaleUp`, `fadeIn` and `slideLeft`.
  - `by` accepts text, word, character or line, and defaults to word.
  - `startOnView` defaults to true. `once` defaults to false and means "animate only once".
  - `accessible` defaults to true and renders a screen-reader label.
  - The docs demo shows Preview and Code tabs, no visible replay control, and no mention of `prefers-reduced-motion`.
  - [Magic UI: Text Animate](https://magicui.design/docs/components/text-animate)
- **prefers-reduced-motion.** This media feature signals a user preference to remove, reduce or replace non-essential motion. Its values are `no-preference` and `reduce`. MDN's example replaces a scaling pulse with an opacity "dissolve", described as "a more muted animation that is not a vestibular motion trigger" — [MDN: prefers-reduced-motion](https://developer.mozilla.org/en-US/docs/Web/CSS/@media/prefers-reduced-motion)

### Inferences
- A recommended pattern for Saver's 5 intros (Ink bleed, Ink drying, Word rise, Underline draw, Blur in):
  - Add a heading ("Intro") and a "None" option.
  - Use small tiles that each render a fixed sample word (for example "Saver", or the first word of the title) in the current title style.
  - Hovering or focusing a tile plays its intro once inside the tile. Looping with a pause, as Canva does, is the alternative.
  - Selecting a tile plays the intro once on the real page title (Keynote's play-on-select). A Replay button (↻) stays next to the Intro heading to play it again.
  - This combines Canva's "see before choosing" with Keynote's "see it in context".
- Descript's "Animate by", Framer's split mode, and the Magic UI `by` prop show that intros are naturally parameterised by unit (whole, line, word, character). Saver's "Word rise" already encodes its unit. A unit selector is probably unnecessary for 5 curated intros, but a Speed control (Slow, Normal, Fast, or a duration slider, as in CapCut) is a common secondary control.
- Reduced motion:
  - When `prefers-reduced-motion: reduce` is set, tiles stay static, showing the end state, and do not autoplay on hover.
  - Selecting an intro can show a short opacity-only crossfade, per MDN's dissolve example.
  - Add a note such as "Intros are reduced because your system prefers less motion". Replay then plays the reduced version.
  - None of the products I researched document this. It is a gap Saver can fill well.
- Hover-only previews do not work on touch devices or for keyboard users. Trigger tile previews on `:focus-visible` as well, and use the Replay button as the main fallback.

### Gaps
- Unverified from general knowledge: whether current Canva animation tiles loop continuously on hover or play once, and whether tiles show "Abc" sample text or the user's element. Canva's help pages blocked fetching. My recollection is that Canva tiles show a generic sample glyph block animating on hover, with Speed and Direction controls and Enter/Exit/"Both" options after selection. Not confirmed.
- PowerPoint's Animation Pane, "Preview" button and AutoPreview setting (an animation plays on the slide when applied) were not confirmed in this session. Search returned no primary source.
- TikTok text-animation pickers, Jitter, Rive, 21st.dev, Codrops and Aceternity demos were not researched within the tool budget.

## 4. Patterns for a "Replay"/"Preview" control and for indicating "plays once per visit"

### Takeaway
The established control is an explicit Preview or Replay button next to the animation settings, as in Keynote's "Preview" button. On the web, "plays once" is usually a developer flag: Magic UI's `once`, and the Replay settings on Framer marketplace components. These flags are rarely surfaced to end users. Saver needs its own explicit wording, because no product I found documents an end-user "plays once per visit" label.

### Cited Findings
- Keynote plays the effect automatically when it is chosen and offers a "Preview" button to play it again — [Apple Keynote User Guide](https://support.apple.com/guide/keynote/tanf96d92cb6/mac)
- Framer Text Effects triggers (Appear, Layer In View, Section In View) set when an intro plays. Framer recommends previewing with real copy at narrow widths — [Framer Academy: Text Effects](https://www.framer.com/academy/lessons/text-effects)
- Replay-on-re-entry is a configurable option in third-party Framer components. Mask Text Reveal re-triggers each time the element scrolls back into view, and GSAP Wavy Text shows a Replay setting only for the Layer in View trigger — [Mask Text Reveal](https://www.framer.com/marketplace/components/mask-text-reveal/); [GSAP Wavy Text](https://www.framer.com/marketplace/components/gsap-wavy-text)
- Magic UI exposes `once` (default false) and `startOnView` (default true) as props, with no user-facing replay UI in its demo — [Magic UI: Text Animate](https://magicui.design/docs/components/text-animate)

### Inferences
- Suggested Saver wording and controls:
  - Put a small ghost button "↻ Replay" (icon plus label, with an aria-label of "Replay intro") on the right of the "Intro" section heading. Disable it when the intro is None.
  - Add a one-line helper under the intro tiles in muted text: "Plays once each time the page opens." or "Plays once per visit".
  - Optionally offer a toggle: "Play on every visit" vs. "Only the first time".
- Tying Replay to the real title, not only the tile, matches Keynote and avoids the mismatch Framer warns about between preview copy and final copy at real line breaks.
- Under reduced motion, label Replay "Replay (reduced)" or add helper text, so users understand why the effect looks different.

### Gaps
- I found no product documentation that uses end-user copy like "plays once per visit". The wording above is a proposal, not an observed pattern.
- I could not observe the visual design of replay buttons (icon-only vs. labelled, placement) from Mobbin or Refero, because they need a login.
