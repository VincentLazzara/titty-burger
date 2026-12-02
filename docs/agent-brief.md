# Agent brief — read this first

You are implementing "Capture & collect" (working name: saver): a Firefox extension, a Mac app and an iPhone app that save images, snips, bookmarks, links, notes, files, shopping and auction items, articles and video transcripts into one library synced through a Google account.

## Sources of truth, in order

1. The user's latest instruction.
2. `capture-extension-product-notes.md` (spec Rev 11) — what the product must do. `capture-extension-software-notes.html` is the same spec plus screen-structure reconstructions and the six handwritten pages.
3. `docs/dev-plan/` — how we build it. Contracts live in `02`–`07`; work packages (WPs) live in `10`–`19` and `22`.
4. `docs/adr/` — decisions that are expensive to reverse.

If the plan contradicts the spec, the spec wins. Stop that part, record it under "Open items" in `docs/dev-plan/21-decisions-and-risks.md`, and finish the rest of the WP.

## Picking up a WP

1. Find it in `docs/dev-plan/progress.md`. Every WP under "Depends on" must be `done`, unless the WP section says which part can start early.
2. Read the WP section, the contract docs it cites, and the spec sections behind its spec refs.
3. Set its status to `in_progress` in `progress.md`.
4. Build what "In scope" lists and nothing from "Out of scope".
5. Produce every evidence item under "Acceptance" (format below). An evidence id names the test file, test class, scenario, checklist or document that must exist and pass.
6. Update `progress.md` (status, evidence, notes, exact dependency versions used), the "Result" lines your evidence affects in `20-acceptance-matrix.md`, and write an ADR for any decision that would be expensive to reverse.
7. Run `make test` (or the subset the WP names) and `python3 tools/coverage.py`. Both must pass.

Blocked (missing credential, hardware, a fact that breaks the design)? Mark the WP `blocked: <reason>` in `progress.md`, finish every part that does not depend on it, then stop.

## Bug rounds

The user reports problems from the web library with "Report a problem" (⌥⇧B, or the account menu). Each report is a note in the "Saver feedback" collection, tagged `bug`. It holds the user's text, any screenshots, and a Context section with the route, the page, the selection, the window, the theme, the build, the browser and recent console errors. Start a bug round with `make prod-copy && make bugs`. This copies the hosted library into the local stack, then prints the open reports as Markdown from that copy, read only. Screenshots are copied to `.prod-copy/bugs/`. A report stays open until its note has the tag `fixed`.

## Definition of done for interactive work

A WP that changes how something is pasted, typed, dragged, selected, undone or reached by keyboard is `done` only when all of these hold (WP-10.74; why: `docs/quality/2026-11-29-first-use.md`):

- **Real gestures.** Its e2e does the gesture with real input: a real ⌘V of text set on the system clipboard (Firefox's async-clipboard test prefs, as `web/e2e/web_page_text.spec.ts` does), pointer moves in steps, keys at full speed, Tab presses. Never fall back to a hand-built `ClipboardEvent` or `DragEvent` or a `focus()` walk. A native HTML5 drop can't be finished in headless Firefox: cover it with a unit test and write "native drop not run" in the WP's evidence.
- **The user's task on real-shaped data.** Tests have content after the insert point, tabs and more than one card per row. Before `done`, do one end-to-end user task with real input on the prod copy (`make prod-copy`, `make web-local`, `LOOK=1` for screenshots) at 1440 and 390 px. A screenshot is a supplement, never the evidence.
- **Ordering.** An insert, move, paste or undo that reorders a list has a property test: untouched siblings keep their order, the result is the order shown, one undo restores it.
- **Ids, not indexes.** The UI passes neighbour ids (`after`/`before`) to the model, never an index into a list the model sorts or filters differently.
- **Seams.** List the seams the WP touches and test each, or mark it unsupported in the UI: drag sources × drop targets, the page editor × page selection, embedded surfaces (board, notebook) × the page's keys and pointer, third-party UI × ours, and every undo surface (⌘Z undoes what the toast's Undo offers).
- **Keyboard.** The Tab walk in `e2e:web_polish` passes with no fallback: focus reaches the main pane and a toast's action and never lands on `body`.
- **Checklists.** A user-run checklist that is "not run" keeps the WP `in_review`, not `done`.

## Product rules

- Build only what the spec asks. Never add Pinterest import, "ask your library" or semantic AI search, not even as disabled options. AI output (research reports, suggested attributes, chat; spec Rev 06, ADR-0011) is labeled as a suggestion or opinion, appears only on the user's action or when a tracked auction is read, is stored apart from observed and user values, and never writes tags, `user_overrides`, prices or times (TEST-22). CI checks UI strings for the excluded terms.
- Save first, in two tiers:
  - One-shot captures (context menu, hover-save, popup bookmark, multi-image picker, share sheet, import) create the item and its outbox rows immediately.
  - Captures with a confirmation step (quick note, snip preview, quick-capture panel) persist a local **draft** immediately. Save turns the draft into an item. Cancel discards it. Unfinished drafts reopen. Drafts never sync.
  - Missing fields never block a save.
- "Saved" means the bytes and rows are committed to local storage. Never show success for content that was not saved.
- Never silently substitute a different image. Screenshots are labeled as screenshots. A screenshot fallback is offered to the user, never taken automatically.
- Never drop a conflicting version. Never present stale values as fresh.
- Every item shows its content, source, context and sync state. Shopping items also show how fresh their values are.
- The extension targets Firefox only. There is no Chrome or Safari build.
- No server-side listing reads on shopping or auction sites (HiBid, LiveAuctioneers, Proxibid, Amazon): prices, bids, stock, status and end times are read only in the user's browser, Mac app or iPhone app. See `05-listing-refresh.md`. One exception (user direction 2026-11-08, WP-10.39, ADR-0013 amendment): the Edge Function `link-preview` reads a saved product or auction page's page metadata only: the Open Graph and Twitter image, title, description and site name; the icons (apple-touch-icon, icon, the web manifest's, favicon.ico); the theme color; the canonical URL; and JSON-LD's name, brand and image, never a price, a bid, stock, an offer or an end time. Every other Edge Function (`fetch-url`, the ones that call Claude) still refuses listing hosts, and those that call Claude refuse listing-site image URLs and block those domains in web search.
- Ask for a permission when the user picks the feature that needs it, and say why. When it is denied, say what did not happen and how to retry.

## Engineering rules

- Every server-side change to a synced row goes through `app_private.apply_change`. No RPC reads `user_id` from its payload: it comes from `auth.uid()` for client RPCs and from the job row for worker RPCs.
- Every new RPC is `SECURITY DEFINER` with `SET search_path = ''` and `SET statement_timeout`, has EXECUTE revoked from `public` and `anon`, is granted only to its caller role, and adds its cases to `supabase/tests/authz_rpc.test.sql`.
- One language per layer: SQL/PL/pgSQL (Supabase), Python (worker, tools), Swift (Apple), TypeScript (extension, web library, Edge Functions, adapter bundle).
- Logic that must agree across layers has a fixture in `tools/fixtures/` that every layer's tests read: sync scenarios, status derivation, tag rules, tag and URL normalization, listing schema, fetch policy, thumbnails.
- All user-visible strings go through the string catalog: `Localizable.xcstrings` (Swift), `_locales/en/messages.json` (extension), `web/src/messages/en.json` (web library). No literal UI strings in code.
- Retention and scheduling use server time. Cron functions take `p_now timestamptz default now()` so tests can move time.
- Pin dependency versions and record them in the WP's progress notes.
- Design notes marked **verify at build time** are facts we could not confirm. Check them first and record the result in `progress.md`. If the result breaks the design, apply the "plan contradicts" rule above.
- No secrets in the repo. Local secrets go in `.env.local` (git-ignored). Hosted secrets go in Supabase secrets or Vault, GitHub Actions secrets, or the env file on the home box that runs the worker.

## Evidence ids

Written in backticks as `kind:name`.

| Kind | Meaning |
| --- | --- |
| `pgtap:<name>` | `supabase/tests/<name>.test.sql` |
| `scenario:<id>` | `tools/fixtures/sync-scenarios/<id>.json`, passing in the drivers the WP names |
| `pytest:<path>` | pytest module or directory |
| `vitest:<name>` | `extension/src/**/<name>.test.ts` or `web/src/**/<name>.test.ts` |
| `e2e:<name>` | `extension/e2e/<name>.spec.ts` or `web/e2e/<name>.spec.ts` (Puppeteer over WebDriver BiDi in Firefox) |
| `xctest:<Class>` | XCTest class in the Apple workspace |
| `deno:<function>` | tests in `supabase/functions/<function>/` |
| `ci:<check>` | a CI job or check |
| `checklist:<ID>` | a manual check defined in these docs, run by the user and recorded with date, devices and result |
| `spike:<S#>` | `docs/spikes/<S#>-*.md` write-up |
| `doc:<path>` | a document the WP must produce |

A token ending in `*` owns every id with that prefix (`checklist:SWEEP-*`). `tools/coverage.py` fails if a requirement, DEC or TEST id has no WP, a TEST id has no evidence, or the matrix cites evidence no WP owns.

## Human-run WPs

WPs marked **human-run** need the user's accounts, hardware or store consoles. Prepare scripts and step-by-step checklists, then mark the WP `blocked: waiting for user` and list exactly what you need.

## WP template

Every WP in `10`–`18` has: Goal · Spec refs · Depends on · In scope · Out of scope · Design notes · Files · Acceptance · Done when.

## Commits

One commit per coherent step. Start the message with the WP id (`WP-0.5a: sync_push receipts`). Never commit build output or secrets.
