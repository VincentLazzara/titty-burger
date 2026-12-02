@AGENTS.md

# Standing authority for hosted services

The user has granted standing authority (2026-11-08) to change Saver's hosted Supabase project (`SUPABASE_PROJECT_REF` in `.env.local`) and its Cloudflare Pages project (`saver-library`) without asking first. Do not stop to ask for these; do them, verify them, and report what changed.

This covers:

- Applying migrations, in order, after `make test-db` passes locally.
- Deploying Edge Functions, and setting function secrets and Vault entries.
- Auth configuration: redirect URLs (for example `https://*.saver-library.pages.dev/`), the site URL and providers.
- Cron jobs, storage settings and the other project settings the app needs.
- Building and deploying the web site to Cloudflare Pages.

Rules that still apply:

- Never print or commit secret values (`.env.local`, API keys, VAPID keys, shared secrets).
- Policy is forward-fix. A migration that has gone out is never edited; fix it with a new migration.
- Never delete user data on the hosted project, and never reset or wipe it.
- After every change, verify it (read the setting back, call the function, check `cron.job_run_details` or the security advisors) and record it in `docs/dev-plan/progress.md`.
- If the permission system refuses an action covered here, name the action and give the user the exact command or dashboard step, in one message.
