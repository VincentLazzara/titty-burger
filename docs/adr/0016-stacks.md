# ADR-0016 — Stacks

Status: Confirmed 2026-11-08 (user direction, feedback F11; spec Rev 11, LIB-16)

## Context
The user wants resurf.so's stacks: "a small pile of two or more captures, shown as one tile … one item becomes two, kind of like grouped layers in photoshop." Resurf creates a stack by dragging a card onto another or from a selection; items are added by dropping, removed by a menu; a stack is renamed, promoted to a collection, unstacked or deleted with its items; it needs two items; it shows as one tile only without a search or filter; images saved from the same social post stack by themselves.

A stack is shared state, so it must sync. The Mac app gets no UI work this round (F15) and must handle the new data safely: SaverCore decodes rows with Codable and ignores unknown columns, and skips entities it does not know (as it does for `page_blocks` since 0024).

## Decision
- **Data (migration `0028_stacks.sql`):** a synced table `stacks` (`name` ≤ 200, `origin` `manual` or `post`, `source_url` ≤ 2048, `cover_item_id`), and two client-writable last-writer-wins columns on `items`: `stack_id` and `stack_key` (the member order, keys from `core/sortKey.ts`). An item belongs to at most one stack. Select-own RLS; writes through `apply_change` like every synced row.
- **Ids:** a manual stack gets a UUIDv7. A post stack's id is uuidv5(`NS_POST_STACK`, `<user_id>:<canonical post URL>`), so captures on two devices of one account land in one stack without coordination. The user id is in the name because `stacks.id` is a global key: two accounts that save from one public post get two stacks, neither is refused as another user's row, and neither learns the other saved from that post. `NS_STACK` ids derive from stack ids and so are per account too. `NS_STACK` and `NS_POST_STACK` are added to `tools/fixtures/uuid-namespaces.json` with cases.
- **Membership is derived:** a stack is shown when at least two of its members are live; the client whose action leaves fewer deletes the stack row (soft) and clears the last member's `stack_id`, and every client hides an underfilled stack on read, so a race leaves no visible inconsistency.
- **No purge is logged for `stacks`:** stacks are soft-deleted, never purged by a sweep, so no pull ever sends a Mac build an operation it cannot apply (the rule of 0025 for page tables). A purged item takes its own `stack_id` with it.
- **Display:** a stack collapses to one tile on Home and in library views without a search or filter, and in a collection's "Everything else"; items placed in a collection's rows show one by one. With a search or filter active, members show individually. Counts count items, not tiles.
- **Actions:** create (drag onto a card and hold, or from a selection), add, remove, rename, promote to collection (members join a new collection, then the stack is deleted), unstack, delete stack and items (members to Trash after a confirmation).
- **Post stacks:** the Firefox extension sets `stack_id` and creates the stack row (name "@handle") when it saves an image from an X, Instagram or Threads post, taking the post URL from the enclosing post's permalink, else the page URL when it is a post.
- **The Mac:** shows the members as separate items, unchanged. `scenario:stack_two_devices` runs in the Python, TypeScript and Swift drivers to prove a Mac pulls stacks and stacked items without error and keeps every item.

## Consequences
- One more synced table and two item fields to keep in the drivers and the schema fixture.
- The grid's layouts render entries (an item or a stack), not only items; the overlay pages through a stack's members in place.
- Promoting a stack and unstacking are multi-row edits; they run in one engine transaction so another device sees them together after its next pull.

## Alternatives considered
- Stacks as collections with a kind: the Mac would list every post stack in its sidebar.
- A `stack_members` table like `collection_places`: more rows and merge rules for a one-stack-per-item rule two columns express.
- Web-only stacks in local preferences: they would not sync between the user's browsers, and post stacks come from the extension.
