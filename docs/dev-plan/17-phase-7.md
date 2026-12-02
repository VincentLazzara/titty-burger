# Phase 7 — Research reports, budgets and the priority list

User direction 2026-10-16 (spec Rev 06). Goal: on request, a short research report for any item or lot, with listed scores, a label next to the item everywhere, a budget per item, and a tier list of candidates across auctions that the user and the assistant both edit.

Exit: `checklist:RESEARCH-*` recorded.

---

### WP-7.1 — Schema: assistant actor, reports, plan, profile and past purchases

**Goal:** Synced tables for reports and the plan, and a server write path for assistant changes.

**Spec refs:** SHOP-11, SHOP-12, SHOP-14

**Depends on:** WP-6.1

**In scope:**
- `supabase/migrations/0019_research.sql`: tables `research_reports`, `plan_entries`, `assistant_profile`, `past_purchases`; `items.budget`, `items.budget_currency`; actor `assistant` in `apply_change` and the `change_log` actor check; `after_change` returns early for `assistant`.
- Client RPCs `assistant_context` (read-only rows for a prompt, scoped by `auth.uid()`) and `assistant_apply` (assistant writes with their own field allow-list and receipts).
- Purge and account purge for the new tables; hard-coded entity lists in every driver.

**Out of scope:** chat tables (8.1).

**Design notes:**
- Non-device actors bypass `entity_spec`'s field lists, so `assistant_apply` carries its own allow-list and answers `forbidden_field` before calling `apply_change`.
- Assistant writes carry server versions and win over a user edit made before they landed; `set_by = assistant` shows it and the user can set it back (`02` §7).
- A report is client-writable while `status = running`; the requesting client writes the streamed result.

**Files:** `supabase/migrations/0019_research.sql`, `supabase/tests/research.test.sql`, `supabase/tests/authz_rpc.test.sql`, `tools/fixtures/sync-scenarios/plan_assistant_edit.json`, driver entity lists, `docs/dev-plan/02-data-model-and-sync.md`.

**Acceptance:**
- `pgtap:research` — the assistant actor is accepted and logged; the allow-list rejects `auctions.state`, `items.type` and `item_attributes.user_overrides`; receipts give `already_applied`; context is scoped to the caller; a user edit before an assistant write loses and `set_by` says so.
- `scenario:plan_assistant_edit` — an assistant tier change reaches both devices.

**Done when:** both pass and `pgtap:authz_rpc` and `pgtap:authz_core` stay green.

---

### WP-7.2 — Edge Function assistant-research

**Goal:** A report that commits to a best guess, lists its scores with reasons and matches its effort to the price.

**Spec refs:** SHOP-11, DEC-11

**Depends on:** WP-6.4, WP-7.1

**In scope:** `supabase/functions/assistant-research/` with prompts for used, new and essential items; quick (no web search) and deep (web search with blocked listing domains, at most 12 uses) efforts; deep only when the price or budget is at least $40 or the user forces it; calibration from past purchases and archived lots of the same category; SSE to the client.

**Out of scope:** writing the report row (the client does).

**Design notes:** Sources are reviews, forums and price trackers, never the listing text as fact. Labels: used `good | fair | pass | rare`; new `buy | wait | elsewhere | skip`; essential `worth_it | generic_fine | skip`.

**Files:** `supabase/functions/assistant-research/`.

**Acceptance:**
- `deno:assistant-research` — schema validation with a fake Claude; `blocked_domains` on every web search tool; effort by price; a mid-stream failure gives an error event.

**Done when:** it passes.

---

### WP-7.3 — Mac: research badge, report sheet, budget, tier list, past purchases

**Goal:** The report label sits next to the item everywhere; the plan is a tier list.

**Spec refs:** SHOP-11, SHOP-12, SHOP-14

**Depends on:** WP-7.2, WP-6.5

**In scope:** SaverCore `ResearchModel` (badge from the newest report; a running report older than 10 min shows as failed), `PlanModel`; badge on cards, list rows, item header, listing section and lot rows; report sheet (scores with reasons, summary, body, sources, cost); budget field; Plan view (S/A/B/C columns, drag to reorder and retier, min/max bid, grouped by auction, entries of archived auctions drop); Settings › Assistant (profile, monthly cap, past purchases with CSV paste).

**Out of scope:** chat (8.3).

**Design notes:** The report sheet says it is an opinion.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/{Research,Plan}/`, `apple/Packages/SaverCore/Tests/SaverCoreTests/{ResearchModelTests,PlanModelTests,PastPurchasesTests}.swift`, `apple/SaverMac/{Research,Plan}/`.

**Acceptance:**
- `xctest:ResearchModelTests` — badge from the newest report; running and failed states; a re-run supersedes.
- `xctest:PlanModelTests` — tiers, sort keys, bids, archive drop.
- `xctest:PastPurchasesTests` — CSV paste and verdicts.

**Done when:** all three pass.

---

### WP-7.4 — iPhone: badge, report sheet and plan

**Goal:** Read reports and the plan on the iPhone.

**Spec refs:** SHOP-11, SHOP-12

**Depends on:** WP-7.3, WP-6.6

**In scope:** card badges through a `ResearchPlugin`; report sheet; read-only plan list.

**Out of scope:** starting research on the iPhone.

**Design notes:** Reuse the SaverCore models.

**Files:** `apple/SaveriOS/Research/`, `apple/SaveriOSTests/IOSResearchTests.swift`.

**Acceptance:**
- `xctest:IOSResearchTests` — the badge and sheet show a synced report.

**Done when:** it passes on the iOS simulator.

---

### WP-7.5 — Research acceptance (human-run)

**Goal:** Reports help on real candidates.

**Spec refs:** TEST-28, TEST-29, SHOP-11, SHOP-12

**Depends on:** WP-7.3

**In scope:**

| ID | Step | Expected |
| --- | --- | --- |
| RESEARCH-01 | Research 5 used lots | labels and scores match the user's judgment more often than not |
| RESEARCH-02 | Research 3 new items | a cheaper source or "best price" with a reason |
| RESEARCH-03 | Research 2 essentials | a generic-vs-brand answer based on reviews |
| RESEARCH-04 | A plentiful item (such as a shovel mirror) | the report says it is plentiful |
| RESEARCH-05 | Rank lots across two auctions, let chat or research change one | the change is marked and can be set back |

**Out of scope:** chat.

**Design notes:** Record cost per report from `assistant_calls`.

**Files:** `docs/dev-plan/progress.md`.

**Acceptance:**
- `checklist:RESEARCH-*` — each step recorded with date, devices and result.

**Done when:** every step passed or has a fix recorded.
