# ADR-0009 — Mac library grid on NSCollectionView, extended through LibraryFeature

Status: Proposed (engineering default)

## Context
The Mac library shows up to 10,000 items in a masonry grid that keeps image proportions, with a list option, predictable selection and keyboard navigation (LIB-05, WP-2.1). The budget is a first paint under 500 ms and scrolling without dropped frames. The floor is macOS 14 (P-2). Every later Mac library WP (2.2 to 2.12, 3.6, 4.2) puts its views and actions into this window, so the grid technology and the extension surface are expensive to change.

## Decision
- The grid is an `NSCollectionView` in an `NSViewRepresentable`, with a custom `NSCollectionViewLayout` over a pure `GridLayout` (masonry or list frames, visible-rect queries, arrow-key neighbors). Each cell hosts a SwiftUI `CardCell`.
- Selection is a `GridSelection` of item ids in `LibraryBrowser`, not the collection view's own selection. The collection view handles clicks, keys, hover, the context menu, drag out, Paste and Quick Look and reports them to the browser.
- The library read is one store read with plain SQLite column decoding (`RawRow`) plus one batched status call (`SyncEngine.statuses`). Sidebar filters run in memory over that read, with the same rules as SaverCore's `LibraryQuery`.
- Later WPs extend the window through the `LibraryFeature` protocol (commands with shortcuts, a view per sidebar entry, inspector, opened view, toolbar items, an accessory strip, sidebar menus and footer, drag out, drop, Paste, Quick Look file). Each adds one line to `LibraryFeatures.all`. Menu bar commands read the focused value `\.libraryContext`.

## Consequences
- Only visible cells exist, so 10,000 items cost about as much as 50. `GridPerformanceTests` measured a 315 ms first paint and a 1.9 ms 95th-percentile scroll frame in a debug build.
- Grid behavior (clicks, keys, hover) runs in unit tests through the collection view, without XCUITest.
- Features never edit the shell's files except the one registry line, so parallel work does not collide.
- Cells are SwiftUI, so card changes (badges, prices) are SwiftUI code. The grid frame logic is AppKit and needs AppKit knowledge to change.
- A whole-library reload happens on each store commit. It is fast enough at 10,000 items. Much larger libraries will need incremental updates.

## Alternatives considered
- SwiftUI `LazyVGrid`: no masonry, and it keeps rows of equal height.
- SwiftUI `Layout`: not lazy, so every card is built.
- Columns of `LazyVStack`: lazy, but keyboard navigation, scroll-to-selection and hover need scroll offsets, and `onScrollGeometryChange` needs macOS 15.
- GRDB `Codable` records and `LibraryQuery.fetch` for the grid: correct, but over the budget at 10,000 items. `LibraryQuery` stays the shared definition, and a test compares the two.
