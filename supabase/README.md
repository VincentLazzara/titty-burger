# Supabase

Local stack configuration (`config.toml`), migrations, pgTAP tests and Edge Functions. Hosted project and auth settings: `docs/ops/supabase-setup.md`.

- `migrations/`: SQL migrations, named `NNNN_<slug>.sql` (example: `0001_schema.sql`). The CLI applies them in name order. Do not edit a migration after it is applied to the hosted project. Add a new migration.
- `tests/`: pgTAP tests, named `<name>.test.sql`. Run them with `make test-db`. `smoke.test.sql` stays, because an empty test directory fails.
- `functions/`: Deno Edge Functions.
- `seed.sql`: local stack only. It is never applied to the hosted project. It keeps pgTAP installed, because `supabase test db` drops a pgTAP that it installed itself at the end of the run.

Analytics is disabled in `config.toml` to reduce Docker memory use.

## pgTAP conventions

- `supabase test db` runs every `*.sql` file in `tests/` in name order. `tests/000-helpers.sql` runs first. It installs schema `tests` and commits.
- `supabase db reset` removes schema `tests`. The next full run installs it again. To run one file, put the helpers first: `supabase test db supabase/tests/000-helpers.sql supabase/tests/<name>.test.sql tools/fixtures`.
- The test container sees only the paths given to `supabase test db`. Tests that read shared fixtures (for example `tag_rules`) read `../../tools/fixtures/<name>.json` relative to `supabase/tests`, so add `tools/fixtures` to the command. `make test-db` runs `supabase test db supabase/tests tools/fixtures`.
- Every test file has this shape: `begin; select plan(n); ... select * from finish(); rollback;`. The `act_as` helpers change the role until the transaction ends, so they need the transaction.
- Give each test user an identifier that is unique in its file. Committed users (for example e2e fixtures) use a different prefix, because `tests.user_id` rejects duplicates.
- Do not use schema `tests` in migrations. Checks that list every function (for example `authz_rpc`) skip schema `tests`.

| Helper | Effect |
| --- | --- |
| `tests.create_user(identifier, email => null, password => null, metadata => '{}') → uuid` | Creates an Auth user with an email identity. The default email is `<identifier>-<8 hex>@saver.test`, unique per call, so concurrent runs do not block each other. With a password, the user can also sign in through the local Auth API. Works under any role. |
| `tests.user_id(identifier) → uuid` | The id of the test user. Fails if no user or more than one user has the identifier. |
| `tests.user_claims(user_id) → jsonb` | JWT claims shaped like a GoTrue access token for the user. |
| `tests.act_as(identifier or user_id, extra_claims => '{}')` | Role `authenticated` with the user's claims. `auth.uid()`, `auth.role()` and `auth.jwt()` work. `extra_claims` overrides claims (example: `'{"aal": "aal2"}'`). |
| `tests.act_as_anon()` | Role `anon`, no `auth.uid()`. |
| `tests.act_as_service_role()` | Role `service_role`, which bypasses RLS. The caller of worker RPCs. |
| `tests.act_as_postgres()` | The session user `postgres`, which also bypasses RLS. Use it for setup and for internal functions that pg_cron calls. |
| `tests.hlc(counter, device_id, offset_ms => 0) → text` | A client hlc at `now() + offset_ms`. `now()` does not change inside a test transaction, so order edits by counter. |
| `tests.change(entity, id, fields, version, op => 'upsert', client_change_id => null) → jsonb` | One `sync_push` change. Every field gets `version`. A `delete` or `restore` gets `versions.deleted_at`. |
| `tests.change_v(entity, id, fields, versions, client_change_id => null) → jsonb` | One `upsert` with explicit `versions`, for example per map key (`"user_overrides.ends_at"`). |
| `tests.push(device_id, changes, extra => '{}') → jsonb` | Calls `sync_push` with protocol 1 as the current identity. `extra` adds keys such as `cursor` or `client_now`. |
| `tests.push1(device_id, change) → jsonb` | The ack of a one-change push. |
| `tests.register_device(device_id, platform => 'mac', extra => '{}') → jsonb` | Calls `register_device` with protocol 1. |

Example:

```sql
begin;
select plan(1);
select tests.create_user('alice') as alice \gset
select tests.act_as('alice');
select is(auth.uid(), :'alice'::uuid, 'alice is signed in');
select * from finish();
rollback;
```
