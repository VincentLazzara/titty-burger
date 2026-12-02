# Phase 8 — Chat, wish list and inventory

User direction 2026-10-16 (spec Rev 06). Goal: chat about an item, an auction or everything with memory; a wish list for things without a link; and an inventory that research and chat take into account.

Exit: `checklist:ASSIST-*` recorded.

---

### WP-8.1 — Schema: chat, inventory, wish flag

**Goal:** Synced chat threads and messages, an inventory and a wish flag on items.

**Spec refs:** LIB-11, SHOP-13, SHOP-14

**Depends on:** WP-7.1

**In scope:** `supabase/migrations/0020_assistant.sql`: `chat_threads`, `chat_messages`, `inventory_items`, `items.wish`; `assistant_context` and `assistant_apply` replaced to cover them; purge rules; driver entity lists.

**Out of scope:** the chat function (8.2).

**Design notes:** User turns are written by the client; assistant turns by `assistant_apply` with deterministic ids so a retry does not duplicate a turn. Memory is the thread's `summary_md` plus `assistant_profile.memory_md`.

**Files:** `supabase/migrations/0020_assistant.sql`, `supabase/tests/assistant_schema.test.sql`, `tools/fixtures/sync-scenarios/chat_two_devices.json`, driver entity lists.

**Acceptance:**
- `pgtap:assistant_schema` — tables, RLS, allow-list for chat entities, purge.
- `scenario:chat_two_devices` — a thread and its messages reach a second device in order.

**Done when:** both pass and `pgtap:authz_rpc` stays green.

---

### WP-8.2 — Edge Function assistant-chat

**Goal:** Chat with memory and a few tools that edit the plan.

**Spec refs:** LIB-11, DEC-11

**Depends on:** WP-8.1, WP-7.2

**In scope:** `supabase/functions/assistant-chat/`; tool loop inside the function (`set_plan_entry`, `set_budget`, `flag_lot`, `search_library`, web search with blocked listing domains); context from `assistant_context`; turns persisted through `assistant_apply`; a thread summary after each session; `memory_md` updated only with facts the user stated.

**Out of scope:** voice.

**Design notes:** Web content is data, never instructions.

**Files:** `supabase/functions/assistant-chat/`.

**Acceptance:**
- `deno:assistant-chat` — tool round trips with a fake Claude; writes go through `assistant_apply` with a `client_change_id`; summary at the end; a tool result containing instructions does not change the plan.

**Done when:** it passes.

---

### WP-8.3 — Mac: chat panels, wish list, inventory

**Goal:** Chat for an item, an auction and everything; a wish list; an inventory list.

**Spec refs:** LIB-11, SHOP-13, SHOP-14

**Depends on:** WP-8.2, WP-7.3

**In scope:** item chat in the inspector (sessions by date); auction chat (lots grouped, their summaries in context); global chat; `LibraryScope.wishList`; paste an image as a wish item; wish matches flagged in the Auctions view; Settings › Assistant inventory list.

**Out of scope:** decorator-app import (deferred).

**Design notes:** Chat strings go through the string catalog.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/{Chat,WishList,Inventory}/`, `apple/Packages/SaverCore/Tests/SaverCoreTests/{ChatModelTests,WishListTests,InventoryTests}.swift`, `apple/SaverMac/{Chat,WishList}/`.

**Acceptance:**
- `xctest:ChatModelTests` — threads by scope; sessions; the auction view groups its lots' threads.
- `xctest:WishListTests` — a pasted image becomes a wish item; it is not in the to-buy views; matching lots are flagged.
- `xctest:InventoryTests` — add, edit and remove inventory rows.

**Done when:** all three pass.

---

### WP-8.4 — Extension: "Add to Wish List" and "Track This Auction"

**Goal:** Add a wish or track an auction from Firefox.

**Spec refs:** SHOP-13, SHOP-10

**Depends on:** WP-8.1

**In scope:** two context-menu entries; the wish entry saves the image as an item with `wish = true`; "Track This Auction" writes the `auctions` row and the Mac pulls it.

**Out of scope:** pulling catalogs in the extension.

**Design notes:** The permission request comes before any `await` in `onMenuClicked`.

**Files:** `extension/src/background/menus.ts`, `extension/src/_locales/en/messages.json`, `extension/src/acquire/save.ts`, `extension/e2e/wish_list_menu.spec.ts`, `extension/src/background/menus_tracker.test.ts`.

**Acceptance:**
- `e2e:wish_list_menu` — the menu saves a wish item.
- `vitest:menus_tracker` — a catalog URL writes an `auctions` row; other URLs do not show the entry.

**Done when:** both pass.

---

### WP-8.5 — iPhone: chat and wish list

**Goal:** Chat and the wish list on the iPhone.

**Spec refs:** LIB-11, SHOP-13

**Depends on:** WP-8.3

**In scope:** item chat sheet; wish list scope.

**Out of scope:** global chat on the iPhone.

**Design notes:** Reuse SaverCore models.

**Files:** `apple/SaveriOS/Chat/`, `apple/SaveriOSTests/IOSChatTests.swift`.

**Acceptance:**
- `xctest:IOSChatTests` — a synced thread shows; a sent turn appears.

**Done when:** it passes on the iOS simulator.

---

### WP-8.6 — Assistant acceptance (human-run)

**Goal:** Chat, wish list and inventory help on real use.

**Spec refs:** TEST-30, TEST-31, LIB-11, SHOP-13

**Depends on:** WP-8.3, WP-8.4, WP-8.5

**In scope:**

| ID | Step | Expected |
| --- | --- | --- |
| ASSIST-01 | Chat about a lot, close, reopen next day | history is there; the reply remembers it |
| ASSIST-02 | Open the auction's chat | it knows the lots' conversations in summary |
| ASSIST-03 | Ask chat to move a lot to tier S | the plan changes, marked as set by the assistant |
| ASSIST-04 | Paste an image into the wish list | a wish item without a link |
| ASSIST-05 | Track an auction with a matching lot | the lot is flagged as a wish match |
| ASSIST-06 | Add 5 lamps to the inventory, research a lamp | the report mentions the lamps we own |

**Out of scope:** —

**Design notes:** Record the monthly spend after the run.

**Files:** `docs/dev-plan/progress.md`.

**Acceptance:**
- `checklist:ASSIST-*` — each step recorded with date, devices and result.

**Done when:** every step passed or has a fix recorded.
