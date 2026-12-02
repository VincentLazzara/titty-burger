# ADR-0018 — Nested collections, featured links and page covers

Status: Confirmed 2026-11-08 (user direction, feedback `docs/feedback/2026-11-08-nested-collections.md` N1–N3; spec Rev 12, LIB-18, LIB-12/LIB-14 amended; WP-10.31–10.36)

## Context
Today collections nest one level. The server refuses deeper nesting (`app_private.collection_nesting_error`, 0007), and so do the web (`core/organize.ts` `nesting_too_deep`) and SaverCore (`SyncEngine+Library.swift` `LibraryError.nestingTooDeep`). "In a collection" means the collection or its direct children (`LibraryIndex.inCollection`, `public.search` in 0014, SaverCore `LibraryQuery`). The sidebar lists children flat after their parent (`orderedCollections`). A page cover (`page` block `block_props.cover`) is an **item id**, so a cover has to be an item. Places (`collection_places`, 0024) are keyed `uuid_v5(NS_COLLECTION_PLACE, '<collection_id>:<item_id>')`, and a place whose item is not in the collection is ignored. SaverCore's `Asset.itemId` is not optional, so an `assets` row without an item would fail to decode on every Mac.

The user wants: a cover upload that is not an item (N1); real nesting, with the child under its parent in the sidebar, the parent page able to read its children down, child collection cards on the parent page, and each child keeping its own page (N2); any depth, through one read-hierarchy mechanism, and "pin forward" as a **link** to a descendant's item (not a copy, not a membership), tagged with the item's home collection (N3).

## Decision

### 1. One hierarchy module, any depth
- New `web/src/core/hierarchy.ts`, pure, no depth limit, built once per `LibraryIndex`:
  ```ts
  export interface TreeEntry { row: Row; depth: number; hasChildren: boolean }
  export interface Hierarchy {
    has(id: string): boolean; get(id: string): Row | undefined;
    parentOf(id: string): string | null;     // null for a root, a missing or deleted parent, or a cycle member
    children(id: string | null): Row[];      // live, by sort_key then id; null gives the roots
    ancestors(id: string): string[];         // nearest first, root last; never includes id
    descendants(id: string): string[];       // depth-first, sibling order; never includes id
    subtree(id: string): Set<string>;        // id and every collection below it
    path(id: string): Row[];                 // root .. id (breadcrumbs); empty for an unknown id
    depth(id: string): number;               // root = 0; -1 for an unknown id
    isAncestor(a: string, b: string): boolean;
    canNest(id: string, parentId: string | null): boolean; // false if parentId is id, a descendant of id, or not live
    ordered(): TreeEntry[];                  // depth-first tree order (sidebar, pickers, the Mac flatten rule)
    visible(collapsed: ReadonlySet<string>): TreeEntry[]; // ordered() without collapsed subtrees
    homeIn(itemId: string, rootId: string): string | null; // nearest member collection in rootId's subtree, rootId first, tree order on ties
  }
  export function buildHierarchy(collections: Iterable<Row>, memberships?: ReadonlyMap<string, Iterable<string>>): Hierarchy;
  ```
- **Cycle guard on read:** a parent chain that revisits a node, or that names a missing or deleted collection, ends there; that collection is treated as a root. The guard is a visited set, never a depth count.
- `LibraryIndex` holds one `hierarchy` and every reader goes through it: `children`, `inCollection` (now "the collection or any descendant"), `orderedCollections`, `counts.ts`, `CollectionStrip`, `PageHeader`, the Move/nest pickers. No other file walks `parent_id`.
- `core/organize.ts`: `createCollection(name, parentId)` and `setCollectionParent(id, parentId)` accept any depth; they refuse with `OrganizeError('nesting_cycle')` when `!hierarchy.canNest(id, parentId)`. `nesting_too_deep` and its message are removed.
- **Server** (migration `0031_nested_collections.sql`): `collection_nesting_error` is replaced (same signature) by a cycle and depth check: the parent must belong to the user; walking up from `p_parent_id` (recursive CTE with a visited array) must not reach `p_id`; and the resulting depth (the parent's depth + 1 + the height of `p_id`'s subtree) must be ≤ 32. Reasons: `'collections cannot nest inside themselves'`, `'collections nest at most 32 deep'`. The server serializes a user's writes under `lock_user`, so two devices that cross-nest A↔B at once get one applied and one refused; the refused client reverts as for any refused write. 32 is a safety bound for the server and the Mac, not a product limit; the web has none.
- `public.search`'s collection filter (0014 line 167) becomes "the collection or any descendant" via `app_private.collection_subtree(p_uid, p_id) returns setof uuid` (recursive, cycle-safe).
- **The Mac:** old builds keep working and lose nothing. Their `orderedCollections` shows roots and their direct children; a grandchild is hidden from the Mac sidebar (its rows, memberships and items sync and stay; its items stay in All and in search). They can still nest only one level, which the server allows. WP-10.36 updates SaverCore: `LibraryQuery.orderedCollections` lists the whole tree depth-first with a `depth`, "in a collection" reads descendants, and the cycle guard matches the web's (`tools/fixtures/collection-tree-cases.json` is shared by both test suites). SaverCore's own creation guard may stay one level.

### 2. Sidebar tree
- Collections render from `hierarchy.ordered()`: indent 12 px a level (capped visually at 6 levels; deeper levels keep the 6-level indent and still show), a chevron on any collection with live children.
- Expanded state is per browser, `localStorage` key `saver.sidebar.expanded` (JSON array of collection ids), read and written in try/catch. Default: expanded. Opening a collection's page expands its ancestors.
- **Drag a collection** onto another: nests it (`setCollectionParent(id, target)`), drop on the line between rows: reorders among that row's siblings and takes that row's parent; drop on the "Collections" header: un-nests to a root. A drop that `canNest` refuses shows the no-drop cursor and writes nothing. Every nest, un-nest and move toasts "Moved Bathroom into Apartment" with **Undo**, which writes the old `parent_id` and `sort_key`.
- Context menu: "Move to…" (tree picker, the collection and its descendants disabled), "Move out of Apartment" (to the parent's parent), "New subcollection".
- Counts: a collection counts its own items and all its descendants' items, each once (R-12 extended to any depth).

### 3. The parent page reads down
- New `page` block prop `read_down: 'grouped' | 'off'`, absent = `'grouped'` (today a parent's page already shows its children's items; they now come grouped).
- Own items (direct members) keep their places, rows and "Everything else" as now.
- With `'grouped'`, after the page's own blocks comes one section per **direct child** in sibling order: a heading (the child's name, its count, a link to its page), then the child's subtree items in the order of the child's own page (its places' rows in order, then "Everything else"), each item once. An item of a grandchild carries the home tag (§5). An item that is also a direct member of the parent shows only among the parent's own items. Sections are derived, not stored; they cannot be rearranged on the parent page.
- `'off'` shows own items, collection blocks and featured links only. Customize › Page has the switch "Show items from subcollections".

### 4. Child collection cards
- New block kind `collection` (0031 widens `page_blocks.kind`): `block_props = { collection_id: uuid, size?: 's' | 'm' | 'l' }`, default `'m'`. It draws the Home strip's collection card (`CollectionStrip`'s card) and opens that collection's page.
- `collection_id` must be a descendant of the page's collection when written by the web; a block whose collection is missing, deleted or no longer a descendant draws nothing (it stays stored and returns if the collection comes back).
- A parent with live children and no `collection` blocks shows a derived "Subcollections" strip of all its children above its own items (page prop `children_strip: boolean`, absent = true). The `/` menu and "+ Add" offer "Collection card"; dragging a sidebar child onto the page inserts a `collection` block where it drops.

### 5. Featured links ("pin forward")
- **Stored as a place.** 0031 adds `collection_places.featured boolean` (nullable; null = false; a last-writer-wins write field). A featured link to item X on collection P is the place `uuid_v5(NS_COLLECTION_PLACE, '<P>:<X>')` with `featured = true`, plus `block_id`/`sort_key` like any place. No membership is written; X keeps one item row and its memberships. The Mac never reads `collection_places`; old web builds ignore the field.
- **When it shows** on P's page: X is live (not in Trash), X is not a direct member of P, `featured` is true, and `hierarchy.homeIn(X, P)` is a descendant of P (not null, not P). Otherwise it is dormant and is shown again when all hold again:
  - X leaves every collection under P, or the child moves out of P's subtree: hidden; returns if X or the child comes back.
  - X moves to another descendant of P: still shown, with the new home tag.
  - X is trashed: hidden, returns on restore. X is purged: the place is purged with it (0024: a place is a child of its item).
  - X becomes a direct member of P: shown once, as a member; `featured` stays and matters again if X leaves P.
- **Look:** the item's own card face, with a small tag in the card's top-left reading the home collection's name (`homeIn`), in the page's tag style; clicking the tag opens the home page.
- **Making one:** on a child (any depth) page, a selection's context menu and selection bar offer "Feature on ▸" with each ancestor; on the parent page, "+ Add › Feature from subcollections…" opens a picker of the subtree's items; dragging an item from a read-down section into one of P's rows writes the featured place there. Each write is one undo step.
- **Behaviour of a link:** select, multi-select, drag within the page and between P's rows: as any card (writes the place's `block_id`/`sort_key`). Open: opens the item (the overlay). Drag onto a sidebar collection: adds X to that collection (as for any item). Context menu: "Remove from page" (writes `featured = null`), "Open in Bathroom", the item's own actions (Favorite, Copy link, Move to Trash). Delete/Backspace on a selection: direct members leave P (as today); links leave the page. **"Remove from page" and Delete never touch X's memberships or trash X.** "Remove from collection" on a direct member also writes `featured = null`, so a removed item does not come back as a link.

### 6. Breadcrumbs
`PageHeader` shows `hierarchy.path(id)` above the title: each ancestor a link, separated by "/", middle levels collapsed into "…" (a menu of them) when the path exceeds 3 links or the width. Home's strip card shows "in Apartment" (direct parent) as now.

### 7. A cover without an item (N1)
- **New entity `collection_media`** (migration `0032_collection_media.sql`), not `assets` (the Mac's `Asset.itemId` is required, so an item-less `assets` row would break its pull). Old clients ignore the entity.
  ```
  collection_media(id uuid pk, user_id, created_at, updated_at, deleted_at, field_versions, seq,
    collection_id uuid not null  -- create-only, FK (user_id, collection_id) -> collections
    role text not null check (role in ('cover'))                        -- create-only, open set later
    mime text not null check (mime in ('image/jpeg','image/png','image/webp','image/gif','image/avif'))
    width int, height int, bytes bigint not null check (bytes between 1 and 52428800),
    sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
    bucket text not null check (bucket = 'originals'),
    storage_path text not null check (storage_path = user_id::text || '/' || sha256),
    state text not null check (state in ('pending_upload','uploaded','failed')),
    unique (user_id, id))
  ```
  Entity spec: create `[collection_id, role, mime, width, height, bytes, sha256, bucket, storage_path]`, write `[state]`, refs `{collection_id: collections}`, delete true. Pulled after `page_blocks`. RLS select own; writes through `apply_change` only. Added to `account_tables` (purged with the account).
- **Upload path:** Customize › Cover › a third tab "Upload" (and a drop or paste of an image file on the cover band) → the web encodes nothing new: it hashes the file, writes the row with `pending_upload`, uploads the bytes through the existing BlobStore to `originals/{user_id}/{sha256}` (storage policy 0003 unchanged), then writes `state = 'uploaded'`; a file over 50 MiB or not an image is refused with its name. The page prop `cover_media: uuid` points at it; setting `cover_media` writes `cover = null` and choosing a library picture writes `cover_media = null` (one `block_props` write, one undo step). Absent `cover_media` = the item cover as now. Removing or replacing the cover soft-deletes the old `collection_media` row.
- **GC safety (0032):** `storage_gc_candidates` also skips an object named by a `collection_media` row that is live or deleted less than 30 days ago (so Undo and restore within 30 days find their bytes; an object also named by any `assets` row is kept as before). `storage_gc_done` sets such a lost row back to `pending_upload` (the browser that still has the blob re-uploads; others show the cover's empty band).
- **Sync:** browsers fetch the image by signed URL as for assets (`AssetImage` gains a `media` source). The Mac ignores the cover, as it ignores pages.

### 8. Captions and counts
- **Machine names never show.** `core/text.ts` `export function isMachineName(s: string): boolean` — true for a 32+ hex run, a UUID, or either with a file extension (`/^([0-9a-f]{32,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.[a-z0-9]{1,5})?$/i`). `export function displayTitle(item: Row): string | null` returns the title unless it is null, blank or a machine name, then the cleaned source host, else null. Every caption, card label, `aria-label`, tile caption and the overlay title use `displayTitle`. `data/capture.ts` writes `title: null` for a machine-named file. Stored titles are not rewritten.
- **Home's strip count** uses `collectionCount` (own + every descendant, each once), the same number as the sidebar; the "0 ITEMS" on a child is fixed by a failing test first (`vitest:strip_counts`), then the cause.

## Consequences
- One module owns the tree; a sub-sub-collection needs no new code anywhere.
- Mac data is safe: unknown entities, fields and block kinds are ignored; deeper trees only hide grandchildren in old Mac sidebars until WP-10.36.
- Server search, counts and pages read the same subtree rule; `tools/fixtures/collection-tree-cases.json` pins it for web, SQL and Swift.
- A featured link is one place row; it costs nothing when dormant and is purged with its item.
- Covers can be any image; a removed cover's bytes are collected after 30 days.
