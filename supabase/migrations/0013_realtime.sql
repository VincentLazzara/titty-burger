-- Realtime (WP-0.5e, docs/dev-plan/02 §4): app_private.broadcast sends {seq} on the private topic
-- 'user:<uid>', event 'changes'. Callers send it once per RPC (sync_push, register_device, asset_mark_uploaded,
-- job_complete, job_fail, job_claim, storage_gc_done, delete_account) and once per user in a sweep.
-- The receive policy on realtime.messages is in 0004.
--
-- realtime.send writes realtime.messages; the Realtime server delivers the row after the transaction commits.
-- realtime.send adds an 'id' key to the payload. It turns every error into a WARNING, so a failed broadcast
-- never fails the RPC: clients also pull on launch, foreground and timers.

create or replace function app_private.broadcast(p_uid uuid, p_seq bigint) returns void
language plpgsql
set search_path = ''
as $$
begin
  perform realtime.send(jsonb_build_object('seq', p_seq), 'changes', 'user:' || p_uid::text, true);
end;
$$;

revoke all on function app_private.broadcast(uuid, bigint) from public, anon, authenticated, service_role;
