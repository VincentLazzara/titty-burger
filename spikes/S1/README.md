# S1 harness

Minimal Firefox MV3 extension: supabase-js 2.117.2 (`flowType: 'pkce'`, `skipBrowserRedirect: true`), a `storage.local` adapter, `identity.launchWebAuthFlow`. Throwaway code. Steps and the record sheet are in `docs/spikes/S1-firefox-signin.md`.

```
pnpm install                          # once; this directory is its own pnpm root (pnpm-workspace.yaml)
./run-temp.sh                        # Path A: temporary add-on
./sign.sh && ./firefox-profile.sh artifacts/*.xpi   # Path B: signed XPI, survives restarts
```

Needs `GECKO_ID`, `S1_SUPABASE_URL` and `S1_SUPABASE_ANON_KEY` in `.env.local` (see `scripts/ops.env.example`).
