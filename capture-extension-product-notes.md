# Capture & collect — design & functional specification

Revision 13 · 14 November 2026. Design, features, user flows, and expected behavior.

**Rev 13 (user direction, 2026-11-14):** videos are saved like images (CAP-04, READ-03, TEST-46): when the browser can get the video's file, the file itself is kept with a poster frame; when it cannot (YouTube, Vimeo, streamed or protected video, or a file too large to keep), the video is saved as a link with its poster and says so. In the web library a video card plays a short muted preview on hover (not on touch, not with reduced motion), and opening it plays the video in the library's own player; a YouTube or Vimeo link plays in that site's embedded player. A kept video's text version comes from the kept file. The open question of whether full videos are kept is answered: yes, when the file can be got; more sources move from link to kept over time. The exclusions do not change.

**Rev 12 (user direction, 2026-11-08):** collections nest to any depth (LIB-18): a subcollection sits under its parent in the sidebar, keeps its own page, and shows as a card on its parent's page; a parent page reads its subcollections' items down, grouped by subcollection, or shows only its own; any save of a subcollection can be featured on an ancestor's page as a link to the same item, tagged with its home collection, never a copy. A page cover can be uploaded without becoming a save (LIB-14). Cards never show machine file names. The Mac keeps every collection and item; until it is updated it lists only two levels. The exclusions do not change.

**Rev 11 (user direction, 2026-11-08):** the web library becomes the main way to use the library; the Mac app stays the sync backbone and keeps working with every web change, without new screens. The web opens on a Home page: the user's collections first, as a side-scrolling strip of cards in each collection's own look, then the saves not yet in a collection, with a switch to show everything. Navigation is shorter: one small search at the top of the sidebar, Home, Auctions, then the collections; Favorites, Inbox, the types and a random shuffle are filters on Home. Home and the library are a calm, curated feed with one card style per kind of item; each collection can be customized fully (animated or textured backgrounds, card and caption styles per kind, spacing), and its look follows it to its Home card and its sidebar row. Cards gain light date grouping, the saved date on a long hover and the first words of the user's note. Auctions moves to the top and absorbs the priority list as a filter; lots grow more urgent in color as they close, and alerts come 24 hours, 1 hour and 10 minutes before the end, also with no tab open (LIB-13, SHOP-15). Saves can be stacked (LIB-16). Notes open as notebooks with formatting, pictures and sketches, still kept as Markdown the Mac shows (LIB-17). The web can now save notes, links and files (CAP-11) and installs as an app; its personal settings follow the user between browsers. The exclusions do not change.

**Rev 10 (user direction, 2026-11-07):** product cut-outs run in the browser (SHOP-07 amended): the web library removes the background of product and auction photos with a small on-device model, centres each item on a clean square and shows products and lots as uniform catalog cards (the curated.supply look), so items from different shops are easy to compare. The original photo is always kept and one press away. The exclusions do not change.

**Rev 09 (user direction, 2026-11-07):** collection pages (LIB-14): a collection opens as a page the user arranges, with rows of items in chosen layouts, text, dividers, tabs and whiteboards, a cover and a style; items move by dragging; pages sync between the user's browsers. Saved websites show what they look like (LIB-15): a page screenshot taken when the page is saved, the site's preview image, logo, name and description. The exclusions do not change.

**Rev 08 (user direction, 2026-10-26):** a web library (LIB-13): the same library in a browser tab, on any computer, for people who do not have the app open or installed. It browses, searches and organizes like the Mac library and adds personal themes, views and collection styles. Capture stays in the extension and the apps. Listing values are read-only there. The exclusions do not change.

**Rev 07 (user direction, 2026-10-24):** a refreshed Mac library: a large chip search bar above the grid with natural-language dates and saved searches (LIB-07), media-first cards with type-specific details, a density control and a large item overlay (LIB-05), a pinned strip and a quick-note cell at the top of the grid (LIB-12). The sidebar, collections, Inbox and inspector stay. The exclusions do not change.

**Rev 06 (user direction, 2026-10-16):** adds an auction tracker, on-demand research reports, suggested attributes, a priority list with budgets, a wish list, an inventory and item chat (chapter 05A). AI output is a labeled opinion, produced on the user's action or when a tracked auction is read, and stored apart from observed and user values. It never silently changes a saved value. Pinterest import stays excluded.

Save purchases, auction listings, links, images, clips, and notes with almost no interruption. Our own Mac and iPhone apps and browser extension share one visual library, using Google sign-in—not an Apple account.

6 original notebook pages · Resurf + Refern + Curated references · Mac · iPhone · browser capture

**The product experience is the brief.** This document defines screens, interactions, features, and expected behavior. Technology and implementation choices are outside its scope. Self-developed software, Google sign-in, and a shared Mac/iPhone library are required; Pinterest imports, AI summaries of saved articles, and AI output shown as fact are excluded. Research reports, suggested attributes and item chat are included as labeled opinions (Rev 06).

| Label | Meaning |
| --- | --- |
| From notes | Visible in the sketches. |
| Interpretation | A sketch translated into explicit behavior. |
| Proposal | Suggested design or behavior, not an approved requirement. |
| Unresolved | Ambiguous or undecided. |
| User direction | Latest explicit decisions override older questions and speculative notes. |

### The core loop

| Step | Action | Expected behavior |
| --- | --- | --- |
| 1 | Capture | Use the extension, a Mac shortcut, the iPhone share sheet, or a direct import. |
| 2 | Save immediately | Keep the content. Choosing a destination or adding a note stays optional. |
| 3 | Continue anywhere | The same Google account opens the same library on your other devices. |
| 4 | Browse & organize | Use the visual grid, Inbox, collections, tags, and source details. |
| 5 | Reuse & revisit | Copy or drag images, read saved content, compare items, and track auctions. |

The same content follows the user; the controls adapt to the device.

CAPTURE SURFACES

### Browser + quick capture

Image hover-save, right-click actions, page saving, batch-image selection, system-wide Mac snipping, and iPhone share-sheet saving.

PERSONAL WORKSPACE

### A synced visual library

Images, links, notes, readable articles, saved products, and auction items. The same content on every signed-in device, with controls suited to each screen.

**Still outside the brief:** automatic checkout or bidding, receipt/order tracking, collaboration, public sharing, and a full design-canvas suite. “Purchases” continues to mean saved shopping candidates unless separately expanded.

01 / PRODUCT REFERENCES

## Three references, three useful roles.

Use these references for the capture experience, visual library, and item presentation. The designs below describe our own product—not a requirement to duplicate every feature on the reference sites.

RESURF

### Library + capture flow

Reference for a mixed-content workspace, Inbox, reader, and note editor. [R01](https://resurf.so/)

REFERN

### Image saving + reuse

Reference for visual browsing, extension image saving, and global-shortcut capture. [R02](https://www.refern.app/) [R03](https://www.refern.app/features) [R04](https://chromewebstore.google.com/detail/refern-clipper/mablbmamdddclilcclgnphikfdcmjmna)

CURATED SUPPLY

### Polished item cards

Our item-card direction: isolated products, consistent framing, light cleanup, and a soft shadow instead of an untouched seller photo. [R05](https://www.curated.supply/)

### Resurf · visual library

[View original publisher screenshot](https://resurf.so/product-tour/library.webp)

Use the image-led grid, quiet sidebar, and collection navigation. Give our own library the same clarity without assistant controls.

### Resurf · capture inbox

[View original publisher screenshot](https://resurf.so/product-tour/inbox.webp)

Use a queue with a large preview and quick organization actions. No assistant controls.

### Refern · image library

[View original publisher screenshot](https://www.refern.app/screenshots/reference-library.webp?v=ec2b4bde46)

Use multi-selection, visible tags, and an inspector for edits across the selection.

### Refern · visual filtering

[View original publisher screenshot](https://www.refern.app/screenshots/reference-search.webp?v=f60eeec516)

Use tag and color filters with large image results. Do not adopt semantic/AI search.

### Resurf · reader layout

[View original publisher screenshot](https://resurf.so/product-tour/reader.webp)

Use a readable article column. The AI inspector is excluded; this preview crops it away.

**Image availability:** these are original, externally hosted screenshots—not generated artwork. Internet access is required to load them; the specification and original handwritten scans remain available offline. Source links remain usable if a preview fails. Reference screenshots are for this planning document, not assets to ship inside our app.

| Reference | Take from it | Our product direction |
| --- | --- | --- |
| Resurf | Mixed-content library, capture Inbox, reader, and notes. [R01](https://resurf.so/) | A calm, image-led workspace without assistant controls. |
| Refern library | Image-led browsing, tag/color filters, and file reuse. [R02](https://www.refern.app/) | Keep original images, source links, and context available across devices. |
| Refern Clipper | Hover-save and a page-image selection popup. [R04](https://chromewebstore.google.com/detail/refern-clipper/mablbmamdddclilcclgnphikfdcmjmna) | Save an image or a chosen group of images without leaving the page. |
| Refern shortcut | Global-shortcut screen capture. [R03](https://www.refern.app/features) | Capture on Mac while working in another app; the browser need not be open. |
| Curated Supply | Product catalog presentation. [R05](https://www.curated.supply/) | Clean product cut-outs, soft shadows, consistent padding, and restrained item details. |

#### Carry forward

One-step image saving; quick capture; source links; tags and collections; previews; notes and reading; multi-file reuse.

#### Explicitly do not build

Pinterest import or board crawling; “ask your library” search; semantic AI search; AI summaries of saved articles; AI output shown as fact; AI that changes saved values silently. Since Rev 06, research reports, suggested attributes and item chat are allowed as labeled opinions (chapter 05A).

**Not automatically added from the reference sites:** voice recording, a full infinite canvas, timed art practice, complex video editing, and specialist design-file management. None is needed to satisfy the capture/library brief.

02 / CAPTURE

## Fast capture, with context

The capture surface should preserve what caught your attention and why you saved it.

[P01](capture-extension-software-notes.html#source-01 "Open handwritten source page 1") [P02](capture-extension-software-notes.html#source-02 "Open handwritten source page 2") [P03](capture-extension-software-notes.html#source-03 "Open handwritten source page 3")

### CAP-01 — Right-click save actions

Status: From notes · Sources: P01, P04

Expose the sketched actions: **Save for later**, **Add to image board**, and **Save item**. Image saving and clipping are also capture actions.

### CAP-02 — Optional destination; Inbox by default

Status: Updated direction · Sources: P01

Save immediately to Inbox when no destination is chosen. Allow a remembered collection such as Apartment, optional tags, and a note without forcing a dialog before every save. The collection hierarchy remains a design choice.

### CAP-03 — One-click bookmark, with a note

Status: From notes · Sources: P03

Make it easy to save the current website/page through a left-click action. Support **Bookmark page → Add note**. The exact extension-button behavior is not specified. Rev 09: saving a page also keeps a screenshot of what was on screen (labeled as a page screenshot; an option turns it off) and the site's preview image, logo, name and description (LIB-15).

### CAP-04 — Save an image or snip a region

Status: Updated direction · Sources: P01, P03

Save the image itself, not just a link to it. Keep the highest accessible quality and the source link where available. A snip captures only the selected area; label screenshots separately from saved source images. Rev 13: a video is saved the same way: its file and a poster frame when the browser can get the file, else a link with its poster, labeled as a link, with the reason when it was too large to keep.

### CAP-05 — Quick-note editor without losing the page

Status: Updated direction · Sources: P03

A capture command opens a small editor beside the current context, with Save and Cancel. Support basic formatting such as headings, lists, links, and code blocks. Keep unfinished drafts without navigating away from the source.

### CAP-06 — Caption or annotate a clip

Status: From notes · Sources: P03

The snip interaction ends with a preview and an opportunity to add a caption or note before saving.

### CAP-07 — Hover → save image

Status: Adopted direction

When enabled for a site, show a small save button on suitable page images. Clicking saves the chosen image and its source without navigating away. Show saved, waiting, or retry feedback; destination, tags, and notes are optional follow-up actions. Let users hide the button on a site or filter out very small images. [R04](https://chromewebstore.google.com/detail/refern-clipper/mablbmamdddclilcclgnphikfdcmjmna)

### CAP-08 — Select multiple page images

Status: Adopted direction

Open an image picker for the current page, preview the choices, select a subset, and save that subset to a collection. Show the result for each image. Do not repeat the same candidate unnecessarily or save unselected images. Pinterest imports and whole-board collection are excluded. [R04](https://chromewebstore.google.com/detail/refern-clipper/mablbmamdddclilcclgnphikfdcmjmna)

### CAP-09 — Mac global-shortcut capture

Status: Adopted direction

Provide configurable quick-capture and region-snip shortcuts that work while another app is in use. Region flow: crosshair → drag → preview → optional note/destination → save. The browser may be closed while our Mac app is running. Keep capture accessible from the menu bar as well. [R03](https://www.refern.app/features)

### CAP-10 — iPhone share-sheet capture

Status: Adopted direction

Save a link, image, selected text, or supported file through the iPhone share sheet when the source app allows sharing it. Offer an optional collection and note. Preserve a confirmed save after the share sheet closes; show waiting or retry feedback when it cannot finish syncing. Browse and edit the result in the iPhone library.

### CAP-11 — Paste, drag, and file import

Status: Adopted direction

Accept images, files, links, and text that the user explicitly pastes or imports. Support drag-in on Mac and Files/Photos selection on iPhone. Imported content remains part of the library on other devices, not a shortcut that only works on one Mac. No always-on clipboard history is included. Rev 11: the web library accepts the same: paste, drop or type a link into its capture field or anywhere on Home or a collection, and the save lands there; typed text is a quick note saved on the user's command. A link saved on the web gets the website preview of LIB-15; the web never makes a shopping or auction item from a link, because it does not read those sites.

### Capture decision map

**Current context:** Page, link, image, or idea.

| Action | Result |
| --- | --- |
| Save for later | Preserve the page or link for later access. |
| Add to image board | Save an image and choose its visual collection. |
| Save item | Create a shopping or auction record from the listing. |
| New note | Open the side panel without leaving the page. |
| Snip | Select a region, review it, and attach context. |

Choose a destination and optional note → save → find it in the library.

Action names come from P01, P03, and P04. Target-aware routing and a shared save step are interpretations.

### Snip interaction

| Step | Action | Expected behavior |
| --- | --- | --- |
| 1 | Activate | Invoke the clip command; enter crosshair selection mode. |
| 2 | Press & drag | Hold while defining the rectangular capture region. |
| 3 | Release & review | Show the selected image or captured region. |
| 4 | Caption & save | Add a caption or note; save the image and context. |

The sketch’s region-capture flow is retained. Mac-wide capture is now required; handwritten key combinations are historical hints, not approved shortcuts. Browser-only clipping remains a separate action.

**SCREEN STRUCTURE · QUICK NOTE P03** — [View the layout in the HTML document](capture-extension-software-notes.html#capture).

Structural reconstruction of the right-side panel. Fields and spacing are illustrative.

### Interaction details to preserve

**Bookmarking and note-taking are related, but not identical.** A page can be saved without forcing a long note workflow; the sketch also allows adding a note to it.

**Clipping and background removal are different operations.** Region selection is described on P03. Removing the background from a saved product belongs to the curated-gallery workflow on P05.

**Shortcut scope is settled; exact keys are not.** Mac capture must work beyond the browser. Let users change the shortcuts and explain conflicts. The handwritten Cmd + N / Cmd + 4 combinations are not approved defaults.

### What a saved capture should show

| Information | Expected presentation | When it is unavailable |
| --- | --- | --- |
| Content | The saved image, selected text, note, page, or item—not just an empty card. | Keep the available content and explain what could not be saved. |
| Source | Original page or image link and page title where available. | Do not invent a source or attach an unrelated page. |
| Image quality | Distinguish a saved image from a screenshot; show dimensions when useful. | Do not label a thumbnail or snip as the original image. |
| Context | The user’s caption or note, tags, collection, and date saved. | Saving still works without a note, tags, or chosen collection. |
| Save status | Saved here, waiting to sync, synced, or needs attention. | Never show success when the selected content was not saved. |

**Keep a useful fallback.** If an image cannot be saved, retain its source and show Retry or an explicit screenshot alternative. Do not silently replace the selected image with a different one.

03 / LIBRARY & REUSE

## One library, several useful views

The sketches describe a simple grid with a sidebar—not a separate application for each saved content type.

[P01](capture-extension-software-notes.html#source-01 "Open handwritten source page 1") [P02](capture-extension-software-notes.html#source-02 "Open handwritten source page 2")

### LIB-01 — Mixed saved-content library

Status: From notes · Sources: P01, P02

View saved **quick notes, bookmarks, links, images, and ideas**. The interface sketch uses a left sidebar and a grid of cards.

### LIB-02 — Image boards and destinations

Status: From notes · Sources: P01

Add images to boards and save content into a chosen context such as Apartment. Decide whether “boards” and “collections” are the same user-facing idea and whether one item can appear in several without cluttering the library.

### LIB-03 — Manual tags + explicit tagging rules

Status: Updated direction · Sources: P02

Users can add tags or define clear rules based on the source website, content type, or destination. Mark rule-added tags and make them editable. AI never writes tags. Suggested attributes (LIB-10) are a separate, labeled layer.

### LIB-04 — Multiple-copy / paste toolbar

Status: From notes · Sources: P01, P02

Keep the multi-image copy concept: a toolbar or gallery of copied items, with paste/reuse behavior. Do not reduce this to an ordinary single-item copy button without resolving its intended behavior.

### LIB-05 — Image-led grid with useful controls

Status: Design proposal

Provide a fast, responsive image grid with adjustable thumbnail size, a simple list option, and a compact sidebar. Preserve image proportions in the default gallery. Show dates, type, and source only where useful, and keep selection behavior predictable when filtering or changing the layout. Rev 11 (web): the layouts are grid, masonry, justified rows, list and film strip, each with a size, gap, names and sort the user keeps per view; saves are grouped lightly by date; each kind of item has one card style on Home (a cut-out plate for products, a notepad for notes, a placard for text and links, a countdown for auction lots, a glass caption for images); a card shows the start of the user's note and, after a long hover, the date it was saved. Rev 07: cards lead with their media and show only type-specific details (a quote with its attribution, color swatches, a price); the sync state shows when it is not plain "Saved". Card width has five density steps. Opening an item shows a large overlay over the dimmed grid with the item's media, its details and actions; the arrow keys move to the previous and next item and Escape closes it.

### LIB-06 — Inbox and quick organization

Status: Design proposal

Unfiled captures remain in Inbox until organized, archived, or deleted. Offer keyboard-friendly collection, favorite, tag, and trash actions, plus batch selection. Adding an item to another collection should not create confusing duplicates in the main library. Rev 11 (web): Inbox is Home's "Not in a collection" set; ⌘-click adds or removes an item from the selection and Shift-click selects a range in every layout; items are dragged onto a collection in the sidebar or on Home to add them, with Undo.

### LIB-07 — Text search, tags, and color filters

Status: Design proposal

Search saved titles, source websites and links, user notes, tags, article text, and available transcripts. Combine type, collection, date, and color filters. When offline, make clear whether results cover only content available on that device. No semantic AI search. Item and library chat (LIB-11) is a separate surface, not search. Rev 07: one search bar above the grid turns each term into a chip when the user presses Return; chips narrow together. Chips recognize types, `#tag`, `site:`, colors, `-exclusions`, quoted phrases and plain-language dates (“yesterday”, “last week”, “May 19”, “2 days ago”). A chip set can be saved as a search on that Mac. Rev 11 (web): the search field is a small field pinned at the top of the sidebar (⌘K or /) instead of a header on every page; results fill the main area; a search started inside a collection stays in it until the user widens it.

### LIB-08 — Inspector, batch edits, and reusable originals

Status: Design proposal

Open an image or item with its source, note, tags, dimensions/type, dates, and sync status. Edit common fields across a selected group. Copy or drag original files out and show progress when a file needs downloading. Keep the multi-copy shelf; clearly explain when the destination cannot accept several images at once.

### LIB-09 — Formatted notes and file previews

Status: Design proposal

Provide a straightforward note editor and image previews; PDF previews remain a proposed addition. Keep annotations beside the saved source and make original files available to reuse or export. Specialist design-file editing is outside this brief. Rev 11: on the web, notes are edited as notebooks (LIB-17).

### LIB-12 — Pinned strip and quick note

Status: User direction 2026-10-24 · Sources: user request

Pin items to a strip above the grid of All and Inbox, in an order the user chooses by dragging. Pins and their order are the same on every device. Pinned items stay in the grid too. The first cell of the grid is a quick-note field: typing starts a draft at once, Command-Return saves it as a note, and an unfinished draft comes back. Rev 11 (web): pins show on Home, under the collections; the quick-note field is a capture field above Home's grid and in collections, which also takes links and files (CAP-11).

### LIB-13 — Web library

Status: User direction 2026-10-26 · Sources: user request

Open the library in a browser tab, signed in with the same Google account, from any computer. It shows every item with its content, source, context and sync state, and offers the Mac library's browsing, search, organizing and note editing. Saving new content stays in the extension and the apps (Rev 11: the web also saves notes, links and files, CAP-11). Shopping and auction values show how fresh they are and are not refreshed from the web; the page says where refresh runs. Research reports are shown, labeled as opinions, and not requested from the web. The web library adds personal options on top: themes and density, alternate views (list, film strip, timeline) and a style per collection. Library-wide themes, density and views stay in that browser; collection pages (LIB-14, Rev 09) sync. Signing out removes the library from that computer. Rev 11: the web library is the main client and opens on Home: the collections as a side-scrolling strip of cards in their own looks, ending in All collections, then the saves in no collection, with a switch to everything (remembered), and filters for favorites and kinds of item. The sidebar holds the search, Home, Auctions (with a count of lots ending soon), the collections, then types, tags, saved searches and Trash; the selected collection's row takes on its look. Themes, layouts and the other personal settings now follow the user between browsers; settings that belong to one browser (offline copies, cache size) stay there. The library installs as an app with its own window.

### LIB-14 — Collection pages

Status: User direction 2026-11-07 · Sources: user request

A collection opens as a page the user arranges, in the web library. Rows of items come first, in the user's order, each with a header, an optional subtitle and a layout: one row, two rows, gallery, bento, film strip, masonry, list or stack. A row with more items than fit scrolls sideways. Items in no row are listed under the rows. Items move by dragging, inside a row, between rows and onto a whiteboard; the order is the same in every browser. The page can also hold text (titles, headings, body, quotes, callouts, lists, to-dos), dividers, links to subcollections, tabs and whiteboards (saved items, sticky notes, text, shapes, arrows and drawing). Its style comes from a gallery of styles or is set by hand: backdrop (color, gradient, pattern or a saved image), document and text color, cover image, separator style, font and page width. Edits can be undone. Pages sync between the user's browsers; the Mac and iPhone show the collection as before. Searching inside a collection shows the usual results. Rev 11: a page can also have an animated background (it moves slowly, pauses when not in view and stays still for people who reduce motion), a texture, a card style for each kind of item (such as polaroid, sticky note, postcard, placard, notepad, ticket), a caption style (plain, glass, placard, sticky note) and spacing; the collection's card on Home and its row in the sidebar take their look from the page. Rev 12: the cover can be a picture uploaded for the page alone, which is not a save; a parent's page can hold cards of its subcollections and their featured saves (LIB-18).

### LIB-15 — Website previews

Status: User direction 2026-11-07 · Sources: user request

A saved website shows what it looks like: a screenshot of the page taken when it was saved from the extension (labeled as a page screenshot), else the site's own preview image, else its logo on the site's color. It shows the site's name, logo and description; when the saved page does not state them they come from the site's homepage. Websites saved earlier or from other devices get the preview image, logo, name and description looked up for them, shopping and auction pages included (user direction 2026-11-08): for those only the page's own metadata is read (its preview image, title, description, site name, icons, theme color and structured name, brand and image), never a price, a bid, stock or an end time, which only the user's devices read. Nothing is looked up for a save that already has its picture, logo and description, and one page is looked up once for all its saves. The user's note is never shown as the description.

### LIB-16 — Stacks

Status: User direction 2026-11-08 · Sources: user request (resurf.so stacks)

A stack is a small pile of two or more saves shown as one tile, like grouped layers. Make one by dragging a card onto another or from a selection; add by dropping onto it; remove from its menu; rename it, turn it into a collection, unstack it (the items stay) or delete it with its items (to Trash, after a question). A stack with fewer than two items disappears and the item stays. It shows as one tile on Home, in the library and under a collection's rows when no search or filter is active; otherwise its items show one by one. Images saved from the same social post stack by themselves, named after the account. Stacks sync between the user's browsers; the Mac shows the items one by one and loses none.

### LIB-17 — Notes as notebooks

Status: User direction 2026-11-08 · Sources: user request

On the web a note opens as a notebook: a calm page with headings, lists, to-dos, quotes, dividers, links and text styles, typed shortcuts and a command menu, pasted or dropped pictures and small pencil sketches; it can fill the window. The note of any item can open the same way. The note stays Markdown that the Mac shows and edits; pictures and sketches appear there as references, text the user did not change is kept exactly, and a note edited on two devices keeps both versions.

### LIB-18 — Nested collections

Status: User direction 2026-11-08 · Sources: user request (feedback N2–N3)

Collections nest to any depth; every level works the same way. In the sidebar a subcollection sits indented under its parent, which folds open and closed (remembered); dragging a collection onto another nests it, dragging it out un-nests it, with Undo; a collection can never go inside itself or its own subcollections. Each collection keeps its own page, with a path of its parents above the title. A parent's page holds its own saves, cards of its subcollections that open their pages, and, unless the user turns it off, its subcollections' saves read down below its own, grouped by subcollection. Any save of a subcollection, at any depth, can be featured on an ancestor's page: it is the same save, not a copy and not added to the ancestor, shown with a small tag naming the collection it lives in. Removing it from the page leaves the save where it lives; it disappears from the page when the save leaves that subcollection or goes to Trash, and comes back if it returns. A collection's count includes its subcollections' saves, each once, everywhere it is shown. The Mac keeps every collection, save and membership.

**SCREEN STRUCTURE · LIBRARY P01–P02** — [View the layout in the HTML document](capture-extension-software-notes.html#library).

The sidebar and grid come from P02. Showing shopping/reading cards in the same grid and the shelf’s placement are interpretations, not approved layout decisions.

**Multi-copy needs a precise definition.** Is this a temporary clipboard shelf, a persistent gallery of copied images, a way to select several library images for pasting elsewhere, or all three? The notes establish the intent to reuse multiple images, but not the output format or destination behavior.

**One item, wherever you view it.** Opening an item from a board, shopping gallery, or reading view should show the same source, image, and notes. Editing it in one view should not leave a different, stale version elsewhere.

**Layout direction.** Mac: sidebar → visual library → optional right inspector. iPhone: collection switcher → two-column/adaptive grid → full-screen detail with a sheet for tags and notes. Keep image browsing central; do not devote a permanent column to an assistant. [Compare the source screenshots.](capture-extension-software-notes.html#references)

04 / SHOPPING & AUCTIONS

## Save the item—not just its URL

A saved purchase candidate should retain product context. Auctions add changing information and time-sensitive reminders.

[P04](capture-extension-software-notes.html#source-04 "Open handwritten source page 4") [P05](capture-extension-software-notes.html#source-05 "Open handwritten source page 5")

### SHOP-01 — Save item from the page

Status: From notes · Sources: P04

Provide a right-click **Save Item** action for a product or auction listing.

### SHOP-02 — Auction information

Status: From notes · Sources: P04

Capture or display **price/bid, time, distance, and ending information**. “Time” and “ending” are separate notes; their precise fields need definition.

### SHOP-03 — Keep related auction details with the item

Status: Updated direction · Sources: P04

When useful auction details appear on a related page, include the available context with the saved listing and retain its source. Do not navigate the user away or block saving because a value is missing. Mark unknown values and allow correction. The notebook's tentative AI suggestion is now the on-demand research report (SHOP-11); it never fills or corrects listing values.

### SHOP-04 — Refresh bids and time

Status: From notes · Sources: P04

Update bid and timing information periodically. The refresh schedule, supported sites, and behavior when an auction changes its end time are not defined.

### SHOP-05 — Set reminders

Status: From notes · Sources: P04

Let the user set reminders for saved auction items. The sketch does not choose a notification channel or a default lead time.

### SHOP-06 — Historical prices and comparable items

Status: From notes · Sources: P04

Historical prices, comparables, and category are desired details for Amazon items. Show them when available and explain missing or limited coverage. The way users compare products and distinguish variants remains a design decision; never imply a complete history when only a few observations exist.

### SHOP-07 — Curated item treatment

Status: User direction · Sources: P05, R05

Display saved products with a **catalog-style presentation**: remove the background, lightly clean up the cut-out, normalize framing and padding, and add a subtle grounded shadow. The library should feel like a curated catalog rather than raw seller listings. Preserve the **original image** alongside the **polished version**; presentation edits should not conceal damage or change the item’s actual shape or color. [R05](https://www.curated.supply/)

Rev 10: the cut-out runs in the web library, in the user's browser, while a library tab is open (on the graphics card where the browser offers it, else more slowly on the processor; a browser that cannot run it keeps the original). Items saved from the extension or the apps are cut out the next time a library tab is open, and every device then shows the polished version. Products and auction lots appear as catalog cards: the cut-out (or, until it exists, the original) contained on one plain plate, then brand and category, the name and the price (a lot: its house, current bid and time left). The user can switch an item back to its original, run the cut-out again and change its padding and shadow.

### SHOP-08 — Item detail preview

Status: From notes · Sources: P05

The hover sketch shows an image gallery plus **title, shop, price, and date saved**. Confirm whether hovering previews the item and clicking opens the full record.

### SHOP-09 — Compact auction badge

Status: From notes · Sources: P05

Represent a saved auction item in a compact badge with a **countdown** and a bid/price-like value. The exact fields, placement, and background treatment are not fully legible.

### Auction save → enrichment → tracking

| Step | Action | Expected behavior |
| --- | --- | --- |
| 1 | Save listing | Keep the chosen item and its source page. |
| 2 | Read context | Extract item details; look for related auction information when missing. |
| 3 | Review record | Show known fields; leave unavailable fields unresolved. |
| 4 | Track changes | Refresh bid / ending information and expose its freshness. |
| 5 | Remind | Use the user’s chosen reminder settings. |

Saving, parsing, periodic updates, and reminders are in P04. Saving before enrichment, review, and freshness labels are proposed reliability behavior.

**SCREEN STRUCTURE · ITEM DETAIL P05** — [View the layout in the HTML document](capture-extension-software-notes.html#shopping).

The sketch uses hover to reveal details. A keyboard/touch alternative is a proposed accessibility addition.

**Polished card, faithful item detail.** Use the cleaned image on a neutral backdrop with restrained text and a soft shadow. Keep the original photos and seller details a click or tap away. [Curated Supply reference [R05]](https://www.curated.supply/)

### Do not confuse these two histories

**Historical prices** means price information from before or beyond this app’s own checks. Your Amazon note requests this, but does not name a data source.

**Observed price/bid snapshots** would be values this app records during its own refreshes. Keeping them is a proposal; they should not be presented as a complete historical record.

**Missing details must not destroy the save.** Keep the basic listing with a link and available media, flag missing fields, and allow correction. Do not invent an auction ending time or bid when the source is unclear.

### What appears on an item

| View | Details to show | Design questions |
| --- | --- | --- |
| Product / item | Images, title, shop, price, currency, and date saved. | Which details belong on the card versus in the full item view? |
| Auction item | Price/bid, time remaining, ending time, distance, and reminders. | What does distance measure? How do changed end times affect reminders? |
| Amazon item | Available historical prices, comparables, and category. | Which variants are being compared? How should gaps in price history appear? |
| Curated gallery | Isolated product images, soft shadows, consistent framing, and concise details. | Cover-image choice, manual ordering, automatic versus manual cleanup, and hover behavior. |

05 / READING ARCHIVE

## Keep the content for later

The reading note extends beyond bookmarking: save a readable post, retain images, and turn video into text.

[P06](capture-extension-software-notes.html#source-06 "Open handwritten source page 6")

### READ-01 — Blog post / video → reading post

Status: From notes · Sources: P06

Offer a way to save a blog post or video as an entry in a reading-oriented view.

### READ-02 — Offline content and images

Status: From notes · Sources: P06

Keep saved article text and images readable offline after preparation finishes. Show whether a saved post is ready, still preparing, or incomplete. Supported reading sources remain a product-coverage decision.

### READ-03 — Video-to-text

Status: From notes · Sources: P06

Offer a text version of a saved video while keeping its source attached. Show when text is ready or unavailable. The transcript layout, timestamps, and editing controls remain design decisions; no summary or chat feature is implied.

| Content | Start | Preserve | Result |
| --- | --- | --- | --- |
| BLOG POST | Save source | Keep text + images | Offline reading entry |
| VIDEO | Save source | Text version | Text-based reading entry |

Reading flows from P06. Transcript layout and timestamps remain open design questions. Rev 13: a full video is kept, and available offline, when its file can be got; other videos keep their link and text (CAP-04).

**Proposed status distinction:** “Link saved,” “Preparing offline copy,” “Available offline,” and “Could not archive” should be different states. A bookmark is not automatically an offline article, and a transcript is not automatically a downloaded video.

**Reading is not summarization.** Preserve the article or video text, its source, images where relevant, and the user’s annotations. No automatic summaries, generated takeaways, or questions-to-library interface.

05A / RESEARCH & PLANNING

## Decide with a second opinion.

Rev 06 · user direction, 2026-10-16. The user loses items across carts and tabs, buys on gut feeling when an auction closes, and cannot compare a find with what they already saved or own. These features keep every candidate in one place and give a quick, honest second opinion. AI output here is a friend's opinion, not a source of truth: it is labeled, it shows its reasons, and it never silently changes a saved value.

### SHOP-10 — Auction tracker

Status: User direction 2026-10-16 · Sources: user request

Paste an auction catalog link to add the whole auction to a tracker. Read every lot on the device, sort the lots into categories, and show all tracked auctions in one simple view grouped by house. Show each auction's end time, pickup date and pickup distance, and how fresh the read is. Mark lots the user has seen, keep them for a second look, and hide junk such as linens, with a toggle to show it again. Flag lots worth adding to the wish list. When an auction ends, move it and its lots to an archive. Saving a lot to the library makes it a normal auction item.

### SHOP-11 — Research report

Status: User direction 2026-10-16 · Sources: user request

On request, give a short research report for an item or lot. It is a second glance, not a verdict: it commits to a best guess instead of hedging with wide ranges, and it lists the scores it is based on, each with a reason. Used and antique items: fit for our apartment, visual weight, scarcity and substitutes ("these are plentiful"), price against comparables, pickup logistics. New items: price now and history, cheaper elsewhere, trend, reseller risk, use of the budget. Essentials: effectiveness, generic substitutes, brand premium, review consensus from user reviews and forums, not the listing. Effort matches the price: a quick check by default, more only when a better deal is likely. A label (such as good, pass or rare) sits next to the item everywhere it appears; opening it shows the breakdown. Past purchases the user was glad of or regretted calibrate the scores.

### SHOP-12 — Priority list and budget

Status: User direction 2026-10-16 · Sources: user request

Set a budget per item. Rank candidates from several auctions in one tier list with a min and max bid per entry. The user and the assistant both edit the list; the assistant's changes are marked and can be set back. Entries leave the list when their auction ends. Rev 11 (web): the priority list is a view of Auctions ("All lots · Priority") rather than a page of its own, and stays editable there.

### SHOP-13 — Wish list

Status: User direction 2026-10-16 · Sources: user request

Keep things to watch for, separate from items to buy: an image with no link ("an etching like this") is enough. Add by paste or from the browser's context menu. Tracked lots that match a wish are flagged.

### SHOP-14 — Inventory and past purchases

Status: User direction 2026-10-16 · Sources: user request

Keep a simple list of what we already own and of past purchases with a glad or regret verdict. Research and chat use them ("you already have a lot of lamps").

### SHOP-15 — Ending-soon alerts on the web

Status: User direction 2026-11-08 · Sources: user request

The web library's Auctions view sorts open lots by their end and colors them more strongly as the end nears (within a day, an hour, ten minutes), with a live countdown; ended lots move to the bottom. The sidebar counts lots ending within a day. The web alerts the user 24 hours, 1 hour and 10 minutes before a saved lot ends (or only lots on the priority list, if the user chooses): in the open tab, and as a notification from that browser, also when no tab is open, once the user turns notifications on and allows them. Each alert comes once per lot, time and end time; a changed end time is a new alert. An end time read long ago says "as of" its time. These alerts are separate from the reminders the Mac and iPhone set (SHOP-05).

### LIB-10 — Suggested attributes

Status: User direction 2026-10-16 · Sources: user request

Suggest category, room, style, finish, color and visual weight for items and tracked lots; for rugs also round or not, size and pattern complexity. Show them as labeled suggestions, sort and filter by them, and let the user override each one. Suggestions never change tags, listing values or the user's overrides.

### LIB-11 — Item and library chat

Status: User direction 2026-10-16 · Sources: user request

Chat about one item or lot, about one auction (with its lots' conversations in summary), or about everything. Each item keeps its chat history, possibly in several sessions, and remembers the last conversation. Chat is not search: it never replaces the library's text search.

06 / DEVICES & GOOGLE SIGN-IN

## One account. The same library.

Sign in with Google and continue with the same saved content across Macs and iPhones. The product should fit each device rather than force desktop controls onto a phone.

### SYS-01 — Our own product

Status: User direction

A self-developed app and browser extension with our own design and library. Using it must not require a Resurf, Refern, or Curated Supply account.

### SYS-02 — Google sign-in

Status: User direction

Use the same Google account to open the same library on every device. Do not make Apple-account sign-in or Apple-account sync part of the required experience; different Apple accounts must not split the library.

### SYS-03 — Shared across Macs and iPhones

Status: User direction

Keep saved images, original and polished versions, links, notes, tags, collections, reading content, item details, and reminder settings consistent across devices. Other devices must still work when the Mac that first saved an item is turned off.

### SYS-04 — Work offline with clear availability

Status: Design proposal

Previously downloaded content remains usable offline. Preserve new saves and edits until they can sync. Show which files are available on this device and which still need a connection.

### SYS-05 — Private library, export, and recovery

Status: Design proposal

Keep Google accounts separate. Let the user take their original files and saved context out of the library, recover items from Trash, and understand what signing out or deleting the account will remove. Never discard unsynced work without a warning.

### The experience on each surface

| Surface | What the user can do | Interaction boundary |
| --- | --- | --- |
| Mac app | Browse, search, organize, inspect, edit notes, import, export, copy/drag images, and capture from the menu bar or a global shortcut. | The browser does not need to be open for Mac-wide capture. |
| Browser extension | Hover-save images, right-click to save, bookmark a page, choose several page images, and add optional context. | Stay on the current page. Explain site-specific access or capture limits and allow hover-save to be disabled. |
| iPhone app + share sheet | Save shared links, images, text, and files; browse and edit the same library; keep chosen content available offline. | Use touch-friendly controls and clear save feedback. Content must be explicitly shared from the source app. |
| iPad — optional adaptation | Use the same library with a roomier grid and detail view. | A compatible design direction, not a requirement to add new features to this brief. |

| Step | Action | Expected behavior |
| --- | --- | --- |
| 1 | Sign in | Choose the Google account used for this library. |
| 2 | See the library | Return to existing saves, notes, and collections. |
| 3 | Save or edit | Use the controls suited to this device. |
| 4 | Continue elsewhere | Open another signed-in device and find the same content. |

The account determines which library you see. One particular Mac must never need to stay on for the others to work.

**Permissions and interruptions.** Explain why capture or notifications need permission at the moment the user chooses that feature. When access is denied, show what did not happen and a clear way to retry; never show a false success.

07 / SYNC & OFFLINE

## Make the status understandable.

The user should know what was saved, what is available elsewhere, and what will work without a connection. These are expected behaviors, not instructions for how sync is built.

| Step | Action | Expected behavior |
| --- | --- | --- |
| 1 | Save | Capture the item and show immediate confirmation when it is safely kept. |
| 2 | Use it here | Open the saved content on this device without waiting to organize it. |
| 3 | See progress | Show waiting, syncing, or an action needed—not an unexplained spinner. |
| 4 | Continue elsewhere | Show the same item on another device, with a clear state if its image is still arriving. |

A visible title is not enough: the user must be able to access the saved image or reading content, or see why it is not ready yet.

| Status shown | What the user can expect | Do not imply |
| --- | --- | --- |
| Saved on this device | The confirmed capture is kept here and survives closing and reopening the app. | That the item is already available on another device. |
| Waiting to sync | The item is kept; a connection or sign-in is needed before it can appear elsewhere. | That the capture was lost. |
| Syncing | The save is being made available on other devices; show progress when useful. | That every image is ready just because the title is visible. |
| Synced | The item and its saved content can be accessed from the same account on another connected device. | That every device already has an offline copy. |
| Available offline here | The required content is ready to use without a connection on this device. | That a text transcript also includes the full video. |
| Needs attention | Something did not finish. Explain the problem and offer Retry or the relevant fix. | That content should be silently removed or replaced. |

### Edits, duplicates, and deletion

| Situation | Expected behavior |
| --- | --- |
| Retrying the same failed save | Finish the original save without adding duplicate cards. |
| Intentionally saving the same image again | Let the user keep a separate save when it has a different source or note. Repeated content should not erase that context. |
| Different details edited on different devices | Retain both changes where they do not disagree. |
| The same note edited offline on two devices | Preserve both versions and show a clear choice to keep one or combine them. Never silently discard one version. |
| Tags or collections changed on several devices | Show a consistent result across views. Conflicting choices must not make an item or its notes disappear. |
| An item deleted while another device is offline | The old device must not automatically bring it back after reconnecting. Restoring from Trash is a deliberate action. |
| A connection drops during an image save | Keep the confirmed capture and let the user retry without reselecting the original image. |
| Signing out or switching Google accounts | Warn about unsynced work. Keep it with the original account, never mix it into the next account, and explain any choice to remove downloaded content. |

### Offline, privacy, and recovery

| Area | Design direction |
| --- | --- |
| Mac offline library | Keep newly captured images available here. Offer a way to keep chosen items or collections available offline. |
| iPhone offline library | Let the user choose what stays available offline. Show preparation progress and completion for an item or collection. |
| An item is not downloaded | A thumbnail alone must not imply that the original image or full reading content is available offline. |
| Sign-in needs renewal | Ask the user to sign in again without clearing downloaded content or pending edits. |
| Sync has not caught up | Keep waiting or last-updated information visible. Returning to the app should make it clear what still needs attention. |
| Separate accounts | A different Google account opens a different private library, including in search, previews, and exports. |
| Export | Export original images and files with their notes, sources, tags, and collection context in reusable formats. |
| Trash and recovery | Show deleted items, explain how long recovery is available, and make permanent deletion explicit. The recovery period remains a design decision. |

08 / BEHAVIOR CHECKS

## What the experience should do.

These scenarios describe expected results, not completed tests. The central requirement is a save on one Mac appearing with its actual content on another Mac and an iPhone signed into the same Google account.

| Scenario / coverage | User action | Expected result |
| --- | --- | --- |
| **TEST-01** CAP-01–03 · LIB-01–02 | Save a page to Apartment and attach a note. | The chosen collection contains the saved page with its source and note intact. |
| **TEST-02** CAP-04 / 06 | Draw a snip, release, add a caption, and save. | The saved image matches the chosen region and retains the caption; it is not replaced by the whole page. |
| **TEST-03** CAP-05 | Open a quick note beside a page; try Save and Cancel. | The page stays visible. Save adds the note; Cancel does not create a saved note. |
| **TEST-04** LIB-03 | Add a manual tag and apply an explicit source/type rule. | Tags show whether the user or a rule added them, remain editable, and appear consistently on other devices. |
| **TEST-05** LIB-04 | Select several images for the copy/paste shelf. | The selected items and chosen order remain clear. The agreed reuse action uses those images, not just the last one. |
| **TEST-06** SHOP-01–03 / 08 | Save an auction listing with some details missing. | Keep the item and available context. Unknown details are visibly missing, not invented; correction is possible. |
| **TEST-07** SHOP-04–05 / 09 | A tracked listing changes its bid or ending time. | Show the latest known value and its freshness. The reminder follows the chosen changed-ending-time behavior. |
| **TEST-08** SHOP-06 | Open a saved Amazon item without price history or comparables. | The item is still saved. Missing coverage is explained; the app’s own observations are not presented as a complete history. |
| **TEST-09** SHOP-07–08 | Open a cleaned product in the gallery and item detail. | The card uses the isolated item, consistent framing, and soft shadow. The original photo and source remain accessible. |
| **TEST-10** READ-01–02 | Save an article, finish offline preparation, and disconnect. | The article text and saved images remain readable. Incomplete captures are not labeled ready. |
| **TEST-11** READ-01 / 03 | Save a video and request its text version. | Keep the source with the resulting text. If text is unavailable, explain that without deleting the saved video link. |
| **TEST-12** SYS-02–03 | Use the same Google account on two Macs and an iPhone, with different Apple accounts. | The same items, original and polished images, notes, tags, and collections appear. Turn the first Mac off; the other devices still work. |
| **TEST-13** CAP-07 | Hover-save an image without leaving the page. | Save the selected image and available source. Show saved, waiting, or retry feedback without navigating away. |
| **TEST-14** CAP-08 | Choose three images from a page with many images. | Only those three are saved. Show an individual outcome if any one cannot be captured. |
| **TEST-15** CAP-09 | Close the browser and invoke capture while another Mac app is open. | Selection, preview, note, and save work while our Mac app is running. Denied permission or shortcut conflicts get a useful message. |
| **TEST-16** CAP-10 / SYS-04 | Save from the iPhone share sheet, close it, and lose connectivity. | A confirmed save is still there when the app reopens; it reaches the other devices after syncing can finish. |
| **TEST-17** SYS-03–04 | Save an image offline, reopen the app, and reconnect. | Keep one saved item and its image; do not require the user to save it again or create duplicates. |
| **TEST-18** SYS-03–04 | Edit the same note offline on two devices, then reconnect. | Both versions survive with a clear way to choose or combine them. |
| **TEST-19** SYS-03–05 | Delete an item while another device is offline, then reconnect that device. | The deleted item does not reappear automatically. An explicit Restore action is needed to bring it back. |
| **TEST-20** SYS-02 / SYS-05 | Switch from one Google account to another. | Only the second account’s library appears. Search, previews, exports, and pending work do not mix the two libraries. |
| **TEST-21** SYS-04 / READ-02 | Make an article or collection available offline on iPhone, then use airplane mode. | Prepared content opens normally. Anything not downloaded is clearly marked as needing a connection. |
| **TEST-22** LIB-03 / LIB-07 / exclusions | Review saving, search, reading, settings, research and chat screens. | AI output is labeled as a suggestion or opinion, appears only on the user's action or when a tracked auction is read, and is stored apart from observed and user values. No Pinterest import, “ask your library” or semantic AI search appears. |
| **TEST-23** SYS-05 / LIB-08 | Export a collection and inspect what can be reused. | Original files, notes, source links, tags, and collection context are included; polished thumbnails do not replace originals. |
| **TEST-24** SYS-02 / SYS-04 | A sign-in expires with pending work; sign into the same account again. | Keep the work and continue syncing. Choosing a different account does not move the pending work into it. |
| **TEST-25** SYS-03 / SHOP-04–05 | An auction reminder becomes due while several devices are signed in. | Notify the chosen devices according to the user’s settings, without unintended repeated notifications. |
| **TEST-26** SYS-03–04 | Interrupt sync while another device can see the title but not the image yet. | Show that the image is still arriving. Retrying finishes the same item; no empty card is falsely presented as complete. |
| **TEST-27** SHOP-10 | Paste an auction catalog link, let it read, then come back after the auction ends. | Every lot appears under its house with pickup date, distance and how fresh the read is. Seen marks sync to the other devices. Junk is hidden but one click shows it. After the end the auction moves to the archive. |
| **TEST-28** SHOP-11 | Request a research report for an auction lot and for a new product. | The label shows next to the item everywhere it appears. Opening it shows every score with its reason, the summary and the sources. The report says it is an opinion. |
| **TEST-29** SHOP-12 | Rank lots from several auctions in the priority list; let the assistant change one entry. | Tiers, order and min/max bids sync. The assistant's change is marked and can be set back. Entries of an ended auction leave the list. |
| **TEST-30** LIB-11 | Chat about a lot, close it, and open the auction's chat the next day. | The lot's chat history is there. The auction chat knows the earlier conversation in summary. |
| **TEST-31** SHOP-13 | Paste an image with no link into the wish list. | It is saved as a wish item, separate from items to buy, and tracked lots that match it are flagged. |
| **TEST-32** LIB-10 / SHOP-14 | Change a suggested attribute, then ask for new suggestions. | The user's value stays. Tags and listing values are never changed by AI. |
| **TEST-33** LIB-07 / LIB-12 | Pin three items on one Mac, reorder them on another, and search with a type chip and a date chip. | Both Macs show the same pins in the same order. The search shows only items of that type saved in that period, and saved searches stay on the Mac that saved them. |
| **TEST-34** LIB-13 / SYS-03 | Sign in to the web library in Firefox on a computer without the app, tag and pin an item, edit a note, then open the Mac library. | The web shows the same items and counts as the Mac. The tag, pin and note reach the Mac; a note edited on both keeps both versions. Listing values show their freshness and offer no refresh. After Sign Out the library is gone from that browser. |
| **TEST-35** LIB-14 / SYS-03 | In one browser, make two rows in a collection, drag items into them and reorder them, add a heading, a divider and a whiteboard, and pick a style; meanwhile in another browser move a different item. | Both browsers show the same rows, order, text and style, and both moves survive. Deleting a row puts its items back under the rows. Undo reverses the last change. |
| **TEST-36** LIB-15 / CAP-03 | Bookmark a page that is not a homepage from Firefox; open it in the web library. Then look at a bookmark saved earlier from the Mac. | The new bookmark shows its page screenshot, labeled, with the site's logo, name and description. The earlier one gets its preview image, logo, name and description, unless it is a shopping or auction site. |
| **TEST-37** SHOP-07 / LIB-13 | Save a few products from different shops and an auction lot; open the web library in Firefox and leave it open. | Each card shows its item cut out, centred on the same plain plate, with brand · category, name and price (a lot: house, current bid, time left). The original photo is one press away and "Use original" brings it back on the card; colors and shape of the item are unchanged. Another device shows the same cut-outs after sync. A photo the model cannot isolate keeps its original and says so. |
| **TEST-38** LIB-13 / LIB-05 / LIB-07 / LIB-12 | Open the web library on a computer with several collections, saves in and out of collections, and pins; search from the sidebar, from Home and inside a collection; change the layout and size; open an old `#/inbox` link. | Home shows the collections first, each card in its collection's look, then the saves in no collection grouped lightly by date; the switch shows everything and is remembered. Searches show results in the main area, scoped to the collection when started there. Each view keeps its own layout. The old link opens Home. Clicking Saver returns to Home. |
| **TEST-39** SHOP-15 / SHOP-12 / SHOP-10 | Save three auction lots ending in about 25 hours, 70 minutes and 12 minutes, rank one; turn on notifications in the web library, close the tab, then let the times pass; reopen. | Lots are sorted by end, colored by how near it is, with the ended one at the bottom. Each lot alerts at 24 h, 1 h and 10 min once, also with the tab closed; nothing alerts twice in one browser; the priority filter shows the ranked lot and edits work there. Denying permission says what will not happen and how to allow it. |
| **TEST-40** LIB-16 / SYS-03 | In one browser stack three images by dragging, rename the stack, then unstack one; in another browser open the stack; save two images from one social post with the extension; open the Mac library. | Both browsers show the same stack, name and order; one item left alone is no longer a stack. The two post images form one stack named after the account. Searching shows the items one by one. The Mac shows every item and loses none. |
| **TEST-41** LIB-17 / LIB-09 / SYS-03 | Open a note written on the Mac in the web library, add a heading, a to-do, a pasted picture and a sketch; edit the same note's text on the Mac meanwhile. | The web shows the note as a notebook; lines the user did not touch are unchanged on the Mac; the Mac shows the picture and sketch as references; both edits are kept as versions to choose or combine; the picture and sketch still show on the web. |
| **TEST-42** CAP-11 / LIB-13 | On Home and inside a collection of the web library, paste a link, drop two image files and a PDF, and type a quick note and save it; go offline and drop another image. | Each save appears at once where it was made, saved by the web; the link gets its website preview; the images and file open with their originals on another device after sync; the offline drop is kept and syncs later; nothing claims to be saved before it is. |
| **TEST-43** LIB-14 / SYS-03 | Give a collection an animated background, a texture, polaroid image cards, sticky-note notes and glass captions; open it in another browser and with reduced motion; look at Home and the sidebar. | Both browsers show the same look; the background moves slowly, stops when hidden and is still with reduced motion or without graphics support; the collection's Home card and selected sidebar row show its look; Home itself keeps its single style. |
| **TEST-44** LIB-13 / SYS-03 | Change the theme, accent and Home layout in one browser; open the library in a second browser and install it as an app; then edit a reminder default on the Mac. | The second browser shows the same theme, accent and layout; offline settings stay per browser; the installed app opens in its own window; the Mac's change and the web settings both survive. |
| **TEST-45** LIB-18 / LIB-14 / SYS-03 | Nest Bathroom under Apartment and Sink under Bathroom by dragging in the sidebar, then undo and redo it; add a card of Bathroom to Apartment's page; feature a Sink save on Apartment's page in a "Purchase list" row; remove it from the page; move the save to Trash and restore it; upload a cover for Apartment from a file; open a second browser and the Mac library. | The sidebar shows the three levels indented and folds them; each collection opens its own page with its path; Apartment's page shows Bathroom's card and its saves grouped under Bathroom; the featured save is the same item, tagged "Sink", and removing it from the page leaves it in Sink; it hides while in Trash and returns on restore; the uploaded cover is not a save; counts on Home and the sidebar agree; the second browser shows the same; the Mac loses no collection, save or membership. |
| **TEST-46** CAP-04 / READ-03 / LIB-13 | Save a video file from a page with the context menu and with hover-save, a YouTube video, and a video file over 200 MB; drop a video file into the web library; hover each card, open each one, then open the Mac library. | The page's video and the dropped file are kept with a poster and play in the library's player, also before their upload finishes; the YouTube video is a link with its poster that plays in its embedded player; the large one is saved as a link and says why; hover plays a muted preview, not on touch or with reduced motion; a kept video's text comes from its file; nothing says Saved before the bytes are stored; the Mac shows each item with its poster. |

09 / OPEN DESIGN QUESTIONS

## Only the product choices still open.

These questions concern what the user sees and can do. Self-developed software, Google sign-in, multi-Mac/iPhone sync, polished item cards, the Pinterest exclusion and the Rev 06 rule for AI output are already established.

### DEC-01 — Browser support and device layouts

Which everyday browser should the extension support first? Which Mac/iPhone layouts and interactions should be reviewed first? Is an iPad layout needed?

Mac, iPhone, Google sign-in, and Mac-wide capture are already required.

### DEC-02 — Offline controls and recovery

Should users keep individual items, whole collections, or the entire library offline? What should the storage-management screen show? How long should Trash retain deleted items?

Keep availability clear; do not treat every thumbnail as an offline original.

### DEC-03 — Collections and shopping views

Are boards and collections the same concept? Can an item appear in several? Should the shopping view have favorites or a purchased label?

Receipt and order tracking are not included unless explicitly added.

### DEC-04 — Multiple-copy shelf

Should the shelf hold selected library images, explicit pasted captures, or both? Should it remain between sessions? Which copy, drag, paste, and export actions are needed?

Keep multi-image reuse; do not silently reduce it to a single-item clipboard.

### DEC-05 — Shortcut defaults and save feedback

Choose default quick-capture and snip shortcuts, with remapping. Decide where confirmation, destination selection, and optional notes appear.

Capture outside the browser is settled; the exact keys and panel placement are not.

### DEC-06 — Supported shopping and auction sites

Which sites should saving recognize first? Which details must appear, and how should users fill in or correct missing information?

Missing details must not block saving the item.

### DEC-07 — Auction reminders, timing, and distance

Choose reminder lead times and notification devices. Decide what happens when an auction end time changes, and whether distance means pickup distance or something else.

Show when bid and timing information was last updated; avoid unintended duplicate reminders.

### DEC-08 — Price comparison presentation

Which histories or comparisons are useful? How should exact matches, variants, and alternative products be distinguished? How should limited coverage appear?

A few observations from this app are not a complete market history.

### DEC-09 — Polished item controls

Should cleanup happen automatically or on request? Choose backdrop, padding, shadow strength, cover-image selection, and adjustment controls. Decide which details belong on the card and which appear on hover or tap.

Background removal, a polished catalog look, and access to the original photo are already the direction.

### DEC-10 — Reading and transcript layout

Decide which article/video sources matter and how transcript timestamps and annotations should appear. Are PDF annotations needed or only previews? Rev 13: full videos are kept when their file can be got, else their link and text (CAP-04).

Reading and transcripts are included; article summaries are not.

### DEC-11 — Research and chat runtime

Which model runs research, tagging and chat, where it runs, and what monthly spend cap applies? How deep may a report go for a given price?

AI output stays a labeled opinion that never silently changes saved values; Pinterest import stays excluded.

10 / SOURCE NOTEBOOK

## Trace each requirement back to a sketch

Six original notebook pages support these design notes. The cleaned notes below focus on functions and interactions; the drawings remain unchanged. Current user direction takes priority over tentative ideas in the sketches.

### P01 — Capture, ingestion & reuse

[View original handwritten page in the HTML document](capture-extension-software-notes.html#source-01)

#### Cleaned transcription

- Right-click actions: save later; add to image boards; save item.
- Images: snip a region and save the image.
- Program: view all saved images / notes.
- Toolbar for multiple copied images / copies.
- Ingestion: “Save for…” with an Apartment dropdown; save for later; clip image; ideas / to-dos / etc.

**Reading / scope caution**

The exact behavior of the multiple-copy toolbar is not specified. “Ideas / to-dos” appears to describe destinations or categories, not a complete task-management feature.

### P02 — Paste, auto-tags & library

[View original handwritten page in the HTML document](capture-extension-software-notes.html#source-02)

#### Cleaned transcription

- A row of small items is labeled “Paste.” A nearby gallery/note annotation is partly cut off.
- Auto-tag; image / notes.
- Library of: quick notes, bookmarks, links, images, ideas.
- A simple library sketch has a left sidebar and a grid of saved items.

**Reading / scope caution**

The upper gallery/note annotation is incomplete. The current direction keeps manual tags and explicit user rules, not AI-generated tagging.

### P03 — Bookmark, quick note & snip interactions

[View original handwritten page in the HTML document](capture-extension-software-notes.html#source-03)

#### Cleaned transcription

- Easily save websites with a left-click action.
- Bookmark page; add note.
- New note command: the shortcut appears to read “Cmd + N.”
- New-note panel at the right side of the current page; Save / Cancel.
- A second shortcut appears to read “Cmd + 4.”
- Clipping sketch: crosshair; press; hold / drag a rectangle; release; add caption; save. A note can be added to the clip.

**Reading / scope caution**

The handwritten shortcuts are tentative, not approved key bindings. Current direction now requires Mac-wide capture, not just browser-only clipping.

### P04 — Items, auctions & Amazon

[View original handwritten page in the HTML document](capture-extension-software-notes.html#source-04)

#### Cleaned transcription

- Auctions: prices; time; distance; ending.
- Amazon: historic prices; comparables; category.
- Right-click → Save Item.
- For an auction item, related information may be on a previous or parent auction page rather than the item page.
- Update bid / time periodically.
- Add the ability to set reminders.

**Reading / scope caution**

The related page, refresh timing, distance meaning, and reminder presentation need definition. The drawing’s tentative AI suggestion is excluded from the current design.

### P05 — Curated product gallery & auction badge

[View original handwritten page in the HTML document](capture-extension-software-notes.html#source-05)

#### Cleaned transcription

- Remove background.
- Add to a curated list, like a referenced shop.
- A shop-like grid of isolated products with names / prices.
- “On hover” points to an item-detail panel with an image gallery, title, shop, price, and date saved.
- A compact auction item / countdown badge is sketched, apparently including time and a bid or price.

**Reading / scope caution**

The shop-like visual direction is now clarified by Curated Supply [R05](https://www.curated.supply/) . Some small numbers and badge labels remain ambiguous; the distinction between hover preview and full detail is still a design question.

### P06 — Reading archive & video-to-text

[View original handwritten page in the HTML document](capture-extension-software-notes.html#source-06)

#### Cleaned transcription

- Save a blog post / video as a reading post.
- Save it offline; parse images.
- Video to text.

**Reading / scope caution**

Offline reading and video-to-text are explicit. How timestamps and transcripts should appear remains an open question. Rev 13: the full video is kept when its file can be got.

**Source coverage:** P01 capture / ingestion · P02 library / tags · P03 notes / clipping · P04 commerce / auctions · P05 curated gallery · P06 reading.

11 / REFERENCE SOURCES

## Visual and interaction sources.

The supplied product sites are references for the experience and appearance. Their screenshots illustrate the design discussion; they are not screens or assets of our app.

### R01 — [Resurf — product site ↗](https://resurf.so/)

Reference for the mixed library, Inbox, reader, and note editor. Source of the Resurf screenshots; assistant and AI features are excluded.

### R02 — [Refern — product site ↗](https://www.refern.app/)

Reference for image-first browsing, visual filtering, and reusing saved images. Source of the Refern screenshots.

### R03 — [Refern — features ↗](https://www.refern.app/features)

Reference for global-shortcut capture, tag/color filters, and image reuse. Its complete feature list is not adopted.

### R04 — [Refern Clipper — publisher listing ↗](https://chromewebstore.google.com/detail/refern-clipper/mablbmamdddclilcclgnphikfdcmjmna)

Reference for hover-save and a batch-image picker. Pinterest importing is excluded.

### R05 — [Curated Supply — catalog reference ↗](https://www.curated.supply/)

Visual reference for our saved-item gallery. The requested treatment is a clean cut-out, light cleanup, consistent framing, and a subtle shadow, with concise item details.
