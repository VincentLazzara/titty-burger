# Phase 5 — Release and recovery

Goal: every behavior check recorded across real devices, repeatable release pipelines, and a proven restore of database and media together.

Exit: `checklist:SWEEP-*` and `checklist:RESTORE-01` recorded.

---

### WP-5.1 — Acceptance sweep (human-run)

**Goal:** Run every spec behavior check on the surfaces it applies to.

**Spec refs:** TEST-01, TEST-02, TEST-03, TEST-04, TEST-05, TEST-06, TEST-07, TEST-08, TEST-09, TEST-10, TEST-11, TEST-12, TEST-13, TEST-14, TEST-15, TEST-16, TEST-17, TEST-18, TEST-19, TEST-20, TEST-21, TEST-22, TEST-23, TEST-24, TEST-25, TEST-26

**Depends on:** every Phase 1–4 WP

**In scope:** the agent prepares a sweep script per TEST from `20-acceptance-matrix.md` (check, pass condition, surfaces); the user runs it on two Macs and an iPhone signed into the same Google account with different Apple accounts, using Firefox; agents fix failures; results recorded per TEST.

**Out of scope:** browsers other than Firefox.

**Design notes:** Use different Apple accounts on the two Macs and the iPhone (TEST-12). Record the version of every build used.

**Files:** `docs/dev-plan/20-acceptance-matrix.md`, `docs/dev-plan/progress.md`.

**Acceptance:**
- `checklist:SWEEP-*` — one entry per TEST id (SWEEP-01 … SWEEP-26), each with date, devices, result and any fix WP.

**Done when:** every SWEEP entry passed after fixes.

---

### WP-5.2 — Release engineering

**Goal:** Repeatable releases for every client and the worker.

**Spec refs:** SYS-01

**Depends on:** WP-0.11, WP-0.9, WP-2.11, WP-2.30

**In scope:**
- Mac: archive, Developer ID signing, notarization, stapling, DMG.
- iPhone: archive and upload to TestFlight internal testing, which skips Beta App Review; builds expire after 90 days, so a scheduled re-upload every 80 days.
- Extension: build, `web-ext sign --channel unlisted`, XPI and `updates.json` to Cloudflare Pages.
- Worker on the home box: build the image or pull it from GitHub Container Registry, `docker compose up -d` with a restart policy, documented update and rollback; health alert when no heartbeat arrives for 10 min (Healthchecks-style ping to the user's email, proposed).
- Supabase: migration runbook (backup first, `supabase db push`, forward-fix policy); Storage lifecycle rules.

**Out of scope:** App Store and AMO listed distribution.

**Design notes:** Notarization needs the hardened runtime and a timestamped signature; staple the ticket to the DMG. The AMO API secret and the APNs key live only in CI secrets.

**Files:** `scripts/release-mac.sh`, `scripts/release-ios.sh`, `extension/scripts/release.ts`, `worker/deploy/`, `docs/ops/release-runbook.md`.

**Acceptance:**
- `doc:docs/ops/release-runbook.md` — every pipeline, its secrets' locations, and the migration and rollback procedure.
- `ci:release-dry-run` — each pipeline runs to the point before upload in CI or locally.

**Done when:** one real release of each client has gone out through the scripts.

---

### WP-5.3 — Backup and restore drill

**Goal:** Prove the library, including its files, can be restored.

**Spec refs:** SYS-05

**Depends on:** WP-0.7, WP-0.11

**In scope:** worker maintenance handlers for the R2 mirror (`rclone sync` with `--backup-dir`), Storage GC and account purge (if not done in WP-0.7); `verify_assets`; the restore drill below; recovery time recorded.

| ID | Step | Expected |
| --- | --- | --- |
| RESTORE-01 | Restore the latest database backup into a clean project, copy R2 into its Storage, run `verify_assets`, point a test build at it and open the library | every `uploaded` asset has its object; sampled hashes match; items open with originals, notes and context |

**Out of scope:** point-in-time recovery.

**Design notes:** Run the drill in a separate project so production is never touched; delete the drill project afterwards.

**Files:** `worker/saver_worker/handlers/maintenance.py`, `worker/tests/maintenance/`, `docs/ops/restore-drill.md`.

**Acceptance:**
- `pytest:worker/maintenance` — mirror command built correctly; GC removes only unreferenced objects; purge steps resume.
- `checklist:RESTORE-01` — drill recorded with date and recovery time.

**Done when:** both done.
