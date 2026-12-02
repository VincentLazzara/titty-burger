# Sidebar icon systems and nested-folder display

Context: the app's collapsed rail shows one colored dot per collection, so users can't tell collections apart. Nested subcollections (Apartment > Bathroom, Wall Decor) also need to read clearly. Research date: 2026-11-21. Many product help pages (Arc, Raycast, Things, Craft, Slack, Figma, Are.na) were not reachable or not found within the research budget. Those products are listed under Gaps rather than described from memory.

## 1. Icon pickers in shipping apps (tabs, libraries, colors, skin tones, search, random, recents)

### Takeaway
The common pattern is a single popover with tabs: Emoji, Icons (a monochrome set that can take a color from a small palette), and Custom/Upload. It has search across both sets and a Random/shuffle button. Notion, Linear, macOS Tahoe Finder and the n8n picker (a well-documented 2025-26 open-source build) all follow it. The palette is small: Notion uses 10 icon colors and n8n uses 11 design-system swatches. The color is stored as a token name, not as hex.

### Cited Findings
**Notion**
- The page icon menu lets you choose an emoji or icon, press a "Random" button if you're unsure, or upload your own image, such as a company logo. — [Notion help: Page icons & covers](https://www.notion.com/help/guides/page-icons-and-covers)
- The August 2022 release added an "Icons" tab to the right of "Emojis" for page and callout icons, with "10 different colors" and a set of "600+ icons" for a minimalist look. — [Notion releases 2022-08-11](https://www.notion.com/releases/2022-08-11)
- Notion's built-in icons are embedded as image files, not inline SVG, so CSS can't recolor them. hue-rotate can shift the color but can't set an exact one. — [notion-enhancer issue #796](https://www.Github.com/notion-enhancer/notion-enhancer/issues/796)
- In the API, a native icon has a name and a color (for example gray, blue, red). Custom emoji are images uploaded to and managed by the workspace, and you can set one as a page icon by ID. — [Notion API: emoji and icon](https://developers.notion.com/reference/emoji-and-icon)
- Third-party guidance says to upload custom icons at 280 x 280 px through the "Custom" tab, by drag-and-drop or the Upload file button. This is not confirmed by Notion's own docs. — [Noun Project blog](https://blog.thenounproject.com/?p=6777)

**Linear**
- Team icons (2022): "You can choose any color, though we've gone ahead to assign icons and generate random colors for them." "To differentiate team icons from project icons, the color of team icons is applied to the background of the icon." — [Linear changelog 2022-01-20](https://linear.app/changelog/2022-01-20-linear-preview-new-sidebar-and-team-icons)
- A 2024 change made the picker show icons on a dimmed background that matches the selected color. Custom emoji team icons use a fallback background color, and search covers both icons and emoji. — [Linear changelog 2024-04-24](https://linear.app/changelog/2024-04-24-editor-improvements) (as summarized by search; the page was not fetched directly)
- Custom emoji can be uploaded as JPG, GIF or PNG, or imported from Slack. They then show up in the team/project/view icon picker by search or scroll. — [Linear changelog 2020-09-18](https://linear.app/changelog/2020-09-18-custom-emoji-and-a-new-billing-page); [Linear emoji importer](https://linear.app/integrations/emoji-importer)
- The project icon picker has an "Emojis" tab next to the icon set (third-party walkthrough). — [Guideflow tutorial](https://www.guideflow.com/tutorial/how-to-change-project-icons-into-emoji-on-linear)

**Arc**
- Each Space has its own icon, shown in the Space switcher at the bottom of the sidebar. You switch Spaces by clicking the icon or with a two-finger swipe. — [Arc help center](https://resources.arc.net/hc/en-us/articles/19228064149143)
- Arc 1.17.2 (Nov 2023) added folder icons, set with right-click > "Change Icon". Folders can't use emoji, unlike Spaces. — [allthings.how](https://allthings.how/?p=8868) (the Arc release note itself returned 403)

**Obsidian (Iconize and alternatives)**
- Iconize's predefined icon packs are Font Awesome, Remix, Icon Brew, Simple Icons, Lucide, Tabler, BoxIcons, RPG Awesome, coolicons and Feather. Users can add custom packs. Emoji can be searched by name or glyph and rendered as Native or Twemoji. — [Iconize docs: Icon packs](https://florianwoelki.github.io/obsidian-iconize/guide/icon-packs)
- GlyphIt, a fork of Iconize, says the original is no longer maintained. Iconocolor adds icon colors and folder colors on top of Lucide, Obsidian's built-in library. Iconic supports rule conditions on icon, color and name. — [Obsidian community plugins](https://community.obsidian.md/plugins/glyphit); [Iconocolor](https://community.obsidian.md/plugins/iconocolor); [Iconic](https://community.obsidian.md/plugins/iconic)

**macOS Tahoe (26) Finder**
- The built-in "Customize Folder" command (Action menu or Control-click) lets you pick a color, a symbol from SF Symbols, or a Unicode emoji. — [Eclectic Light: Customising folders in Tahoe](https://eclecticlight.co/2025/09/18/customising-folders-in-tahoe/)
- "Symbols appear embossed with little difference in tone, so aren't easy to distinguish unless the folder icon is quite large." Emoji are easier to tell apart. — [Eclectic Light](https://eclecticlight.co/2025/09/18/customising-folders-in-tahoe/); see also [Michael Tsai](https://mjtsai.com/blog/2025/07/11/macos-tahoes-folder-icon-customization/)
- A photo or other custom image still goes through Preview and Get Info, not the Customize panel. — [Eclectic Light](https://eclecticlight.co/2025/09/18/customising-folders-in-tahoe/)

**Discord**
- Server folders: drag one server onto another and hold for a few seconds to create a folder. Folder Settings sets the name and color. A folder holds up to 100 servers, an empty folder is deleted automatically, and folders can't be merged by drag. — [Discord support: Server Folders](https://support.discord.com/hc/en-us/articles/360030853132)

**Reference implementation: n8n icon picker (2025-26 PR)**
- It has Icons and Emojis tabs with a shuffle (random) button on both. It exposes all 1,626 Lucide icons in 43 browse categories, plus 1,914 emoji from `emojibase-data` in 8 iOS-style sections. Emoji the browser can't render are filtered out at runtime. — [n8n PR #25649](https://github.com/n8n-io/n8n/pull/25649)
- There are 11 design-system color swatches, and the color is stored as a CSS variable name next to the icon (an optional `color` field). — [n8n PR #25649](https://github.com/n8n-io/n8n/pull/25649)
- A skin-tone popover offers 6 Fitzpatrick tones, persisted in localStorage and applied to every skin-tone-capable emoji in the grid. — [n8n PR #25649](https://github.com/n8n-io/n8n/pull/25649)
- Search is a debounced (150 ms) substring match across icon names, Lucide keywords and emoji keywords. It switches from a categorized grid to flat rows and has a "No results" state. — [n8n PR #25649](https://github.com/n8n-io/n8n/pull/25649)
- Random respects the active color and skin tone, and a blocklist excludes icons that look like the app's own UI chrome. Rows are virtualized, and the first icon chunks are prefetched on hover. — [n8n PR #25649](https://github.com/n8n-io/n8n/pull/25649)

**Icon libraries**
- Lucide has 1,600+ SVG icons under the ISC license and is built for tree-shaking. — [Lucide guide](https://lucide.dev/guide/) (The n8n PR counts 1,626.)
- Phosphor has six weights: thin, light, regular, bold, fill and duotone. Icon counts vary by source: 1,047 in older listings, about 1,512 in newer ones. — [@phosphor-icons/web README](https://unpkg.com/@phosphor-icons/web@0.1.10/README.md); [phosphor-icons/homepage](https://www.github.com/phosphor-icons/homepage)

### Inferences
- A picker for this app could have three tabs (Emoji / Icons / Upload), a search field shared by both sets, a Random button, and a 10-12 swatch palette stored as token names (n8n's approach) so dark mode can remap colors.
- Linear's choice to put the color on the background tile for one entity type (teams) and on the glyph for another (projects) maps directly onto collections vs subcollections. Top-level collections could get a filled tile, and children a bare tinted glyph.
- Finder's result is a warning for the rail: low-contrast monochrome symbols are hard to tell apart at small sizes, and emoji do better. If icons are monochrome, use a color tile or a strong tint, not an embossed or grey glyph.
- Recents are not documented for any of the pickers studied. They would be a small win, kept per user.

### Gaps
- Raycast, Slack, Things 3, Craft, Figma, Apple Notes and Are.na pickers: no primary sources found within budget. Things 3 (no user icons, built-in project progress pie) and Slack (custom emoji, no per-channel icons) are known from general product knowledge only and are not verified here.
- Notion's current (2025-26) icon count and palette, any "recent" row, and skin-tone UI: not confirmed in Notion's docs.
- Linear's icon library (custom set vs Lucide) and palette size: not documented publicly.
- Arc's folder icon picker contents: the release note returned 403.

## 2. Custom image or SVG upload: size limits, sanitizing, recoloring

### Takeaway
Treat uploaded SVG as untrusted. Sanitize it with an allow-list sanitizer (DOMPurify with the SVG profile), ideally on the server before storage, and render it through `<img>` or a CSS mask rather than inline. Inline SVG gets script and event-handler exposure. Recoloring needs a monochrome icon, used as a CSS `mask-image` over a `background-color` set to the chosen token. An `<img>`-rendered SVG can't inherit `currentColor`.

### Cited Findings
- DOMPurify is a DOM-based, allow-list XSS sanitizer for HTML, MathML and SVG. It doesn't strip "bad" patterns with regex. — [DOMPurify GitHub](https://github.com/cure53/DOMPurify)
- DOMPurify's demos include a hook for SVG shown through `<img>`. The hook re-adds the `xmlns` attribute that an image-embedded SVG needs after sanitizing, and the result loads as a data URI. — [DOMPurify demos README](https://github.com/cure53/DOMPurify/blob/main/demos/README.md)
- A vendor guide uses `DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true } })`. It calls sanitizing one layer among several: sanitize on the server before storage, sanitize again before preview, enforce response headers and a CSP, and prefer `<img>` for untrusted content. This is a vendor blog, not an official standard. — [SVG Genie: SVG XSS sanitize guide](https://www.svggenie.com/blog/svg-xss-sanitize-guide); [SVG Genie: SVG security best practices](https://www.svggenie.com/blog/svg-security-best-practices)
- n8n sanitizes even its first-party Lucide SVG bodies through DOMPurify before rendering them inline. — [n8n PR #25649](https://github.com/n8n-io/n8n/pull/25649)
- Notion's own icons can't be recolored with CSS because they are image files, not inline SVG. — [notion-enhancer issue #796](https://www.Github.com/notion-enhancer/notion-enhancer/issues/796)
- Linear and Notion custom emoji uploads are raster images: JPG, GIF or PNG for Linear. A 280 x 280 px source is recommended for Notion icons (third-party). — [Linear changelog 2020-09-18](https://linear.app/changelog/2020-09-18-custom-emoji-and-a-new-billing-page); [Noun Project blog](https://blog.thenounproject.com/?p=6777)

### Inferences
- A practical pipeline: accept PNG, JPG, WebP and SVG with a small size cap. Sanitize SVG server-side (for example in an Edge Function) with DOMPurify's `svg` profile, strip `<script>`, `on*`, `foreignObject` and external `href`, and store the result.
- Serve uploads from a storage domain with `Content-Type: image/svg+xml` and a restrictive CSP. Render them as `<img>`, or as `mask-image: url(...)` with `background-color: var(--icon-color)` for monochrome recoloring.
- Offer a "Use as monochrome (tint with color)" toggle. Multicolor uploads render as-is, and monochrome ones go through the mask path so they follow the color palette and dark mode.
- Downscale raster uploads on ingest (for example to 128-256 px) so rail icons at 20-24 px stay sharp on 2x and 3x displays.

### Gaps
- No primary source fetched for the CSS `mask-image` + `currentColor` technique, which is standard CSS documented on MDN but not cited here. `<img>`-rendered SVG can't read the page's `currentColor`. That is a known browser behavior, not sourced here.
- No official per-product upload size limits (Notion, Linear, Arc) were found.

## 3. Auto-generated defaults (monograms, thumbnails, deterministic colors)

### Takeaway
Products seed every new item with a distinguishable default so nothing renders as a blank dot. Linear assigns keyword-matched icons and random colors. GitHub hashes the ID into a mirrored 5x5 identicon. Discord falls back to the server's initials. The common thread is a deterministic or keyword-derived default that the user can override later.

### Cited Findings
- Linear: "If your team name matched a specific keyword, we paired it with the most appropriate icon; otherwise we gave it the default icon," and it generated random colors per team. — [Linear changelog 2022-01-20](https://linear.app/changelog/2022-01-20-linear-preview-new-sidebar-and-team-icons)
- GitHub identicons are "simple 5x5 'pixel' sprites" generated from a hash of the user ID, with pixels turned on or off by even or odd hash values. — [GitHub Blog: Identicons](https://github.blog/news-insights/company-news/identicons/)
- Open-source clones use MD5 and mirror the grid horizontally, so only 3 of the 5 columns are independent. GitHub's exact algorithm isn't open source. — [yzalis/Identicon](https://github.com/yzalis/Identicon); [Kydenticon write-up](https://www.blacklight.sh/blog/building-kydenticon-github-style-identicons)
- Discord folder previews show tiny icons of the servers inside. Users report this is cluttered when there are many folders, and ask for a custom folder icon or for hiding the previews. — [Discord feedback: Request to change folder appearance](https://support.discord.com/hc/ru/community/posts/13873472071959-Request-for-Discord-Feature-Changing-Server-Folder-Appearance)

### Inferences
- For collections, a good default is a keyword-matched icon (Linear's approach: "Apartment" gets a house, "Bathroom" a bath, "Wall Decor" a frame) with a deterministic hue from `hash(collection_id) % palette.length`. Fall back to a 1-2 letter monogram tile when no keyword matches.
- A thumbnail of contents (Discord-style mini grid of child icons, or the first saved item's image) is a good fallback for a parent with children. Discord's feedback shows it becomes noise at small sizes, so limit it to 2x2 and only for folders.
- The default should be distinguishable on shape and letter, not color alone (see section 6).

### Gaps
- Slack's default workspace icon (initials on a colored square) and Discord's server-acronym fallback: no primary source found. Both are widely observed but not cited here.
- Linear's color generation algorithm (random vs hashed) is described only as "random".

## 4. Collapsed rail patterns for hierarchy

### Takeaway
No product shows full nesting inside a narrow rail. Hierarchy in the rail comes from one of four techniques:
- **Folder stacks**, where a folder renders a mini-grid of its children and expands in place to show the children indented, with a colored group backdrop. Discord does this.
- **Hover-peek**, where hovering the edge slides out the full tree as an overlay. Notion does this, and the common timing is 150-300 ms to open and a 300 ms grace period to close.
- **Tooltips** naming each icon. Carbon and shadcn do this.
- **Hiding sub-items** entirely in icon mode, which is shadcn's default.

Typical rail widths are 48 px (shadcn, Carbon-style) to 56-72 px, with 20-24 px icons in 40 px targets.

### Cited Findings
- shadcn/ui Sidebar is 16rem (256 px) expanded and 3rem (48 px) in icon mode, with an 18rem sheet on mobile. Cmd+B toggles it, and the state persists in a cookie. — [Setproduct sidebar teardown](https://www.setproduct.com/blog/sidebar-navigation-ui-design); [shadcn Sidebar docs](https://ui.shadcn.com/docs/components/sidebar)
- `SidebarMenuButton` has a `tooltip` prop that shows the full label in icon-only mode and is hidden when expanded or on mobile. Community CSS hides `SidebarMenuSub` in icon mode with `group-data-[collapsible=icon]:hidden`, so sub-menus disappear rather than flying out. This was not confirmed against official source. — [shadcn Sidebar docs](https://ui.shadcn.com/docs/components/sidebar); [shadcn.io sidebar with tooltip](https://www.shadcn.io/blocks/sidebar-with-tooltip-menu)
- Carbon's UI shell left panel spec is 256 px (16 rem) wide. Its collapsed state is icon-only, expands on hover, and can be pinned open or closed with a chevron at the bottom. A 48 px rail width with 16 px icons in 32 px links comes from a third-party Carbon-aligned implementation, not Carbon's spec. — [Carbon UI shell left panel spec](https://www.carbondesignsystem.com/building-blocks/core/components/ui-shell-left-panel/specifications); [Compass (Carbon fork)](https://bearingpoint.design/experimental/ui-shell/); [lifekit PR #298](https://github.com/lifekit-hq/lifekit-common/pull/298)
- Common spec ranges: expanded 240-280 px with 16-20 px icons, 32-36 px items (44-48 px touch) and 14 px/500 labels. Collapsed rail 56-72 px with 20-24 px icons in 40 px square targets, labeled by tooltip only or an 11 px label below. Hover-peek opens after 150-300 ms and closes after a 300 ms grace period, and the collapse animation is 150-250 ms ease-out. — [Setproduct sidebar teardown](https://www.setproduct.com/blog/sidebar-navigation-ui-design)
- In the rail, count badges move to the icon's top-right corner, and a 6-8 px dot signals "new" without a number. — [Setproduct](https://www.setproduct.com/blog/sidebar-navigation-ui-design)
- Notion collapses the sidebar with Cmd+\. When hidden, hovering the left edge peeks it back as a floating panel. Slack uses a narrow rail for workspaces and top-level views next to a wider panel for channels: "the rail owns context and the panel owns content". Supabase uses an icon rail that expands with labels on hover, and each product opens a second sidebar. — [Setproduct](https://www.setproduct.com/blog/sidebar-navigation-ui-design)
- A Tailwind pattern widens a 60 px icon rail to 232 px on hover or keyboard focus. Kumo's sidebar has a documented "peek" state on hover or focus. — [Codefronts](https://codefronts.com/navigation/tailwind-css-side-menus/tailwind-collapsible-icon-sidebar-expand-on-hover/); [Kumo Sidebar](https://kumo-ui.com/components/sidebar/)
- Discord server folders: a closed folder shows tiny previews of its servers on a custom-color backdrop. When it opens, the children list below the folder icon. Users complain that the color backdrop turns gray when open, that some colors look gray when closed, and that names need a hover to see. — [Discord support: Server Folders](https://support.discord.com/hc/en-us/articles/360030853132); [Feedback: folder color in open state](https://support.discord.com/hc/it/community/posts/360051894174-Serverfolder-in-their-open-state-with-colour); [Feedback: improve visual clarity](https://support.discord.com/hc/da/community/posts/360048844431-Improve-visual-clarity-for-server-folders)
- Linear's sidebar shows sub-menus on hover: hovering Issues or Cycles reveals related views such as backlog and upcoming cycle. Alt/Option-click expands or collapses all team sections. — [Linear changelog 2022-01-20](https://linear.app/changelog/2022-01-20-linear-preview-new-sidebar-and-team-icons)
- Arc's Space icons stay visible as a row at the bottom of the sidebar. They work as a compact switcher, not a tree. — [Arc help center](https://resources.arc.net/hc/en-us/articles/19228064149143)

### Inferences
- The biggest fix for "colored dots" is to replace each dot with a 20-24 px icon or emoji inside a 32-40 px target, plus a tooltip. That alone solves identification.
- For nesting in the rail, Discord's pattern adapts well:
  - A parent with children renders a stack or 2x2 mini-grid of child icons, or its own icon with a small folder corner badge.
  - Clicking expands it in place. Children appear below, slightly smaller (for example 20 px vs 24 px) or inset, inside a tinted pill that spans the group. Keep that backdrop when open, which Discord users asked for.
- As an alternative or complement, hovering a parent opens a flyout listing its children by name (Linear's hover sub-menus), so the rail stays one level deep.
- Hiding children entirely in icon mode (shadcn's default) is the cheapest option, but it breaks the stated requirement. Avoid it for Apartment > Bathroom.
- Use the rail's top-right corner for item counts or "new" dots, not the color.

### Gaps
- Arc's actual collapsed-sidebar behavior (hover-reveal timing, folder display) and VS Code's activity bar width (commonly 48 px) were not confirmed from primary sources.
- Notion's and Linear's collapsed behavior was sourced from a secondary teardown, not product docs.
- Exact Discord rail metrics (server icon size, folder grid) were not found.

## 5. Expanded tree patterns: indentation, guides, chevrons, drag-to-nest, active state

### Takeaway
The common spec is 12-16 px indentation per level with a maximum of about 3 levels. The disclosure chevron sits left of the label so the click target doesn't move, and faint vertical guide lines appear by level 3. The active state is a filled background with heavier weight and an optional 2-3 px accent bar, with a distinct 2 px focus ring. Drag-to-nest is the creation gesture in Discord, where you drop onto an item and hold.

### Cited Findings
- Nested trees indent 12-16 px per level, with the chevron left of the label so the target doesn't move. Faint vertical guides help at level 3, and nesting tops out at 3 levels. Group headers are 11-12 px uppercase at 60% contrast with 16-24 px between groups. — [Setproduct](https://www.setproduct.com/blog/sidebar-navigation-ui-design)
- The active item gets a filled background, stronger weight and optionally a 2-3 px left accent bar. Parent groups keep a quieter indicator, hover is about 4-6% darker, and focus is a 2 px offset ring distinct from active. Count badges are 18-20 px tall, capped at "99+", and right-aligned. — [Setproduct](https://www.setproduct.com/blog/sidebar-navigation-ui-design)
- Discord's drag-to-group: hold a dragged server over another for a few seconds to create a folder. Dragging in adds and dragging out removes, and folders can't be nested or merged. — [Discord support](https://support.discord.com/hc/en-us/articles/360030853132)
- Linear: Alt/Option-click on a section header expands or collapses all sections. — [Linear changelog 2022-01-20](https://linear.app/changelog/2022-01-20-linear-preview-new-sidebar-and-team-icons)

### Inferences
- For the app's tree:
  - Each row is a 16-20 px icon and a 14 px label at 32 px row height.
  - A chevron slot of about 16 px sits to the left of the icon and is always reserved, even on leaves, so icons align.
  - Indent 12-16 px per level, with a 1 px guide line under each open parent.
  - The active child gets the filled row, and its ancestors get a quieter "contains active" indicator such as a bold label or a tinted icon. When the parent is collapsed, the location stays visible.
- Drag-to-nest: dropping onto the middle of a row nests the item, dropping on the top or bottom edge reorders it, and a short hover-hold auto-expands collapsed parents. These are standard tree DnD conventions, not sourced here.
- Children could inherit the parent's color with their own glyph (Bathroom and Wall Decor tinted like Apartment), so the family reads together and the glyph tells siblings apart.

### Gaps
- Product-specific drag-to-nest behavior in Notion, Linear and Arc (drop zones, auto-expand delay) was not sourced.
- Radix and Atlassian side-nav specs were not fetched.

## 6. Accessibility: tree roles, keyboard, tooltips, color not the only cue

### Takeaway
Use the WAI-ARIA APG tree view pattern: `role="tree"` with a label, `treeitem` nodes, and a `group` element for children. Set `aria-expanded` only on parents and `aria-selected` (or `aria-current="page"` for navigation) on the active item. Support the full arrow/Home/End/type-ahead keyboard model. In an icon-only rail, every item needs an accessible name and a visible tooltip on hover and focus. Distinguish items by glyph and shape, not color alone, which also fixes the current dot problem.

### Cited Findings
- Required structure: the container is `role="tree"`, labeled with `aria-label` or `aria-labelledby`. Nodes are `role="treeitem"`, and each parent contains or owns a `role="group"` holding its children. — [WAI-ARIA APG: Tree View](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/)
- `aria-expanded` goes on parents only, `true` when open and `false` when closed. End nodes omit it, because including it makes them read as parents. — [APG Tree View](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/)
- Use `aria-selected` or `aria-checked` consistently, not both. Set `aria-level`, `aria-setsize` and `aria-posinset` when not all nodes are in the DOM (for example lazy loading). — [APG Tree View](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/)
- Keyboard model:
  - Right Arrow opens a closed node, or moves to the first child of an open node.
  - Left Arrow closes an open node, or moves to the parent.
  - Up and Down move between visible nodes without expanding or collapsing.
  - Home and End move to the first and last node.
  - Enter performs the default action.
  - Type-ahead is recommended, especially with more than 7 root nodes.
  - `*` optionally expands all siblings.

  — [APG Tree View](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/)
- Initial focus goes to the selected node, or to the first node if none is selected. The APG warns that "selection follows focus" can severely harm accessibility in some cases. `aria-activedescendant` is supported as an alternative to moving DOM focus. — [APG Tree View](https://www.w3.org/WAI/ARIA/apg/patterns/treeview/)
- Collapsed rails supply labels through tooltips: shadcn's `tooltip` prop on the menu button, and Carbon's icon-only buttons wrapped in a Tooltip for an accessible label. — [shadcn Sidebar](https://ui.shadcn.com/docs/components/sidebar); [Carbon (via search summary)](https://v10.carbondesignsystem.com/components/UI-shell-left-panel/style/)
- Color as the only distinguisher fails in practice: Discord users report folder colors such as red "just look like grey" when closed. — [Discord feedback](https://support.discord.com/hc/da/community/posts/360048844431-Improve-visual-clarity-for-server-folders)

### Inferences
- Expanded sidebar: implement it as an APG tree. Collections are `treeitem`s, and children sit in `role="group"`. The current collection gets `aria-current="page"` as well as, or instead of, `aria-selected`, since this is navigation. Selection should follow Enter or click, not focus.
- Collapsed rail: a flat list of buttons or links with `aria-label` (the collection name) and a tooltip that also opens on keyboard focus. A parent with a flyout gets `aria-haspopup` and `aria-expanded`, and the flyout should be keyboard reachable (Right Arrow or Enter) and close on Escape.
- Each collection should carry two cues besides hue (glyph or emoji, plus a monogram or letter fallback), so the rail stays usable for color-blind users and in grayscale.
- Don't use `role="tree"` on a hover-only flyout. Use a menu or a plain list of links in it.

### Gaps
- Specific WCAG citations (1.4.1 Use of Color, 1.4.11 Non-text Contrast at 3:1, 1.4.13 Content on Hover or Focus for tooltips) apply but weren't fetched in this session.
- No source was found comparing roving tabindex and `aria-activedescendant` for sidebar trees. The APG page mentions only `aria-activedescendant` as an alternative.
