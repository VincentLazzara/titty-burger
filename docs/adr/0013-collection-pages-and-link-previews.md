# ADR-0013 — Collection pages, link previews and living cards

Status: Confirmed 2026-11-07 (user direction, spec Rev 09: LIB-14, LIB-15, CAP-03 amended)

## Context
The user, on the web library (2026-11-07):
- A note cannot be added in the in-page "Saved" card after saving an image; it can after saving the page as an item.
- Saved websites look "very bare, very bleh": they should show what the website looks like, its name and search description (from its homepage when the saved page lacks them) and its logo.
- Items in a collection should be reorderable by dragging, like Bleep ("Put your items into dedicated rooms. Drag to order them however you want"), with Bleep's card quality.
- Collections should be customizable like Craft (craft.do): style gallery, backdrop, document and text color, cover, separator style, fonts, wide page; text formatting; tabs, separators, whiteboards; "a Notion editor inside it".
- In a collection the month grouping ("Roll 1 · November 2026") is useless. Rows instead: arranged by the user, pinned to the top, with a header, a subtitle and a layout (one row, two rows, gallery, bento, film strip, ...); a row with many items scrolls sideways; items in no row are listed under the rows.
- Cards do not react to hover; the whole UI should be reactive.

Studied 2026-11-07: Bleep (bleep.is sorting clip and app demo: uniform rounded tiles, the dragged card lifts and the others slide into place; link cards show the site's image on an inset panel, then title, domain, two lines of description and the room). Craft (the user's signed-in space: right rail with Insert / Format / Style / Info; Style: style gallery, backdrop none / color / gradient / image with Immersive or Faded and Blur, document color, text color, cover image, separator style, font Default / Serif / Mono / Rounded, wide page; collections with view tabs Table / Gallery / Kanban, card size, preview fill or fit; a "•••" button on card hover).

Findings in the code:
- The HUD's note box lives in a shadow root on `<html>`. Pages with a modal image viewer (Amazon's) trap focus and keys, so typing never reaches the box and "Save note" sends nothing (`hud.ts` drops an empty body silently). A note saved during an image upload also waits until the upload ends (`service.ts` `syncAgain`).
- Bookmarks and links capture only the URL and the tab title. Nothing stores a description, site name, logo or screenshot.
- `item_collections` is a create-only observed-remove set, so it cannot carry an order. There is no order inside a collection; collection styles are per browser (`saver-web-prefs-<uid>`).
- The Mac drops unknown tables and columns without error (`RowCodec.save`, Codable), and `AssetRole` is an open enum.

## Decision

### 1. The image note
- The HUD stops keyboard, input and pointer events from leaving its shadow root, and keeps focus from being pulled out by page focus traps while it holds focus (capture-phase `focusin`/`focusout` guards on `window` while the card is open). When a modal `<dialog>` is open the card is mounted inside it.
- An empty note shows "Type a note first" instead of doing nothing.
- A note saved while an upload runs is pushed while the upload runs, not after it: each new outbox op (`Store.onAppend`, after its transaction commits) and each TUS PATCH (`BlobStore.beforeChunk`; a small image has only one) starts a push inside the upload's locked section, one at a time. A push that fails is tried again before the next blob, and a full resync the server asks for runs in the same chain, so it never runs beside a push.

### 2. Link previews (LIB-15, CAP-03)
**Capture (extension, device-side, so listing sites are fine):** saving a page (popup bookmark, "Save for later", "Save for reading") reads the page head in the tab: title, description (`description`, `og:description`, `twitter:description`), site name (`og:site_name`, `application-name`, manifest `name`), theme color, canonical URL, preview images (`og:image`, `twitter:image`) and icons (`apple-touch-icon`, `icon` links with sizes, the web manifest's icons, `/favicon.ico`). When the page is not the site's homepage and lacks a site name, description or icon, the homepage is fetched (the `activeTab` grant covers the origin) and parsed for the missing fields. The item is created first with what the head gave at once; images arrive after, as for any save.
- A **page screenshot** of the visible tab is taken when the user saves a page (`captureVisibleTab`, JPEG, at most 1600 px wide) and stored with role `screenshot`; the UI labels it "Page screenshot". An option turns it off ("Take a screenshot when I save a page", default on). This replaces, for page saves only, the old rule that a screenshot is offered and never taken automatically: the user asked for it, and it is never presented as a saved image.
- The preview image is stored with the new role `preview`, the chosen icon with the new role `icon`. Cover: the screenshot, else the preview image.
- "Save link for later" (a link on the page, not the page) asks the `link-preview` Edge Function for the target's metadata (the extension cannot read other origins).

**Storage:** migration `0023_link_previews.sql`:
- `items.source_description` (≤ 1000 chars), `items.source_site_name` (≤ 200), `items.source_theme_color` (`#rrggbb`), `items.preview_checked_at` (timestamptz: when previews were last looked up, so no device asks again). All client-writable, last-writer-wins.
- `assets.role` gains `preview` and `icon`.

**Backfill and other devices:** Edge Function `link-preview` (user JWT, CORS for the site's origin and localhost): fetches a page under the server fetch policy (`fetch-url/policy.ts`, so listing and shopping sites are refused), parses the head, falls back to the homepage, fetches the preview image and the icon into the caller's Storage prefix as `fetch-url` does, and returns metadata plus asset metadata. The caller writes the asset rows and item fields through the engine. The web library runs a small queue (two at a time, newest first, only while it holds the tab lock) over bookmarks, links, articles and videos with no `preview_checked_at`, skipping refused domains (the shared fetch-policy fixture); the overlay has "Refresh preview". Old saves get the preview image, icon, name and description, not a screenshot. The extension also fills previews for saved links on hosts it already has permission for; a page it cannot reach is tried again 1 h later, then 2 h after that, and after 3 failures the item gets `preview_checked_at` (the try count is kept on that device, not synced).

**Display:** link cards follow Bleep: an inset panel with the screenshot (top-aligned) or preview image, else the logo on the site's theme color; then the logo and site name, the title (two lines) and the description (two lines). The overlay shows the screenshot in a browser frame with the address bar, then the site's identity, description and "Open the source". The user's note is never shown as the description.

### 3. Collection pages (LIB-14)
A collection opens as a **page**: an optional cover and backdrop, the collection's name (editable), tabs, then blocks in the user's order: **rows** of items, **text**, **dividers**, **links to subcollections** and **whiteboards**; under them the items in no row ("Everything else"). Everything syncs between the user's browsers. The Mac keeps showing collections as today (it ignores the new tables) until it learns pages.

**Storage:** migration `0024_collection_pages.sql`, two tables:
- `page_blocks` — `collection_id` (create), `parent_id` (write; null for top-level blocks, else a tab, board or other container block; no foreign key, a missing parent shows its children at the top level), `kind` (create: `page`, `tab`, `row`, `text`, `divider`, `link`, `board`, `node`), `sort_key` (write; fractional key among siblings), `block_props` (write; a **map field**, merged per key; named so that map field names stay unique across entities, since clients match map fields by name). One `page` block per collection holds the page style; its id is uuidv5(`NS_COLLECTION_PAGE`, `<collection_id>`), so two browsers create the same row. Board elements are `node` blocks under their board, so two devices moving different elements both win.
- `collection_places` — where an item sits in a collection's page: id uuidv5(`NS_COLLECTION_PLACE`, `<collection_id>:<item_id>`), `collection_id`, `item_id` (create), `block_id` (write; a row, or null for "Everything else"), `sort_key` (write). It stays when its item is purged (migration `0025_collection_places_purge.sql`, review of 2026-11-07): a Mac build from before pages applies a purge of any entity as `DELETE FROM <entity>`, has no `collection_places` table and would stop pulling, so the server logs no purge of either table in normal use; clients ignore a place whose item is gone. A place whose block is gone or whose item left the collection is ignored, so deleting a row returns its items to "Everything else" without writing a place.
- Ordering inside a container: keyed places by key (ties by item id); items without a key come first, newest first. A move computes its key from the order the user sees (not every live row), and renumbers the container with `spread()` when keys tie or grow past 64 characters.
- Both tables follow 0018/0019: RLS select-own, `entity_spec` (`page_blocks`: create `[collection_id, parent_id, kind, sort_key, block_props]`, write `[parent_id, sort_key, block_props]`; `collection_places`: create `[collection_id, item_id, block_id, sort_key]`, write `[block_id, sort_key]`, item key `item_id`), `pull_entities` after collections and items, `map_fields` for `block_props`, `purge_item` (0024 purged places with their item; 0025 takes that back), `account_tables` (collections are hard-deleted only with the account, so a deleted collection keeps its page rows as it keeps its memberships). `block_props` is a JSON object of at most 64 KiB.

**Block props (validated on read, unknown keys kept and ignored):**
- `page`: `backdrop` (`{kind: none|color|gradient|image|pattern, value, mode: immersive|faded, blur}`; an image backdrop names a library item), `doc_color`, `text_color`, `accent`, `cover` (item id), `cover_height`, `font` (`default|serif|mono|rounded`), `separator` (`line|dots|wave|ornament|space`), `wide` (bool), `card_style`, `preset` (style gallery id), `rest_layout`, `rest_size`, `rest_title`.
- `tab`: `name`, `icon`.
- `row`: `title`, `subtitle`, `layout` (`row` one line, `rows2` two lines, `grid` gallery, `bento`, `film` film strip, `masonry`, `list`, `stack`), `size` (0–4), `captions` (bool), `aspect` (`natural|square|portrait|landscape`), `rule` (search chips: a smart row fills itself with the collection's items matching them; manual places still order it).
- `text`: `style` (`title|subtitle|heading|strong|body|caption|quote|callout|todo|bullet|number`), `doc` (ProseMirror JSON of one block: text with marks bold, italic, strike, code, link, highlight, color), `checked`, `align`, `color`, `emoji` (callout).
- `divider`: `style` (falls back to the page's separator style).
- `link`: `collection` (a subcollection id).
- `board`: `title`, `height`, `view` (`{x, y, zoom}` last view, per board).
- `node`: `el` (one Excalidraw element as JSON; `customData.item` names a library item).

**Editing (web):** `web/src/core/page/` holds the model (pure: blocks and places to a page tree, per-container order), the editor (every change through `Account.write`/`delete`, with an undo stack of inverse writes: ⌘Z, ⇧⌘Z), the style presets and the row layouts. `web/src/ui/page/` renders it:
- **Rows:** a header (title, subtitle, count) with a hover toolbar (layout, size, captions, rule, menu), a drag handle, and the layout. One-line and two-line rows and film strips scroll sideways with snap, edge fades and arrow buttons; gallery, bento, masonry and list wrap.
- **Drag and drop** (dnd-kit): any card moves inside its row, between rows, to "Everything else", onto "New row" or onto a whiteboard; blocks move by their handle and onto a tab. The card lifts (scale, shadow, slight tilt) and follows the pointer; the others slide into place; the drop settles with a spring. A selection drags together. Keyboard: ⌥ with arrows moves the focused card; the context menu has "Move to row". Touch: press and hold.
- **Text** (Tiptap, one editor per block): "/" opens the insert menu; Markdown shortcuts (`#`, `-`, `1.`, `[]`, `>`); Enter splits, Backspace at the start merges; a floating toolbar formats a selection.
- **Inspector** (right rail, as Craft): Insert (drag or click), Format (when text is focused), Style (style gallery, backdrop, document and text color, cover, separator, font, wide page, card style), Info (counts, dates).
- **Style gallery:** named presets built from CSS only (gradients, patterns, SVG noise as `data:` URIs) plus "From this collection": a saved image as an immersive or faded backdrop, with document and text colors from its dominant color.
- **Whiteboard:** Excalidraw, as Craft uses (seen in the user's Craft space 2026-11-07: the same toolbar of hand, select, rectangle, diamond, ellipse, arrow, line, pen, text, image, eraser, library). It is loaded only when a page shows a board, follows the page's light or dark theme, and its fonts are served from the site (`EXCALIDRAW_ASSET_PATH`), since the CSP allows fonts only from the site. Each Excalidraw element is a `node` block (`block_props.el` = the element JSON, merged per element), so two devices editing different elements both win; an element is written when its `version` changes. Library items dragged onto a board become image elements linked to the item (`customData.item`), drawn from the display cache; double-click opens the item. Images can come only from the library (the web does not upload new content). The board opens inline at its height or full screen.
- While a search is active the collection shows the normal results grid.
- On first edit the browser's old local style of that collection (cover, accent, view) seeds the page style; the header's view switch sets the layout of "Everything else".

### 4. Living cards
Every item surface reacts: cards lift and deepen their shadow on hover and press down on click, images ease in scale, a hover bar offers Open the source, Favorite, Add to collection and "•••"; film frames, list rows, pinned tiles and collection piles get the same treatment; the grid animates when items move, arrive or leave. Motion respects reduced motion.

### 5. Phase 7 amendments (2026-11-07)
- **Page rows are read per page.** A collection page reads its own `page_blocks` and `collection_places` in a live query of its own (`web/src/data/library.ts` `usePageRows`); the library every view reads no longer carries page rows, so a keystroke or a whiteboard node changes neither the index nor the `Library` object. The library's own query reads each entity with `equals`, not one `anyOf`: Dexie's liveQuery watches an `anyOf` as one key range from its lowest to its highest value, which took in `page_blocks` and rebuilt the library on every page edit. While the page's first read runs, the collection shows nothing rather than its plain grid.
- **Undo of merged typing.** Typing steps merged into one undo step keep, per key, the newest forward value (redo) and the oldest inverse value (undo); steps that are not single writes to the same row stay separate.
- **Board elements restored by Excalidraw undo** are written under the next node id that is not a tombstone (a tombstone's `deleted_at` never clears), already true before this phase; a regression test now covers it.
- **Re-fitting board pictures** happens only for an element still shaped as it was pinned (`customData.aspect`, or for older elements the index card's shape or one of the item's asset shapes); never for a locked or cropped element or one with bound arrows; only when the picture held is the item's current one; and not when another browser fitted it to a picture this browser has no asset row for (`customData.fit` records the key it was fitted to). Two browsers no longer flip an element between two shapes.
- **link-preview deadline.** The preview image and the icon are looked up at the same time; the whole request, Storage writes included, ends by `DEADLINE_MS` (30 s), with fetches still capped together at 20 s; an upload cut off by it returns no asset instead of failing the request. Both callers wait 45 s. A client timeout leaves `preview_checked_at` empty, so the web library's preview queue tries again.
- **Server assets are not copied.** The extension writes link-preview's assets as rows only (their objects are already at `derived/<uid>/<sha256>`; the upload step verifies them); only a preview that becomes the cover is read back, sha256-checked, for its thumbnail and dominant color, also when the cover went between the check and the write. A server asset at any other path is refused. Asset rows and the cover are built by one set of helpers (`extension/src/acquire/save.ts`), and the engine uses the same bucket rule (`bucketForRole`).
- **Head reading** skips one element over the size cap and keeps reading the elements after it.
- **HUD focus guard** is added once, when the HUD script is first injected, and kept for the page's life; a page's window-capture listener added before that still runs first (the extension has no content script at `document_start`), see WP-10.11.

### Libraries (exact versions, at least two weeks old, recorded in progress notes)
`@dnd-kit/core`, `@dnd-kit/sortable`, `@dnd-kit/utilities` (MIT); `@tiptap/react`, `@tiptap/pm`, `@tiptap/starter-kit` and the extensions used (MIT); `@excalidraw/excalidraw` 0.18.1 (MIT; lazy-loaded); `@fontsource-variable/nunito` (OFL) for the rounded font. tldraw is not used (non-free license).

## Consequences
- Collection pages sync; LIB-13's "these options stay in that browser" now covers only library-wide themes, density and views.
- Two new synced tables and four item columns. Old clients ignore them. A Mac build that later learns pages must force a full resync once, because rows pulled before were not stored (`02` §13).
- A bookmark saved from a page now uploads up to three images (screenshot, preview, icon). The screenshot can be turned off.
- The web library writes asset rows for previews it looks up; the bytes come from the Edge Function, never from a listing site.

## Alternatives considered
- One jsonb document per collection page: concurrent edits from two browsers would overwrite each other.
- A sort key on `item_collections`: rows are create-only and a pair can have several live rows.
- BlockNote as the editor: its document model would own the page, and library rows and whiteboards would become editor nodes, fighting dnd-kit. Tiptap per text block keeps blocks ours.
- Server screenshots: needs a headless browser on the server; refused for listing sites anyway.

## Amendment 2026-11-08 (WP-10.39): page metadata for product and auction pages

User direction ("yes. and any other seo it can find. Create a check if we already have it before to not have pointless api calls"). `link-preview` now reads shopping and auction pages too (`checkUrl(..., { listingHosts: true })`; private addresses, odd ports and schemes are still refused on every hop), for page metadata only: the Open Graph and Twitter image, title, description and site name; the icons (apple-touch-icon, icon, the web manifest's, favicon.ico); the theme color; the canonical URL; and JSON-LD's name, brand and image. The reply has exactly `title`, `brand`, `description`, `siteName`, `themeColor`, `canonical`, `preview` and `icon`; JSON-LD offers (price, availability) and the page body (bids, end times) are never read. `fetch-url` and the functions that call Claude keep refusing listing hosts.

No pointless lookups: the web queue and the extension skip the call for an item that already has a picture (cover, preview or screenshot), an icon and a description, and mark it checked; the web queue answers several items of one page from one lookup (this session's replies, else a checked item of the same page with `server_fetch` assets); the request carries `item_id`, and the function reads the caller's own `items` and `assets` rows (RLS) to fetch nothing when the item has all three, and not the picture or the icon it already has. Amazon and auction links refused before (no `preview_checked_at`, or checked with nothing before 2026-11-10) are asked once through the bounded queue (two at a time, one per site, 120 an hour per tab).

## Amendment 2026-11-29 (WP-10.74): new block props and editing after first use

The user's first real use (`docs/quality/2026-11-29-first-use.md`) changed how pages are written and filed. §3 stands; this adds to it. No migration: every key below is in `block_props`, a map field merged per key, so an older build's edits keep them and an older build shows what it knows.

**Block props added to §3's list (validated on read, unknown keys kept):**
- `text`: `indent` (0–4, `MAX_TEXT_INDENT`; list items only): the nesting level, drawn with disc, circle and square bullets; numbering counts per level.
- `tab`: `cards` (bool): the Cards tab, where the collection's cards show on a tabbed page. Its id is uuidv5(`NS_COLLECTION_PAGE`, `<collection_id>:cards-tab`), so two devices write one row; if several tabs say `cards: true`, the one with that id wins, else the first. Without such a block a tabbed page shows a derived Cards tab and writes nothing until it is edited.
- Any block of the body or of a tab: `frozen` (bool): shown on every tab, above the tab's own blocks. Ignored on a page without tabs.
- `page`: `cards_place` (`tab` default | `every` | `first`): where a tabbed page shows its cards.
- `row`: `layout` gains `notebook`: a Notebook block. Its pages are the collection's note items placed in the row (`collection_places.block_id` is the block, `sort_key` the page order); anything else placed there counts as unplaced. Never a smart row; not offered in a row's layout picker. An older build reads the unknown layout as one row of its notes.
- `board`: `height` is unchanged as a key; it is now set by a visible handle (drag, arrows; a double-click writes the default back), clamped to 240–1600 px, 480 when absent.
- `node`: `el.customData.kind` marks board primitives of ours: `note` (a rectangle with its text bound inside), `column` (a frame whose cards stack in order) and `cell` (a rounded glass rectangle behind a group). They are ordinary Excalidraw elements and sync per element.

**Editing, changed from §3:**
- Ordering: an edit counts positions in the order it has itself left the container, never in the page as drawn, and the UI passes neighbour ids (`after`, `before`) rather than an index. Tied keys re-key only the later members of each tie, in the order shown, before any `spread()` renumber. Ties sort by id; uuid7 ids grow per device, so tied keys show in creation order.
- Text: a paste reads Markdown and rich clipboard HTML into styled, nested blocks and keeps inline marks; Backspace at the start of an empty block deletes it, of a non-empty styled block makes it body text, of body text merges up; blocks are selected across lines (drag, Shift-click, Shift-↑/↓, ⌘A twice) and deleted, copied, formatted or indented together; Tab nests a list item. A block that is not text or a divider carries `data-own-pointer`, and the page's block selection leaves presses inside it to the block (a board, a notebook).
- Drag and drop: a page card can also drop on the library's collection targets (sidebar rows, rail, Home cards, piles, folders, collection blocks) through one pointer drop-target registry; the topmost element under the pointer decides (`07` R-28).
- Whiteboard: one dock of our own replaces Excalidraw's toolbar, menus, properties panel, zoom and undo bars, library, sidebar, hints and welcome screen, none of which is rendered; keys that would open them are taken. A selection bar edits every selected text. The board calls Excalidraw's `refresh()` when anything holding it scrolls, since Excalidraw reads the canvas offset only from the container it found at mount.
