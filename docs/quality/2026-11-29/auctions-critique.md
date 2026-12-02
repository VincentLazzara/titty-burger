# Auctions page: design critique and options (2026-11-29)

Reviewed on the local copy of the real library (`make prod-copy`): 29 lots, 14 open, from 8 sales; 7 of them in one sale (Shenandoah Valley, Warrenton, ends Dec 4). Screens: 1440 and 390 wide, dark.

## What it's for

You open Auctions to decide where to bid next: what ends soon, what you'd pay, and what you'd have to pick up and where. It's a page you work at for minutes at a time, and it should be dense and sortable. Today it's built like a gallery for browsing.

## Findings

| # | Finding | Principle | Severity |
|---|---|---|---|
| 1 | Ranking, the page's main tool, is hidden. "Nothing ranked yet. Give a lot a tier: S, A, B or C." is passive text with no control. Tiers can only be set from a right-click menu, so the page shows one undivided "Later 14" group. | Recognition over recall (H6), visible affordances | High |
| 2 | Lots from the same sale show the sale's banner instead of a lot photo. Three cards read "PERSONAL PROPERTY ONLINE AUCTION", one picture with different titles, and nothing tells them apart. | Similarity misleads (H4), visible system status | High |
| 3 | The card leaves out data you need to decide: your max bid, number of bids, estimate, buyer's premium, the absolute end time, pickup place and day. The data model already stores all of these (`auction_details`). | Match the task (Tesler), bring the data forward | High |
| 4 | The countdown ("~2d 17h") is small grey monospace beside a truncated house name, so urgency barely shows. The coloured dot by the house name looks like urgency but isn't explained. | Visual hierarchy, Von Restorff | Medium |
| 5 | The cards are about 250 px tall, so 14 lots take four screens on desktop and seven on a phone, and comparing lots means scrolling and remembering. | Working memory | Medium |
| 6 | Lots from the same sale (same pickup, same end time) are scattered instead of grouped, so planning a pickup trip is manual. | Proximity / common region | Medium |
| 7 | The "values may be stale" note is page-wide and has no times in it. Each lot needs its own "checked 3 h ago", flagged when a lot ending soon has old data. | Visibility of system status (H1) | Medium |
| 8 | The floating layout button sits over the cards at the bottom centre. | Fitts, occlusion | Low |
| 9 | 17 of 29 lots have no house or sale name; the cards hide the gap instead of showing "Unknown sale". | Error visibility | Low (data) |

**What works:** the cut-out lot photos look good, prices are right-aligned and easy to scan, and the ended lots fold away.

## Options

**A. Bid sheet (recommended default).** Dense rows grouped by end time: Next 24 h, This week, Later.
- Each row shows a 56 px photo, the title and lot number, and the sale with its pickup town.
- Then the current bid, your max bid (editable in the row), the bid count, and the end time with the countdown in an urgency colour.
- Each row ends with tier chips S/A/B/C you set in one click or by typing 1–4 while it's focused.
- A sticky summary at the top: "Max total $X across Y lots · Z end today".
- About 12 lots fit on one screen. You can sort by any column.

**B. Tier board.** Kanban columns S, A, B, C and Unranked, with compact cards dragged between columns. Each column has its total, and countdown chips go red under 2 h. Good for a ranking session; weaker for "what ends next".

**C. By sale.** One card per sale showing the house, sale title, when it ends, and pickup place and day (with distance from home if set). Its lots sit underneath as a compact strip. This fixes finding 2: the sale banner shows once, as the sale's header, and never stands in for a lot photo. Good for planning pickups.

**D. Keep the gallery, fix the card.** Lot photo or a placeholder, never the sale banner. A countdown pill on the image, a bid line "current → your max", tier chips on hover and focus, and the sale shown as a chip. The smallest change.

**Recommendation:** make A the default, with a "Group by sale" toggle that turns it into C, and keep the gallery (D) as the Display bar's alternate. Do findings 1–3 first in every option: tier chips on the lot, no sale banner as a lot photo, and the decision data on the lot.

## The user's direction (2026-12-01)

The user asked to combine B and C after looking at mockups of A–D. Mockup: canvas https://claude.ai/artifact/7gjCyDrkyruNtnEaibT92n, artboards "Auctions v2" (24 and 48 lots).
- **Top: a tier board.** Columns S, A, B and C, with no Unranked column. It takes 30–60% of the height and grows with its content, and each column scrolls past that.
- **Suggest ranks.** Most lots stay unranked, so one button asks AI to suggest a tier for each unranked lot. Suggestions appear in the columns, dashed, each with accept and dismiss, plus Accept all and Clear. A lot without enough data gets no suggestion.
- **Bottom: unranked lots by sale.** A blend of C and D: each sale is a group with a one-line header (name, pickup, countdown) and gallery cards. A group's width follows its lot count, so small sales share a line and no width is wasted. Cards grow and shrink to fill the group. Past their minimum width, the group's row scrolls sideways.
- Ranking by hand stays: tier buttons on a card on hover or focus, and dragging into a column.
