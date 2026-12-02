-- Trash for Bench (WP-10.69; Bench's plan docs/dev/plans/library.md, "Saver"). Bench's Saver picker imports one of
-- the user's items into a Bench project and may then move it to Saver's Trash. Bench calls this RPC with the user's
-- own access token (same Supabase project, same auth), so auth.uid() is the user and no service key is involved.
-- Saver's own web button does not use it: it trashes through the client's outbox (Organizer.moveToTrash).
--
-- trash_item_for_bench(p_item uuid) -> {status, seq, changed, deleted_at, server_time}
--   The item must be the caller's: a missing item and another user's item both answer forbidden_reference (field
--   p_item) and write nothing. An item already in Trash (or purged) answers applied with changed false: no seq, no
--   change_log row, no broadcast. Otherwise it is the delete op sync_push applies (02 §7), through apply_change with
--   the server actor 'system' (server versions, so the delete wins over older device edits and a later restore
--   from a device still wins over it), then what sync_push does after a changed write: the broadcast of the last
--   seq on 'user:<uid>'. Devices then pull the item with deleted_at set, as for any other delete.
--   after_change skips system writes, so the one side effect a device's delete has there runs here: the item's
--   open jobs are cancelled (jobs_cancel). A stack this leaves underfilled is hidden on read by every client
--   (ADR-0016) and settled by the next client action on it, as for a delete pushed by an older client.
--   An account being deleted answers account_deleted, as every writing client RPC does.
--   Unlike the protocol RPCs it takes a plain uuid (Bench's fixed contract) and has no protocol_version.

create function public.trash_item_for_bench(p_item uuid) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_gate jsonb;
  v_item public.items;
  v_res jsonb;
  v_tail jsonb := jsonb_build_object('server_time', app_private.iso_utc(clock_timestamp()));
begin
  if p_item is null then
    raise exception 'p_item must be a uuid' using errcode = '22023';
  end if;
  perform app_private.lock_user(v_uid);
  v_gate := app_private.deletion_gate(v_uid);
  if v_gate is not null then
    return v_gate;
  end if;

  select * into v_item from public.items i where i.id = p_item;
  if v_item.id is null or v_item.user_id <> v_uid then
    return jsonb_build_object('status', 'forbidden_reference', 'field', 'p_item') || v_tail;
  end if;
  if v_item.deleted_at is not null or v_item.purged_at is not null then
    return jsonb_build_object('status', 'applied', 'seq', v_item.seq, 'changed', false,
      'deleted_at', app_private.iso_utc(v_item.deleted_at)) || v_tail;
  end if;

  v_res := app_private.apply_change(v_uid, 'items', p_item, 'delete', '{}', 'system');
  if v_res ->> 'status' <> 'applied' then
    return (v_res - 'changed') || v_tail;
  end if;
  if (v_res ->> 'changed')::boolean then
    perform app_private.jobs_cancel(v_uid, p_item);
    perform app_private.broadcast_latest(v_uid);
  end if;
  select * into v_item from public.items i where i.id = p_item;
  return jsonb_build_object('status', 'applied', 'seq', (v_res ->> 'seq')::bigint,
    'changed', (v_res ->> 'changed')::boolean, 'deleted_at', app_private.iso_utc(v_item.deleted_at)) || v_tail;
end;
$$;

revoke all on function public.trash_item_for_bench(uuid) from public, anon, authenticated, service_role;
grant execute on function public.trash_item_for_bench(uuid) to authenticated;
