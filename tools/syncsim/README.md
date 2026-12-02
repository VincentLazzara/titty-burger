# syncsim

Python reference sync client and scenario driver (WP-0.5e, `docs/dev-plan/02`).

- `client.py`: one `Device` (install) holds one `Account` per user id: SQLite store, outbox, HLC, merge on apply, push, pull, full resync, upload and download through Storage, Needs attention, sessions and account switching.
- `store.py`: the per-account SQLite file (rows with the server's last row as `base`, outbox, notices, bytes, upload queue, sync state).
- `status.py`: status derivation (`tools/fixtures/status-cases.json`).
- `worker.py`: worker simulation with the service role and fixed outputs.
- `realtime.py`: listener for the private topic `user:<uid>`.
- `scenario.py`: runs `tools/fixtures/sync-scenarios/<id>.json` (format: `schema.json` in that directory).
- `stack.py`: URL and keys from `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, else `supabase status -o env`.

Run:

```sh
make test-sync                                   # pytest syncsim (and the TypeScript driver)
uv --directory tools run pytest syncsim -k test19
uv --directory tools run python -m syncsim test19_delete_vs_offline_device --keep
```

The local stack must be running with `supabase/seed.sql` applied (`supabase db reset` applies it).
