# SaverMac

The Mac app: Google sign-in, account switcher, item detail and the session-expired banner (WP-1.2); the library window with sidebar, masonry grid and list (WP-2.1). The hidden refresh web view comes in a later WP.

## Layout

- `App/`: `SaverMacApp` (scene), `AppModel` (accounts, session, network, lifecycle), `AppEnvironment` (configuration).
- `Library/`: `LibraryModel` (the account's `LibraryContents`, Needs attention count, download progress), `LibraryReader` (one store read plus batched statuses), `LibraryBrowser` (one window's sidebar choice, visible items, selection, layout, opened item), `LibraryScope+Sidebar` (sidebar entries and their filters), `ItemDetailModel`, `ItemStatusPresentation` (the `02` §12 strings), `Library.xcstrings` (table `Library`).
- `Library/Grid/` (WP-2.1): `GridLayout` (masonry and list frames, arrow-key neighbors), `GridSelection`, `LibraryGridView` (the `NSCollectionView` and its coordinator), `LibraryCollectionView` (layout, cell, input), `GridCardView` (SwiftUI cards and rows), `ThumbnailCache`. ADR-0009.
- `Library/Shell/` (WP-2.1): `LibraryWindowView` (sidebar, detail, inspector, toolbar), `LibrarySidebar`, `LibraryFeature` (the extension points).
- `Library/Grid/CardPresentation.swift` (WP-9.4): `CardDensity` (five thumbnail widths), `CardStyle` and `TextCard` (media, link, text, quote, palette and catalog cards), `CardStateLabel`. `Library/Overlay/` (WP-9.5): `ItemOverlay` (the opened item over the grid).
- `Pins/` (WP-9.6): `PinsFeature` (P), `PinRules`, `PinnedStrip`, `Pins.xcstrings` (table `Pins`). `Notes/ComposerCell.swift` (WP-9.7): `ComposerModel` and the quick-note cell. `Search/SearchBar.swift` and `Search/SavedSearches.swift` (WP-9.2, WP-9.3).
- `Status/` and `Storage/` (WP-2.9): `StatusFeature` (Needs attention toolbar button), `AttentionModel`, `AttentionView` and `AttentionRow` (the list), `StatusBanners` (session expired, clock skew), `OfflineFeature` (Keep Offline in the item and sidebar menus), `StorageModel` and `StorageView` (`StorageSections`, the Storage tab of Settings), `Status.xcstrings` (table `Status`), `Storage.xcstrings` (table `Storage`).
- `Views/`: root, sign-in, item detail, account menu and banner.
- `Export/` (WP-2.10): `ExportFeature` (Export… in the grid menu, Export Collection… in a collection's sidebar menu, File > Export… (Shift-Command-E) for the selection, else the shown collection, else the library, and File > Export Library…), `ExportPanel` (the folder panel with "Include polished images"), `ExportActivity` (one export at a time, Cancel removes the folder) and `ExportStatusStrip` (progress and the report under the grid; files that are not in the export are listed with the reason and the device). The format is `SaverCore/Export` (ADR-0010). `Export.xcstrings` (table `Export`). `ExportFlowTests`.
- `Hotkeys/` (WP-2.21): global shortcuts (Carbon `RegisterEventHotKey`, exclusive; `CopySymbolicHotKeys` check), `HotkeyCenter.live`, `CaptureCommands` (the capture handlers), the recorder and `ShortcutsSettingsView`, "Open Saver at login" (`SMAppService`). Shortcuts are stored per Mac in `UserDefaults`.
- `MenuBar/` (WP-2.21): the menu bar item (captures, Open Library, Recent saves, Shortcuts…, Quit), the Shortcuts window and the recent-item window.
- `Collections/` (WP-2.4): `CollectionsFeature` (the sidebar row menu of a collection, "New Collection" under the sidebar, `CollectionActions`), `CollectionPrompts` (name sheet, Move Into and Merge sheets, delete alert), `CollectionPicker` (the reusable picker and `CollectionPickerModel`), `Collections.xcstrings` (table `Collections`).
- `Tags/` (WP-2.6): `TagsFeature` (Edit Tags… in the grid context menu; Rename Tag…, Merge Into…, Delete Tag… and Tag Rules… in the sidebar menu of a tag; Tag Rules… under the sidebar), `TagField` (chips, rule badge, add with completion), `TagNameSheets` (rename and merge sheets, the delete alert, `TagSheets`), `TagRulesView` (the rule editor), `TagText`, `Tags.xcstrings` (table `Tags`).
- `Shelf/` (WP-2.12): `ShelfModel` (the ordered list; Copy all, Export, Drag all, paste and drop import), `ShelfStore` (the `shelf` table), `ShelfFeature` (the `LibraryFeature`), `ShelfStripView` and `ShelfTiles` (the strip under the grid), `ShelfFiles` (names, copies, download-first), `ShelfImporter`, `Shelf.xcstrings` (table `Shelf`).
- `Import/` (WP-2.8): Paste, drag-in and the open panel. `ImportFeature` (the `LibraryFeature`: paste, drop, context menu entries, toolbar button, status strip), `ImportCommands` (File > Import Files…), `ImportPasteboard` (reads a pasteboard), `ImportBuilder` (input to `Capture`), `ImportService` (one `saveCapture` per input, destination), `ImportActivity` and `ImportViews` (strip, drop and paste target for the empty library), `Import.xcstrings` (table `Import`).
- `Organize/` (WP-2.3): `OrganizeFeature` (the C, F, T, E and Delete keys and context menu entries), `OrganizeActions` (the writes), `OrganizePrompts` (the collection chooser and the tag sheet), `Organize.xcstrings` (table `Organize`).
- `Trash/` (WP-2.3): `TrashFeature` and `TrashView` (the Trash entry: table with days left, Restore, Delete Now), `TrashModel` (restore, purge, the "Permanently deleted" notices), `Trash.xcstrings` (table `Trash`).
- `Inspector/` (WP-2.2): `InspectorFeature` (the `LibraryFeature`: inspector, drag out, Edit > Copy, Copy Original, Space), `ItemInspectorView` and `BatchInspectorView`, `InspectorFields` (rows per type), `InspectorSections` (tags, collections, flags, notices), `BatchEditor` (the edits), `OriginalFile`, `OriginalPromise` (file promise), `OriginalTransfers` (download first, named copies, clipboard, Quick Look), `Inspector.xcstrings` (table `Inspector`).
- `Settings/` (WP-2.11): `SettingsView` (the Settings window, one pane per tab), `SettingsModel` (`user_settings` fields through `SyncEngine.write`, the storage limit), `LocalSettings` (settings of this Mac, `local-settings.json` in the store root), `AccountSettingsPane` with the sign-out and delete-account sheets, `AppModel+Account` (sign-out, switch warning, delete account), `AccountDeparture` (the `delete_account` request, "remove downloaded content"), `UnsyncedWork`.
- `Onboarding/` (WP-2.11): the first-run pages and `MacPermission` (why, what did not happen, how to retry).
- `Reader/` (WP-4.2): `ReaderFeature` (Return or double-click on an article, or on a bookmark with a `reading_content` row, opens `MacReaderView`: the state line with Retry, the article column and the note beside it), `ReaderWebColumn` (the `ReaderWebController` web view from SaverCore `Reader/`), `Reader.xcstrings` (table `Reader`).
- `Items/` (WP-3.6): `ItemsFeature` (Space on a catalog card, Return opens the record), `CatalogCard` (grid card of products and auctions, `CatalogInfo`, `ItemCardReveal`, the badge label), `ItemRecordView` (the record, catalog image controls, read state), `ListingFieldRow` (inline edit), `ItemsText`, `Items.xcstrings` (table `Items`). Shared logic: SaverCore `Items/`.
- `Items/Observations/` (WP-3.7): `ObservationsSection` in the record (`PriceHistoryView` with `PriceChart` and the Keepa panel, `ComparablesView` with the Compare with… sheet), `ComparisonOpener`, `ObservationsText`, `Observations.xcstrings` (table `Observations`). Shared logic: SaverCore `Items/Observations/` (`PriceHistory`, `ExternalHistory`, `KeepaChart`, `SimilarSearch`, `Comparison`, `ObservationsModel`).
- `Localizable.xcstrings`: UI strings. Settings and onboarding strings are in `Settings/Settings.xcstrings` and `Onboarding/Onboarding.xcstrings` (`LocalizedStringResource.settings(_:)` and `.onboarding(_:)`).

## Behavior

- The app uses `AccountSwitcher` and starts the engine's trigger loop (launch, 5-minute timer, Realtime). When the app becomes active, it refreshes the session (at most once a minute) and syncs. A refresh is the only way to see a session that was revoked elsewhere, because the access token stays valid for one hour.
- The library reloads when the store changes. Thumbnails download eagerly. The original downloads when you open the item, with progress. The grid renders from thumbnails, decoded off the main thread; it never waits for an original.
- "Image still arriving from <device>, last seen <time>": the device is the `origin_device_id` of the pending asset, from the pulled `devices` row. `last_seen_at` is a silent field, so the time is the value of the last pull of that row. The device was seen at that time or later.
- Store: `~/Library/Application Support/Saver`. Sessions: the login Keychain (`KeychainSessionStorage`, service `com.saver.session`), under `LoginKeychain`'s rules: no call shows Keychain UI, and each item's account carries a hash of the build's designated requirement (`session.<user id>@<hash>`). A build with another signature (an ad hoc rebuild, a reinstall of another build) does not see the old item, so the app opens with the session-expired banner and the user signs in once; it never waits on a Keychain dialog. A Developer ID build keeps one requirement across versions, so its sign-in survives updates and reinstalls. Tests: `KeychainSessionStorageTests`.

## Library window (WP-2.1)

- Sidebar: Inbox, All, Favorites; Quick notes, Bookmarks, Links, Images, Ideas, Items, Reading, Files; Collections (one level); Tags; Trash. The entries are SaverCore's `LibraryScope`, the list the iPhone app uses. The filters run in memory with the rules of `LibraryQuery.items`; `MacLibraryFlowTests` compares them.
- Grid: masonry, image proportions kept (a box outside 4:1 to 1:3 fits the image inside it); thumbnail size slider; list toggle. Both settings persist per Mac (`library.mode`, `library.thumbnailSize`). Type, date and source show on hover only. Every card has a state line (TEST-26).
- Selection: by item id. Layout changes keep it. Filter changes keep it, but only visible selected items count for actions and the inspector. A click or key starts from the visible selection.
- Keys while the grid has focus: arrows move (Shift extends), Space toggles Quick Look for selected items whose original is here, Return opens the item in place of the grid (Back or Command-[ returns), Escape clears, Command-A selects all. Double-click opens.
- The inspector shows `ItemDetailView` for one selected item and a count for several. The toolbar button or Command-Option-I hides it.

### Extension points for later WPs

Implement `LibraryFeature` (`Library/Shell/LibraryFeature.swift`) and add one line to `LibraryFeatures.all`. Every hook has a default that adds nothing.

| Hook | For |
| --- | --- |
| `commands(_:)` → `[LibraryCommand]` | grid context menu entries; a `LibraryShortcut` makes it a key while the grid has focus (single keys like F, or Delete) |
| `destinationView(_:context:)` | a view instead of the grid for a sidebar entry (Trash) |
| `inspector(_:)` | the inspector for `context.selectedItems` |
| `openedView(_:context:)` | what Return and double-click open, per item |
| `openedViewEditsNote` | the opened view has the note editor, so the overlay leaves the note out of its details |
| `toolbarItems(_:)` | toolbar items after the built-in ones |
| `accessory(_:)` | a strip under the grid (shelf) |
| `sidebarCommands(_:context:)`, `sidebarFooter(_:)` | sidebar row menus; controls under the sidebar |
| `dragWriter(_:context:)` | a pasteboard writer per item for drag out (file promises) |
| `dropTypes`, `drop(_:context:)` | drag into the grid; drags that start in the grid are refused |
| `canPaste(_:context:)`, `paste(_:context:)` | Edit > Paste while the grid has focus |
| `canCopy(_:context:)`, `copy(_:to:context:)` | Edit > Copy while the grid has focus |
| `previewURL(_:context:)` | the file Space shows; default is the original when it is here |

`LibraryContext` gives `app`, `library` (`contents`, `engine`), `browser` (`destination`, `selection`, `selectedItems`, `narrowing` for search results, `open(_:)`, `mode`). Menu bar commands read `@FocusedValue(\.libraryContext)`.

## Import (WP-2.8)

Paste (Edit > Paste while the grid has focus), drag-in (grid or empty window), File > Import Files… (Shift-Command-I) and the toolbar button put content into the library. Each input becomes one item in one `saveCapture` transaction, so it syncs like any other item. No clipboard history: the pasteboard is read only on a Paste or a drop, and menu validation looks at type names only.

| Input | Item | Assets |
| --- | --- | --- |
| Image file that ImageIO decodes | `image`, title = file name, `dominant_color` | `original` (the file's bytes, cover) and `thumbnail` |
| Other file, or an image ImageIO cannot decode | `file`, title = file name | `original` |
| Web address (also text that holds only an address) | `link`, `source_url`, `source_domain`, `source_title` when the source app gave a name | none |
| Text | `text`; the text is the first note revision | none |
| Text over 400,000 bytes | `file` "Pasted text.txt" (one note op must fit in a 1 MB push) | `original` |
| Image data with no file | `image` | `original` as PNG (PNG data is kept as it is) and `thumbnail` |

Every item has `captured_by = import` and every asset has `acquisition = import`. When a pasteboard holds several kinds, the first present kind wins: file URLs, promised files (Photos, images dragged from a web page), image data, web URLs, text. So a Finder copy gives the file, not its icon. Promised files are received only in the grid's drop handler: AppKit raises an exception that cannot be caught when `receivePromisedFiles` runs outside a drop. So Paste and a drop on the empty window do not read promises; they use image data. A folder is not imported: it shows in the strip with the reason.

Where items go: the collection the window shows, else the default collection of Settings, else the Inbox. A deleted collection does not count. The collection follows the save as one more op; if it fails, the item stays saved in the Inbox and the strip says so.

Tag rules: items and memberships are written with `SyncEngine.write`, which applies the type, domain and collection rules on this Mac (WP-2.6, `SaverCore/Tags/`). `sync_push` applies them again on the server with the same row ids. `ImportSyncTests` checks the server side for imported items.

The empty library and an empty filter show no grid, so `ImportViews.libraryImportTarget` (one modifier in `LibraryWindowView`) makes the detail area accept drops, and Paste when it has focus. Check these by hand (no automated UI test):

1. Empty library: drag a file from Finder into the window. The strip says "Saved 1 item to your library." and the item shows.
2. Click the empty area, press Command-V with a copied image: the image is saved as a PNG.
3. Drag an image from a Safari page and a photo from Photos into the grid (not the empty window): each keeps its original format. This path has no automated test, because AppKit allows promised files only during a real drag.
4. Copy a link in Safari and paste: a `link` item with the page title.
5. Drag a folder: the strip says it is a folder and nothing is saved for it.

## Organize and Trash (WP-2.3)

- Keys while the grid has focus act on the selected items it shows (also in the context menu): C opens the collection chooser (a mark per collection for all, some or none of the items; a click adds every item or, when all are in it, removes every item; Return in the search field adds to the first match), F and E switch favorite and archived (a mixed selection gets the flag; a selection where every item has it loses it), T opens the tag sheet (add a tag to every item, remove a tag from every item), Delete moves the items to Trash with no question. Not in Trash.
- Writes: `favorite` and `archived` (last-writer-wins fields), `SyncEngine.setMembership` (one batch of `item_collections` rows), `addTag` and `removeTag` (`item_tags` rows), `moveToTrash` (the `delete` op). Inbox follows at the next library reload.
- Trash replaces the grid with a table, most recently deleted first: name, type, deletion date and days left (30 minus whole days since `deleted_at`; "Less than a day left" until the nightly sweep). Restore is the `restore` op. Delete Now and the Delete key ask first, then send the `purge` op; the item leaves Trash at once. Return or a double-click opens the item. Items purged on another device leave the table at the next pull.
- A restore answered `purged` shows "Permanently deleted on <date>; it can't be restored." at the top of Trash, with the title when this run restored the item. Dismiss clears the `purged` entries of Needs attention.

## Shelf (WP-2.12)

- The shelf is an ordered list of library items on this Mac (DEC-04). It lives in the `shelf` table of the account's store and never syncs. The toolbar button shows or hides the strip under the grid. "Add to Shelf" (grid context menu) appends the selected items in the order the grid shows them. A drag from the library grid onto the strip adds the grid's selection; it is not an import.
- Each tile shows its number. Drag a tile to reorder, use the mark in its corner (or the context menu) to remove it, "Clear" removes all. Items in Trash stay on the shelf, marked "In Trash", so the numbers hold. Items that are purged leave the saved shelf at the next launch.
- Copy all writes one pasteboard item per shelf item, in shelf order: a named copy of the original (file URL) for an item with a file, the link or text for an item without one. The strip says "Some apps paste only the first item." Copies are in the temporary folder (`SaverShelf/<account>/<batch>/<NNN>/<name>`), clones on APFS, so an app that edits one never changes the library's blob. Folders older than a day go at the next copy.
- Export to folder copies the originals as `01 Title.ext`, `02 Title.ext`, ... The number is the place on the shelf, so an item with no file leaves a gap; the notice names it. A file that exists is never overwritten (`01 Title 2.ext`).
- An original that is on the server and not on this Mac downloads first, with "Downloading n of m originals…". A file that cannot be had (no connection, still arriving from another device, failed) is left out and named in the notice. Nothing else replaces it. When nothing can be copied, the pasteboard stays as it was.
- Drag all (the button in the header) starts one dragging session with one item per shelf item. An original that is not here becomes a file promise: the download runs when the other app takes the file.
- Paste (Edit > Paste while the strip has focus) and drops from other apps import files and images: files keep their bytes (role `original`, acquisition `import`), a bitmap with no file is stored as PNG, an image gets a thumbnail, and the item has no collection, so it is in Inbox. The new items are added to the shelf. The shelf reads the pasteboard only on Paste. Links and text are not imported here.
- The shelf adds no hooks for the grid's Paste, drop or drag out; those belong to the library (WP-2.8, WP-2.2).

## Inspector (WP-2.2)

- The inspector (`InspectorFeature.inspector`) replaces `ItemDetailView` next to the grid. One item: the content (the original image, or its thumbnail dimmed under the download progress or the arriving text; Quick Look of a file or PDF; the text of a note or idea; the link of a bookmark, link, article or video), title, type, acquisition label ("Screenshot" or "Saved image"), origin, dimensions, format, size, sync and content state, source and image address, note (read-only; "Open to Edit" opens the item, WP-2.5), tags, collections, Favorite, Archived, dates and the app it was saved from. The rows per type are `InspectorField.fields(for:)`.
- Several items: the count, the types, the originals (how many, how many download first, how many are still arriving) and the same tags, collections and flags. A tag or collection on only some items says "n of m" and has a button that adds it to all. A mixed flag shows "(some items)"; a click sets it on every item.
- Each edit is one local transaction over every selected item (`BatchEditor`; SaverCore `updateTags(itemIDs:add:remove:)`, `setMembership`, `setFavorite`, `setArchived`), so its ops are next to each other in the outbox and push together.
- Originals: a drag out of the grid gives one file promise per item (`OriginalPromise`). The file is written when the other app takes it; an original that is not on this Mac downloads then, ahead of the queue, with progress (`SyncEngine.fetchNow`), and is checked against its sha256. Edit > Copy, the context menu "Copy Original(s)" and the inspector button put named copies (`<title>.<ext>`, clones on APFS, in the temporary folder) on the pasteboard, in grid order, after the same download. Space shows the named copy; when the original is not here, Quick Look reloads when the download ends. A thumbnail never replaces an original. An original that another device has not uploaded yet is not offered. A failed or offline download writes no file and the inspector says why and how to retry.
- Identifiers: `inspector.single`, `inspector.batch`, `inspector.multiple`, `inspector.types`, `inspector.<field>` (`InspectorField`; the title is `detail.title`), `detail.{image,progress,arriving,content,sync,source,note}`, `inspector.tag.<norm>`, `inspector.collection.<id>` (each with `.remove` and `.addAll`), `inspector.tags.add`, `inspector.collections.add`, `inspector.copyOriginal`, `inspector.copyOriginals`, `inspector.originals`, `inspector.progress`, `inspector.notice`, `inspector.editNote`.

## Search and filters (WP-2.7)

- The search bar (WP-9.3, below) has the words and a Filters popover: type (any of), collection (with its subcollections), date saved (Today, Past week, Past month, Past year, or a custom range of whole days) and color (12 hue buckets and white, grey, black from `dominant_color`; any of). Words, filters and the sidebar choice combine. Results show in the grid's order (newest first); the selection follows `narrowing` like any filter change.
- Words: every word must match the start of a word in a title, source title, source site or link, note, tag, or the article text and transcript on this Mac (SaverCore `Search/`, local FTS5). `SearchTextIndex` fills `search_text` from the current `article_html` and `transcript` files in the cache before each search; when the file leaves the cache, its text leaves search.
- Online, the `search` RPC adds the server's matches by item id. A match that only the server found through article or transcript text that is not here is counted in the strip as "n need a connection to open" (a click selects them). Server matches of items not pulled yet are counted, not shown. Offline, or when the request fails, the strip says "Results cover this device only" (Retry when the server failed). Filters without words read only synced rows, so they need no such note.
- State is per window (`LibrarySearchModels`), in memory. The server answer is reused while only the library changes; a change of words, filters or Trash asks again.

## Library refresh (Phase 9)

- Window (WP-9.3): a search bar above the grid (at most 720 pt wide; Command-F). Return turns the text into a chip, Backspace in an empty field removes the last chip, Escape clears the bar. Chips are words, `"a phrase"`, `-word`, a type (`images`, `notes`, `links`…), `#tag`, `site:host`, a color (`red`, `blue`…) or a date (`today`, `yesterday`, `last week`, `this month`, `last year`, `3 days ago`, `2025`, `march`, `march 2025`); they narrow together with the Filters popover, now at the end of the bar (SaverCore `SearchChipParser`, `ChipSearch`). While the bar has focus a row of suggestions shows under it. The inspector is hidden in a new window (Command-Option-I).
- Saved searches (WP-9.2): the bookmark button saves the chips under a name. They show in the sidebar under "Saved Searches" (click: All with those chips; menu: Rename…, Delete) and are kept per account in `local-settings.json`; they do not sync.
- Cards (WP-9.4): images and snips show the image only; links, bookmarks, articles, videos and files show a cover or placeholder with the title and site; notes and ideas show their text on paper (a text in quotation marks with "— Name" is a quote card, a note of only `#rrggbb` colors is a palette); products and auctions keep the catalog card. The toolbar slider has five densities (180, 240, 300, 400 and 520 pt; default 300). The state label is a glyph when synced and a glyph with words otherwise.
- Overlay (WP-9.5): Return or a double-click opens the item over the dimmed grid: the media (or a feature's opened view: reader, record, transcript, note) on the left, actions (Favorite, Pin, Open source, Trash), when it was saved and the inspector sections on the right, with the note editor (`NoteSection`) unless the opened view has it (`openedViewEditsNote`: record, reader, note). One `ItemDetailModel` serves the media and the details. Left and Right page through the grid's order, Escape or a click on the dim closes it. The surface takes a 10 % tint of `dominant_color`.
- Pins (WP-9.6): P pins the selection, or unpins it when every selected item is pinned. On All and Inbox without a search, a strip above the grid shows the pins in their synced order (`items.pin_key`, a fractional index; last writer wins); a drag onto another tile moves a pin there; the tile menu unpins. Pinned items stay in the grid. A card dragged from the grid onto a tile is pinned in that tile's place, or last when dropped on the strip itself. Cards and tiles carry their item id as `com.saver.library-item` (`ItemDrag`, declared in `project.yml`); the grid and the import targets refuse that type, so a card dropped back on the window is never imported again. A card without an original (a bookmark, a note) drags within Saver only.
- Quick note (WP-9.7): on All, Inbox and Quick notes, in grid mode without a search, the first cell is a note field. N focuses it. The first keystroke keeps a draft on this Mac (`NoteDrafts`, context `library-composer`; the note windows do not reopen it); Command-Return saves one note; Escape on an empty draft discards it; Command-Shift-F moves the draft to a note window. An unfinished draft comes back after a relaunch.
- Identifiers: `search.{searchBar,field,save,saveName,clearBar,suggestions,filters}`, `search.chip.<text>`, `search.chip.remove.<text>`, `search.suggestion.<id>`, `sidebar.savedSearch.<uuid>`, `pins.strip`, `pins.tile.<id>`, `pins.unpin.<id>`, `overlay`, `overlay.{dim,previous,next,favorite,pin,openSource,trash,close,saved,source,content}`, `detail.image` and `detail.arriving` (the overlay's media), `composer`, `composer.{editor,draft,failed}`, `quote-attribution-<id>`, `palette-<id>`.
- Tests: SaverCore `PinOrderTests`, `SearchChipParserTests`, `SyncTriggerTests` (`make test-apple`); `SavedSearchesTests`, `SearchBarModelTests`, `CardPresentationTests`, `GridCardSizingTests`, `ItemOverlayTests`, `PinnedStripTests`, `ComposerCellTests` (`make test-apple-mac`); `LibraryRefreshUITests` (stack and Automation Mode).

## Collections (WP-2.4)

- One concept for boards and destinations (DEC-03): one level of nesting, an item in many collections shows once. SaverCore: `createCollection`, `renameCollection`, `moveCollection(toIndex:)`, `deleteCollection` (WP-2.24), and `setCollectionParent`, `mergeCollection`, `setMembership`, `collectionDestinations`, `rememberDestination`, `rememberedDestination` (`Collections/SyncEngine+Collections.swift`).
- Sidebar row menu of a collection: New Collection…, New Subcollection… (top level only), Rename…, Move Up, Move Down, Move Into… (a top-level collection without subcollections), Move to Top Level, Use for New Saves (`user_settings.default_collection_id`), Merge Into…, Delete… (asks first). "New Collection" under the sidebar. A new collection opens; after a merge the window shows the target, after a delete Inbox.
- Delete: the memberships are tombstoned, then the collection; subcollections move to the top level; items in no other collection are in Inbox again. A membership of a deleted collection never counts (`02`, Inbox).
- Merge: one batch. Items of the source get a membership in the target (an item in both keeps its one membership), the source's memberships are tombstoned, subcollections move under the target (to the top level when the target is a subcollection), the default collection and collection tag rules that name the source move to the target, then the source is deleted.
- `CollectionPicker` (reuse it for any collection choice): a search field; "Default for new saves", "Recent" (the collections that most recently got an item, from `item_collections.added_at`, on any device) and "All collections"; matches when you type, names that start with the text first; "Create" for a new name. Up and Down move the highlight, Return picks, Escape closes. Modes: `.membership(itemIDs)` (marks for all, some or none of the items; a pick adds every item or removes every item; stays open) and `.destination(allowsInbox:)` (one pick, then `onPick`). It reads and writes through the engine only, so a panel outside the library window can show it.

## Tags and rules (WP-2.6)

- Tags come from the user or from a rule (LIB-03). Nothing proposes tags from item content. `TagField` completes from the library's tag names: names that start with the typed text, then names with a later word that starts with it, most used first, without names that every edited item has. Commas separate tags. Up and Down move the highlight, Return adds.
- A rule adds one tag when an item is saved from a website (the host or a subdomain; `www.` and the port do not count) or of a type, or when an item is added to a collection. Rules do not change items that are already in the library. `SyncEngine.write` applies them on this Mac (SaverCore `Tags/`); `sync_push` applies them again on the server with the same row id (UUIDv5 of item and rule), so there is one row. Matching follows `tag-rule-cases.json`, as in SQL and TypeScript.
- A rule tag has a gear, a dashed border and "Added by rule: Website is example.com" ("Type is …", "Collection is …"; "(deleted)" when its collection was deleted). Remove it like any tag: the tombstone keeps the row id, so the rule does not add it again on any device. With several items selected, a tag on some of them says "n of m". Only `TagField` (Edit Tags…) shows the badge now; the inspector (WP-2.2) and the T sheet (WP-2.3) show the tag without it (open item in `21`).
- Rename, merge and delete are each one batch in one local transaction: per item, an add of the new name, then tombstones of the old rows, so a push that splits the batch never leaves an item untagged. An item that has the new name already keeps its row. The new row is a user tag. Rules that add the old name add the new name from now on. A rename to a name that exists merges the two. Delete asks first; when rules add the tag, "Delete Tag and Rules" also deletes the rules, else they keep adding it to new saves. The window follows a renamed or merged tag and shows All after a delete.
- Tag Rules…: the rules with an on/off switch, Edit and Delete, and a form (When: Website is, Type is or Collection is; Add tag). A pasted address is saved as its ASCII host. Deleting a rule keeps its tags on the items.
- Identifiers: `tags.field`, `tag-chip-<norm>`, `tag-badge-<norm>`, `tag-remove-<norm>`, `tag-suggestion-<norm>`, `tags.editor`, `tags.done`, `tags.rename.{name,confirm,merges}`, `tags.merge.{search,confirm}`, `tags.merge.target.<norm>`, `tags.rules` (button under the sidebar), `tags.rules.editor`, `tags.rules.done`, `tags.rule.{kind,domain,type,collection,tag,save,message}`, `tags.rule.<id>`, `tags.rule.{enabled,edit,delete}.<id>`.

## Status, offline and Needs attention (WP-2.9)

- Status text comes from `SyncEngine.status(of:)` and `statuses(of:)` (SaverCore `StatusDerivation`, the `02` section 12 fixture). No view computes status.
- Needs attention lists the entries of `SyncEngine.attention()` and the failed jobs of `processingFailures()` (reading, transcript, cut-out). Retry on a sync problem releases its paused ops. Retry on a job queues one `rerun` op; the line says "Retry queued" until the server answers. For `target_deleted`: "Keep as new item" copies the edited item to a new id, "Discard" drops the paused ops and the row returns to the server's version. Dismiss removes a notice.
- The banners: "Sign in again" when the session expired (work stays queued), and a clock notice when the last push reported a skew above 5 minutes.
- Keep Offline: item menu, sidebar menu of a collection (members and members of its subcollections), and "Keep entire library offline" in Storage. Pins are per device (`offline_pins`).
- Storage: bytes per collection (a file used in two collections counts in both rows), and the groups Pinned, Not uploaded, Thumbnails and Cache, which add up to the total. "Clear cache" removes only uploaded files that no pin, upload, outbox op or kept row needs. Thumbnails stay.
- Sign-out warning with unsynced counts is in Settings, Account (WP-2.11).
- Identifiers: `toolbar.attention`, `attention.{list,empty,done,error,message,retrying}`, `attention.row.<id>`, `attention.<action>`, `banner.clockSkew`, `storage.{total,collection.<id>,uncollected,clearCache,cleared,keepLibrary,progress,error}`.

## Notes (WP-2.5)

- New Note (File menu, Command-N, toolbar, grid menu) writes a `drafts` row first, then opens a small window with the editor, Save and Cancel. Typing goes into the draft about 0.4 s after it stops, and when the app quits. Save makes one `note` item with the draft id, its first revision and the default collection, in the transaction that deletes the draft (`SyncEngine.saveNoteDraft`); a second Save for the same id adds no item. Cancel deletes the draft. A window closed without Save or Cancel keeps its draft: "Unfinished notes" under the sidebar opens it again, and every draft of the account reopens when its library opens, also after a restart. Drafts never sync.
- Saved notes: Return or double-click on a note opens `NoteDocumentView`; other items edit their note in `ItemDetailView` (`NoteSection`). Typing autosaves into a revision about 0.5 s after it stops and pushes at most every 30 s and when the editor closes (`02` coalescing, SaverCore `NoteEditor`). Typed text is written as a child of the version it was typed over, so a pulled version never replaces it.
- The editor is Markdown source with live styling (headings, bold, italic, lists, links, code) and a formatting bar; Command-B, Command-I and Command-K format the selection (SaverCore `NoteFormatting`, `NoteStyling`).
- Conflict (more than one leaf): the editor is replaced by a banner that names every version (letter and device), Keep A, Keep B and so on, and Combine. Combine opens every version side by side, read-only, with an editor that starts with version A; nothing is merged automatically. Each choice writes one revision whose `parent_rev_id` and `resolves` name the versions the user saw; a version that arrives later stays a leaf.
- Identifiers: `toolbar.newNote`, `notes.unfinished`, `noteDraft.{window,editor,save,cancel,failed}`, `note.editor` (opened note), `detail.noteEditor` (item detail), `note.sync`, `note.source`, `note.saveFailed`, `notes.format.<format>`, `note.conflict`, `note.version.<n>`, `note.keep.<n>`, `note.combine`, `note.combine.{editor,save,cancel}`, `note.combine.version.<n>`.

## Quick capture (WP-2.23)

- Quick capture (Control-Shift-S) and Quick note (Control-Shift-N), from the shortcut or the menu bar, open a floating panel above the app in front (`QuickCaptureController`, connected in `SaverMacApp.init` by `QuickCaptureFeature.install`). The panel does not activate Saver, so the app in front has the focus again when it closes.
- Quick capture reads the clipboard once, when the panel opens (`QuickCaptureClipboard`, the Paste rules of `ImportPasteboard`). Quick note does not read it. The panel shows the clipboard with "Save clipboard", the note editor (`NoteEditorPane`), tags and the collection, then Cancel (Escape) and Save (Command-Return).
- The panel is a draft until Save (`QuickCaptureDrafts`): the `drafts` row holds the note, and `drafts/<id>.quickcapture/` holds the choices and copies of the copied files and images. Save makes one item for each clipboard item, or one `note` item; Cancel removes the row and the folder. Unfinished drafts open again when the account's library opens.
- macOS 15.4 and later can ask before Saver reads the clipboard. The panel says so while it reads, and says what to do when the answer is no (21, WP-2.23 open items).
- Identifiers: `quickCapture.{panel,note,tags,collection,saveClipboard,empty,denied,error,cancel,save}`.

## Track Listing (WP-3.10)

- File > Track Listing… (Shift-Command-L) and "Track Listing…" in the menu bar menu open a window with an address field; it takes more than one address. Track saves each one as an item at once (`SyncEngine.trackListing`), then the hidden web view reads it (`ListingFiller`, SaverCore `ListingCapture/`).
- Paste in the grid, or a drop of a link or a `.webloc` file: an address that the adapter registry matches (HiBid, LiveAuctioneers, Proxibid lot pages) is tracked; other addresses go to Import as links.
- The strip under the grid shows "Reading n listings…". The inspector and the opened item show the Listing section: each value or "Unknown", when it was read, and on failure "Could not read listing" with Retry and Open in Window (a visible web view on the same data store; Read Listing reads the page you see).
- Reads run one at a time, at launch, when an account opens and when the app becomes active. Values do not update until WP-3.3.
- Tests: `TrackListingTests` in `make test-apple-mac` (no stack). Decisions and open items: `docs/dev-plan/21-decisions-and-risks.md`.

## Item cards and record (WP-3.6)

- Products and auctions show as catalog cards: a square frame on the worker's neutral backdrop, the polished image when `polish_state = ready` and "Use original" is off (else the original's thumbnail inside a margin), the title, and the price or the badge `2d 1h · $100` with its freshness dot. Hover, or Space on the one selected card, shows the seller, the date saved and the gallery. Space on other items is still Quick Look; Quick Look of a catalog card is in the context menu.
- Return or a double-click opens `ItemRecordView`: the image and the gallery of originals (a click shows one), the badge and "Updated …" or "As of …", the seller, the source, every value with "Unknown" and an edit button, "Edited by you" and "Use site value", Use original, padding, shadow and Re-run, the WP-3.10 read state, the sync state and the note. The inspector keeps the WP-3.10 Listing section.
- Auction corrections are `user_overrides` keys; product corrections write the `product_details` column. Values cannot change while this Mac reads the listing. Details: `docs/dev-plan/21-decisions-and-risks.md` (WP-3.6).
- Identifiers: `card-polished-<id>`, `card-price-<id>`, `card-badge-<id>`, `card-hover-<id>`; `record`, `record.{image,polished,gallery,title,seller,badge,price,freshness,source,fields,polishState,useOriginal,rerun,sync}`, `field.<key>` with `.value`, `.unknown`, `.edit`, `.input`, `.save`, `.edited`, `.useSite`.
- Tests: SaverCore `ItemCardTests`, `ItemDetailTests`, `AuctionBadgeTests` (`make test-apple`); `CatalogCardFlowTests` (`make test-apple-mac`).

## Price history and comparisons (WP-3.7)

- The record shows "Price history": this app's `own_refresh` and `visit` observations as a chart (circle: refresh, diamond: visit) labeled "Observed by this app since <date>". A line joins two points only when they are less than twice the cadence interval apart; product visits are never joined. `external` rows are not in the chart.
- Amazon items with an ASIN show "External: Keepa" (Keepa's chart image, loaded on this Mac when online; offline: "The Keepa chart needs an internet connection."). Where no external chart shows: "No price history available. This app has recorded <n> prices since <date>."
- "Comparisons": links grouped as Same variant, Alternative, Comparable, also on the related item. A click opens the related item in place of the record, or the web address in the browser. The row menu changes the relation or removes the link. "Compare with…" adds a saved item or a web address. "Search <site> for similar" (Amazon, HiBid, LiveAuctioneers) opens the site's search for the title.
- Identifiers: `observations`, `observations.{chart,label,external,external.offline,noHistory}`, `comparisons`, `comparisons.{empty,add,searchSimilar}`, `comparison.<id>`, `comparison.menu.<id>`, `compare.{mode,search,candidates,address,relation,confirm}`.
- Tests: SaverCore `ObservationsTests` (`make test-apple`); `ComparablesTests` (`make test-apple-mac`).

## Keepa price history (WP-4.7)

- `Keepa/`: `KeepaFeature` (the `.keepaHistory(itemID:engine:)` modifier on `ObservationsSection`), `KeepaSettingsSection` in Settings › Shopping, `KeepaText`, `Keepa.xcstrings` (table `Keepa`). Shared logic: SaverCore `Keepa/` (`KeepaClient`, `KeychainKeepaKeyStore`, `KeepaHistoryUpdater`).
- Off until the user saves a Keepa API key. The key is a generic password (service `com.saver.keepa`) in this Mac's login keychain, under the same `LoginKeychain` rules as the session (a build with another signature does not see it); it does not sync. With a key, the record of a saved Amazon item reads its Keepa history when the Mac is online, at most one time a day per item (times in `UserDefaults`, `keepa.fetched.<user id>`), and queues `external` reports. The record still shows Keepa's chart image for the history.
- Identifiers: `settings.keepa.{key,save,remove,error}`.
- Tests: SaverCore `KeepaClientTests` (`make test-apple`), `KeepaStackTests` (`make test-apple-scenarios`).

## Configuration

`SAVER_SUPABASE_URL` and `SAVER_SUPABASE_ANON_KEY` (setting group `saverMacStack` in `apple/project.yml`) go into Info.plist. They default to the local stack. Set the hosted values when the hosted project exists.

DEBUG builds accept these launch environment overrides, for tests:

| Variable | Effect |
| --- | --- |
| `SAVER_SUPABASE_URL`, `SAVER_SUPABASE_ANON_KEY` | Server |
| `SAVER_STORE_ROOT` | Absolute store path; also a separate Keychain service |
| `SAVER_SESSION_STORAGE=memory` | Sessions in memory, not in the Keychain |
| `SAVER_DEVICE_NAME` | Device name sent to `register_device` |
| `SAVER_SESSION_CHECK_SECONDS` | Shortest time between session checks on activation |
| `SAVER_SKIP_ONBOARDING=1` | Skip first-run onboarding (UI tests) |

DEBUG builds also show an email and password form for local-stack test users. Release builds do not contain it.

## Signing

Developer ID, hardened runtime (Release), not sandboxed. Until WP-0.11 is done, builds are signed ad hoc (`CODE_SIGN_IDENTITY: "-"`). Debug builds have no hardened runtime, because hosted unit tests load an ad hoc test bundle into the app.

## Tests

- `make test-apple-mac`: `SaverMacTests`. `ImageArrivingTests` (status fixture, no stack) and `MacM1FlowTests` (the `MacM1UITests` steps through the models, against the local stack). WP-2.1: `GridLayoutTests`, `GridPerformanceTests` (10,000 seeded items: first paint and scroll frames) and `MacLibraryFlowTests` (the `MacLibraryUITests` steps through the collection view in an offscreen window); no stack.
- WP-2.8 in `make test-apple-mac`: `ImportTests` (each input kind, original bytes, PNG for bitmap data, promised files, folders and unreadable files, destination, outbox and upload queue, the `source_domain` fixture; private pasteboards, no stack) and `ImportSyncTests` (against the local stack: the server applies tag rules to imported items, and a second device downloads an imported file byte for byte).
- WP-2.11 in `make test-apple-mac`: `SettingsTests` (synced fields reach another device and come back; settings persist across launches), `OnboardingTests`, `SignOutTests` (unsynced counts; "remove downloaded content" keeps unsynced files; the switch warning), `AccountDeletionFlowTests` (wrong email, right email, other accounts stay), `SettingsViewsTests` (layout smoke test; set `TEST_RUNNER_SAVER_SNAPSHOT_DIR` to write a PNG of each pane).
- WP-2.4: `CollectionsTests` in SaverCore (`make test-apple`: nesting limit, delete returns items to Inbox, merge moves memberships, an item in two collections shows once, TEST-01, picker sections) and `CollectionsFeatureTests` in `make test-apple-mac` (sidebar row menu, the window after merge and delete, picker model, layout smoke test; no stack).
- WP-2.3 in `make test-apple-mac`: `InboxTests` (keys through the grid's collection view; Inbox, sidebar count and `LibraryQuery` agree after each step; no stack) and `TrashFlowTests` (days left, Restore, Delete Now; then two engines against the local stack: delete, restore and purge reach the other device, and a late restore gets the notice). The XCUITest is `TrashUITests`.
- WP-2.12 in `make test-apple-mac`: `ShelfTests` (order and persistence across a closed and reopened store, Add to Shelf order, Copy all in order, file names, Export numbering, download-first with progress, offline and arriving items named, one writer per item for Drag all and its file promise, paste and drop imports, strip tiles, drops and remove; no stack, a transport that serves blobs from memory). The drag session itself needs a real mouse event and is not tested.
- WP-2.7 in `make test-apple-mac`: `SearchTests` (each field, words across fields, `search_text` follows the cache, plain text of articles and transcripts, filters combine, the offline and failed-server strip, merge with a fake server; `testServerSearchOnTheStack` calls the real RPC from two devices of one user and a stranger).
- WP-2.6: `TagRuleTests` in SaverCore (`make test-apple`: `tag-rule-cases.json` through the matcher and through `write`, `tag-norm-cases.json`, the host and UUIDv5 fixtures, removal sticks, rename and merge batches) and `TagsFlowTests` in `make test-apple-mac` (against the local stack: the rule badge, a removed rule tag stays removed on the server and on another device, a rename keeps every item tagged on both devices; layout smoke test of the sheets and the rule editor). The XCUITest is `TagsUITests`.
- WP-2.5 in `make test-apple-mac`: `NoteDraftTests` (Cancel creates no item, a restart reopens the draft with its text, Save creates exactly one item, also on retry; no stack) and `NotesConflictFlowTests` (against the local stack: two devices edit one note offline, both versions survive on both devices, the note shows no editor while conflicted, Combine shows every version, and Keep A, Keep B, Combine and a choice on the other device each clear the conflict on both devices). SaverCore `NoteEditorTests` and `NoteFormattingTests` run in `make test-apple`. The XCUITest is `NotesConflictUITests`.
- WP-2.2 in `make test-apple-mac`: `InspectorFlowTests` (rows per type in the model and in the rendered inspector, batch edits in one transaction each, Edit > Copy, Space and the context menu hand out the named original, file names; then a batch edit reaches another device on the local stack) and `DragOutTests` (local stack: a drop of an original that is only on the server downloads it with progress and writes the original bytes; Copy and Quick Look download first; offline drops fail with no file and a notice; arriving originals are not offered). The XCUITest is `InspectorUITests`.
- `make test-apple-mac-ui`: `SaverMacUITests` (`MacM1UITests`, `AccountDeletionUITests`, `MacLibraryUITests`, `TrashUITests`, `InspectorUITests`, `LibraryRefreshUITests`, `RefreshAcceptanceUITests` and the others in the folder). Launch the app with `XCUIApplication.saver()` (`SaverMacUITests/SaverApp.swift`): on macOS 27 an app the test runner launches presents no window unless saved state is ignored, and it fixes the window frame. Click grid cards with `clickCard()`. XCUITest on macOS needs Automation Mode, and macOS can turn it back to "requires user authentication" later (seen 2026-10-25); check with `automationmodetool` before a run. Run this once in Terminal (it asks for your password):

  ```
  sudo automationmodetool enable-automationmode-without-authentication
  ```

  Without it, the test runner waits for an authentication dialog and every XCTest session on the Mac stops until `testmanagerd` restarts. Thus the target is not in `make test`.

Test processes do not read the repository: macOS asks for Desktop folder access for an ad hoc signed app. `status-cases.json` is copied into the test bundle, and the stack values come from `TEST_RUNNER_SUPABASE_*` or from Info.plist.
- WP-2.9: `StatusFlowTests` (every status string in its state, the list, Retry, Keep as new item, Discard; `StatusStackFlowTests` against the local stack: retry clears a failure, keep-as-new and discard reach the server, the clock notice, expired session), `CacheEvictionTests` (Clear cache and eviction never remove pinned or unsynced files) and `StatusViewsTests` (layout; `SAVER_SNAPSHOT_DIR` writes PNGs) in `make test-apple-mac`. The XCUITest is `StatusUITests` (needs Automation Mode).
