-- Jobs (WP-0.5d, docs/dev-plan/03 Jobs): creation and gating as apply_change side effects (after_change),
-- supersede and cancel, op rerun, asset_mark_uploaded, expire_waiting_jobs and the worker RPCs job_claim,
-- job_heartbeat, job_complete, job_fail and queue_depths. pgmq messages carry only {job_id}.
--
-- Lock order, so no two writers wait on each other in a cycle:
--   client and cron paths: user (sync_counters) -> job rows; they only add queue messages (pgmq.send).
--   job_complete, job_fail: user -> job row -> its message. job_heartbeat: job row -> its message.
--   job_claim holds the messages pgmq.read returned and never waits: it takes job rows and users with SKIP LOCKED.
-- Messages of superseded and cancelled jobs stay in the queue until job_claim reads and deletes them.

-- Maintenance jobs: storage_gc and mirror belong to no user; purge_account belongs to a user but no item.
-- msg_id: the job's current queue message. input_asset_id: the asset a job waits for (polish cover, archive
-- snapshot).
alter table app_private.jobs
  alter column user_id drop not null,
  add column input_asset_id uuid,
  add column msg_id bigint,
  drop constraint jobs_kind_check,
  add constraint jobs_kind_check check (kind in (
    'polish', 'archive', 'transcribe', 'purge_account', 'storage_gc', 'mirror')),
  drop constraint jobs_item_check,
  add constraint jobs_item_check check ((kind in ('purge_account', 'storage_gc', 'mirror')) = (item_id is null)),
  add constraint jobs_user_check check ((kind in ('storage_gc', 'mirror')) = (user_id is null));
create unique index jobs_maintenance_key_idx on app_private.jobs (kind, input_key) where item_id is null;
create index jobs_input_asset_idx on app_private.jobs (input_asset_id) where state = 'waiting_for_input';

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

create function app_private.job_queue(p_kind text) returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_kind in ('polish', 'archive', 'transcribe') then p_kind else 'maintenance' end
$$;

-- 03: backoff after retryable failures, by the attempt that failed.
create function app_private.job_backoff(p_attempts int) returns interval
language sql
immutable
set search_path = ''
as $$
  select (array['1 minute', '5 minutes', '30 minutes', '2 hours', '12 hours']::interval[])[
    least(greatest(p_attempts, 1), 5)]
$$;

-- The input a job of p_kind needs for the item now: {input_key, input_asset_id, params}, or null when the item
-- needs no such job (03 creation rules).
--   polish: product or auction with a cover; not when polish_params.use_original is true or polish_state is
--     disabled. input_key 'asset:<cover>:params:<sha1 of polish_params without use_original>'.
--   archive: article, or a bookmark made available for reading (it has a reading_content row; DEC-10). The
--     newest snapshot asset that has not failed ('asset:<id>'), else the source URL ('url:<source_url>').
--   transcribe: video with a source URL ('url:<source_url>').
create function app_private.job_input(p_uid uuid, p_item_id uuid, p_kind text) returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_item record;
  v_details record;
  v_params jsonb;
  v_asset uuid;
begin
  select i.type, i.source_url, i.cover_asset_id into v_item
  from public.items i where i.user_id = p_uid and i.id = p_item_id and i.deleted_at is null;
  if not found then
    return null;
  end if;
  if p_kind = 'polish' and v_item.type in ('product', 'auction') and v_item.cover_asset_id is not null then
    select d.polish_state, d.polish_params into v_details from public.product_details d
    where d.user_id = p_uid and d.id = p_item_id;
    if v_details.polish_state = 'disabled' or v_details.polish_params ->> 'use_original' = 'true' then
      return null;
    end if;
    v_params := coalesce(v_details.polish_params, '{}') - 'use_original';
    return jsonb_build_object(
      'input_key', 'asset:' || v_item.cover_asset_id || ':params:' || encode(extensions.digest(v_params::text, 'sha1'), 'hex'),
      'input_asset_id', v_item.cover_asset_id, 'params', v_params);
  elsif p_kind = 'archive' and (v_item.type = 'article' or exists (
      select 1 from public.reading_content r where r.user_id = p_uid and r.id = p_item_id)) then
    select a.id into v_asset from public.assets a
    where a.user_id = p_uid and a.item_id = p_item_id and a.role = 'snapshot' and a.state <> 'failed'
    order by a.created_at desc, a.id desc limit 1;
    if v_asset is not null then
      return jsonb_build_object('input_key', 'asset:' || v_asset, 'input_asset_id', v_asset, 'params', '{}'::jsonb);
    elsif v_item.source_url is not null then
      return jsonb_build_object('input_key', 'url:' || v_item.source_url, 'params', '{}'::jsonb);
    end if;
  elsif p_kind = 'transcribe' and v_item.type = 'video' and v_item.source_url is not null then
    return jsonb_build_object('input_key', 'url:' || v_item.source_url, 'params', '{}'::jsonb);
  end if;
  return null;
end;
$$;

-- What job_claim hands the worker: the input asset, the source URL, or the account.
create function app_private.job_inputs(p_job app_private.jobs) returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'assets', (select jsonb_agg(jsonb_build_object('asset_id', a.id, 'role', a.role, 'bucket', a.bucket,
                 'path', a.storage_path, 'mime', a.mime, 'bytes', a.bytes, 'sha256', a.sha256))
               from public.assets a where a.id = p_job.input_asset_id),
    'source_url', case when p_job.kind in ('archive', 'transcribe') then
      (select i.source_url from public.items i where i.id = p_job.item_id) end,
    'user_id', case when p_job.kind = 'purge_account' then p_job.user_id end))
$$;

-- 03: clients see job outcomes through product_details.polish_state, reading_content.state and transcripts.state.
-- Writes the state that mirrors the job as actor system. A missing row is skipped: after_change syncs it when
-- the client creates it. job_fail's unsupported outcome is kept.
create function app_private.job_sync_item(p_job app_private.jobs) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_entity text := case p_job.kind
    when 'polish' then 'product_details' when 'archive' then 'reading_content' when 'transcribe' then 'transcripts' end;
  v_col text := case p_job.kind when 'polish' then 'polish_state' else 'state' end;
  v_state text;
  v_cur text;
  v_fields jsonb;
  v_res jsonb;
begin
  if v_entity is null or p_job.item_id is null then
    return;
  end if;
  v_state := case
    when p_job.state = 'waiting_for_input' and p_job.kind = 'polish' then 'waiting_for_input'
    when p_job.state in ('waiting_for_input', 'queued', 'running') then
      case p_job.kind when 'polish' then 'pending' when 'archive' then 'preparing' else 'queued' end
    when p_job.state = 'done' then case p_job.kind when 'polish' then 'ready' else 'available' end
    when p_job.state = 'failed' then 'failed'
  end;
  if v_state is null then
    return;
  end if;
  execute format('select t.%I from public.%I t where t.user_id = $1 and t.id = $2', v_col, v_entity)
    into v_cur using p_job.user_id, p_job.item_id;
  if v_cur is null or (v_state = 'failed' and v_cur = 'unsupported') then
    return;
  end if;
  v_fields := jsonb_build_object(v_col, v_state);
  if p_job.kind <> 'polish' then
    v_fields := v_fields || jsonb_build_object('error', case when v_state = 'failed' then p_job.last_error end);
  end if;
  v_res := app_private.apply_change(p_job.user_id, v_entity, p_job.item_id, 'upsert',
    jsonb_build_object('fields', v_fields), 'system');
  if v_res ->> 'status' <> 'applied' then
    raise exception 'job_sync_item: % % not updated: %', v_entity, p_job.item_id, v_res;
  end if;
end;
$$;

-- Starts a job afresh: queued and sent when its input asset is uploaded (or it has none), else
-- waiting_for_input. Attempts start again at 0. p_params replaces the job's params when given.
create function app_private.job_open(p_job_id uuid, p_params jsonb default null) returns app_private.jobs
language plpgsql
set search_path = ''
as $$
declare
  v_job app_private.jobs;
  v_ready boolean;
  v_msg bigint;
begin
  select * into v_job from app_private.jobs j where j.id = p_job_id;
  v_ready := v_job.input_asset_id is null or exists (
    select 1 from public.assets a where a.id = v_job.input_asset_id and a.state = 'uploaded');
  if v_ready then
    select s into v_msg from pgmq.send(app_private.job_queue(v_job.kind), jsonb_build_object('job_id', v_job.id)) s;
  end if;
  update app_private.jobs j set
    state = case when v_ready then 'queued' else 'waiting_for_input' end,
    attempts = 0, claim_token = null, claimed_at = null, heartbeat_at = null, next_attempt_at = null,
    waiting_since = case when v_ready then null else now() end, last_error = null, msg_id = v_msg,
    params = coalesce(p_params, j.params), updated_at = now()
  where j.id = p_job_id
  returning * into v_job;
  return v_job;
end;
$$;

-- Brings the item's job of p_kind in line with its current input. Idempotent; the caller holds the user's lock.
--   Jobs for another input are superseded. The job for the current input is created, or reopened when it was
--   superseded or cancelled (input changed back, item restored from Trash). done and failed jobs stay until rerun.
--   Items in Trash keep their cancelled jobs.
create function app_private.jobs_ensure(p_uid uuid, p_item_id uuid, p_kind text) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_in jsonb;
  v_job app_private.jobs;
  v_superseded int;
  v_res jsonb;
begin
  if not exists (select 1 from public.items i where i.user_id = p_uid and i.id = p_item_id and i.deleted_at is null) then
    return;
  end if;
  v_in := app_private.job_input(p_uid, p_item_id, p_kind);
  update app_private.jobs j set state = 'superseded', claim_token = null, updated_at = now()
  where j.item_id = p_item_id and j.kind = p_kind and j.state in ('waiting_for_input', 'queued', 'running')
    and (v_in is null or j.input_key <> v_in ->> 'input_key');
  get diagnostics v_superseded = row_count;
  if v_in is null then
    -- No polish wanted any more (cover removed, use_original, disabled): a pending state goes back to none.
    if v_superseded > 0 and p_kind = 'polish' and exists (
      select 1 from public.product_details d
      where d.user_id = p_uid and d.id = p_item_id and d.polish_state in ('waiting_for_input', 'pending')) then
      v_res := app_private.apply_change(p_uid, 'product_details', p_item_id, 'upsert',
        '{"fields": {"polish_state": "none"}}', 'system');
    end if;
    return;
  end if;
  select * into v_job from app_private.jobs j
  where j.item_id = p_item_id and j.kind = p_kind and j.input_key = v_in ->> 'input_key'
  for update;
  if not found then
    insert into app_private.jobs (user_id, kind, item_id, input_key, input_asset_id, params, state)
    values (p_uid, p_kind, p_item_id, v_in ->> 'input_key', (v_in ->> 'input_asset_id')::uuid, v_in -> 'params',
            'waiting_for_input')
    returning * into v_job;
    v_job := app_private.job_open(v_job.id);
  elsif v_job.state in ('superseded', 'cancelled') then
    v_job := app_private.job_open(v_job.id, v_in -> 'params');
  end if;
  perform app_private.job_sync_item(v_job);
end;
$$;

-- 03: an item that goes to Trash or is purged cancels its non-terminal jobs.
create function app_private.jobs_cancel(p_uid uuid, p_item_id uuid) returns void
language sql
set search_path = ''
as $$
  update app_private.jobs j set state = 'cancelled', claim_token = null, updated_at = now()
  where j.user_id = p_uid and j.item_id = p_item_id and j.state in ('waiting_for_input', 'queued', 'running')
$$;

-- apply_change side effects for jobs (03 creation rules), after every change that wrote a row. Changes by server
-- actors (job outputs, item states) start no jobs.
create function app_private.after_change(p_uid uuid, p_entity text, p_id uuid, p_op text, p_actor text) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_kind text;
  v_item uuid := p_id;
begin
  if p_actor in ('system', 'worker') then
    return;
  end if;
  if p_entity = 'items' and p_op in ('delete', 'purge') then
    perform app_private.jobs_cancel(p_uid, p_id);
    return;
  end if;
  if p_entity = 'items' then
    select case i.type when 'product' then 'polish' when 'auction' then 'polish' when 'article' then 'archive'
             when 'video' then 'transcribe' else (
               select 'archive' from public.reading_content r where r.user_id = p_uid and r.id = i.id) end
      into v_kind from public.items i where i.id = p_id;
  elsif p_entity = 'product_details' then
    v_kind := 'polish';
  elsif p_entity = 'reading_content' then
    v_kind := 'archive';
  elsif p_entity = 'transcripts' then
    v_kind := 'transcribe';
  elsif p_entity = 'assets' then
    select 'archive', a.item_id into v_kind, v_item from public.assets a where a.id = p_id and a.role = 'snapshot';
  end if;
  if v_kind is not null then
    perform app_private.jobs_ensure(p_uid, v_item, v_kind);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Op rerun (02 operations, 03 states): {entity: jobs, op: rerun, item_id, kind, params}
-- A done or failed job for the item's current input opens again (same row, attempts 0, params replaced when
-- given). A job that is still waiting, queued or running is left alone (applied, no change).
-- ---------------------------------------------------------------------------------------------

create function app_private.job_rerun(p_uid uuid, p_change jsonb) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_item_id uuid := app_private.try_uuid(p_change ->> 'item_id');
  v_kind text := p_change ->> 'kind';
  v_params jsonb := nullif(p_change -> 'params', 'null'::jsonb);
  v_before bigint;
  v_after bigint;
  v_item record;
  v_in jsonb;
  v_job app_private.jobs;
begin
  if v_item_id is null then
    return jsonb_build_object('status', 'invalid', 'field', 'item_id', 'detail', 'item_id must be a uuid');
  end if;
  if v_kind is null or v_kind not in ('polish', 'archive', 'transcribe') then
    return jsonb_build_object('status', 'invalid', 'field', 'kind', 'detail', 'kind is polish, archive or transcribe');
  end if;
  if v_params is not null and jsonb_typeof(v_params) <> 'object' then
    return jsonb_build_object('status', 'invalid', 'field', 'params', 'detail', 'params must be an object');
  end if;
  v_before := (app_private.lock_user(p_uid)).next_seq;
  select i.user_id, i.deleted_at, i.purged_at, i.seq into v_item from public.items i where i.id = v_item_id;
  if not found or v_item.user_id <> p_uid then
    return jsonb_build_object('status', 'forbidden_reference', 'field', 'item_id');
  end if;
  if v_item.purged_at is not null then
    return jsonb_build_object('status', 'target_deleted',
      'deleted_at', app_private.iso_utc(v_item.deleted_at), 'purged_at', app_private.iso_utc(v_item.purged_at));
  end if;
  if v_item.deleted_at is not null then
    return jsonb_build_object('status', 'invalid', 'field', 'item_id', 'detail', 'the item is in Trash');
  end if;
  v_in := app_private.job_input(p_uid, v_item_id, v_kind);
  if v_in is null then
    return jsonb_build_object('status', 'invalid', 'field', 'kind',
      'detail', format('the item has no input for a %s job', v_kind));
  end if;
  perform app_private.jobs_ensure(p_uid, v_item_id, v_kind);
  select * into v_job from app_private.jobs j
  where j.item_id = v_item_id and j.kind = v_kind and j.input_key = v_in ->> 'input_key'
  for update;
  if v_job.state in ('done', 'failed') then
    v_job := app_private.job_open(v_job.id, v_params);
    perform app_private.job_sync_item(v_job);
  end if;
  select c.next_seq into v_after from app_private.sync_counters c where c.user_id = p_uid;
  if v_after > v_before then
    return jsonb_build_object('status', 'applied', 'seq', v_after - 1, 'changed', true);
  end if;
  return jsonb_build_object('status', 'applied', 'seq', v_item.seq, 'changed', false);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- asset_mark_uploaded (02 §8): client RPC.
-- p: {protocol_version, asset_id}
-- returns: {status, seq, asset, upgrade_required, server_time}
--   status: applied | object_missing | size_mismatch (adds expected_bytes, actual_bytes; integers) |
--   forbidden_reference | target_deleted (the item was purged; adds deleted_at, purged_at). The object must exist
--   at the asset's bucket and path with metadata size = bytes. Jobs that wait for the asset are queued.
-- ---------------------------------------------------------------------------------------------

create function public.asset_mark_uploaded(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_gate jsonb;
  v_id uuid;
  v_before bigint;
  v_asset public.assets;
  v_size text;
  v_res jsonb;
  v_job app_private.jobs;
  v_row jsonb;
  v_purge_seq bigint;
  v_item record;
  v_tail jsonb := jsonb_build_object('upgrade_required', false, 'server_time', app_private.iso_utc(clock_timestamp()));
begin
  perform app_private.require_object(p);
  v_gate := app_private.protocol_check(p);
  if v_gate is not null then
    return v_gate;
  end if;
  v_id := app_private.try_uuid(p ->> 'asset_id');
  if v_id is null then
    raise exception 'asset_id must be a uuid' using errcode = '22023';
  end if;
  v_before := (app_private.lock_user(v_uid)).next_seq;
  v_gate := app_private.deletion_gate(v_uid);
  if v_gate is not null then
    return v_gate;
  end if;
  select * into v_asset from public.assets a where a.id = v_id;
  if v_asset.id is null then
    -- Purge hard-deletes the item's assets (0009). purge_item logs each child, then the item tombstone, so the
    -- first items entry after the asset's purge entry is its item. Compaction removes both entries.
    select l.seq into v_purge_seq from app_private.change_log l
    where l.user_id = v_uid and l.entity = 'assets' and l.entity_id = v_id and l.op = 'purge';
    if v_purge_seq is not null then
      select i.deleted_at, i.purged_at into v_item
      from app_private.change_log l join public.items i on i.user_id = l.user_id and i.id = l.entity_id
      where l.user_id = v_uid and l.entity = 'items' and l.seq > v_purge_seq
      order by l.seq limit 1;
      return jsonb_build_object('status', 'target_deleted', 'deleted_at', app_private.iso_utc(v_item.deleted_at),
        'purged_at', app_private.iso_utc(v_item.purged_at)) || v_tail;
    end if;
  end if;
  if v_asset.id is null or v_asset.user_id <> v_uid then
    return jsonb_build_object('status', 'forbidden_reference', 'field', 'asset_id') || v_tail;
  end if;
  select o.metadata ->> 'size' into v_size from storage.objects o
  where o.bucket_id = v_asset.bucket and o.name = v_asset.storage_path;
  if not found then
    return jsonb_build_object('status', 'object_missing') || v_tail;
  end if;
  if v_size is distinct from v_asset.bytes::text then
    return jsonb_build_object('status', 'size_mismatch', 'expected_bytes', v_asset.bytes,
      'actual_bytes', case when v_size ~ '^[0-9]{1,18}$' then v_size::bigint end) || v_tail;
  end if;
  v_res := app_private.apply_change(v_uid, 'assets', v_id, 'upsert', '{"fields": {"state": "uploaded"}}', 'system');
  if v_res ->> 'status' <> 'applied' then
    return (v_res - 'changed') || v_tail;
  end if;
  for v_job in
    select * from app_private.jobs j
    where j.user_id = v_uid and j.input_asset_id = v_id and j.state = 'waiting_for_input'
    order by j.id for update
  loop
    v_job := app_private.job_open(v_job.id);
    perform app_private.job_sync_item(v_job);
  end loop;
  if (select c.next_seq from app_private.sync_counters c where c.user_id = v_uid) > v_before then
    perform app_private.broadcast_latest(v_uid);
  end if;
  select to_jsonb(a) into v_row from public.assets a where a.id = v_id;
  return jsonb_build_object('status', 'applied', 'seq', (v_row ->> 'seq')::bigint,
    'asset', app_private.row_json('assets', v_row)) || v_tail;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Worker RPCs (03 claim and completion). Granted to service_role. The user id comes from the job row.
-- ---------------------------------------------------------------------------------------------

-- Locks the job a worker call names (item jobs lock their user first). Null when the call holds the current
-- claim; else invalid (no such job), cancelled, or superseded (another claim, or the job left running).
create function app_private.job_gate(p jsonb, p_lock_user boolean) returns text
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid := app_private.try_uuid(p ->> 'job_id');
  v_job app_private.jobs;
begin
  if v_id is null then
    raise exception 'job_id must be a uuid' using errcode = '22023';
  end if;
  select * into v_job from app_private.jobs j where j.id = v_id;
  if not found then
    return 'invalid';
  end if;
  if p_lock_user and v_job.item_id is not null then
    perform app_private.lock_user(v_job.user_id);
  end if;
  select * into v_job from app_private.jobs j where j.id = v_id for update;
  if v_job.state = 'cancelled' then
    return 'cancelled';
  end if;
  if v_job.state <> 'running' or v_job.claim_token is distinct from app_private.try_uuid(p ->> 'claim_token') then
    return 'superseded';
  end if;
  return null;
end;
$$;

-- job_claim({queue, vt_seconds, max}) -> {jobs: [{job_id, claim_token, kind, user_id, item_id, input_key, params,
--   attempts, inputs}], server_time}
-- A message is claimed when its job is queued, or running with this message (the worker died and the visibility
-- timeout passed); other messages are deleted. A reclaim at max_attempts fails the job (dead letter).
create function public.job_claim(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_queue text;
  v_vt int;
  v_max int;
  v_msg record;
  v_job_id uuid;
  v_job app_private.jobs;
  v_jobs jsonb := '[]';
  v_users uuid[] := '{}';
  v_user uuid;
begin
  perform app_private.require_object(p);
  v_queue := p ->> 'queue';
  if v_queue is null or v_queue not in ('polish', 'archive', 'transcribe', 'maintenance') then
    raise exception 'queue is polish, archive, transcribe or maintenance' using errcode = '22023';
  end if;
  v_vt := least(greatest(coalesce(app_private.int_param(p, 'vt_seconds'), 600), 10), 43200);
  v_max := least(greatest(coalesce(app_private.int_param(p, 'max'), 1), 1), 50);

  for v_msg in select * from pgmq.read(v_queue, v_vt, v_max) loop
    v_job_id := app_private.try_uuid(v_msg.message ->> 'job_id');
    select * into v_job from app_private.jobs j where j.id = v_job_id for update skip locked;
    if not found then
      if exists (select 1 from app_private.jobs j where j.id = v_job_id) then
        perform pgmq.set_vt(v_queue, v_msg.msg_id, 5);  -- busy: try again soon
      else
        perform pgmq.delete(v_queue, v_msg.msg_id);
      end if;
      continue;
    end if;
    if v_job.msg_id is distinct from v_msg.msg_id or v_job.state not in ('queued', 'running') then
      perform pgmq.delete(v_queue, v_msg.msg_id);
      continue;
    end if;
    if v_job.attempts >= v_job.max_attempts then
      if v_job.item_id is not null then
        perform 1 from app_private.sync_counters c where c.user_id = v_job.user_id for update skip locked;
        if not found then
          perform pgmq.set_vt(v_queue, v_msg.msg_id, 5);
          continue;
        end if;
      end if;
      update app_private.jobs j set state = 'failed', claim_token = null,
        last_error = 'The worker stopped before the job finished.', updated_at = now()
      where j.id = v_job.id returning * into v_job;
      perform pgmq.archive(v_queue, v_msg.msg_id);
      perform app_private.job_sync_item(v_job);
      v_users := v_users || v_job.user_id;
      continue;
    end if;
    update app_private.jobs j set state = 'running', claim_token = gen_random_uuid(), attempts = j.attempts + 1,
      claimed_at = now(), heartbeat_at = now(), next_attempt_at = null, updated_at = now()
    where j.id = v_job.id returning * into v_job;
    v_jobs := v_jobs || jsonb_build_object('job_id', v_job.id, 'claim_token', v_job.claim_token, 'kind', v_job.kind,
      'user_id', v_job.user_id, 'item_id', v_job.item_id, 'input_key', v_job.input_key, 'params', v_job.params,
      'attempts', v_job.attempts, 'inputs', app_private.job_inputs(v_job));
  end loop;

  foreach v_user in array array(select distinct u from unnest(v_users) u where u is not null) loop
    perform app_private.broadcast_latest(v_user);
  end loop;
  return jsonb_build_object('jobs', v_jobs, 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- job_heartbeat({job_id, claim_token, vt_seconds}) -> {status: ok | superseded | cancelled | invalid, server_time}
create function public.job_heartbeat(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_status text;
  v_job app_private.jobs;
begin
  perform app_private.require_object(p);
  v_status := app_private.job_gate(p, false);
  if v_status is null then
    update app_private.jobs j set heartbeat_at = now(), updated_at = now()
    where j.id = (p ->> 'job_id')::uuid returning * into v_job;
    perform pgmq.set_vt(app_private.job_queue(v_job.kind), v_job.msg_id,
      least(greatest(coalesce(app_private.int_param(p, 'vt_seconds'), 600), 10), 43200)::int);
  end if;
  return jsonb_build_object('status', coalesce(v_status, 'ok'), 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- One job output change (job_complete), applied as actor worker. Assets get item_id, acquisition worker, state
-- uploaded, job_id, bucket derived and path '{user_id}/{sha256}', and their object must exist with that size.
-- Detail rows (product_details, reading_content, transcripts) are the job's item.
create function app_private.job_output(p_job app_private.jobs, p_out jsonb) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_entity text := p_out ->> 'entity';
  v_fields jsonb := coalesce(p_out -> 'fields', '{}');
  v_details text := case p_job.kind
    when 'polish' then 'product_details' when 'archive' then 'reading_content' when 'transcribe' then 'transcripts' end;
  v_roles text[] := case p_job.kind
    when 'polish' then array['polished'] when 'archive' then array['article_html', 'article_image']
    when 'transcribe' then array['transcript'] else '{}' end;
  v_id uuid := p_job.item_id;
  v_size text;
begin
  if jsonb_typeof(v_fields) <> 'object' then
    return jsonb_build_object('status', 'invalid', 'detail', 'fields must be an object');
  end if;
  if v_entity = 'assets' then
    if not coalesce(v_fields ->> 'role' = any(v_roles), false) then
      return jsonb_build_object('status', 'invalid', 'field', 'role',
        'detail', format('a %s job writes assets with role %s', p_job.kind, array_to_string(v_roles, ', ')));
    end if;
    v_id := coalesce(app_private.try_uuid(p_out ->> 'id'), app_private.uuid_v7());
    v_fields := v_fields || jsonb_build_object('item_id', p_job.item_id, 'acquisition', 'worker', 'state', 'uploaded',
      'job_id', p_job.id, 'bucket', 'derived', 'storage_path', p_job.user_id || '/' || (v_fields ->> 'sha256'),
      'origin_device_id', null);
    select o.metadata ->> 'size' into v_size from storage.objects o
    where o.bucket_id = 'derived' and o.name = v_fields ->> 'storage_path';
    if v_size is null or v_size is distinct from v_fields ->> 'bytes' then
      return jsonb_build_object('status', 'invalid', 'field', 'sha256',
        'detail', 'the object is missing or its size differs from bytes');
    end if;
  elsif v_entity is distinct from v_details then
    return jsonb_build_object('status', 'invalid', 'detail', format('a %s job cannot write %s', p_job.kind, v_entity));
  end if;
  return app_private.apply_change(p_job.user_id, v_entity, v_id, 'upsert', jsonb_build_object('fields', v_fields),
    'worker');
end;
$$;

-- job_complete({job_id, claim_token, input_key, outputs: [{entity, id, fields}]}) ->
--   {status: done | superseded | cancelled | invalid, seq, error, server_time}
-- Outputs apply in order, all or none. Then the item state becomes ready or available and the message is
-- archived. A repeated call with the same token after done answers done.
create function public.job_complete(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_status text;
  v_job app_private.jobs;
  v_out jsonb;
  v_n int;
  v_res jsonb;
  v_error jsonb;
  v_seq bigint;
begin
  perform app_private.require_object(p);
  if p -> 'outputs' is not null and jsonb_typeof(p -> 'outputs') <> 'array' then
    raise exception 'outputs must be an array' using errcode = '22023';
  end if;
  v_status := app_private.job_gate(p, true);
  select * into v_job from app_private.jobs j where j.id = app_private.try_uuid(p ->> 'job_id');
  if v_status = 'superseded' and v_job.state = 'done'
     and v_job.claim_token = app_private.try_uuid(p ->> 'claim_token') then
    return jsonb_build_object('status', 'done', 'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  if v_status is null and p ->> 'input_key' is distinct from v_job.input_key then
    v_status := 'superseded';
  end if;
  if v_status is not null then
    return jsonb_build_object('status', v_status, 'server_time', app_private.iso_utc(clock_timestamp()));
  end if;

  begin
    for v_out, v_n in select e, n - 1 from jsonb_array_elements(coalesce(p -> 'outputs', '[]')) with ordinality t(e, n)
    loop
      if v_job.item_id is null then
        v_res := jsonb_build_object('status', 'invalid', 'detail', format('a %s job has no outputs', v_job.kind));
      else
        v_res := app_private.job_output(v_job, v_out);
      end if;
      if v_res ->> 'status' <> 'applied' then
        raise exception '%', ((v_res - 'changed') || jsonb_build_object('index', v_n))::text using errcode = 'SV002';
      end if;
    end loop;
    update app_private.jobs j set state = 'done', updated_at = now() where j.id = v_job.id returning * into v_job;
    perform app_private.job_sync_item(v_job);
  exception
    when sqlstate 'SV002' then
      v_error := sqlerrm::jsonb;
  end;
  if v_error is not null then
    return jsonb_build_object('status', 'invalid', 'error', v_error,
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;

  perform pgmq.archive(app_private.job_queue(v_job.kind), v_job.msg_id);
  if v_job.item_id is not null then
    select c.next_seq - 1 into v_seq from app_private.sync_counters c where c.user_id = v_job.user_id;
    perform app_private.broadcast(v_job.user_id, v_seq);
  end if;
  return jsonb_build_object('status', 'done', 'seq', v_seq, 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- job_fail({job_id, claim_token, error, retryable, outcome}) ->
--   {status: queued | failed | superseded | cancelled | invalid, next_attempt_at, server_time}
-- retryable and attempts < max_attempts: queued again after the backoff (the message stays hidden until then).
-- Otherwise failed, and the message goes to the queue archive (dead letter). outcome unsupported (archive,
-- transcribe) fails at once and sets the reading or transcript state to unsupported with the error.
create function public.job_fail(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_status text;
  v_job app_private.jobs;
  v_outcome text := p ->> 'outcome';
  v_delay interval;
  v_res jsonb;
begin
  perform app_private.require_object(p);
  if v_outcome is not null and v_outcome <> 'unsupported' then
    raise exception 'outcome is unsupported or absent' using errcode = '22023';
  end if;
  if p -> 'retryable' is not null and jsonb_typeof(p -> 'retryable') not in ('boolean', 'null') then
    raise exception 'retryable must be a boolean' using errcode = '22023';
  end if;
  v_status := app_private.job_gate(p, true);
  if v_status is not null then
    return jsonb_build_object('status', v_status, 'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  select * into v_job from app_private.jobs j where j.id = (p ->> 'job_id')::uuid;
  if v_outcome = 'unsupported' and v_job.kind not in ('archive', 'transcribe') then
    raise exception 'outcome unsupported is for archive and transcribe jobs' using errcode = '22023';
  end if;

  if v_outcome is null and coalesce((p ->> 'retryable')::boolean, false) and v_job.attempts < v_job.max_attempts then
    v_delay := app_private.job_backoff(v_job.attempts);
    update app_private.jobs j set state = 'queued', claim_token = null, next_attempt_at = now() + v_delay,
      last_error = p ->> 'error', updated_at = now()
    where j.id = v_job.id returning * into v_job;
    perform pgmq.set_vt(app_private.job_queue(v_job.kind), v_job.msg_id, extract(epoch from v_delay)::int);
    return jsonb_build_object('status', 'queued', 'next_attempt_at', app_private.iso_utc(v_job.next_attempt_at),
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;

  update app_private.jobs j set state = 'failed', claim_token = null, last_error = p ->> 'error', updated_at = now()
  where j.id = v_job.id returning * into v_job;
  perform pgmq.archive(app_private.job_queue(v_job.kind), v_job.msg_id);
  if v_outcome = 'unsupported' then
    v_res := app_private.apply_change(v_job.user_id, case v_job.kind when 'archive' then 'reading_content' else 'transcripts' end,
      v_job.item_id, 'upsert', jsonb_build_object('fields', jsonb_build_object('state', 'unsupported', 'error', p ->> 'error')),
      'worker');
    if v_res ->> 'status' <> 'applied' then
      raise exception 'job_fail: item state not updated: %', v_res;
    end if;
  else
    perform app_private.job_sync_item(v_job);
  end if;
  if v_job.item_id is not null then
    perform app_private.broadcast_latest(v_job.user_id);
  end if;
  return jsonb_build_object('status', 'failed', 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- queue_depths({}) -> {queues: [{queue, queue_length, oldest_msg_age_sec, total_messages}],
--   jobs: {<kind>: {<state>: count}}, server_time}. queue_length also counts messages of superseded and cancelled
--   jobs until job_claim deletes them.
create function public.queue_depths(p jsonb) returns jsonb
language sql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
  select jsonb_build_object(
    'queues', (select coalesce(jsonb_agg(jsonb_build_object('queue', m.queue_name, 'queue_length', m.queue_length,
                 'oldest_msg_age_sec', m.oldest_msg_age_sec, 'total_messages', m.total_messages)
                 order by m.queue_name), '[]')
               from pgmq.metrics_all() m where m.queue_name in ('polish', 'archive', 'transcribe', 'maintenance')),
    'jobs', (select coalesce(jsonb_object_agg(k.kind, k.states), '{}') from (
               select s.kind, jsonb_object_agg(s.state, s.n) as states
               from (select j.kind, j.state, count(*) as n from app_private.jobs j group by 1, 2) s
               group by s.kind) k),
    'server_time', app_private.iso_utc(clock_timestamp()))
$$;

-- ---------------------------------------------------------------------------------------------
-- expire_waiting_jobs (03): waiting for input longer than 7 days fails the job.
-- ---------------------------------------------------------------------------------------------

create function app_private.expire_waiting_jobs_user(p_uid uuid, p_now timestamptz) returns int
language plpgsql
set search_path = ''
as $$
declare
  v_job app_private.jobs;
  v_count int := 0;
begin
  perform app_private.lock_user(p_uid);
  for v_job in
    select * from app_private.jobs j
    where j.user_id = p_uid and j.state = 'waiting_for_input' and j.waiting_since < p_now - interval '7 days'
    order by j.id for update
  loop
    update app_private.jobs j set state = 'failed', updated_at = now(),
      last_error = case j.kind when 'polish' then 'The source image never finished uploading.'
                   else 'The saved page never finished uploading.' end
    where j.id = v_job.id returning * into v_job;
    perform app_private.job_sync_item(v_job);
    v_count := v_count + 1;
  end loop;
  if v_count > 0 then
    perform app_private.broadcast_latest(p_uid);
  end if;
  return v_count;
end;
$$;

-- No SET clause and schema-qualified names: see 0009.
create procedure app_private.expire_waiting_jobs(p_now timestamptz default now(), p_commit boolean default true)
language plpgsql
as $$
declare
  v_uid uuid;
begin
  for v_uid in
    select distinct j.user_id from app_private.jobs j
    where j.state = 'waiting_for_input' and j.waiting_since < p_now - interval '7 days'
  loop
    perform app_private.expire_waiting_jobs_user(v_uid, p_now);
    if p_commit then
      commit;
    end if;
  end loop;
end;
$$;

revoke all on function app_private.job_queue(text) from public, anon, authenticated, service_role;
revoke all on function app_private.job_backoff(int) from public, anon, authenticated, service_role;
revoke all on function app_private.job_input(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.job_inputs(app_private.jobs) from public, anon, authenticated, service_role;
revoke all on function app_private.job_sync_item(app_private.jobs) from public, anon, authenticated, service_role;
revoke all on function app_private.job_open(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.jobs_ensure(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.jobs_cancel(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.after_change(uuid, text, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function app_private.job_rerun(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.job_gate(jsonb, boolean) from public, anon, authenticated, service_role;
revoke all on function app_private.job_output(app_private.jobs, jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.expire_waiting_jobs_user(uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on procedure app_private.expire_waiting_jobs(timestamptz, boolean)
  from public, anon, authenticated, service_role;

revoke all on function public.asset_mark_uploaded(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.job_claim(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.job_heartbeat(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.job_complete(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.job_fail(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.queue_depths(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.asset_mark_uploaded(jsonb) to authenticated;
grant execute on function public.job_claim(jsonb) to service_role;
grant execute on function public.job_heartbeat(jsonb) to service_role;
grant execute on function public.job_complete(jsonb) to service_role;
grant execute on function public.job_fail(jsonb) to service_role;
grant execute on function public.queue_depths(jsonb) to service_role;
