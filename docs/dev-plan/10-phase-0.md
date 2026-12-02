# Phase 0 — Foundations and spikes

Goal: the contracts in `02`–`06` implemented and tested server-side, three sync drivers agreeing on every scenario, and the platform unknowns answered before anything is built on them.

Exit: spike write-ups S1–S6; pgTAP and all scenario drivers green against `supabase start`; CI green.

---

### WP-0.1 — Repo, tooling and CI

**Goal:** A monorepo where every later WP has a place, a test runner and CI.

**Spec refs:** SYS-01, TEST-22

**Depends on:** none

**In scope:**
- `git init`; `.gitignore` (build output, `.env*`, DerivedData, `node_modules`, `.venv`, `supabase/.temp`).
- Layout from `01-architecture.md`, with a short README in otherwise empty directories.
- Root `README.md` and `AGENTS.md` pointing to `docs/agent-brief.md`.
- Python: `uv` projects for `tools/` and `worker/`; ruff; pytest.
- TypeScript: pnpm workspace with `extension/`; eslint, prettier, vitest, web-ext, puppeteer.
- Apple: `apple/Saver.xcworkspace` with an empty `SaverCore` package that builds and has one passing test.
- `supabase init`; `supabase/config.toml` committed.
- Makefile targets: `dev`, `test`, `lint`, `test-db`, `test-sync`, `test-ext`, `test-e2e`, `test-worker`, `test-apple`, `test-apple-scenarios`, `coverage`, `exclusions`.
- `tools/exclusions_check.py`: scans UI string catalogs (`apple/**/Localizable.xcstrings`, `extension/src/_locales/*/messages.json`, extension HTML) for excluded-feature terms, with allow-list `tools/fixtures/exclusions-allowlist.txt`.
- `.github/workflows/ci.yml`: an Ubuntu job (`supabase start`, pgTAP, Python and TypeScript scenario drivers, worker tests, Deno tests, extension unit tests, headless Firefox e2e, exclusions check, coverage) and a macOS job (`xcodebuild test` for SaverCore and app targets without the local stack).
- Wire the existing `tools/coverage.py` into `make coverage` and CI.

**Out of scope:** feature code; the hosted Supabase project (WP-0.3).

**Design notes:**
- GitHub macOS runners have no Docker, so the Swift scenario driver runs locally (`make test-apple-scenarios`) and is a required local gate for Apple WPs. Keep the Swift sync engine free of UIKit and AppKit so it can move to Linux CI later.
- Exclusion terms, case-insensitive: `summar`, `ask your library`, `assistant`, `chat`, `generated tag`, `generate tags`, `generated title`, `semantic`, `AI ` (with a trailing space), `artificial intelligence`, `Pinterest`. Tune false positives with the allow-list, never by removing terms.
- Pin tool versions in `mise.toml` (or `.tool-versions`): Node 22, pnpm, Python 3.12, Supabase CLI.
- The repo host is assumed to be GitHub; adjust the workflow if it is not.

**Files:** `.gitignore`, `README.md`, `AGENTS.md`, `Makefile`, `mise.toml`, `tools/pyproject.toml`, `worker/pyproject.toml`, `pnpm-workspace.yaml`, `extension/package.json`, `apple/Saver.xcworkspace`, `apple/Packages/SaverCore/Package.swift`, `supabase/config.toml`, `tools/exclusions_check.py`, `tools/fixtures/exclusions-allowlist.txt`, `.github/workflows/ci.yml`.

**Acceptance:**
- `ci:all-suites` — CI runs every suite on push; empty suites pass.
- `ci:exclusions_grep` — fails on a planted "Summarize with AI" string, passes once it is removed (TEST-22 guard).
- `ci:coverage` — `python3 tools/coverage.py` exits 0 in CI.

**Done when:** a fresh clone runs `make test` green on a Mac with Docker, and CI is green.

---

### WP-0.2 — Spikes S1–S6 (human-assisted)

**Goal:** Answer the platform unknowns with small experiments before building on them.

**Spec refs:** SYS-02, CAP-04, CAP-07, CAP-10, SHOP-04, SHOP-05, SHOP-07, TEST-16

**Depends on:** WP-0.1; S1 needs WP-0.3; S3 and S4 need WP-0.11.

**In scope:**
- S1–S6 as defined in `docs/spikes/README.md`, with throwaway code under `spikes/<S#>/`.
- One write-up per spike in `docs/spikes/`.
- Update what the results change: the capability table in `05`, routes in `06`, the "Unverified" list in `01`, and the design notes of affected WPs.

**Out of scope:** production code; polishing spike code.

**Design notes:** S2, S5 and S6 need only Firefox, the local stack or the home box and can start right after WP-0.1. Keep each spike to the question it answers.

**Files:** `docs/spikes/S1-firefox-signin.md` … `docs/spikes/S6-cutout-benchmark.md`, `spikes/`.

**Acceptance:**
- `spike:S1` — Firefox Google sign-in through Supabase PKCE; exact redirect URL recorded.
- `spike:S2` — acquisition routes 1–4 on the `06` fixtures; `permissions.request` from a menu click; cookie behavior; container tabs; Referer.
- `spike:S3` — share extension copies a 40 MP image into the App Group and uploads it from a background session; peak memory recorded.
- `spike:S4` — APNs alert and wake push to a Developer ID Mac app and an iPhone; replace-by-identifier; wake reliability sample.
- `spike:S5` — HiBid GraphQL from the event page; LiveAuctioneers lot HTML fetch; HiBid, LiveAuctioneers and Proxibid lot pages in a Mac WKWebView without Firefox cookies.
- `spike:S6` — `birefnet-general-lite` and `isnet-general-use` time and memory per image on the home box; recommended default.

**Done when:** six write-ups exist with outcomes and the doc updates they imply are made.

---

### WP-0.3 — Supabase project and auth configuration

**Goal:** Local and hosted Supabase configured for Google sign-in, secrets and tests.

**Spec refs:** SYS-02

**Depends on:** WP-0.1

**In scope:**
- Hosted project on the Pro plan, and its region.
- `config.toml`: Google provider; site URL; redirect allow-list with `saver://auth-callback` and the Firefox redirect URL from S1; access-token lifetime 1 h; refresh-token rotation on; email and password sign-in for the local stack only (test users).
- Google Cloud OAuth web client for Supabase's Google provider. Native client ids are only needed if the apps later switch to native Google sign-in.
- Extensions: `pgmq`, `pg_cron`, `pg_net`, `uuid-ossp` (UUIDv5), `pgtap` (local).
- Secrets: the `send-apns` shared secret in Vault; APNs key id, team id and `.p8` in Edge Function secrets; worker service key in the worker's environment only.
- Daily backups confirmed (Pro).
- pgTAP harness: `supabase test db` running `supabase/tests/*.test.sql`, with helpers to create test users and act as them.

**Out of scope:** schema (WP-0.4).

**Design notes:**
- Supabase matches redirect URLs exactly; use wildcards only where its docs allow them.
- The hosted project must have email sign-up disabled.

**Files:** `supabase/config.toml`, `supabase/tests/000-helpers.sql`, `supabase/tests/harness.test.sql`, `docs/ops/supabase-setup.md`.

**Acceptance:**
- `pgtap:harness` — a trivial test runs through `supabase test db` locally and in CI.
- `doc:docs/ops/supabase-setup.md` — project ref, region, plan, providers, redirect URLs, extensions, where each secret lives (no secret values).

**Done when:** the local stack starts with the committed config and the hosted project signs in with Google.

---

### WP-0.4 — Schema v1

**Goal:** Every table, constraint, index, policy, grant, bucket and queue from `02` and `03`.

**Spec refs:** SYS-02, SYS-03, SYS-05, TEST-20

**Depends on:** WP-0.3

**In scope:**
- Migrations for every synced, push-only and server-only table in `02`, plus `jobs`.
- Composite same-owner foreign keys; enum checks; `(user_id, seq)` indexes; generated `tsvector` columns with GIN indexes.
- RLS on every table; SELECT policy `user_id = auth.uid()` for `authenticated`; no other table privileges for `anon` or `authenticated`.
- Schema `app_private`; `uuid_v7()`; a UUIDv5 helper; HLC comparison helpers.
- Storage buckets `originals` and `derived` (private) and the `storage.objects` policies from `03`.
- pgmq queues `polish`, `archive`, `transcribe`, `maintenance`.
- Realtime: SELECT policy on `realtime.messages` for topic `'user:' || auth.uid()`.
- Default privileges that revoke EXECUTE on new functions from `public`.

**Out of scope:** functions and RPCs (WP-0.5a onward).

**Design notes:**
- Supabase grants table privileges and function EXECUTE to `anon` and `authenticated` by default in `public`. Revoke explicitly, per table and per function, in addition to changing default privileges.
- Storage policy predicate: `bucket_id in ('originals','derived') and (storage.foldername(name))[1] = (select auth.uid()::text)`.
- `items.cover_asset_id` has no foreign key (cycle).

**Files:** `supabase/migrations/0001_schema.sql`, `0002_rls_grants.sql`, `0003_storage.sql`, `0004_queues_realtime.sql`, `supabase/tests/schema_rls.test.sql`.

**Acceptance:**
- `pgtap:schema_rls` — user A cannot read user B's rows in any table; `authenticated` cannot insert, update or delete any table; `anon` reads nothing; a composite key rejects a cross-user parent; Storage policies reject another user's prefix; `supabase db reset` applies cleanly.

**Done when:** `pgtap:schema_rls` is green locally and in CI.

---

### WP-0.5a — Write path, push/pull and authorization

**Goal:** `apply_change` and the core sync RPCs, with ownership and field checks.

**Spec refs:** SYS-03, SYS-04, SYS-05, TEST-17, TEST-20, TEST-24

**Depends on:** WP-0.4

**In scope:**
- `app_private.apply_change` (`02` §0) with scalar last-writer-wins for every entity; entity-specific rules arrive in 0.5b–0.5d.
- `sync_push` with receipts, the per-user lock, `seq`, `change_log`, ordered acks and every status in `02`; ops `upsert` and `delete`; `restore`, `purge`, `report` and `rerun` return `invalid` until their WPs.
- `sync_pull`, `sync_snapshot`, `register_device` (including moving an APNs token between users).
- Protocol handshake, HLC clamp, `server_time`, `clock_skew_seconds`, `full_resync_required`.
- Field allow-lists and reference ownership checks.
- Function settings and grants from `02` §1. `app_private.broadcast` as a no-op stub (WP-0.5e).

**Out of scope:** memberships and tag rules (0.5b), note revisions (0.5c), tombstone precedence, purge, jobs (0.5d), Realtime (0.5e).

**Design notes:**
- Every writer locks the user's `sync_counters` row first, inserting it on first use.
- One `seq` per changed row.
- Push batches up to 1 MB; the PostgREST request body cap is **verify at build time**.
- Return `jsonb`, not `setof`, to avoid `max-rows`. Default pull limit 500.
- Snapshot pages return current state with no `seq` filter (`02` §5).
- `devices.last_seen_at` and `last_pull_seq` are silent: no `seq`, no broadcast.

**Files:** `supabase/migrations/0005_write_path.sql`, `0006_sync_rpcs.sql`, `supabase/tests/push_pull.test.sql`, `authz_core.test.sql`, `protocol.test.sql`, `snapshot.test.sql`.

**Acceptance:**
- `pgtap:push_pull` — replay returns `already_applied` with the original `seq`; `seq` is gap-free and ordered per user; pull pages and cursors; a repeated row converges.
- `pgtap:authz_core` — another user's ids in any op → `forbidden_reference`; server-maintained fields → `forbidden_field`; a `user_id` in the payload is ignored.
- `pgtap:protocol` — an old protocol gets `upgrade_required`; a far-future hlc is clamped and skew reported.
- `pgtap:snapshot` — with writes interleaved between pages, snapshot plus deltas reproduce the server state exactly.

**Done when:** all four are green.

---

### WP-0.5b — Last-writer-wins, memberships and tag rules

**Goal:** The merge rules for scalars, map fields, collection membership and tags.

**Spec refs:** LIB-02, LIB-03, LIB-06, TEST-04

**Depends on:** WP-0.5a

**In scope:**
- Per-field last-writer-wins by hlc for every LWW entity; per-key merge for `user_overrides`, `polish_params`, `hover_save_sites`.
- Observed-remove sets for `item_collections` and `item_tags`.
- Tag normalization; rule application on item insert (domain, type) and membership insert (collection) with UUIDv5 ids.
- One-level nesting check for collections.
- Fixtures: `tag-rule-cases.json`, `tag-norm-cases.json`, `uuid-namespaces.json`, `url-normalization.json`.

**Out of scope:** UI.

**Design notes:** rules never re-apply after the user removes a rule-added tag. Domain match = equal host or a subdomain of it.

**Files:** `supabase/migrations/0007_merge_rules.sql`, `tools/fixtures/tag-rule-cases.json`, `tools/fixtures/tag-norm-cases.json`, `tools/fixtures/uuid-namespaces.json`, `tools/fixtures/url-normalization.json`, `supabase/tests/merge_lww.test.sql`, `merge_membership.test.sql`, `tag_rules.test.sql`.

**Acceptance:**
- `pgtap:merge_lww` — different fields from two devices both kept; the same field resolves by hlc, then counter, then device id; map fields merge per key.
- `pgtap:merge_membership` — a concurrent add survives a remove; a remove tombstones only the adds it saw; a pair with two live adds shows once.
- `pgtap:tag_rules` — client and server application yield one row with `source = rule` and its `rule_id`; a removed rule tag stays removed; fixture cases pass.

**Done when:** all three are green.

---

### WP-0.5c — Note revisions and conflicts

**Goal:** Notes that never lose a concurrent version.

**Spec refs:** CAP-05, LIB-09, TEST-18

**Depends on:** WP-0.5a

**In scope:** insert-only `note_revisions`; leaf computation; `items.body_md` and `items.conflict` maintenance; `resolves`; immutability after push; the same rules for attached notes on every item type.

**Out of scope:** the editor (WP-2.5).

**Design notes:** client coalescing (one working revision per device until pushed, pushed at most every 30 s or on close) is a client rule documented in `02`; the server must not depend on it. A revision whose parent does not exist gets `invalid`.

**Files:** `supabase/migrations/0008_note_revisions.sql`, `supabase/tests/note_revisions.test.sql`.

**Acceptance:**
- `pgtap:note_revisions` — linear chain; a fork sets `conflict` and keeps both bodies; Keep A, Keep B and Combine each clear `conflict`; re-pushing a revision with a different body is `invalid`.

**Done when:** green.

---

### WP-0.5d — Tombstones, retention, jobs, GC and account deletion

**Goal:** Deletion, recovery, retention, job gating and the worker-facing RPCs.

**Spec refs:** SYS-03, SYS-05, LIB-06, SHOP-07, READ-02, READ-03, TEST-19

**Depends on:** WP-0.5a

**In scope:**
- Delete precedence; ops `restore` and `purge`.
- `sweep_trash` (30 days; purge keeps the item tombstone, hard-deletes children with `change_log` op `purge`), `compact_change_log` (30 days; raises `compaction_floor`), `prune_receipts` (2 years).
- `jobs` creation and gating rules from `03`; `asset_mark_uploaded`; supersede and cancel; op `rerun`; `expire_waiting_jobs`.
- Worker RPCs: `job_claim`, `job_heartbeat`, `job_complete`, `job_fail`, `storage_gc_candidates`, `storage_gc_done`, `account_deletion_next`, `account_deletion_update`, `purge_account_rows`, `queue_depths`.
- `delete_account`; `account_deleted` status on every client RPC during deletion.
- pg_cron schedules from `03` (the reminder dispatcher is a stub until WP-3.4).

**Out of scope:** the worker process (0.7); reminder logic (3.4); `report` handling (3.3).

**Design notes:**
- Sweeps commit per user. Every cron function takes `p_now`.
- `asset_mark_uploaded` checks `storage.objects` for the bucket and path and compares `metadata->>'size'` with `bytes`.
- `job_complete` and `job_fail` require the current `claim_token`.

**Files:** `supabase/migrations/0009_tombstones_retention.sql`, `0010_jobs.sql`, `0011_storage_gc_accounts.sql`, `0012_cron.sql`, `supabase/tests/tombstones.test.sql`, `retention.test.sql`, `jobs_gating.test.sql`, `storage_gc.test.sql`, `account_purge.test.sql`.

**Acceptance:**
- `pgtap:tombstones` — delete beats a concurrent edit; the edit is applied to the deleted row; restore works until purge, then returns `purged`; edits after purge get `target_deleted`; "Delete now" purges at once.
- `pgtap:retention` — compaction raises the floor; a pull below it returns `full_resync_required`; receipts older than 2 years are pruned.
- `pgtap:jobs_gating` — polish waits for the cover upload without using attempts; `asset_mark_uploaded` releases it; a cover change supersedes; delete cancels; a stale token or `input_key` is rejected; waiting 7 days fails; backoff and dead-letter.
- `pgtap:storage_gc` — two items share an object; deleting one keeps the object; an orphan older than 24 h is listed.
- `pgtap:account_purge` — every step is idempotent; client RPCs return `account_deleted` during deletion.

**Done when:** all five are green.

---

### WP-0.5e — Realtime, scenario fixtures, Python driver and authorization suite

**Goal:** The behavior contract as executable fixtures, a reference client that passes them, and an authorization suite over every RPC.

**Spec refs:** SYS-02, SYS-03, SYS-04, SYS-05, TEST-12, TEST-17, TEST-18, TEST-19, TEST-20, TEST-24, TEST-26

**Depends on:** WP-0.5b, WP-0.5c, WP-0.5d

**In scope:**
- `app_private.broadcast` through `realtime.send` on private topic `user:<uid>`, event `changes`, payload `{seq}`, once per RPC.
- `tools/fixtures/sync-scenarios/schema.json` and every scenario listed in `02`.
- `tools/fixtures/status-cases.json` (`02` status derivation).
- `tools/syncsim`: Python reference client (SQLite store, outbox, HLC, merge-on-apply, snapshot, blob upload and download against local Storage, worker simulation) and the scenario driver.
- `supabase/seed.sql` with test-only `test_run_cron` (local stack only).
- `supabase/tests/authz_rpc.test.sql`: every client and worker RPC called as user A with user B's ids (including mixed-owner nested references), as `anon`, and with the wrong role.

**Out of scope:** Swift and TypeScript drivers (WP-0.8c, WP-0.9).

**Design notes:**
- When drivers disagree, `02` decides; fix the doc first if it is ambiguous, then the fixture, then the code.
- Test users are created through the local admin API with email and password.

**Files:** `supabase/migrations/0013_realtime.sql`, `supabase/seed.sql`, `supabase/tests/authz_rpc.test.sql`, `tools/fixtures/sync-scenarios/*.json`, `tools/fixtures/status-cases.json`, `tools/syncsim/`.

**Acceptance:**
- `scenario:test12_three_devices_first_offline`, `scenario:test17_offline_image_retry`, `scenario:test18_note_fork`, `scenario:test19_delete_vs_offline_device`, `scenario:test20_account_switch`, `scenario:test24_session_expired_pending`, `scenario:test26_metadata_before_blob`, `scenario:retry_same_failed_save`, `scenario:same_image_saved_twice`, `scenario:different_fields_two_devices`, `scenario:tags_two_devices`, `scenario:delete_vs_concurrent_edit`, `scenario:restore_from_trash`, `scenario:cursor_below_floor`, `scenario:stale_device_after_purge`, `scenario:lost_ack_create_after_delete`, `scenario:writes_during_full_resync`, `scenario:clock_skew`, `scenario:account_switch_pending_uploads`, `scenario:cross_account_references`, `scenario:job_input_late`, `scenario:job_cover_changed`, `scenario:job_item_deleted`, `scenario:worker_result_reaches_peer` — all green in the Python driver.
- `pytest:tools/syncsim` — the driver suite, including a Realtime test: a second device of the same user receives the broadcast; another user does not.
- `pgtap:authz_rpc` — green.

**Done when:** every scenario passes in the Python driver and the authorization suite is green.

---

### WP-0.6 — Blob storage contract and TypeScript BlobStore

**Goal:** Uploads and downloads that survive interruption, with the same thumbnail rules on every client.

**Spec refs:** CAP-04, SYS-03, SYS-04, TEST-17, TEST-26

**Depends on:** WP-0.5d, WP-0.1

**In scope:**
- `extension/src/blob/`: TUS resumable upload with the user JWT; 409 as success; `asset_mark_uploaded`; resume after event-page suspension; signed download URLs with a cache.
- Thumbnail (≤512 px, JPEG or WebP) and dominant color with `OffscreenCanvas` in the event page; sha256 with SubtleCrypto.
- `tools/fixtures/thumbnail-cases/`: input images with expected dimensions and dominant color tolerance, also used by Swift (WP-0.8d).

**Out of scope:** the Swift BlobStore (WP-0.8d).

**Design notes:** the TUS chunk size Supabase requires and Firefox event-page lifetime during long uploads are **verify at build time**. Never keep upload progress only in memory.

**Files:** `extension/src/blob/*.ts`, `tools/fixtures/thumbnail-cases/`.

**Acceptance:**
- `vitest:blobstore` — sha path; 409 handling; expired URL retry; resume after a simulated suspension mid-upload; nothing marked uploaded without the verify call.
- `vitest:thumbnail` — fixture cases pass.

**Done when:** both are green against the local stack.

---

### WP-0.7 — Worker skeleton

**Goal:** A worker that claims, runs and completes jobs safely, with no real handlers yet.

**Spec refs:** SHOP-07, READ-02, READ-03, SYS-03

**Depends on:** WP-0.5d

**In scope:**
- `worker/` package: config from the environment (`SUPABASE_URL`, `SERVICE_ROLE_KEY`, `QUEUES`, `CONCURRENCY`); loop of `job_claim` → handler → `job_complete` or `job_fail`, with heartbeats; handler registry; Storage download and upload helpers.
- Structured JSON logs; a metrics line every minute (queue depths, jobs done and failed); graceful shutdown.
- Fetch policy module shared with `fetch-url`: `worker/saver_worker/fetch_policy.py` and `tools/fixtures/fetch-policy-cases.json`.
- Dockerfile (`python:3.12-slim`, ffmpeg, rclone); `worker/compose.yaml` for the home box; `make worker`.

**Out of scope:** polish, archive, transcribe and maintenance handlers (WP-3.5, 4.1, 4.3, 5.3; GC and purge handlers can land here or with 5.3).

**Design notes:** no direct database connection; PostgREST RPCs and the Storage API with the service role. The worker never fetches listing hosts. It runs on the user's home box under Docker Compose with `restart: unless-stopped` and outbound connections only; the service-role key lives in an env file readable only by the worker's user. CPU by default; CUDA images are a later option if the box has an NVIDIA GPU.

**Files:** `worker/pyproject.toml`, `worker/saver_worker/{main,jobs,storage,fetch_policy}.py`, `worker/saver_worker/handlers/__init__.py`, `worker/Dockerfile`, `worker/compose.yaml`, `worker/tests/`, `tools/fixtures/fetch-policy-cases.json`.

**Acceptance:**
- `pytest:worker/jobs` — with a fake handler: a job waits for its input; a cover change mid-run makes `job_complete` return `superseded`; delete mid-run cancels; a killed worker's job is reclaimed after the visibility timeout; retries end in dead-letter.
- `pytest:worker/fetch_policy` — fixture cases pass.

**Done when:** both are green against the local stack.

---

### WP-0.8a — SaverCore: models and local store

**Goal:** The Apple local database with per-account isolation and App Group sharing.

**Spec refs:** SYS-02, SYS-04, SYS-05, TEST-20

**Depends on:** WP-0.4

**In scope:**
- Swift models for the synced and client-only tables in `02`.
- GRDB migrations; FTS5 (`porter unicode61 remove_diacritics 2`) over title, notes, source, tags, article text and transcript text.
- Per-account database at `<container>/accounts/<uid>/library.sqlite` with blobs in `accounts/<uid>/blobs/<sha256>`.
- iOS: `DatabasePool` in the App Group with `NSFileCoordinator`; Darwin notification `com.saver.db-changed.<uid>` after writes from the share extension.
- Account registry (local accounts, current account).

**Out of scope:** networking (0.8b).

**Design notes:** WAL mode. Never open two accounts' databases in one engine instance.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Models/`, `Store/`, `Tests/SaverCoreTests/LocalStoreTests.swift`.

**Acceptance:**
- `xctest:LocalStoreTests` — migrations; FTS5 queries; account B's database never contains account A's rows; two `DatabasePool` writers on one App Group file.

**Done when:** green on the macOS CI job.

---

### WP-0.8b — SaverCore: Supabase client

**Goal:** Sign-in, sessions, RPC, Storage and Realtime for every Apple target.

**Spec refs:** SYS-02, TEST-24

**Depends on:** WP-0.8a, WP-0.3

**In scope:**
- Pinned supabase-swift 2.x.
- Google sign-in with `signInWithOAuth(provider: .google, redirectTo: saver://auth-callback)` through `ASWebAuthenticationSession` (presentation anchor on macOS).
- Session per account in the Keychain, in an access group shared with the share extension.
- Expired-session detection: state `expired` without touching local data; re-sign-in resumes.
- Typed RPC client for `02`; Storage helpers (signed upload URL, PUT usable from a background `URLSession`, signed download URL); Realtime private channel subscription.

**Out of scope:** the sync loop (0.8c).

**Design notes:** with refresh-token rotation, two processes refreshing at once can invalidate each other. Only the app refreshes. The share extension uses the access token if it is still valid; otherwise its saves wait for the app.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Remote/`, `Tests/SaverCoreTests/SupabaseClientTests.swift`, `SessionExpiryTests.swift`.

**Acceptance:**
- `xctest:SupabaseClientTests` — against the local stack: sign in a test user, call `sync_pull`, upload and download a blob, receive a broadcast.
- `xctest:SessionExpiryTests` — a revoked refresh token moves to `expired`; outbox and database are intact; signing in again resumes.

**Done when:** both pass locally against `supabase start`.

---

### WP-0.8c — SaverCore: sync engine

**Goal:** The Swift client of `02`, passing every scenario.

**Spec refs:** SYS-03, SYS-04, SYS-05, TEST-12, TEST-17, TEST-18, TEST-19, TEST-20, TEST-24, TEST-26

**Depends on:** WP-0.8b, WP-0.5e

**In scope:**
- Outbox; push, pull and snapshot loop with backoff; HLC; merge-on-apply identical to the server rules; every ack status and its client action; Needs attention entries including "Keep as new item" and "Discard"; full resync; account switching; clock-skew reporting; triggers (Realtime, timers, foreground).
- Swift scenario driver running every fixture.

**Out of scope:** blobs and status (0.8d); UI.

**Design notes:** the engine is an actor, one instance per account, with no UIKit or AppKit imports.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Sync/`, `Tests/SaverCoreTests/SyncScenarioTests.swift`, `AccountSwitchTests.swift`.

**Acceptance:**
- `xctest:SyncScenarioTests` — runs `scenario:*` against the local stack; all green.
- `xctest:AccountSwitchTests` — switching keeps each account's outbox, queue and cache separate.

**Done when:** `make test-apple-scenarios` is green.

---

### WP-0.8d — SaverCore: blobs and status

**Goal:** Swift uploads, downloads, cache and status derivation.

**Spec refs:** CAP-04, SYS-04, TEST-17, TEST-26

**Depends on:** WP-0.8c, WP-0.6

**In scope:**
- BlobStore: signed PUT; background `URLSession` on iOS with a dedicated identifier per process; fresh URL on 403; 409 as success; `asset_mark_uploaded`.
- Download queue (thumbnails, then pinned, then on demand) with progress.
- Cache accounting and eviction that never removes pinned or unsynced content.
- Thumbnail and dominant color with ImageIO and Core Image, matching `thumbnail-cases`.
- Status derivation against `status-cases.json`.

**Out of scope:** UI.

**Design notes:** Background `URLSession` uploads must come from files, not memory. Use one session identifier per process (app, share extension) and handle `handleEventsForBackgroundURLSession` in the app. Eviction is least-recently-used over `local_asset_cache.last_used_at`, skipping pinned and unsynced assets.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Blobs/`, `Status/`, tests `BlobStoreTests.swift`, `ThumbnailTests.swift`, `StatusDerivationTests.swift`.

**Acceptance:**
- `xctest:BlobStoreTests` — interrupted upload resumes; expired URL refreshed; no false `uploaded`.
- `xctest:ThumbnailTests` — fixture cases.
- `xctest:StatusDerivationTests` — every case in `status-cases.json`.

**Done when:** green.

---

### WP-0.9 — Extension core

**Goal:** A signed-in Firefox extension with a complete TypeScript sync engine and an e2e harness.

**Spec refs:** SYS-02, SYS-03, SYS-04, DEC-01, TEST-20, TEST-24

**Depends on:** WP-0.5e, WP-0.6

**In scope:**
- Vite build to `dist/` with `manifest.json`: MV3; `background.scripts` event page; permissions `storage`, `unlimitedStorage`, `alarms`, `menus`, `activeTab`, `identity`, `scripting`; optional host permission `<all_urls>`; `browser_specific_settings.gecko.{id, strict_min_version: "140.0", update_url, data_collection_permissions}`.
- The native `browser` API (types from `@types/firefox-webext-browser`); PKCE sign-in with `identity.launchWebAuthFlow` (S1); supabase-js storage adapter over `storage.local`; token refresh on `alarms`.
- Dexie database per account; unassigned store for captures made while signed out (`02` §11).
- TypeScript sync engine: outbox, push, pull, snapshot, apply, HLC, ack handling, account switching, session expiry; tag-rule matcher; `status.ts`.
- Options page (sign-in and out, per-site hover toggle, minimum image size, default collection, refresh toggle, permissions); popup shell with "Recent saves".
- `web-ext run` dev loop; `web-ext sign --channel unlisted` script; `updates.json` generator and Cloudflare Pages publish script.
- Puppeteer-over-BiDi harness with the fixture HTTP server.

**Out of scope:** capture surfaces (Phase 1–2).

**Design notes:**
- The event page can be suspended at any time: keep no state only in memory; resume from Dexie.
- `data_collection_permissions` category names are **verify at build time**; declare what is actually sent.
- Dev builds include email and password sign-in for the local stack; release builds strip it behind a build flag.
- The redirect URL from S1 must be on Supabase's allow-list.

**Files:** `extension/manifest.json`, `extension/vite.config.ts`, `extension/src/background/`, `src/sync/`, `src/status.ts`, `src/options/`, `src/popup/`, `extension/e2e/harness.ts`, `extension/e2e/fixtures/`, `extension/scripts/sign.ts`, `extension/scripts/publish-updates.ts`.

**Acceptance:**
- `vitest:sync-scenarios` — TypeScript driver runs `scenario:*` against the local stack; all green.
- `vitest:status` — every case in `status-cases.json`.
- `vitest:tag_rules` — `tag-rule-cases.json`.
- `vitest:account_switch` — databases, outboxes and caches stay separate; signed-out captures go to the unassigned store.
- `vitest:session_expiry` — expiry pauses sync without data loss; re-sign-in resumes.
- `e2e:signin_smoke` — the extension installs in Firefox over BiDi, signs in a local test user, and pushes a change.

**Done when:** all are green in CI.

---

### WP-0.10 — Edge Functions

**Goal:** APNs delivery and a hardened server image fetch.

**Spec refs:** SHOP-05, CAP-04, TEST-25

**Depends on:** WP-0.4

**In scope:**
- `send-apns`: shared-secret check; batch of delivery ids; reads rows with the service role; ES256 JWT cached in `app_private.apns_jwt_cache` and reused up to 50 min; HTTP/2 POST to production or sandbox by `apns_env`; headers per channel (`04`); `410` and `BadDeviceToken` clear the token; writes delivery states.
- `fetch-url`: user JWT required; fetch policy from `03`; stores into the caller's Storage prefix; returns asset metadata.

**Out of scope:** dispatcher logic (WP-3.4).

**Design notes:**
- APNs rejects provider tokens refreshed more often than every 20 min.
- `Deno.resolveDns` in the Edge runtime is **verify at build time**; without it, move `fetch-url` into the worker as a `fetch` job.
- HTTP/2 from Deno `fetch` was verified once; re-check against APNs at build time.

**Files:** `supabase/functions/send-apns/index.ts`, `send-apns/index_test.ts`, `supabase/functions/fetch-url/index.ts`, `fetch-url/index_test.ts`.

**Acceptance:**
- `deno:send-apns` — with a mock APNs: JWT reused across calls; headers per channel; `410` clears the token; retryable versus terminal errors.
- `deno:fetch-url` — `fetch-policy-cases.json`; redirect re-check; size and time caps; deny-list.

**Done when:** both are green in CI.

---

### WP-0.11 — Signing and distribution bootstrap (human-run)

**Goal:** Every account, identifier and credential the builds need, prepared by an agent and completed by the user.

**Spec refs:** SYS-01, SYS-02

**Depends on:** WP-0.1

**In scope:** the user does these; the agent writes the checklist and scripts.
- Apple: team; bundle ids for the Mac app, iOS app and share extension; App Group; Keychain access group; APNs key (`.p8`); Developer ID Application certificate; provisioning profiles with `aps-environment` for the Mac (Developer ID) and iOS; `notarytool store-credentials`; TestFlight app record.
- Mozilla: AMO account, API key and secret, fixed `gecko.id`.
- Cloudflare: Pages project for the XPI and `updates.json`; R2 buckets `saver-mirror` and `saver-mirror-deleted` with an S3 API token.
- Home box: Docker with Compose, outbound internet, about 5 GB free disk for the image, models and scratch space.
- Secrets placed in GitHub Actions and Supabase.

**Out of scope:** release pipelines (WP-5.2).

**Design notes:** no secret values in the repo or the doc; record where each one lives.

**Files:** `docs/ops/signing-and-distribution.md`, `scripts/` helpers as needed.

**Acceptance:**
- `doc:docs/ops/signing-and-distribution.md` — every identifier filled in; where each secret lives.

**Done when:** the doc is complete and a signed Mac build, a TestFlight build and a signed XPI can each be produced by hand.

---

### WP-0.12 — Observability baseline

**Goal:** Enough logging and diagnostics to debug sync and capture failures without exposing content.

**Spec refs:** SYS-04

**Depends on:** WP-0.7, WP-0.8a, WP-0.9

**In scope:**
- OSLog subsystem and categories in SaverCore; diagnostics export (logs, `sync_state`, outbox summary; no item content) from Settings.
- Extension log ring buffer (last 1000 entries in `storage.local`) with export from the options page.
- Worker metrics line; failed jobs and APNs failures visible through item states and the Needs attention list.

**Out of scope:** third-party telemetry.

**Design notes:** Never log titles, notes, URLs or tokens; log ids, states and error codes. Redact `Authorization` headers.

**Files:** `apple/Packages/SaverCore/Sources/SaverCore/Diagnostics/`, `extension/src/background/log.ts`.

**Acceptance:**
- `xctest:DiagnosticsExportTests` — the export contains no titles, notes, URLs or image data.
- `vitest:log_ring` — bounded size; export works after an event-page restart.

**Done when:** both are green.
