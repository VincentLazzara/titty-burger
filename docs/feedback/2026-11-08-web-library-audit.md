# Web library UX audit (bf434e7, collection-pages)

Checked in the user's Chrome against http://127.0.0.1:5176 on the local stack, in dark and light.

**Viewports**
- Desktop: the window would not resize below its current size, so the desktop viewport was 1526x1122 CSS px. That is close to the 1440 target.
- Phone: a same-origin 390x844 iframe inside the Saver tab, so the app's real media queries ran. It was not CSS zoom.

**Screenshots** were taken during the audit (`NN-screen.jpg`, cited as [NN]); they are not kept in the repo. The disposition of every finding is in `docs/dev-plan/07-web-library-design.md` §4.12.

**State I changed and restored**
- Cycled the second row on Lisbon trip through all 8 layouts, then set it back to Bento.
- Put Jack Stands in tier S, then took it out again.
- Switched the theme to light, then back to dark.
- Switched the library view to List, Timeline and Film, then back to Grid.
- Collapsed the sidebar to the rail, then expanded it.
- The phone iframe took the tab lock. The main tab resumed by itself when I removed the iframe.

Nothing else was written.

Priority key: **P1** = visibly broken or wrong, **P2** = unpolished compared with Raycast or Linear, **P3** = nice to have.
"→ F#" means the finding overlaps the user's feedback item, so the fix should land with that work.

---

## A. Sidebar and navigation

1. **P1 Collapsed sections look like empty headers.** [31][32]
   - What is wrong: "Types" and "Tags" showed as bare labels with nothing under them. Both were collapsed. The chevron is `opacity-0` until hover, so at rest nothing says "collapsed".
   - What good looks like: the chevron stays visible (rotated) while a section is collapsed, or a muted count shows ("Tags · 3"). Animate the open and close with a height and opacity transition of about 160 ms; today it is an instant mount and unmount.
   - File: `web/src/ui/library/Sidebar.tsx` (`Section`, around lines 125–158).
2. **P2 Hover and active rows are almost the same.** [zoom of sidebar]
   - What is wrong: the hover fill and the active fill are nearly identical in dark, so the current page does not stand out.
   - What good looks like: active gets a stronger fill plus ink-weight text, or a 2 px accent tick. Hover is a lighter `ink/4`. Add a pressed state (`active:bg-ink/8`). Rows have none today.
   - File: `Sidebar.tsx` `Entry`.
3. **P2 Collection dot colours disagree.** [49]
   - What is wrong: Home's dot is green in the sidebar but orange-red next to the page title.
   - What good looks like: one identity colour per collection (the page theme's accent), used in the sidebar, page title, pile view and film roll. This also feeds F3.
   - Files: `Sidebar.tsx` (`dot={prefs.collections[id]?.accent ?? inkFor(name)}`) and `web/src/ui/page/PageHeader.tsx`.
4. **P2 The rail has no visible way to expand.** [75]
   - What is wrong: the only control is the logo button, labelled "Unfold the sidebar" with no icon. The rail also drops Auctions and collections entirely.
   - What good looks like: a `PanelLeftOpen` icon button on hover or focus of the rail top. Add Auctions to `RAIL` (it will be top-level, → F1). Show a tooltip on every rail icon.
   - File: `Sidebar.tsx` (`RAIL`, `Rail`).
5. **P2 The phone drawer has two headers.** [64]
   - What is wrong: the drawer shows a "Library" title row and close button, then the Saver logo row underneath.
   - What good looks like: one header with the logo and the close button. Put the compact search pinned under it (→ F2).
   - File: `web/src/ui/library/LibraryScreen.tsx:346`.
6. **P2 The account menu touches the left edge of the screen.** [53]
   - What is wrong: the menu opens with its left edge at x=0 and the long test email is not truncated.
   - What good looks like: `collisionPadding={8}` and `align="start"` from the avatar, and the email truncated with an ellipsis.
   - File: `web/src/ui/library/SyncStatus.tsx:90`.
7. **P3 The document title is always "Saver".**
   - What good looks like: "Inbox · Saver", "Lisbon trip · Saver", "Auctions · Saver". This helps the tab strip and history.
   - File: `LibraryScreen.tsx` or `web/src/ui/app/App.tsx`.

## B. Library grid and cards

8. **P1 Card anatomy is inconsistent.** [32][59]
   - What is wrong: there are four card shapes on one page:
     - Image cards are full-bleed with a centred caption outside the card.
     - Product and link cards have an inset image with the text inside the card.
     - The quote card has its caption outside.
     - Text notes have the text inside.
   - Caption alignment also flips between centred (outside) and left (inside).
   - What good looks like: one rule. Either every card carries its meta inside a consistent footer, or every caption sits outside left-aligned. Use the same inner padding everywhere. This is the base for F5 "breathing room" and F7 note snippets.
   - File: `web/src/ui/library/Card.tsx`.
9. **P1 Notes are invisible on cards.** [61]
   - What is wrong: "Monstera by the window" has the note "Wow very nice." and its card shows nothing.
   - File: `Card.tsx`, plus the page tile `web/src/ui/page/items/Tile.tsx`. → F7.
10. **P2 The "New note" card takes a whole grid cell.** [32][63]
    - What is wrong: it is an empty dark card with an accent label as the first item of every grid, and on phone it is half the first row.
    - What good looks like: a slim composer row above the grid, or a compact "+ Note" chip in the header. It expands into a card on focus.
    - File: `Card.tsx`, `LibraryScreen.tsx`.
11. **P2 The pinned strip is unlabeled.** [32][33]
    - What is wrong: the tiles are 100 px with no titles. They show in Inbox even though neither pinned item is in the Inbox.
    - What good looks like: show pins only on Home and All, with a title on hover or a caption line. Scope them to the current view, or label them "Pinned · everywhere".
    - File: `web/src/ui/library/PinnedStrip.tsx`.
12. **P2 Auction house badges are loud and truncate badly.** [32][63][67]
    - What is wrong: saturated red and purple filled pills compete with the photo. On phone they cut to "Watts Auct…" and "Enlisted Au…". In the bento tile they cut to "Enliste…".
    - What good looks like: a tinted outline or a dot plus the house name in muted text. Below about 220 px tile width show only the dot and the countdown. → F1, whose urgency colour should own the colour budget.
    - Files: `web/src/ui/library/HouseBadge.tsx`, `web/src/ui/library/house.ts`.
13. **P2 The select circle is hard to see on light images.** [hover zoom]
    - What is wrong: on cut-out product images (light grey plate), the hover select circle is a light grey ring on light grey.
    - What good looks like: a white ring with a soft shadow, or a backdrop-blur disc.
    - File: `Card.tsx` and the `.card-select` styles in `web/src/styles.css`.
14. **P2 Two hover bars at once.** [74 area]
    - What is wrong: the keyboard-focused card keeps its hover bar while a different card is hovered.
    - What good looks like: one bar at a time. When the pointer moves, hover wins and focus keeps only its ring.
    - File: `web/src/ui/library/CardHoverBar.tsx`, `styles.css:312`.
15. **P2 Context menu alignment.** [74]
    - What is wrong: "Open" has no icon, so its label sits left of the others. The menu has no shortcut hints. "Tag" is missing although the selection bar has it.
    - What good looks like: an icon column on every item and right-aligned shortcut hints (↵, F, P, T, ⌫), as Raycast and Linear do.
    - File: `web/src/ui/library/Card.tsx` and `web/src/ui/kit/menu.tsx`.
16. **P3 The masonry columns end ragged.** [31]
    - What is wrong: there is a 250 px gap under column 4 and long empty runs.
    - What good looks like: this gets better with F5 date grouping. Also balance the last row by placing items into the shortest column, which it may already do. Check that the heights it measures include captions.
    - File: `web/src/ui/library/Masonry.tsx`.

## C. Library views (List, Timeline, Film)

17. **P1 The price floats in the middle of list rows.** [44][71]
    - What is wrong: in the library list and the page List layout, the price sits about 150 px in from the right edge, where the hover actions appear. At rest it looks misaligned. Auction lots show no time left in the list.
    - What good looks like: the price stays right-aligned, and the hover actions overlay it or slide it left on hover. Add a "2d 19h left" column for lots.
    - Files: `web/src/ui/views/ListView.tsx`, the `.page-list-line` styles in `styles.css` around line 1417.
18. **P2 The list shows identical absolute dates.**
    - What is wrong: every row says "Nov 7, 2026".
    - What good looks like: relative dates ("4 h ago", "Yesterday") with the absolute date in the title, or date group headers. → F5.
    - File: `ListView.tsx`.
19. **P2 Timeline leaves the right third empty.** [72]
    - What is wrong: cards stop at about 3 columns while the content area is wider.
    - What good looks like: fill to the content width like the grid.
    - File: `web/src/ui/views/TimelineView.tsx`.
20. **P3 Film rolls overflow with no affordance.** [73]
    - What is wrong: the Lisbon roll (10) shows 7 frames cut off at the right edge. There is no fade or arrows.
    - What good looks like: an edge fade plus arrow buttons on hover, the same pattern F4 asks for on the Home collections strip. Build that once and reuse it.
    - File: `web/src/ui/views/FilmView.tsx`.
21. **P3 Counts disagree.** [73]
    - What is wrong: the film roll says "Home · 1", the sidebar says Home 2 (it includes Kitchen), and the pile says 2.
    - What good looks like: one counting rule, or a "(+1 in Kitchen)" note.
    - Files: `web/src/ui/library/counts.ts`, `FilmView.tsx`.

## D. Search

22. **P1 The no-results copy is wrong for plain text.** [57]
    - What is wrong: typing a word with no chips shows "Nothing matches every chip. Remove one to widen the search."
    - What good looks like: "No results for "lampzzqx"" with a Clear search button. Keep the chip copy only when chips exist.
    - Files: `web/src/ui/library/LibraryScreen.tsx:465`, `messages/en.json` `empty.search`, and add `empty.searchText`.
23. **P2 Results keep the scope title.** [56]
    - What is wrong: results show "All 2" and no matched-term highlight. The coverage caption ("Matches in this browser.") is 11 px grey under the field.
    - What good looks like: a heading "2 results" or "Results for "lamp"" scoped to the view, and matched words highlighted in titles. → F2 moves search into the sidebar, so design the results header there.
24. **P2 Focusing search shifts the page.** [56 vs 32]
    - What is wrong: on focus a chip row (notes, bookmarks, … #textile) appears and pushes everything down about 30 px.
    - What good looks like: chips in a popover under the field, or space reserved for them. Moot once F2 moves search to the sidebar.
    - File: `web/src/ui/library/SearchBar.tsx`.
25. **P2 The filters popover colours are neon.** [58]
    - What is wrong: the colour swatches are fully saturated (pure green, cyan, magenta). The black swatch is invisible on the dark popover. The type list includes types with zero items.
    - What good looks like: muted swatches tuned to the app palette, a 1 px ring on every swatch, and zero-count types hidden or dimmed.
    - File: `SearchBar.tsx`, `web/src/core/colors.ts`.

## E. Collection pages

26. **P1 Small bento tiles are unreadable on phone.** [67]
    - What is wrong: at 390 px, Bento keeps the desktop mosaic. Labels truncate to "Lisbon tram…", "Tram 28 at…" and "How to light …". The quote tile wraps to one or two words per line.
    - What good looks like: below about 520 px of row width, Bento collapses to two columns with one hero tile.
    - Files: `web/src/ui/page/items/geometry.ts`, `ItemField.tsx`.
27. **P1 The whiteboard toolbar is clipped on phone.** [67]
    - What is wrong: the first tool (select) is cut off at the left edge.
    - What good looks like: let the toolbar scroll horizontally with edge fades, or wrap it to two rows or a compact overflow menu.
    - Files: `web/src/ui/page/board/board.css`, `BoardStage.tsx`.
28. **P1 Escape does not close the inspector.** [47]
    - What is wrong: after opening Insert or Customize from the header, focus stays on the header button. The panel's Escape handler only fires for keys inside the panel.
    - What good looks like: Escape closes the inspector from anywhere on the page unless a popover is open. Move focus into the panel when it opens and give it back to the trigger when it closes.
    - File: `web/src/ui/page/inspector/Inspector.tsx:66`.
29. **P2 Opening the inspector reflows the page.** [46][47]
    - What is wrong: the page card shrinks from about 930 to 720 px and the bento re-solves completely. Jack Stands jumps from a small tile to the hero.
    - What good looks like: overlay the panel over the right gutter at wide widths, or keep the bento solution stable and scale it. If it must reflow, animate the layout with Motion `layout` so it does not snap.
    - Files: `web/src/ui/page/CollectionPage.tsx`, `geometry.ts`.
30. **P2 Text tiles get an image scrim.** [37]
    - What is wrong: the "Packing list" note tile is white paper with a dark photo gradient on its foot, as if it were an image. The quote tile next to it has no label at all.
    - What good looks like: paper tiles get a paper footer (ink on paper, hairline divider), never a photo scrim. Give every text tile the same label treatment.
    - File: `web/src/ui/page/items/Tile.tsx` (TileFace caption).
31. **P2 Row tools appear for the whole row.** [hover screenshots]
    - What is wrong: the toolbar shows on hover anywhere in the row. It has 8 layout icons, a slider, 3 toggles and "…". The header also shifts when "Add a subtitle" appears.
    - What good looks like:
      - Show the toolbar on header hover or focus only.
      - Reserve the header height so nothing shifts.
      - Collapse the 8 layout icons into one "Layout ▾" picker, as the phone already does [66].
    - Files: `styles.css:1141–1160` (`.page-row-tools`), `web/src/ui/page/blocks/RowBlock.tsx`.
32. **P2 Tooltips are native `title` attributes.**
    - What is wrong: row layout icons, tier chips, inspector controls and others use `title`: slow (about 1.5 s), unstyled and different from the `Tip` used on the overlay. There are 83 `title={…}` uses in `web/src/ui`.
    - What good looks like: `Tip` everywhere, with a 400 ms delay and one style.
    - Files: `web/src/ui/kit/popover.tsx` `Tip`, plus a sweep of RowBlock, TabsBar, PageHeader, ShoppingViews and others.
33. **P2 The Stack layout reads as a mess.** [45]
    - What is wrong: cards overlap at random angles, the site chips overlap one another, and the "2 more" pill floats in empty space.
    - What good looks like: a tidy fanned pile (3 visible cards, small consistent rotation, ±3–4°). The count pill sits on the pile and the pile fans on hover, like the All collections piles [34].
    - File: the Stack layout in `geometry.ts` and `Tile.tsx`.
34. **P2 Two rows and Gallery leave the right side ragged.** [40][41]
    - What is wrong: Two rows leaves about 120 px of dead space on the right. Gallery text tiles are near-invisible white-on-pink with tiny type.
    - What good looks like: justify the tiles to the row width. Paper tiles need a hairline border or shadow on light themes.
35. **P2 Empty states on pages are confusing.** [48][49]
    - What is wrong:
      - An empty tab shows "Everything is in a row." when nothing is on the tab at all.
      - The header still says "10 items · 2 rows" for the whole page.
      - Home shows two stacked dashed "Drag items here" boxes for two empty untitled rows.
    - What good looks like:
      - Tab empty state: "This tab is empty" with Add row and Insert buttons.
      - Header stats follow the current tab.
      - Empty untitled rows collapse to one slim drop line until hovered.
    - Files: `messages/en.json` `page.rest.empty`, `web/src/ui/page/RestSection.tsx`, `TabsBar.tsx`, `PageHeader.tsx`.
36. **P2 The "• • •" separator looks like a control.** [37]
    - What is wrong: the dots divider between rows looks like a drag handle or a "more" button.
    - What good looks like: lower its contrast and add more vertical air, or default to Space or Line. It is the user's choice, but the default should not read as interactive.
    - File: `web/src/ui/page/blocks/DividerBlock.tsx`.
37. **P2 Placeholders show at rest.** [66][67]
    - What is wrong: "Untitled row" is grey serif and "Add a subtitle" shows permanently on phone, so it reads like scaffolding. The whiteboard header "Whiteboard" is also muted like a placeholder.
    - What good looks like: hide the subtitle placeholder unless editing (phone included). Untitled rows show nothing, or "Row" in ink, until named.
    - File: `RowBlock.tsx`.
38. **P2 The search header sits on themed pages.** [37][49]
    - What is wrong: the big search field and its dark rule line are on the pink and peach page backdrops, and the rule is cut by the inspector panel [46].
    - What good looks like: remove it as part of F2. Until then, give it a theme-aware rule colour.
39. **P2 Two undo and redo pairs.** [38]
    - What is wrong: the page header has undo and redo, and the whiteboard's bottom bar has its own pair plus a hamburger.
    - What good looks like: hide Excalidraw's footer chrome and route its undo into the page history, or label them clearly ("Board undo").
    - File: `BoardBlock.tsx` and `BoardStage.tsx` (Excalidraw `UIOptions`).
40. **P3 The style carousel clips cards with no arrows.** [46]
    - What is wrong: the style cards in the inspector clip ("Gra…").
    - What good looks like: add edge fades and arrows, using the shared strip component from item 20.
    - File: `web/src/ui/page/style/StyleGallery.tsx`.
41. **P3 The page card double-insets on phone.** [66]
    - What is wrong: there is a 16 px page gutter plus a 20 px card padding, so tiles get about 290 px of width.
    - What good looks like: at phone width the page card goes edge-to-edge (no outer gutter, or radius 0), so the content gets 358 px.
    - File: `CollectionPage.tsx` and the `.page-shell` styles.

## F. Auctions and priority list (pairs with F1)

42. **P1 Lots show no urgency at all.** [50][51]
    - What is wrong: rows show only "Ends Nov 10, 2026, 10:52 PM". There is no countdown, no colour and no sort by close time. The ended lot sits among the live ones, grouped by house.
    - What good looks like:
      - Sort by closing time with ended lots at the bottom, dimmed.
      - A relative countdown ("2d 19h", then "54m", then "8:12") with an F1 colour ramp.
      - The house as a muted label instead of a group header.
    - File: `web/src/ui/content/ShoppingViews.tsx` (`AuctionsView` around line 134, `PlanView` around line 309).
43. **P1 Lot rows have no hover or pressed state.** [50]
    - What is wrong: the whole row is a `<button>` but shows `cursor: default` and no hover fill.
    - What good looks like: a hover fill, a press scale and a pointer cursor. Show a chevron or "Open" on hover.
    - File: `ShoppingViews.tsx`.
44. **P2 Tier chips have no meaning or size.** [50][68]
    - What is wrong: S, A, B and C are 20 px grey squares with only a native title ("Put in tier S"). On phone they are well under the 44 px touch target.
    - What good looks like:
      - Use a segmented control with a label ("Priority").
      - Colour the chosen tier (S gold, A blue, …) consistently, so ranked lots in Auctions show their tier.
      - Use a 32 px minimum height on phone.
45. **P2 Ranking a lot jumps the layout.** [52]
    - What is wrong: when a lot is ranked, a "Max" input appears and pushes the price about 140 px left, so prices in ranked and unranked rows no longer line up. The row teleports between groups with no motion.
    - What good looks like: fixed columns (price, max, tiers), a Motion `layout` animation when the row moves groups, and a visible placeholder in the empty Max field ("—" is nearly invisible).
46. **P2 Auctions and Priority list use two row styles.** [50][51]
    - What is wrong: Auctions has separate cards per lot with the house as a group header. Priority list has one card with dividers and the house inline. The Priority empty message is centred while the list is left-aligned.
    - What good looks like: one lot row component used in both, with the house always inline. This lands naturally when F1 merges Priority into Auctions.
47. **P2 The overlay is wrong for ended lots.** [overlay zoom]
    - What is wrong: an ended lot still says "current bid" and offers the S, A, B and C tiers.
    - What good looks like: "Final bid" and the tiers hidden or disabled for ended lots.
    - File: `web/src/ui/content/ListingPanel.tsx`.

## G. Overlay

48. **P2 Phone overlay controls overhang the image.** [69]
    - What is wrong: the prev and next discs sit half outside the image edge, the Download pill overhangs the bottom-right corner, and the action icons are about 20 px targets.
    - What good looks like: the arrows sit inside the image with a 12 px inset or hide on phone (use a swipe). Download goes in the action row. Use 36–40 px targets.
    - File: `web/src/ui/library/Overlay.tsx`, `web/src/ui/content/MediaPane.tsx`.
49. **P3 The note field gives no save feedback.** [61]
    - What is wrong: there is no "Saved" tick and the resize handle shows.
    - What good looks like: auto-grow without a handle and a faint "Saved" that fades after typing stops.
    - File: `Overlay.tsx`.

## H. Settings

50. **P1 Settings copy names Firefox while running in Chrome.** [54][55]
    - What is wrong: "Firefox may clear site data… Turning this on asks Firefox to keep it." The web library is being used in Chrome.
    - What good looks like: "This browser may clear…" or use the detected browser name (the app already knows it: "Web · Chrome on macOS"). The same applies to `settings.keepGranted` and `settings.keepDenied`.
    - File: `messages/en.json` lines 819–821.
51. **P2 Mixed control styles.** [54][55]
    - What is wrong: segmented controls are used for most settings, but Image cache uses separate bordered pills. The palette is named "Light table" while dark is on. Accent "Default" is plain text with no swatch or selected ring. The card-size slider has no ticks or value.
    - What good looks like: one segmented control style throughout, a selected ring on swatches (with Default as a swatch), and a value bubble on the slider.
    - File: `web/src/ui/settings/SettingsSheet.tsx`.
52. **P2 The sticky header covers scrolled content.** [55]
    - What is wrong: section labels scroll under the sticky "Settings" header with no divider or shadow ("Type" was half-cut).
    - What good looks like: a hairline or soft shadow appears on the header once the list scrolls.
53. **P3 No notification settings yet.** F1 needs a "Notify me when lots are ending" toggle that asks for permission only when switched on.

## I. Motion and interaction states (app-wide)

54. **P2 Durations and easings are scattered.**
    - What is wrong: `styles.css` uses 90, 110, 120, 140, 160, 200, 220, 320, 380, 420, 500 and 520 ms, with a mix of token easings, a literal `cubic-bezier(0.23,1,0.32,1)` and the browser's default `ease`. Tailwind adds 17 `transition-colors` with the default 150 ms ease and 11 `duration-200`.
    - What good looks like: 3 duration tokens (`--dur-fast` 120 ms for colour, `--dur` 200 ms for transform and opacity, `--dur-slow` 380 ms for layout and panels) and 2 easings (`--ease-out`, `--ease-spring`). Sweep the CSS and the `transition-*` utilities onto them.
    - Files: `web/src/styles.css` root tokens, all `web/src/ui/**`.
55. **P2 Pressed states are missing almost everywhere.**
    - What is wrong: only `kit/button.tsx` (`active:scale-[0.98]`) and 4 other spots have `:active`. There are 102 raw `<button>` elements, including sidebar rows, icon buttons, segmented items, tier chips, page tabs and inspector controls, and they give no press feedback.
    - What good looks like: a shared `pressable` utility (`active:scale-[0.97] active:bg-ink/8`, with transform disabled under reduced motion), applied in `kit/controls.tsx` and the hand-rolled buttons.
56. **P3 The theme toggle switches instantly.**
    - What is wrong: switching light and dark hard-cuts every surface.
    - What good looks like: a 200 ms crossfade using the View Transitions API where available, and none under reduced motion.
    - Files: `web/src/prefs/theme.ts`, `Sidebar.tsx` `ThemeToggle`.

## J. Smaller notes

57. **The tab lock screen** [62]
    - What is wrong: it renders light even when the app pref is dark.
    - What is good: it auto-resumes when the other tab goes away. Keep that.
58. **Trash has no Empty trash or Restore in view.** [36]
    - What is wrong: restore is only inside "…".
    - What good looks like: a header action "Empty trash…" with a confirm dialog, a Restore button in the hover bar, and the 30-day note under the title rather than only in the empty state.
59. **All collections ignores collection themes.** [34]
    - What is wrong: the piles use the first item's image, Home and Kitchen show the same cover, and the stacked back cards are stark white in dark mode.
    - What good looks like: use the collection's theme colours and backdrop (→ F3, F4), with back cards tinted by the theme.
    - File: `web/src/ui/views/CollectionsView.tsx`.
60. **A stale console exception** appeared earlier in the session: `ReferenceError: fitsPaperToWords is not defined` in `ItemField.tsx`, from an old HMR module. The current source no longer references it and it did not happen again. It is listed only so nobody chases it.

---

### Suggested shared building blocks, so fixes stay consistent

- **`<EdgeScroller>`**: a horizontal strip with snap, edge fades and hover arrows. Use it for the Home collections strip (F4), One row, Film rolls, the style carousel and the pinned strip.
- **`<LotRow>`** with a countdown and urgency ramp, used by Auctions, the Priority filter and the overlay (F1).
- **`pressable` / `hoverable` utilities and motion tokens** (items 54 and 55).
- **`Tip` everywhere** instead of `title` (item 32).
- **Card anatomy spec**: one footer pattern, plus a note-snippet slot (F7) and a saved-date slot (F6).
