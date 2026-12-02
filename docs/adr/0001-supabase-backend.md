# ADR-0001 — Supabase as the backend

Status: Accepted (confirmed by the user, 2026-10-02)

## Context
The product needs Google sign-in, a relational store for a personal library, blob storage, change notifications, scheduled work and push delivery, with as little to operate as possible. One library must sync across Macs, an iPhone and a browser extension, and no single Mac may need to stay on.

## Decision
Use one Supabase project: Auth (Google), Postgres with RLS where clients can only SELECT their rows and every write goes through RPCs and `app_private.apply_change`, Storage (private buckets `originals` and `derived`), Realtime broadcast, Edge Functions (`send-apns`, `fetch-url`), pg_cron, pg_net and pgmq. Heavy processing runs in a separate Python worker on the user's home box that talks to Supabase with the service role.

## Consequences
- The sync protocol is ours, in PL/pgSQL, and must be tested hard (`02`, three scenario drivers).
- Database backups exclude Storage objects; media is mirrored to Cloudflare R2 (`03`).
- Pro plan ($25/month, confirmed 2026-10-05) for backups, no idle pausing and larger uploads.
- Vendor features we depend on: Auth providers, Storage signed and resumable uploads, Realtime private channels, pgmq, pg_cron, pg_net, Vault.

## Alternatives considered
- Custom API (for example FastAPI) on Postgres and S3: more to host and secure.
- Firebase: document model; weaker fit for relational rules and SQL-side authorization.
