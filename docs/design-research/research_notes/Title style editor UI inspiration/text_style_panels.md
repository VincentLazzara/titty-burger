# Text and Title Styling Panels: Information Architecture in Design, Document and Publishing Tools

Scope: how real products lay out the panel for styling a heading or text, to inform a redesign of Saver's 400px title style popover. Saver's current problems: two screens of scrolling, Looks (8 preset cards) fill the first screen, a nested scrolling font list, effect chips with no heading, intro animation chips, reset hidden at the bottom, and no size control.

Research method and caveats: I read primary help docs wherever they could be fetched (Figma, Apple, Kittl, Notion, Framer, Gamma, Adobe). Canva's help pages returned HTTP 403 to direct fetch, so the Canva findings come from search-result extracts of canva.com/help pages. Screen libraries (Mobbin, Refero, Page Flows) need a login and were not reachable, so there are no measured dimensions from screenshots. About 18 tool calls were used. Pitch, Tome, Beautiful.ai, Craft, Arc/Raycast theme editors, Apple Photos Markup and Canva mobile were not reached; see the Gaps sections.

---

## 1. How do leading tools organize their text styling panels (sections, order, presets vs. fine controls)?

### Takeaway
Most tools use one predictable order: a style/preset picker first (one compact row, not a gallery), then font family, then weight and size, then spacing, then alignment, with rarer settings moved behind an overflow control. The only big visual preset galleries (Canva Effects, Kittl effects, Instagram styles) sit in a separate panel or mode, apart from the core typography controls.

### Cited Findings
**Figma (UI3, current)**
- The right sidebar's "Typography" section lists controls in this order: (1) Text style selector ("create and apply text styles"), (2) Font family (opens a picker for web, installed and shared fonts), (3) Font weight/style, (4) Font size, (5) Line height, (6) Letter spacing, (7) Horizontal alignment icons, (8) Vertical alignment icons, (9) a "Type settings" opener for everything else. — [Figma Help: Explore text properties](https://help.figma.com/hc/en-us/articles/360039956634)
- Resizing (Auto Width / Auto Height / Fixed Size) is not in Typography. It lives in the separate Layout section. — [Figma Help](https://help.figma.com/hc/en-us/articles/360039956634)
- The "Type settings" popover opens from a 3-dot/settings icon in the Typography section. — [Figma Help](https://help.figma.com/hc/en-us/articles/360039956634); [Figma forum thread on text settings](https://forum.figma.com/ask-the-community-7/text-settings-missing-18612)
- Figma users pushed back when type size was moved out of the main panel (thread "Do not remove type size from panel"), which shows that size is treated as a first-class control that must stay visible. — [Figma forum](https://forum.figma.com/share-your-feedback-26/do-not-remove-type-size-from-panel-57214)

**Canva (web)**
- Text styling is split across surfaces. A contextual top toolbar appears when a text box is selected. Clicking "Effects" in that toolbar opens a left-side panel of effects. — [Canva Help: Text effects](https://www.canva.com/help/text-effects/) (search extract; direct fetch 403)
- The Effects panel groups text effects into three categories: "Style", "Colour", and "Shape". Shape contains only "Curve". — [Canva Help: Text effects](https://www.canva.com/help/text-effects/); [Canva AU](https://www.canva.com/en_au/help/text-effects/)
- "To remove an effect, select Remove effect at the bottom of the panel when an effect is active." An older version of the help page instead said to choose "None". — [Canva Help: Text effects](https://www.canva.com/help/text-effects/); [Canva Help: Effects quick styles](https://www.canva.com/help/effects-quick-styles/)
- The effect colour can be set from a "color pot" next to the Effects button on the toolbar, or inside the side panel. — [Canva Help](https://www.canva.com/help/effects-quick-styles/) (search extract)
- Curve has a single slider for intensity. Dragging it left reverses the curve's direction, and the extremes give a half or full circle. Shadow has direction, blur and transparency settings. Hollow has an outline-thickness setting. — [Font Bundles tutorial](https://fontbundles.net/design-school/how-to-use-canva-text-effects) (third-party, search extract)

**Apple Keynote / Pages (Mac, current)**
- Text is styled in the "Format" sidebar, under its "Text" tab (other tabs depend on the object). The paragraph style name sits at the top of the sidebar. Clicking it opens the "Paragraph Styles" pop-up menu, where the current style has a checkmark. — [Keynote User Guide: Apply a paragraph style](https://support.apple.com/guide/keynote/tan42de16f32/mac)
- In Pages, font and size are under a "Style" button near the top of the sidebar. For text boxes and shapes you first click the "Text" tab and then "Style". The size field has small stepper arrows to its right. — [Pages User Guide: Change the font or font size](https://support.apple.com/guide/pages/tane4dc5cd05/mac)
- Older Keynote versions (6.x) used a floating "Format inspector" with a "Text" pane in the same structure. — [Keynote 6.2 help](https://help.apple.com/keynote/mac/6.2/en.lproj/tan3736c1f8d.html)

**Kittl**
- Selecting text opens the right-hand panel automatically. Its "Text Settings" panel holds: Font (dropdown), Font Weight (dropdown, or a slider for variable fonts), Font Size (arrow keys or typed value), Letter Spacing, Line Height, Alignment buttons, an Uppercase "TT" toggle, and a Ligatures "fi" toggle. — [Kittl Help: Edit and style text](https://help.kittl.com/editing-and-design/text-settings-editing)
- Transformations (arch, wave, rise, flag, circle, distort, angle, custom mesh) are a separate mode. You reopen it through "Edit" / "Edit Transform" in the contextual toolbar, which shows a slider plus on-canvas handles. Transformations can be stacked. — [Kittl Help: Text transformation](https://help.kittl.com/editing-and-design/text-transformation); [Kittl feature page](https://kittl.com/feature/text-transformation-tool)
- Shadows (drop, line, block, detailed 3D) are set in the right panel with color, offset, angle and blur. — [Kittl Help: Text shadow effects](https://help.kittl.com/editing-and-design/text-shadow-effects)

**Adobe Express**
- Selecting a text box opens a "Text" properties panel with font, size, color, alignment, "Text layouts" and more. — [Adobe Express: Add and edit text](https://helpx.adobe.com/express/web/create-and-customize-text/add-text.html)
- "Effects" inside the text panel holds text effects and shadows. "Shape" lies further down that same scrolling panel and offers basic or decorative shapes behind text, with fill, size and opacity, plus a "Cutout text" button. — [Adobe Learn: Make text stand out](https://www.adobe.com/learn/express/web/make-text-stand-out); [Adobe helpx: make text stand out](https://helpx.adobe.com/lv/express/how-to/make-text-stand-out.html)

**Framer**
- Styles are created in the Assets panel's "Styles" section. They are applied with "Text → Styles" in the properties panel, and "the ×" removes the applied style. — [Framer Help: Using text styles](https://framer.com/help/articles/how-to-use-text-styles)
- Text effects (appear animations) are added from the properties panel through "Effects → Text Effect", with settings for opacity, scale, blur, Y offset, transition and delay. Animation is a separate section, not mixed in with typography. — [Framer Academy: Animating text](https://framer.com/academy/lessons/framer-animations-text-effects)
- Text highlights (Fill, Radius, Padding) were added as properties on text layers and text styles. — [Framer updates: Text highlights](https://www.framer.com/updates/text-highlights)
- Note: Framer Academy marks some lessons as recorded before the June 16, 2026 update, so the UI may differ. — [Framer Academy](https://framer.com/academy/lessons/framer-fundamentals-text-styles)

**Gamma**
- Heading and body fonts and colors are set at the theme level ("Customize this theme" → "Fonts"). The "Design" section covers card shape, stroke and shadow. Per-card text changes are limited to weight and color. — [Gamma Help: custom theme](https://help.gamma.app/en/articles/7852253-how-to-create-a-custom-gamma-theme); [Gamma Help: style text](https://help.gamma.app/en/articles/11028318-how-do-i-add-edit-and-style-text-in-gamma)
- Gamma users have asked for "exact font size" and more heading levels, which suggests Gamma limits per-element size control on purpose. — [Gamma ideas: exact font size](https://ideas.gamma.app/ideas/p/allow-me-to-set-an-exact-font-size); [Gamma ideas: three levels of font hierarchy](https://ideas.gamma.app/ideas/p/allow-three-levels-of-font-hierarchy-in-themes)

**Notion (page title)**
- Page-level typography is under "•••" (top right) → "Appearance & layout", with a choice of "Default", "Serif" or "Mono", plus "Small text" and "Full width" toggles. The cover is edited in place: hover the top of the page to add one, or hover an existing cover and choose "Change cover". — [Notion Help: Customize and style your content](https://www.notion.com/help/customize-and-style-your-content)

### Inferences
- The common order is: preset/style picker (one compact row) → family → weight → size → spacing → alignment → "more". Saver currently shows presets as eight large cards that fill the first screen, which is the reverse of what most of these products do. Figma, Keynote and Framer all show the applied style as a single row or dropdown at the top. Large galleries appear only in effects-first consumer tools, and even there they sit in their own panel.
- Effects and animation are almost always a separate destination: Canva has an "Effects" panel and a separate "Animate" button, Framer has "Effects → Text Effect", and Kittl uses "Edit Transform" mode. Their sections also carry explicit headings and categories (Canva's Style / Colour / Shape). That suggests Saver's unlabeled effect chips need a heading, and intro animation needs its own section or tab.
- Notion's title styling is the closest analogue to a personal library: three typeface families shown as large "Ag" tiles plus two toggles. A small set of curated choices can replace a long font list.

### Gaps
- Exact pixel widths of Figma's 240px-class sidebar, Canva's effects panel width, and the Keynote sidebar were not verified from a primary source.
- The current labels and order of Canva's text toolbar (font, size, color, B/I/U, alignment, list, spacing, Effects, Animate, Position) are from general product knowledge and could not be verified, because the Canva help pages returned 403. Treat them as unverified.
- Pitch, Tome, Beautiful.ai, Craft, and Arc/Raycast theme editors were not researched.

---

## 2. Which tools use tabs (and tab names), progressive disclosure, or a top toolbar with flyouts?

### Takeaway
Tabs show up at two levels: top-level object tabs (Keynote/Pages "Text" tab, plus "Style" buttons) and short tabs inside an advanced popover (Figma "Basics / Details / Variable"). Progressive disclosure through a "more" or settings icon is everywhere. Consumer tools (Canva, Kittl) put a contextual toolbar on the canvas and send each heavy feature into its own side panel.

### Cited Findings
- Figma type settings popover tabs: "Basics" and "Details", plus "Variable" only when the font is variable. — [Figma Help](https://help.figma.com/hc/en-us/articles/360039956634)
  - Basics: horizontal alignment, decoration (strikethrough, underline), letter case, vertical trim, lists, paragraph spacing, "Truncate text", "Max lines", "Wrap style" (Auto / Balance / Pretty). — [Figma Help](https://help.figma.com/hc/en-us/articles/360039956634)
  - Details: indentation (paragraph indent, hanging quotes, hanging lists), letter case extras, number settings (style, position, fractions), OpenType features that vary by font. — [Figma Help](https://help.figma.com/hc/en-us/articles/360039956634)
  - Variable: axis sliders (weight, width, optical size, slant). — [Figma Help](https://help.figma.com/hc/en-us/articles/360039956634)
- Keynote/Pages: the "Format" sidebar has object tabs ("Text" among them), and inside Text a "Style" button reveals font and size controls. — [Pages User Guide](https://support.apple.com/guide/pages/tane4dc5cd05/mac)
- Canva: a contextual toolbar with flyout side panels. "Effects" opens a left panel, and the effect colour pot sits beside the Effects button. — [Canva Help](https://www.canva.com/help/text-effects/)
- Kittl: the contextual toolbar has "Edit Transform", and the right panel opens automatically on selection. — [Kittl Help: Text transformation](https://help.kittl.com/editing-and-design/text-transformation)
- Adobe Express: a single scrolling "Text" panel with collapsible sections (Effects, Shape, and others further down). — [Adobe Learn](https://www.adobe.com/learn/express/web/make-text-stand-out)
- Notion: progressive disclosure through the page "•••" menu → "Appearance & layout". — [Notion Help](https://www.notion.com/help/customize-and-style-your-content)

### Inferences
- In a 400px popover, Figma's model fits best: the frequently used controls stay always visible, and a short tab strip holds the long tail. A three-tab split for Saver could be "Type" (look/preset row, family, size, weight/case), "Effects" (labeled categories, like Canva's Style / Colour / Shape), and "Motion" (intro animation). That removes the nested scroll and the two-screen scroll.
- Adobe Express's single long scrolling panel is the pattern Saver uses now, and it is the one most associated with "scroll to find" friction. Tabbed tools avoid it.

### Gaps
- Gamma's current editor UI (it has a text formatting toolbar plus a theme side panel) was not observed directly.
- I could not confirm whether Figma's type settings popover shows its tabs as a segmented control or as text tabs.

---

## 3. How is text SIZE exposed for display titles, and how do tools handle long titles?

### Takeaway
Pro tools use a numeric field with steppers or a dropdown of common sizes, sometimes showing the sizes already used in the document. Consumer and mobile tools use sliders, or tie size to the bounding box. For long text, the main mechanisms are Keynote's "Shrink Text to Fit" (on by default), Figma's "Truncate text" with "Max lines", and Figma's balanced or pretty wrapping.

### Cited Findings
- Figma: Font size is a numeric field in the main Typography section, and "Max lines" is only available when "Truncate text" is enabled with Auto Height or Auto Width resizing. "Wrap style" offers "Auto", "Balance" and "Pretty". — [Figma Help](https://help.figma.com/hc/en-us/articles/360039956634)
- Keynote iPhone: "By default, the font size automatically changes to fit inside most text boxes." To set the size manually, you turn off "Shrink Text to Fit" at the bottom of the Text menu. — [Keynote for iPhone guide: Change the look of text](https://support.apple.com/guide/keynote-iphone/tan7b17ae845/ios)
- Pages Mac: a size field with small up/down arrows, plus optional toolbar buttons that make the selected text "bigger" or "smaller". — [Pages User Guide](https://support.apple.com/guide/pages/tane4dc5cd05/mac)
- Adobe Express "replaced the Font Size slider with a dropdown option where you can type or select size values. At the top of that list, existing font sizes used in the design appear." (Older Spark-era blog post.) — [Adobe Express blog: 5 new Spark updates](https://www.adobe.com/express/learn/blog/5-new-spark-updates-that-save-you-time)
- Kittl: Font Size is set "using the keyboard arrows or by typing a value". Dragging the box corners resizes the whole box. — [Kittl Help](https://help.kittl.com/editing-and-design/text-settings-editing)
- Gamma does not allow per-card text size; base size comes from page setup. Users ask for exact sizes. — [Gamma ideas](https://ideas.gamma.app/ideas/p/allow-me-to-set-an-exact-font-size)
- Framer text styles can set font size, line height, letter spacing and paragraph spacing per breakpoint (Desktop L / Tablet M / Mobile S), so size is responsive per breakpoint, not a single value. — [Framer Help: Using text styles](https://framer.com/help/articles/how-to-use-text-styles)
- Notion has only a global "Small text" toggle and no per-title size. — [Notion Help](https://www.notion.com/help/customize-and-style-your-content)

### Inferences
- For a display title on a web page that must work across viewports, Framer's per-breakpoint sizing and Gamma's theme-level size suggest a relative control works better than raw pixels. Options include S/M/L/XL segments or a slider that scales a clamp() range, paired with auto-fit (Keynote's shrink-to-fit) and a "Balance" wrap (Figma's Wrap style) for long titles.
- A "Max lines" option (Figma) is a precedent for capping very long titles, with shrink-to-fit applied first.
- Showing the sizes already in use (Adobe Express) maps to showing which preset size the current Look uses.

### Gaps
- I found no primary source for Canva's size control on web (numeric field with −/+ steppers, from product knowledge) or Canva's "Auto-size". Unverified.
- I found no source describing auto-fit behavior in Canva, Pitch or Tome.

---

## 4. How do tools show "this is preset X, edited", and how do revert-to-preset and reset work?

### Takeaway
The clearest pattern is Apple's: the style name stays visible at the top of the panel, an asterisk marks local overrides, and an "Update" button lets you fold the edits into the style. Removal and reset are an explicit, labeled control: Canva's "Remove effect" (at the bottom of the effects panel), Framer's "×" next to the applied style, and Canva's toggle of deselecting the active effect tile.

### Cited Findings
- Keynote: "When you change the formatting of text that has a paragraph style applied to it, an asterisk appears next to the style name". "When a style can be updated, you see an Update button next to the style name at the top of the Text pane." If you do nothing, "the override remains and no other text that uses the paragraph style is affected." — [Apple: Use paragraph styles (Keynote 6.5)](https://help.apple.com/keynote/mac/6.5/en.lproj/tan3736c1f8d.html); [Keynote User Guide current](https://support.apple.com/guide/keynote/tan42de16f32/mac)
- Apple also documents a separate "Update or revert a paragraph style" flow, which confirms that revert exists. I could not fetch its exact labels (see Gaps). — [Keynote User Guide](https://support.apple.com/guide/keynote/tan0c11b82ea/mac)
- In the Keynote Paragraph Styles menu you point at a style and click its arrow to get "Rename Style" and "Delete Style". An "Add" button creates a new style from the current formatting. — [Keynote: Add, rename, or delete paragraph styles](https://support.apple.com/guide/keynote/tan0c11b82ea/mac)
- Canva: "select Remove effect at the bottom of the panel when an effect is active". The quick-styles article also allows deselecting the active effect tile. — [Canva Help: Text effects](https://www.canva.com/help/text-effects/); [Canva Help: Effects quick styles](https://www.canva.com/help/effects-quick-styles/)
- Framer: "To remove a style, click the × in the properties panel." — [Framer Help](https://framer.com/help/articles/how-to-use-text-styles)

### Inferences
- For Saver, a compact header row at the top of the popover could read "Look: Gallery ✱ (edited)" with "Revert" and "Save as Look" actions. That moves reset from the bottom to the top and shows that the preset has been modified, following Keynote.
- Canva puts "Remove effect" at the bottom, but only inside a short, single-purpose panel where the bottom stays in view. In a long scrolling panel the same placement hides reset, which is Saver's problem.

### Gaps
- Exact Keynote revert labels (for example, "Revert to Style" or "Clear Override") could not be confirmed from the fetched page.
- How Figma UI3 shows a detached or overridden text style (a "Detach style" icon, a modified indicator) was not covered by the fetched page.

---

## 5. Mobile patterns (Instagram Stories, Canva mobile, Apple Photos/Markup, Google Docs mobile, Keynote iPhone)

### Takeaway
Mobile text editors avoid long panels. They use a horizontal scroller of style or font chips just above the keyboard, a few top-bar icon toggles (color, alignment, background, animate), and a vertical size slider. Office-style apps use a format sheet or sidebar with tabs (Keynote iPhone "Text" tab, Google Docs tablet "Format" sidebar).

### Cited Findings
- Instagram Stories: the animate control is the far-right icon in the row of icons at the top of the text editor ("four icons at the top of the screen instead of just three"). The flow is to pick a style, type, then tap animate. — [Elite Daily](https://www.elitedaily.com/p/heres-how-to-get-animated-text-in-instagram-story-to-spice-up-your-posts-61516248) (consumer press)
- Instagram's engineering team replaced the older control with "a much simpler text style picker, which allows users to easily browse all the style choices". "All styles have decorated and non-decorated versions", and animations are attached to text styles rather than to fonts (Classic reveals word by word, Typewriter and Literature character by character). — [Meta Engineering: Building text animations for Instagram Stories (2022)](https://engineering.fb.com/2022/07/18/ios/building-text-animations-for-instagram-stories/)
- Instagram colors: a row of color bubbles at the bottom. Tap and hold a bubble for the full spectrum. — [Social Media Examiner](https://www.socialmediaexaminer.com/how-to-use-instagram-type-mode-in-instagram-stories/)
- Instagram added new fonts, text animations and effects in a 2024 update. — [Instagram Creators blog: New text tools](https://creators.instagram.com/blog/new-text-tools-to-help-you-personalize-your-content); [Fast Company](https://www.fastcompany.com/91179761/instagram-new-text-based-tools)
- Keynote iPhone: select text, tap the format (paintbrush) button, and if text controls are hidden tap "Text". Size sits in the font section, and "Shrink Text to Fit" is at the bottom of the Text menu. — [Keynote for iPhone guide](https://support.apple.com/guide/keynote-iphone/tan7b17ae845/ios)
- Google Docs Android tablets (2024): a "Format" panel docked to the right side replaced the older toolbar formatting. Reports said Google was testing a move of formatting tools to the bottom of the UI. — [9to5Google: Google Docs Android sidebar](https://9to5google.com/2024/02/16/google-docs-android-sidebar/); [Android Central](https://www.androidcentral.com/apps-software/updates-for-docs-sheets-and-slides-app-on-android-tablets)
- ONLYOFFICE Android uses a settings panel with "Text" and "Paragraph" tabs (an example of a tabbed format sheet). I found no source for Google Docs using those tab names. — [ONLYOFFICE help](https://helpcenter.onlyoffice.com/mobile-applications/documents/android/android-de/text-formatting/apply-font-decoration-styles.aspx)

### Inferences
- Instagram ties animation to the style, so picking a Look also picks its default motion, and a single style picker replaces separate font, effect and animation choices. That supports collapsing Saver's Looks into one horizontal strip of compact chips, with fine controls behind tabs.
- On phone widths, a bottom sheet with a medium detent showing the Looks strip and tabs, and a large detent for fine controls, would follow Keynote iPhone's sheet and Instagram's chips above the keyboard. The detent idea comes from general iOS patterns and is not sourced here.

### Gaps
- Canva mobile's bottom toolbar (a horizontal scroller of Font / Size / Color / Effects / Animate tools that each open a sheet) is from product knowledge and could not be verified, because Canva pages returned 403.
- Apple Photos/Markup text tools (the "Aa" font, size and alignment popover) were not researched.
- Instagram's vertical size slider on the left edge is widely known but no fetched source described it. Unverified.
- I found no screen-library material (Mobbin, Refero) because these require a login.
