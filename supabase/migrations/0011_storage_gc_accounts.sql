-- Storage garbage collection and account deletion (WP-0.5d, docs/dev-plan/03 Storage, Account deletion):
-- schedule_storage_gc, storage_gc_candidates, storage_gc_done, delete_account, account_deletion_next,
-- account_deletion_update, purge_account_rows. The account_deleted answer of every client RPC is in
-- protocol_check and deletion_gate (0006).

-- ---------------------------------------------------------------------------------------------
-- Storage GC (03): the nightly maintenance job lists objects older than 24 h that no assets row references,
-- removes them through the Storage API, then reports them with storage_gc_done.
-- ---------------------------------------------------------------------------------------------

-- One storage_gc job per UTC day on queue maintenance (pg_cron, 0012). Returns the job id, or null when today's
-- job exists.
create function app_private.schedule_storage_gc(p_now timestamptz default now()) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into app_private.jobs (kind, input_key, state)
  values ('storage_gc', 'storage_gc:' || to_char(p_now at time zone 'UTC', 'YYYY-MM-DD'), 'waiting_for_input')
  on conflict (kind, input_key) where item_id is null do nothing
  returning id into v_id;
  if v_id is not null then
    perform app_private.job_open(v_id);
  end if;
  return v_id;
end;
$$;

-- storage_gc_candidates({limit}) -> {objects: [{bucket, path, bytes, created_at}], server_time}
-- Objects in originals and derived, created more than 24 h ago, that no assets row references (any state, any
-- item). At most limit (default and maximum 1000) per call, in bucket and path order.
create function public.storage_gc_candidates(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_limit int;
  v_objects jsonb;
begin
  perform app_private.require_object(p);
  v_limit := least(greatest(coalesce(app_private.int_param(p, 'limit'), 1000), 1), 1000);
  select coalesce(jsonb_agg(jsonb_build_object('bucket', o.bucket_id, 'path', o.name,
           'bytes', (o.metadata ->> 'size')::bigint, 'created_at', app_private.iso_utc(o.created_at))
           order by o.bucket_id, o.name), '[]')
  into v_objects
  from (
    select o.bucket_id, o.name, o.metadata, o.created_at from storage.objects o
    where o.bucket_id in ('originals', 'derived') and o.created_at < now() - interval '24 hours'
      and not exists (select 1 from public.assets a where a.bucket = o.bucket_id and a.storage_path = o.name)
    order by o.bucket_id, o.name
    limit v_limit) o;
  return jsonb_build_object('objects', v_objects, 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- The job that wrote a worker asset lost its output object (storage_gc_done). A done or failed job that has the
-- item's current input opens again, as rerun does; returns its id. Otherwise jobs_ensure opens it later: for an item
-- in Trash it becomes cancelled (restore), for an older input superseded (the input comes back). The caller holds the
-- user's lock.
create function app_private.job_output_lost(p_job_id uuid) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_job app_private.jobs;
  v_in jsonb;
begin
  select * into v_job from app_private.jobs j where j.id = p_job_id for update;
  if not found or v_job.item_id is null or v_job.state not in ('done', 'failed') then
    return null;
  end if;
  v_in := app_private.job_input(v_job.user_id, v_job.item_id, v_job.kind);
  if v_in ->> 'input_key' is not distinct from v_job.input_key then
    v_job := app_private.job_open(v_job.id);
    perform app_private.job_sync_item(v_job);
    return v_job.id;
  end if;
  update app_private.jobs j set updated_at = now(), state = case when exists (
      select 1 from public.items i where i.id = v_job.item_id and i.deleted_at is not null) then 'cancelled'
    else 'superseded' end
  where j.id = v_job.id;
  return null;
end;
$$;

-- storage_gc_done({objects: [{bucket, path}]}) -> {removed, still_present: [{bucket, path}], rearmed: [asset ids],
--   failed: [asset ids], requeued: [job ids], server_time}
-- An object that a new asset referenced between candidates and remove is gone although its asset says uploaded.
-- A device asset goes back to pending_upload, so its origin device uploads the bytes again (rearmed). A worker asset
-- has no device: it becomes failed, and the job that wrote it runs again (job_output_lost) and writes a new asset.
create function public.storage_gc_done(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_obj record;
  v_asset record;
  v_res jsonb;
  v_removed int := 0;
  v_present jsonb := '[]';
  v_rearmed jsonb := '[]';
  v_failed jsonb := '[]';
  v_requeued jsonb := '[]';
  v_job uuid;
  v_users uuid[] := '{}';
  v_user uuid;
begin
  perform app_private.require_object(p);
  if jsonb_typeof(p -> 'objects') is distinct from 'array' then
    raise exception 'objects must be an array' using errcode = '22023';
  end if;
  for v_obj in
    select distinct e ->> 'bucket' as bucket, e ->> 'path' as path
    from jsonb_array_elements(p -> 'objects') e order by 1, 2
  loop
    if exists (select 1 from storage.objects o where o.bucket_id = v_obj.bucket and o.name = v_obj.path) then
      v_present := v_present || jsonb_build_object('bucket', v_obj.bucket, 'path', v_obj.path);
      continue;
    end if;
    v_removed := v_removed + 1;
    for v_asset in
      select a.id, a.user_id, a.acquisition = 'worker' as worker, a.job_id from public.assets a
      where a.bucket = v_obj.bucket and a.storage_path = v_obj.path and a.state = 'uploaded'
      order by a.user_id, a.id
    loop
      perform app_private.lock_user(v_asset.user_id);
      v_res := app_private.apply_change(v_asset.user_id, 'assets', v_asset.id, 'upsert',
        jsonb_build_object('fields', jsonb_build_object('state',
          case when v_asset.worker then 'failed' else 'pending_upload' end)), 'system');
      continue when v_res ->> 'status' <> 'applied';
      v_users := v_users || v_asset.user_id;
      if not v_asset.worker then
        v_rearmed := v_rearmed || to_jsonb(v_asset.id);
        continue;
      end if;
      v_failed := v_failed || to_jsonb(v_asset.id);
      v_job := app_private.job_output_lost(v_asset.job_id);
      if v_job is not null then
        v_requeued := v_requeued || to_jsonb(v_job);
      end if;
    end loop;
  end loop;
  foreach v_user in array array(select distinct u from unnest(v_users) u) loop
    perform app_private.broadcast_latest(v_user);
  end loop;
  return jsonb_build_object('removed', v_removed, 'still_present', v_present, 'rearmed', v_rearmed,
    'failed', v_failed, 'requeued', v_requeued, 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Account deletion (03): delete_account (client), then the purge_account job runs the steps storage, rows,
-- auth and records each in account_deletions.state (the step in progress; done at the end). The worker RPCs
-- take {job_id, claim_token} of the running purge_account job, and the user id comes from that job.
-- ---------------------------------------------------------------------------------------------

-- delete_account({protocol_version, confirm_email}) -> {status: requested | email_mismatch, upgrade_required,
--   server_time}. Afterwards every client RPC of the user answers {status: account_deleted}.
create function public.delete_account(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_gate jsonb;
  v_email text;
  v_device uuid;
  v_job uuid;
  v_tail jsonb := jsonb_build_object('upgrade_required', false, 'server_time', app_private.iso_utc(clock_timestamp()));
begin
  perform app_private.require_object(p);
  v_gate := app_private.protocol_check(p);
  if v_gate is not null then
    return v_gate;
  end if;
  select u.email into v_email from auth.users u where u.id = v_uid;
  if v_email is null or lower(btrim(p ->> 'confirm_email')) is distinct from lower(v_email) then
    return jsonb_build_object('status', 'email_mismatch') || v_tail;
  end if;

  perform app_private.lock_user(v_uid);
  -- A concurrent call passed the gate too and committed first.
  insert into app_private.account_deletions (user_id, state) values (v_uid, 'requested')
  on conflict (user_id) do nothing;
  if not found then
    return jsonb_build_object('status', 'account_deleted') || v_tail;
  end if;
  for v_device in
    select d.id from public.devices d where d.user_id = v_uid and d.apns_token is not null order by d.id
  loop
    perform app_private.apply_change(v_uid, 'devices', v_device, 'upsert',
      '{"fields": {"apns_token": null, "apns_env": null}}', 'system');
  end loop;
  update app_private.jobs j set state = 'cancelled', claim_token = null, updated_at = now()
  where j.user_id = v_uid and j.item_id is not null and j.state in ('waiting_for_input', 'queued', 'running');
  insert into app_private.jobs (user_id, kind, input_key, state, max_attempts)
  values (v_uid, 'purge_account', 'account:' || v_uid, 'waiting_for_input', 50)
  returning id into v_job;
  perform app_private.job_open(v_job);
  perform app_private.broadcast_latest(v_uid);
  return jsonb_build_object('status', 'requested') || v_tail;
end;
$$;

-- The user of the running purge_account job that p names ({job_id, claim_token}), or null.
create function app_private.purge_job_user(p jsonb) returns uuid
language sql
stable
set search_path = ''
as $$
  select j.user_id from app_private.jobs j
  where j.id = app_private.try_uuid(p ->> 'job_id') and j.kind = 'purge_account' and j.state = 'running'
    and j.claim_token = app_private.try_uuid(p ->> 'claim_token')
$$;

create function app_private.account_deletion_json(p_uid uuid) returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('user_id', d.user_id, 'state', d.state,
    'step', case d.state when 'requested' then 'storage' when 'done' then null else d.state end,
    'requested_at', app_private.iso_utc(d.requested_at), 'updated_at', app_private.iso_utc(d.updated_at),
    'error', d.error)
  from app_private.account_deletions d where d.user_id = p_uid
$$;

-- account_deletion_next({job_id, claim_token}) -> {status: ok | superseded, deletion: {user_id, state, step,
--   requested_at, updated_at, error}, server_time}. step is the step to run now (null when done).
create function public.account_deletion_next(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid;
begin
  perform app_private.require_object(p);
  v_uid := app_private.purge_job_user(p);
  if v_uid is null then
    return jsonb_build_object('status', 'superseded', 'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  return jsonb_build_object('status', 'ok', 'deletion', app_private.account_deletion_json(v_uid),
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- account_deletion_update({job_id, claim_token, state, error}) -> {status: ok | superseded | invalid, deletion,
--   detail, server_time}
-- state (optional) stays or moves one step on: requested -> storage -> rows -> auth -> done. rows needs the
-- objects gone, auth needs the rows gone (purge_account_rows), done needs the Auth user gone. error (optional) is recorded; null clears it.
create function public.account_deletion_update(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_steps text[] := array['requested', 'storage', 'rows', 'auth', 'done'];
  v_uid uuid;
  v_cur text;
  v_new text := p ->> 'state';
  v_detail text;
begin
  perform app_private.require_object(p);
  v_uid := app_private.purge_job_user(p);
  if v_uid is null then
    return jsonb_build_object('status', 'superseded', 'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  select d.state into v_cur from app_private.account_deletions d where d.user_id = v_uid for update;
  if v_new is not null then
    if array_position(v_steps, v_new) is null
       or array_position(v_steps, v_new) not between array_position(v_steps, v_cur)
                                                  and array_position(v_steps, v_cur) + 1 then
      v_detail := format('state %s cannot follow %s', v_new, v_cur);
    elsif v_new = 'rows' and v_cur = 'storage' and exists (
      select 1 from storage.objects o
      where o.bucket_id in ('originals', 'derived') and (storage.foldername(o.name))[1] = v_uid::text) then
      v_detail := 'remove the objects under the user''s prefix first';
    elsif v_new = 'auth' and v_cur = 'rows' and exists (select 1 from public.items i where i.user_id = v_uid) then
      v_detail := 'run purge_account_rows first';
    elsif v_new = 'done' and v_cur = 'auth' and exists (select 1 from auth.users u where u.id = v_uid) then
      v_detail := 'delete the Auth user first';
    end if;
    if v_detail is not null then
      return jsonb_build_object('status', 'invalid', 'detail', v_detail,
        'deletion', app_private.account_deletion_json(v_uid), 'server_time', app_private.iso_utc(clock_timestamp()));
    end if;
  end if;
  update app_private.account_deletions d set state = coalesce(v_new, d.state),
    error = case when p ? 'error' then p ->> 'error' else d.error end, updated_at = now()
  where d.user_id = v_uid;
  return jsonb_build_object('status', 'ok', 'deletion', app_private.account_deletion_json(v_uid),
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- purge_account_rows({job_id, claim_token}) -> {status: ok | superseded | invalid, deleted: {<table>: count},
--   server_time}
-- Step rows: deletes the user's rows from every table, children first, without change_log entries (no device of
-- the account syncs again). Keeps the purge_account job and the account_deletions row. Runs in state rows and
-- again later with nothing left to delete.
create function public.purge_account_rows(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid;
  v_state text;
  v_table text;
  v_count int;
  v_deleted jsonb := '{}';
begin
  perform app_private.require_object(p);
  v_uid := app_private.purge_job_user(p);
  if v_uid is null then
    return jsonb_build_object('status', 'superseded', 'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  select d.state into v_state from app_private.account_deletions d where d.user_id = v_uid;
  if v_state not in ('rows', 'auth', 'done') then
    return jsonb_build_object('status', 'invalid', 'detail', format('the deletion is in state %s, not rows', v_state),
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  if exists (select 1 from app_private.sync_counters c where c.user_id = v_uid) then
    perform app_private.lock_user(v_uid);
  end if;
  foreach v_table in array array[
    'reminder_deliveries', 'reminder_schedule_state', 'reminders', 'price_observations', 'reading_content',
    'transcripts', 'item_links', 'item_tags', 'item_collections', 'note_revisions', 'product_details',
    'auction_details', 'user_settings', 'assets', 'tag_rules', 'collections', 'items', 'devices']
  loop
    execute format('delete from public.%I t where t.user_id = $1', v_table) using v_uid;
    get diagnostics v_count = row_count;
    v_deleted := v_deleted || jsonb_build_object(v_table, v_count);
  end loop;
  delete from app_private.refresh_leases l where l.user_id = v_uid;
  delete from app_private.jobs j where j.user_id = v_uid and j.kind <> 'purge_account';
  delete from app_private.change_log l where l.user_id = v_uid;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('change_log', v_count);
  delete from app_private.change_receipts r where r.user_id = v_uid;
  get diagnostics v_count = row_count;
  v_deleted := v_deleted || jsonb_build_object('change_receipts', v_count);
  delete from app_private.sync_counters c where c.user_id = v_uid;
  return jsonb_build_object('status', 'ok', 'deleted', v_deleted,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

revoke all on function app_private.schedule_storage_gc(timestamptz) from public, anon, authenticated, service_role;
revoke all on function app_private.job_output_lost(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.purge_job_user(jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.account_deletion_json(uuid) from public, anon, authenticated, service_role;

revoke all on function public.storage_gc_candidates(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.storage_gc_done(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.delete_account(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.account_deletion_next(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.account_deletion_update(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.purge_account_rows(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.delete_account(jsonb) to authenticated;
grant execute on function public.storage_gc_candidates(jsonb) to service_role;
grant execute on function public.storage_gc_done(jsonb) to service_role;
grant execute on function public.account_deletion_next(jsonb) to service_role;
grant execute on function public.account_deletion_update(jsonb) to service_role;
grant execute on function public.purge_account_rows(jsonb) to service_role;
