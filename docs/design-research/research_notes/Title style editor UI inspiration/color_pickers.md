# Colour and colour-combination pickers for a title style popover

Scope: how products put preset swatches, curated palettes or combinations, gradients and a custom colour into a small space, with selected states and contrast feedback. The aim is to redesign Saver's title-colour section. Today it has 7 swatches, a "default" swatch, 40x22px Wada gradient tiles (drawn as gradients even when the Gradient switch is off), a Gradient switch, a contrast warning with "Fix", and no custom input.

Method note: the research budget was about 16 tool calls. Canva's help pages returned HTTP 403 to the fetcher, so the Canva facts below come from search-result summaries of Canva's own help URLs. Apple's HIG page rendered empty, and sanzowada.app did not resolve. Screen libraries (Mobbin, Refero, Dribbble, 21st.dev) were not reached. Claims without a source are under Inferences or Gaps.

## 1. How the major products present palettes, combinations and pickers

### Takeaway
The products split into two models. Design tools (Canva, Figma) use one panel with stacked sections: document colours, then library or brand colours, then a "+" or custom picker, with the gradient as a separate tab or fill type. Writing tools (Notion) offer a short fixed list of named colours with no custom option. Palette generators (Coolors, Huemint) show each combination as one unit made of adjacent swatches. Users lock single colours and regenerate the rest; nobody shows a combination as a gradient by default.

### Cited Findings
**Canva**
- The Color panel opens from the colour tile on the editor toolbar. Its top section is **Document colors**, which Canva sorts by hue, saturation and lightness, reflecting the colours in the current selection — [Canva Help: Change element colors](https://www.canva.com/help/element-color/)
- A **plus (+) icon under Document colors** opens a spectrum for picking a new shade, and an **eyedropper ("Pick a color")** samples a colour from the design — [Canva Help: Change element colors](https://www.canva.com/help/element-color/); [BYOL course: mixing your own colours in Canva](https://bringyourownlaptop.com/courses/canva-design-essentials-course-for-beginners/how-to-mix-your-own-colors-in-canva)
- Gradients have their own **Gradient tab** inside the colour panel. The flow is: open the Color tile, add a new colour under Document colors, then go to the Gradient tab. "Add a new color" under Gradient colors adds stops, up to 10. A stop's transparency can go to 0% for a fade. Gradients are free — [Canva Help: Creating and using gradients](https://www.canva.com/help/creating-using-gradients/)
- **Brand palettes** from the Brand Kit appear in the colour panel. Free accounts get one palette of up to 3 colours, and paid tiers get 100 palettes of up to 100 colours — [Canva Help: Brand colors](https://www.canva.com/help/brand-colors/)
- Canva also has "Color palettes" and "Color themes" that apply whole curated palettes to a design. Themes are not available in Docs, whiteboards, email or sheets — [Canva Help: Color palettes](https://canva.com/help/color-palettes/); [Canva Help: Color themes](https://www.canva.com/help/color-themes/)
- "Photo colors" (the dominant colours pulled from an image in the design) comes from one third-party blog only. It is unverified — [graphicdesignresource.com](https://graphicdesignresource.com/?p=13908)

**Figma**
- The picker opens from the swatch in the Fill or Stroke section, or from "Selection colors" when a selection has mixed fills. It lets you "View and select colors in the current file, or from libraries added to the file." A plus button saves the colour as a new style or variable — [Figma Help: Apply paints with the color picker](https://help.figma.com/hc/en-us/articles/360041003774-Apply-paints-with-the-color-picker)
- The paint type selector covers solid fills, gradients, patterns, images and video. Below it sit the colour field, a hue slider, an opacity slider, an eyedropper that samples "a color from another layer on the canvas", and a dropdown for "RGB, HEX, CSS, HSL, or HSB" — [Figma Help: Apply paints](https://help.figma.com/hc/en-us/articles/360041003774-Apply-paints-with-the-color-picker)
- Gradients come in four types (Linear, Radial, Angular, Diamond), chosen from a dropdown. Each starts with **two stops**. Clicking the slider adds a stop, as does "+" next to **Stops**; "-" or Delete removes one. **Flip** and **Rotate** controls are included. A stop can take a library variable from the **Libraries** tab — [Figma Help: Use gradients as a fill or stroke](https://help.figma.com/hc/en-us/articles/34208860210199-Use-gradients-as-a-fill-or-stroke)
- Users complained about the 2024 gradient redesign: reaching a stop's colour took extra clicks. A workaround is that the picker stays open when you pick stops directly on the gradient line — [Figma Forum: new gradient color UX is pretty weird](https://forum.figma.com/suggest-a-feature-11/new-gradient-color-ux-is-pretty-weird-1277)
- Stops stacked on top of each other can't be selected until you drag the top one away — [Figma Forum: clicking a stop…](https://forum.figma.com/t/clicking-a-stop-on-gradient-picker-should-permute-the-order-of-stops/45059.rss)

**Notion**
- Notion uses a **fixed list of 10 named colours**: Default, Gray, Brown, Orange, Yellow, Green, Blue, Purple, Pink, Red. They appear under an "A" dropdown in the selection toolbar, with a **Color** (text) section and a **Background** section. `/red` or Cmd/Ctrl+/ plus a colour name also works. There is no custom colour — [Notion Help: Style & customize your page](https://www.notion.com/help/customize-and-style-your-content); [Matthias Frank: Notion colors](https://matthiasfrank.de/en/notion-colors/)
- The hex values differ between text and background use and between light and dark mode. The colour is a semantic token, not a fixed hex — [Matthias Frank: Notion colors](https://matthiasfrank.de/en/notion-colors/)

**Linear, Raycast, Arc (theme and accent pickers)**
- Linear: you choose **Custom** under the interface theme in preferences. A theme is shared as **a single-line list of colours** that you copy and paste — [Linear Docs: Custom themes](https://linear.app/docs/custom-themes); [Linear changelog 2020-12-04](https://linear.app/changelog/2020-12-04-themes); [Catppuccin for Linear](https://github.com/catppuccin/linear)
- A third-party analysis says Linear builds its whole UI theme from three inputs: **base colour, accent colour and contrast level**, computed in LCH. Linear has not confirmed this — [The Three-Variable Theme: Deconstructing Linear's System](https://astro-thedjpetersen-com.pages.dev/thoughts/linear-theme)
- Raycast **Theme Studio** accepts pasted hex values or the colour picker for background colour or gradient, primary colours and support colours, and previews in real time. Themes can be copied as a URL or JSON. Custom themes need Pro — [Raycast Manual: Custom themes](https://manual.raycast.com/custom-themes); [Raycast Manual: Themes](https://manual.raycast.com/themes)
- Arc's onboarding theme picker sets a colour gradient and a grain layer with on-screen dials and squiggles. This comes from secondary press via a design blog, with no official Arc doc — [Made Good Designs](https://madegooddesigns.com/?p=109723)

**Palette tools**
- Coolors: you press the spacebar to generate a palette, **lock** the colours you like with a lock icon, and regenerate the rest. Each palette is a row of full-height adjacent colour columns — [MakeUseOf: Coolors palette inspiration](https://www.makeuseof.com/how-to-use-coolors-palette-inspiration/); [dev.to: Coolors](https://dev.to/ml318097/coolors-instant-color-palettes-for-devs-designers-3lek)
- Huemint: a left menu picks the palette type (Brand, Website, **Gradient**, **Gradient + Background**, Illustration, Bootstrap). **Circular swatches** sit at the top with "Lock" and "Copy code". A "**Target contrast color graph**" matrix sets the contrast wanted between each pair (0 = any, 1 = none, 100 = black/white). A "Creativity" slider defaults to 1.3. Presets include Default, High Contrast, Pastel and Vibrant — [Huemint: Brand intersection](https://huemint.com/brand-intersection/)
- Adobe Color and Khroma: I found no first-party UI details within budget. One comparison lists Adobe Color as having WCAG AA checks — [Design Your Way: colour palette generators](https://www.designyourway.net/blog/color-palette-generator/)

**Wada-based tools**
- sanzo-wada.dmbk.io has a **Swatch View / List View** toggle. Colours are grouped into six numbered "Swatch Collections". Each entry has an index, a colour name and a hex (e.g. "Hermosa Pink #ffb3f0") and links to `/swatch/[name]`. There is a JSON API at `colors.json` — [sanzo-wada.dmbk.io](https://sanzo-wada.dmbk.io/)
- sanzowada.app (Dain Blodorn, MIT) is an "Interactive version of Sanzo Wada's 'A Dictionary of Color Combinations'". The repo README does not describe the UI, and the site did not resolve during research — [GitHub: dblodorn/sanzo-wada](https://github.com/dblodorn/sanzo-wada)
- A Coda page lists 348 palettes. Clicking a colour shows which colours Wada pairs it with, which is an index from colour to combinations — [Coda: Interactive dictionary of color combinations](https://coda.io/@hexpot/interactive-dictionary-of-color-combinations)
- The size of the dataset varies by source: 348 combinations (mattdesl JSON and npm), and "582 combinations from 330 pigments" or "almost 600" in App Store listings — [GitHub: mattdesl/dictionary-of-colour-combinations](https://github.com/mattdesl/dictionary-of-colour-combinations); [App Store: Wada Dictionary of Colors](https://apps.apple.com/US/app/id6766695297); [App Store: Color Dictionary: Sanzo](https://apps.apple.com/app/id6798161594)
- Native Wada apps add camera colour scanning and Adobe .ASE export — [App Store: Sanzo Color Palettes](https://apps.apple.com/us/app/id1527385328); [W.S. Colors app](https://www.wada-sanzo-colors.com/ws-colors-app)

### Inferences
- The common popover order is **current or recent colours, then curated set, then "+" custom**. Canva puts its "+" at the start of Document colors. Figma puts custom in its own tab. For Saver this suggests a top row (Default, 7 swatches, "+"), then a Wada combinations row, then the solid or gradient control.
- Every source that shows combinations shows them as **adjacent flat blocks** (Coolors columns, Huemint circles, Wada books and sites), not blended gradients. Wada combinations are flat juxtapositions in the original book. Drawing them as gradients while Gradient is off misstates both what the tile is and what will be applied.
- A Wada colour-to-combinations index (the Coda pattern) could become a later "more like this" affordance on the "+" or selected swatch. It is not needed in the popover.
- Notion's approach (named semantic colours whose hex changes per theme) fits Saver's "default" swatch and fixed presets. They can be tokens that adapt to the dark, warm theme, unlike a raw hex.

### Gaps
- I did not verify a Canva "Photo colors" section from first-party docs.
- I found no first-party description of the Adobe Color, Khroma or Framer colour picker layouts, or Apple's SwiftUI `ColorPicker` / `UIColorPickerViewController` (the HIG "Color wells" page rendered empty: https://developer.apple.com/design/human-interface-guidelines/color-wells).
- I did not see the actual tile design on sanzowada.app.

## 2. Solid vs. gradient: segmented control, switch or tabs, and how tiles change between modes

### Takeaway
Major tools make solid vs. gradient a **mode choice: a tab or paint-type selector**, not an on/off switch. Canva has a "Gradient" tab next to solid colours, and Figma lists Solid, Gradient, Pattern, Image and Video as paint types. Gradient mode adds a stop editor that starts with two stops. No source found shows a tile that changes shape by mode. Huemint does treat "Gradient" as its own palette category, so gradient combinations are generated and shown as a distinct set.

### Cited Findings
- Canva keeps solid colour and gradient as separate tabs in the colour panel. You add a colour under Document colors, then switch to the **Gradient tab** to build stops (up to 10) — [Canva Help: Creating and using gradients](https://www.canva.com/help/creating-using-gradients/)
- Figma: "Select **Gradient** from the fill options", then pick the gradient type from a dropdown. Each gradient has two stops by default — [Figma Help: Use gradients](https://help.figma.com/hc/en-us/articles/34208860210199-Use-gradients-as-a-fill-or-stroke)
- Figma lists solid, gradient, pattern, image and video as paint types in one selector — [Figma Help: Apply paints](https://help.figma.com/hc/en-us/articles/360041003774-Apply-paints-with-the-color-picker)
- Huemint has separate "Gradient" and "Gradient + Background" palette modes in its left menu, apart from Brand or Website palettes — [Huemint](https://huemint.com/brand-intersection/)
- Raycast Theme Studio lets the background be a "color or gradient" within one editor — [Raycast Manual: Custom themes](https://manual.raycast.com/custom-themes)
- The 2024 Figma gradient redesign drew complaints about extra clicks to reach stop colours. Gradient editing should keep each stop's colour one tap away — [Figma Forum](https://forum.figma.com/suggest-a-feature-11/new-gradient-color-ux-is-pretty-weird-1277)

### Inferences
- For Saver, a **two-segment control "Solid | Gradient"** is closer to the conventions above than a switch. A switch reads as turning an effect on, while a segmented control says the same palette is applied in one of two ways.
- **Tiles should follow the mode:**
  - In Solid mode, draw each Wada tile as **flat blocks**: a split swatch with the first colour wide and the others as narrow chips, or equal blocks with the first marked. The tile then shows that only the lead colour is applied, or, better, lets the user tap a block to choose which colour is used.
  - In Gradient mode, draw the same tile as a **blended bar**, ideally the same angle and stops used on the title. Animating the blocks into a blend on mode change ties the two looks together.
- In Gradient mode a small **stop editor** could show the 2–3 stops as tappable dots with a reverse (flip) button. That copies Figma's two-stop default and Flip control without the full stops list. Saver's titles probably need no more than 2–3 stops and one fixed angle.
- The "Default" swatch should disable or grey out the Solid/Gradient control, because the default title colour is a theme token.

### Gaps
- I found no screenshot-level source for any product that redraws combination tiles between split and gradient forms. The recommendation is my own reasoning.
- Mobbin, Refero and Dribbble examples of mobile gradient toggles were not reached.

## 3. Offering a custom colour without clutter

### Takeaway
The pattern is a **"+" swatch at the end of the swatch row** (Canva). It opens a spectrum with an **eyedropper** and a **hex/format input** (Figma: RGB, HEX, CSS, HSL, HSB dropdown). Raycast lets users paste a hex as an alternative to the picker. The custom colour then joins the "document colors" row so it can be picked again with one tap.

### Cited Findings
- Canva: the plus icon under Document colors opens a spectrum, and the eyedropper samples from the canvas. New colours then appear among document colours — [Canva Help: Change element colors](https://www.canva.com/help/element-color/); [BYOL course](https://bringyourownlaptop.com/courses/canva-design-essentials-course-for-beginners/how-to-mix-your-own-colors-in-canva)
- Figma: the colour field plus hue and opacity sliders, an eyedropper, and a value field whose format is chosen from a dropdown. A "+" saves the colour as a reusable style or variable — [Figma Help: Apply paints](https://help.figma.com/hc/en-us/articles/360041003774-Apply-paints-with-the-color-picker)
- Raycast: "paste hex values directly or pick colors using the color picker" — [Raycast Manual: Custom themes](https://manual.raycast.com/custom-themes)
- Notion's opposite choice: no custom colour, only 10 named colours — [Notion Help](https://www.notion.com/help/customize-and-style-your-content)

### Inferences
- For Saver: put a **"+" (or a rainbow-ring) swatch as the last item in the preset row**, the same size as the others. Tapping it expands an inline area *inside the popover* rather than opening a second popover. The area holds a compact saturation/lightness square with a hue strip, a hex field, and, where supported, an eyedropper button. On the web the EyeDropper API is Chromium-only, so it should be detected and hidden elsewhere. Once applied, the custom colour appears as its own swatch in place of the "+" (with "+" moved after it), so it stays in the recent set.
- A lighter option is a **native `<input type="color">` styled as the "+" swatch** next to a hex text field. It gives the OS picker on iOS, macOS and Android at little cost, and the system picker offers a grid, spectrum, sliders and saved colours. That last point is unverified for this report; see Gaps.
- In Gradient mode, tapping a stop dot should open the same inline custom editor for that stop. That avoids Figma's extra-click problem.

### Gaps
- I could not confirm the exact current features of the iOS/macOS system colour picker (grid, spectrum, sliders, eyedropper, saved colours) because the HIG page rendered empty: https://developer.apple.com/design/human-interface-guidelines/color-wells. SwiftUI `ColorPicker` docs were not fetched.
- I did not survey 21st.dev or shadcn colour-picker components.

## 4. Showing contrast inline (WCAG badges, auto-fix, warnings)

### Takeaway
Figma's built-in check (March 2025) is the strongest model. A **"Check color contrast"** control shows the ratio between the foreground and the detected background. It has a category dropdown (Auto, Large text, Normal text, Graphics) and AA/AAA levels, and a shortfall indicator that **adjusts the colour to the nearest compliant value when clicked**. Huemint instead lets users set contrast targets *before* generating. Rounding can turn a 4.49 fail into a "4.5 pass", so thresholds should be computed unrounded.

### Cited Findings
- Figma: "Check color contrast" opens an accessibility view with the ratio between the selected layer and its background. It has a category dropdown (Auto, Large text, Normal text, Graphics) and AA/AAA levels. An indicator flags shortfalls, and clicking it adjusts the colour to the nearest compliant value — [Figma Help: Apply paints](https://help.figma.com/hc/en-us/articles/360041003774-Apply-paints-with-the-color-picker)
- The Figma feature launched 28 March 2025. The readout sits in the **top-left corner** of the colour picker. It does not work with colour variables — [UX Collective: Is Figma in its accessibility era?](https://uxdesign.cc/is-figma-in-its-accessibility-era-c87c831b1393); [Figma Forum: contrast only in direct colour mode](https://forum.figma.com/ask-the-community-7/why-is-the-accessibility-color-contrast-only-visible-in-direct-color-mode-vs-style-color-where-its-missing-39325)
- Figma's checker rounds up. WebAIM showed 4.49:1 (fail) where Figma showed 4.5:1 (pass) — [Figma Forum: contrast checker rounds up](https://forum.figma.com/report-a-problem-6/figma-contrast-checker-rounds-up-41901)
- Figma also has a standalone web checker with foreground and background hex fields and AA/AAA results — [Figma Color Contrast Checker](https://www.figma.com/color-contrast-checker/)
- WCAG 2.1 AA requires 4.5:1 for body text and 3:1 for large text — [Design Your Way](https://www.designyourway.net/blog/color-palette-generator/)
- Huemint's "Target contrast color graph" sets the contrast wanted between each pair of palette colours (0 = any, 100 = black/white) before generation — [Huemint](https://huemint.com/brand-intersection/)
- Coolors' contrast checking is described as built in by one review and as Pro-only by another. The sources conflict — [Digidop: Coolors](https://www.digidop.com/tools/coolors); [Atmos: Coolors alternative](https://atmos.style/alternatives/coolors)
- Webflow added a built-in contrast-ratio tool to its colour picker — [Webflow updates](https://webflow.com/updates/check-text-accessibility-with-built-in-color-contrast-ratio-tool)

### Inferences
- For Saver, replace the separate warning line with a **compact badge in the section header or next to the selected swatch**. It would show a ratio and level, e.g. "4.8 · AA" in a neutral tone, or "2.9 · Low" in an amber tone with a "Fix" text button. Figma's "click to nearest compliant value" is the model for "Fix": nudge lightness in OKLCH or LCH while keeping hue and chroma, then show the new swatch as selected.
- Titles are large text, so the threshold should be **3:1 (large text)**, with 4.5:1 as the higher bar. A short note ("Large text") avoids false alarms. Figma's category dropdown shows that the threshold depends on context.
- For gradients, check **every stop**, or sampled points, against the background and report the worst. Apply "Fix" to the failing stop only.
- Swatches and Wada tiles that fail against the current background could carry a **small dot or reduced-opacity corner mark**, so users see the risk before choosing. This is Huemint's "contrast up front" idea in a lighter form.
- Compare against thresholds without rounding, to avoid Figma's 4.49 to 4.5 mistake.

### Gaps
- I did not verify inline contrast UIs in Canva, Adobe Color or Coolors first-hand.

## 5. Touch target sizes and mobile colour-picker layout

### Takeaway
Apple's minimum is **44x44pt** and Material's is **48x48dp**. WCAG 2.2 AA (2.5.8) requires **24x24 CSS px**, and the older AAA 2.5.5 asks for 44x44. A visual swatch can be smaller than its hit area if padding makes up the difference. Saver's 40x22px tiles meet the 24px AA floor in width but not in height, and fall short of 44pt/48dp on touch.

### Cited Findings
- Material: minimum touch target 48x48dp on Android, a platform guideline rather than a conformance rule — [Google Accessibility Help: Touch target size](https://support.google.com/accessibility/android/answer/7101858); [Material: Applying density](https://material.io/design/layout/applying-density.html)
- Apple HIG: 44x44 points minimum. Apple's points are density-independent — [Baseflow accessibility guidelines: Touch targets](https://baseflow.github.io/accessibility-guidelines/navigation/touch-targets.html); [IxDF: Tappability affordances](https://ixdf.org/literature/article/how-to-use-tappability-affordances). Contradiction: one source says Apple also recommends 48x48, which disagrees with the 44pt majority — [Medium: Size matters](https://medium.com/@zacdicko/size-matters-accessibility-and-touch-targets-56e942adc0cc)
- WCAG 2.2 AA 2.5.8 requires 24x24 CSS px (or enough spacing), and AAA 2.5.5 requires 44x44 — [Ahmad Shadeed: Target size](https://ishadeed.com/article/target-size/); [Deque: iOS touch target spacing](https://docs.deque.com/devtools-mobile/2025.7.2/en/ios-touch-target-spacing); [Adrian Roselli: Target Size and 2.5.5](https://adrianroselli.com/2019/06/target-size-)
- The hit area is what counts, and margin isn't part of it, so padding is the usual way to grow a target — [Shopify: Increase tap target size](https://shopify.dev/docs/storefronts/themes/best-practices/performance/increase-tap-target-size)

### Inferences
- **Desktop popover:** 28–32px circular or rounded-square swatches with 6–8px gaps pass WCAG 2.2 AA. Wada tiles could be about 56x28px.
- **Touch or phone width:** make swatches at least 36px visual inside 44px hit areas, or 44px directly. Make Wada tiles at least 44px tall, or let them scroll horizontally at about 64x44px with peeking so scrolling is obvious. Phones may need to show the popover as a **bottom sheet**. This follows the iOS convention of a popover on iPad and a sheet on iPhone, which I could not verify here.
- **Selected state** (from common practice, not a cited source): a 2px ring offset 2px from the swatch in the theme's foreground colour, plus a check glyph. The glyph should be dark or light depending on the swatch's luminance, so selection is not shown by colour alone. The "Default" swatch can use a diagonal slash or "A" glyph.

### Gaps
- I did not fetch the primary Apple HIG layout page or the Material 3 "touch target" page. Values come from consistent secondary sources.
- I found no concrete mobile colour-picker layouts from Mobbin or Refero within budget.
