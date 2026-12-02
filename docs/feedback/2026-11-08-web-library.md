# Web library feedback, 2026-11-08

From the user after reviewing the local build (phase 10, bf434e7). Overall verdict: "very very good work".
The user's words are quoted; the "Means" lines are the working interpretation that agents build to.
The user also asked us to **go beyond this list**: audit the whole web library for the same kinds of
problems (hover states, spacing, motion, consistency, empty states) and fix them too.

## F1. Auctions move up and absorb the Priority list
- "auctions / priority list should be much higher. its own tab under inbox."
- "priority list should be a filter / toggle inside the auction list page not a seperate thing."
- "it needs to have notifications for like items that are becoming closer and closer. change color all that."
- **Means:**
  - Auctions becomes a top-level sidebar entry directly under Home.
  - The Priority list stops being its own sidebar entry and page. It becomes a toggle or filter on the
    Auctions page, for example "All lots · Priority", with the priority order still editable there.
  - Lots get an urgency treatment that intensifies as the close nears: colour ramp, countdown emphasis,
    and a sidebar badge for "ending soon".
  - In-app notifications for lots nearing their close: a toast or an inbox-style list, for example at
    24 h, 1 h and 10 min.
  - Optional browser notifications. Turning them on asks for permission only when the user switches the
    setting on (spec permission rule). They work while a Saver tab is open.
  - Respect read-only listing rules: the web still never refreshes listings.

## F2. Sidebar order and structure
- "Collection should be above Typoes." Collections section goes above Types.
- "I kinda dont like the inbox / Favorites and this whole part here." The Inbox / All / All collections /
  Serendipity / Favorites block goes away.
  - **Means:** the app opens straight to a Home page with everything.
  - Filters (Favorites, Inbox/unsorted, types, Serendipity/shuffle) stay reachable as compact buttons or
    chips on Home and in search, not as sidebar navigation.
  - "less nav the better".
- "Not a fan of the SEARCH YOUR LIBRARY on every. single. page. Just put a search bar in the side menu
  pinned to top, doesnt need to take that much space."
  - **Means:** remove the large serif search header from every page.
  - A compact search field sits at the top of the sidebar, pinned while the sidebar scrolls.
  - The ⌘K and "/" shortcut focuses it. Results show in the main area.
  - The filters popover moves with it.
- "Clicking Saver should take us back to main page." The Saver logo/wordmark links to Home.

## F3. Selected collection cell follows the collection's theme
- "I want the cell of the Home to change alongside the theme … kind of like this [Raycast-style list
  where each row carries a soft tinted image/colour background]. doesnt have to be all the way, only when
  clicked. can be subtle."
- **Means:**
  - When a collection is selected, its sidebar row picks up that collection's page theme: its gradient,
    colours or cover, as a subtle tinted wash or blurred backdrop.
  - Unselected rows stay plain, or show at most a faint hint.
  - Legible in light and dark.

## F4. Home page
- "I would have top part be this, the collections."
- "Have them change by their theme too, make them feel a bit more prominent."
- "Side scroll. if we go too far, a button to go to all collections like if youre looking at a side
  scroll feature thing."
- **Means:**
  - Home opens with a horizontal, scroll-snapping row of collection cards, larger and more prominent
    than the current stacked thumbnails.
  - Each card is styled by its collection's theme: page colours, background, cover.
  - The row ends with an "All collections" card, and there are arrow buttons when it overflows.
- "Then under it, all the pins not in a collection. A way to show all pins (including in collection) by
  toggling something."
  - **Means:** below the collections, the grid shows items that are in no collection.
  - A toggle switches between "Not in a collection" and "Everything", and the choice is remembered.

## F5. Grid grouped by date, with more breathing room
- "Lets group them by date (very slightly. doesnt need FULL new lines and stuff, but in general, make it
  be a bento / timeline but subtly."
- "Items feel cramped too rn, they need to have a bit of breathing room."
- **Means:**
  - Light date grouping in the main grid ("Today", "This week", "October"…). Use a small inline label or
    marker in the flow, not full-width section breaks.
  - The layout leans bento/timeline while staying a masonry grid.
  - Increase the gutters and inner padding across densities.

## F6. Saved date on long hover
- "Hovering over cards should have maybe the day it was saved show up as light caption level on top left,
  only if they hold it for like 2s that way its not annoying. like a typewriter effect (FAST) in, slide /
  snap animation out."
- **Means:**
  - After about 2 s of continuous hover (pointer: fine only), a caption-level, light label with the saved
    date appears at the card's top left, for example "Saved Nov 3" or "Saved 2 days ago".
  - It types in fast, about 15–25 ms per character.
  - On leave it slides or snaps out quickly.
  - Reduced motion: it fades in and out with no typewriter effect.
  - Never shown on touch, and it never overlaps the select circle or the hover bar.

## F7. Note snippets in thumbnails
- "for things with a note, you should try and incorporate the first parts / a snippet of the notes in the
  thumbnail, thats important."
- **Means:**
  - Any item with a user note (an image, link or product with a note such as "Wow very nice.") shows the
    note's opening words on its card.
  - The snippet is an elegant small overlay or caption strip, legible over images, one or two lines.
  - This applies in the library grid and on page tiles.

## F8. Visual richness: backgrounds, shaders, textures
- "https://opensourceui.in/components/copy-button this is an amazing react library. very nice
  backgrounds, textures, etc."
- "Same with this: https://21st.dev/community/components/s/shader,
  https://21st.dev/community/components/s/background. Go wild."
- **Means:**
  - Adopt high-quality animated backgrounds, shaders and textures for collection themes (page
    backgrounds and the theme gallery), Home, the collection cards and the selected sidebar cell.
  - Copy or adapt components with their licences recorded in THIRD_PARTY_NOTICES, using exact pinned
    versions at least 2 weeks old.
  - Performance rules:
    - Pause when offscreen or the tab is hidden.
    - Use a static fallback for reduced motion and when WebGL is unavailable.
    - Keep CSP-compatible: no remote scripts, no eval.

## F9. Go beyond: whole-app audit
- The user asked us to look at the app overall, not just this list. Audit and fix:
  - hover, focus and pressed states
  - spacing rhythm and alignment
  - motion consistency
  - empty and loading states
  - dark/light parity
  - phone width
  - keyboard paths
- The fixes must follow the existing product rules and use `t()` strings.

## F10. Card styles inspired by opensourceui.in (added 2026-11-08, second message)
- "Wow okay their cards are AMAZING we should be inspired by them, and using them. Customization
  options, etc. this is so cool".
- **The design lead and builders must study each linked component** (WebFetch the page and its source;
  the earlier reference research may not have covered these). Adapt them with their licence recorded,
  and match Saver's tokens in light and dark.
- **Sticky note / polaroid frame** (https://opensourceui.in/components/sticky-note-polaroid-frame): "would
  be cool as option for comments over the card".
  - **Means:** an optional way to show an item's note as a sticky note pinned over its card or polaroid
    frame.
  - It complements F7 note snippets as a selectable style, for example per collection or in Customize.
- **Film strip** (https://opensourceui.in/components/film-strip): "their film strip is compact its cool".
  - It has a dark strip with sprocket holes, small numbered frames, and a "ROLL 24 · KODAK PORTRA" label
    in tracked mono above it.
  - **Means:** add a compact film-strip row layout or variant alongside the existing film view, as a
    second film strip option.
- **Glass overlay** (seen on the travel/place card): "glass overlay over background goes very hard, I
  like".
  - It is a frosted translucent panel over the photo with a location line, a title, avatars/meta and an
    "EXPLORE →" action.
  - **Means:** offer a glass caption overlay as a card caption style, especially for image and link
    cards and for collection cards on Home.
- **Museum placard** (https://opensourceui.in/components/museum-placard): "their cards have nice
  typography and layout. but this one flips over when clicked. something like this could be a hover
  effect for text only or links?"
  - It is an off-white placard with an inventory number in tracked mono, the artist, an italic serif
    title, the year, a rule, and medium and size.
  - **Means:** a placard-style card for text-only items and links, which flips to reveal details (source,
    note, saved date) on hover or click.
  - It must respect reduced motion and keyboard access.
- **More card styles to draw on, as selectable card or caption styles and Customize options:**
  - https://opensourceui.in/components/slow-living-polaroid
  - https://opensourceui.in/components/stamp-postcard
  - https://opensourceui.in/components/notepad (notes)
  - https://opensourceui.in/components/journal-writing (notes, journal)
  - https://opensourceui.in/components/editorial-quote (quotes)
  - https://opensourceui.in/components/denim-product-editorial (products)
  - https://opensourceui.in/components/magazine-cover (collection covers)
  - https://opensourceui.in/components/travel-postcard (places and links)
  - https://opensourceui.in/components/cinema-ticket (events, tickets, auctions?)
- **Event countdown card** (https://opensourceui.in/components/event-countdown-card): "for auctions".
  - **Means:** auction lots use a countdown-card treatment that ties into F1's urgency colours and
    notifications.
- **Customization:**
  - Expose these as choices in the existing Customize panel: card style per collection and per item
    type, and caption style (plain, glass, placard, sticky note).
  - Store them in the existing page style or prefs. No new synced schema unless the design justifies one.
  - The library-wide default stays the current catalog look for products.

## F11. Stacks (and post stacks), after resurf.so (added 2026-11-08, third message)
- "A stack is a small pile of two or more captures, shown as one tile." (https://resurf.so/guides/stacks)
  "I like this idea. So one item becomes two, kind of like grouped layers in photoshop."
- **What resurf does** (fetched):
  - **Create:** drag a card onto another card ("Create stack" on hover-release), or select 2+ items, then
    right-click and choose Create stack. A name is optional.
  - **Add:** open the stack and drag items in. **Remove:** "Remove from <stack>". New items go to the end.
  - **Open:** click the tile.
  - **Actions:** Rename; Promote to collection; Unstack (keeps the items); Delete stack and items (to
    Trash, with confirmation).
  - **Size:** a stack needs at least 2 items; below that it disappears and the item stays.
  - **Where it shows as one tile:** the library and collections, when no search or filter is active.
    With a search or filter active, the items show individually.
  - **Post stacks:** 2+ images saved from the same X/Instagram/Threads/Pinterest post stack
    automatically, named after the handle.
- **Means for Saver:**
  - This is a synced concept, so the Mac app must at least ignore it safely. It needs its own design:
    data model, spec, ADR and WPs.
  - The stack tile looks like a fanned pile with a count, the same visual language as the collection
    stacks.
  - The extension auto-stacks images captured from the same post.
- **Scheduling:** if the current design pass cannot fit it, it is the first follow-up phase.

## F12. Selection, drag to collections, Display panel (added 2026-11-08, third message)
- **Selection:**
  - "⌘-click captures to add or remove them, or Shift-click to select a range."
  - **Means:** ⌘/Ctrl-click toggles an item in the selection, and Shift-click selects a range, in every
    grid and on page rows.
  - The batch bar acts on the selection.
- **Drag to collections:**
  - "Drag captures onto a space in the sidebar, or onto a tile on the Spaces page … I like this too
    easily add items to collections. lets do that."
  - **Means:** drag one item, or the whole selection, onto a sidebar collection row or a Home/All
    collections card to add it there.
  - Show a clear drop highlight using the collection's theme, and a toast with Undo.
- **Display panel** (resurf "Pick a layout"; the user watched their video): "I like this for the main
  page, very very nice. I like how their menu to change it appears from bottom".
  - On Home (and library views) a small bar sits at the bottom of the pane with a **Display** button
    (⌘L).
  - It opens a panel that rises from the bottom. Under Layout, pick **Grid, Masonry, Justified, List**.
  - Options:
    - Size (Grid/Masonry/Justified)
    - Show names
    - Gap (Masonry/Justified)
    - List: Compact or Comfortable
  - Each view or collection keeps its own layout. "Use everywhere" beside the Layout heading appears when
    a view has its own layout.
  - Tile size changes by dragging Size, pinching on the grid (trackpad ctrl+wheel), or pressing + / −
    with no modifier while the grid has focus. This works in Grid, Masonry and Justified, not List.
  - Justified is a new layout: rows of equal height that fill the width, like Google Photos.

## F13. Notes become notebooks (added 2026-11-08, fourth message)
- "quick notes or text inputted in has VERY bad editing controls, essentially a comment box wayyy to the
  right. But, the text controls for collections is VERY good. we want it to be able to edit a text note
  like a collection, like a notion note. Input images, etc. Even draw a little thing with a pencil if we
  want to. We want it to not feel like a tiny post it note, but feel like its own notebook if we want it
  to…"
- **Today:**
  - Opening an Idea/quick note shows the quote large on the left (read-only).
  - The only way to edit is a small plain "Note" textarea in the right details column.
- **Means:**
  - Opening a text note (quick note, idea, quote, and the note on any item) opens it as a page-like
    editor in the main area.
  - It uses the same block editor as collection pages:
    - the slash menu: Title, Subtitle, Heading, Strong, Text, Caption, To-do, lists, divider, quote, link
    - markdown shortcuts
    - drag handles
  - It also supports inserting images (paste or drop, stored as the item's assets) and a pencil
    sketch block (a small inline drawing canvas, reusing the whiteboard engine or a lightweight
    freehand canvas).
  - It can grow into a full-screen "notebook" view with a calm paper feel (see F10 notepad and
    journal-writing references).
  - The details column (tags, collections, info) stays secondary.
- **Constraints:**
  - The note text syncs as `body_md` and the Mac app reads it, so the rich content must round-trip
    through markdown or degrade gracefully there:
    - images as markdown image references to the item's assets
    - sketches as an asset image plus editable data
  - Note conflicts keep both versions (existing rule).
  - This needs its own design (spec, ADR and WPs) and goes in the follow-up phase with F11 unless the
    current design pass already covers it.

### F12 addendum: what the resurf "Layouts and sorting" video shows
Frames are from ~/Downloads/clip-layouts.mp4 (18.6 s).
- **Bottom pill:**
  - A tiny floating pill is centred at the bottom of the grid pane.
  - It has two icon buttons: sort/filter (lines icon) and layout (grid icon).
  - The active icon gets a blue filled circle while its panel is open.
- **Panel:**
  - Clicking the layout icon opens a panel anchored just above the pill, centred on it. It rises and
    fades in.
  - The panel is frosted glass: a translucent warm tint that picks up the colours of the grid behind it.
    It has large rounded corners, a soft shadow, and is about 600×190 px.
- **Panel contents:**
  - **Header:** "Layout" (small grey label) on the left. On the right, a small "Use everywhere" button.
  - **Layout tiles:** four large illustrated thumbnails in a row: Grid, Masonry, Justified, List. Each
    shows a mini schematic of the layout.
    - The selected tile's schematic gets an iridescent/holographic gradient fill (purple, teal, pink) and
      a blue pill label under it.
    - The others are greyscale with plain labels.
  - **Lower half, two columns:**
    - **Sort:** stacked option rows, each with a leading icon and a blue check on the chosen one: Newest
      first / Recently updated / Random.
    - **Layout options:** the column is titled with the layout's name.
      - Grid: Size slider (80%), Show names toggle
      - Masonry: Size, Show names, Gap slider (10 pt)
      - Justified: Size, Show names, Gap
      - List: Compact ✓ / Comfortable
- **Switching:**
  - Changing the layout re-flows the grid at once, with a quick morph.
  - Grid uses square-ish cells with images centred and contained on light plates.
  - Masonry is tight, with the natural aspect.
  - Justified uses equal-height rows that fill the width, cropped to fill.
  - List rows are a small thumbnail, the title, the space tag, the date ("Aug 25") and "…".
- **Sort and filters:** choosing "Recently updated" adds a filter chip row at the top of the grid
  ("Recent ×", "+ Add filter", and "Clear" on the right).
- **Take for Saver:**
  - The bottom pill plus the rising glass panel replaces the current header view switcher and size
    slider on Home and library views.
  - Collection pages keep their own Customize, but can share the same panel style.

## F14. Guiding rule: curated Home, fully customizable collections (added 2026-11-08, decision)
- The user agreed the following. "I picture it as curated feed for home. but in the collections / spaces full
  customization. So a collection could have its own shader overlay if we want. we can customize cells.
  etc."
- **Home and the library views are a curated feed:**
  - One unified, calm look, as in the curated.supply request.
  - Card treatment is fixed per item type:
    - cut-out plate for products
    - notepad style for notes
    - placard for text and links
    - countdown card for auction lots
    - glass caption for images
  - No shaders behind the grid; a subtle grain at most.
  - Home's own customization is limited to the Display panel (F12): layout, size, gap, names and sort.
- **Collections are fully customizable:**
  - Each collection's Customize can set:
    - a background or shader overlay, from the adopted shader/background set (F8)
    - cell and card style per item type, from the F10 styles (polaroid, sticky note, stamp, ticket,
      magazine, editorial, placard…)
    - caption style (plain, glass, placard, sticky note)
    - spacing and density
  - These live in the collection's page style and sync like the rest of it.
  - The collection's card on Home and its selected sidebar row (F3) take their look from these settings.
- **Inbox stays reachable** as a filter chip on Home (the "not sorted yet" list), not as sidebar
  navigation.
- **Value order for scheduling:**
  1. Navigation and Home
  2. Notes as notebooks (F13)
  3. Selection, drag and stacks (F11, F12)
  4. Auctions (F1)
  5. Display panel (F12)
  6. Collection visual customization (F8, F10)

## F15. The web app is the primary client (added 2026-11-08, decision)
- "I see us mainly using the web app, so I'd focus there more for like everything."
- "mac app will be the way we setup the sync and get it working. but ui wise lets just worry about website rn."
- Asked "add things on the web (paste, drop, save a URL) in this round?", the user answered "yes".
- **Means:**
  - The web library is the primary UI. The Mac app is the sync backbone and the setup client. It must
    keep working and never lose data, but it gets no UI work and does not need feature parity: it may
    show a simpler version of web-only features (stacks, rich notes).
  - This supersedes the "companion" limits in ADR-0012 where they hold the web back. Record the decision
    in ADR-0015, the spec Rev 11 and the decisions register.
- **New for this round:**
  - **Capture on the web.** On Home and in a collection:
    - paste, drag and drop files or images, or paste or type a URL to save it
    - a quick "+" capture field
  - **What capture writes:**
    - It uses the existing engine write path and asset upload (TUS/BlobStore), with `captured_by = 'web'`
      (already allowed by migration 0021).
    - URLs get link previews through the existing link-preview flow, products get cut-outs, and items
      added inside a collection join it.
    - The rules for the item model and acquisition stay as they are.
  - **Synced personalization.** The Home display settings, theme, accent and similar settings (now
    local-only in `saver-web-prefs-<uid>`) sync across browsers, through `user_settings` or a new
    synced map field, Mac-safe. Collection customization already syncs through the page style.
  - **Installable app** (PWA manifest plus a service worker, CSP-compatible): its own window and dock
    icon. Ending-soon alerts reach the user when no tab is open through Web Push:
    - VAPID keys in local env only (never committed)
    - a push-subscription table with RLS
    - a scheduled Edge Function that sends the 24 h / 1 h / 10 min alerts

    Local stack only for now. Deploying to hosted needs the user's confirmation.

## F16. Desktop web first (added 2026-11-08, decision)
- "dont stress about mobile layouts lets just get the best working web app we can."
- **Means:**
  - Optimise for the desktop browser (about 1280–1920 px, pointer and keyboard).
  - Phone widths must not break: no horizontal scroll, nothing unusable. They get no special design or
    QA effort this round.
  - Spend that effort on desktop polish, interactions and speed.
- The user also gave full authority to deploy (hosted migrations, Edge Functions and Cloudflare site)
  without asking. The main session handles the deploy after the round is verified.
