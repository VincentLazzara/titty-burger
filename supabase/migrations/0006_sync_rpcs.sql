-- Client sync RPCs (WP-0.5a, docs/dev-plan/02 §1, §3-§6, §13): sync_push, sync_pull, sync_snapshot,
-- register_device. Each takes one jsonb argument p and returns jsonb. Every response carries
-- upgrade_required and server_time. Malformed requests raise SQLSTATE 22023 (HTTP 400).

-- 02 §13: protocol versions this server accepts.
create function app_private.protocol_range() returns int[]
language sql
immutable
set search_path = ''
as $$
  select array[1, 1]
$$;

-- 03 account deletion: {status: account_deleted} once delete_account (0011) has committed, else null.
-- Client RPCs that write call it again right after lock_user: a call that passed protocol_check while
-- delete_account held the user lock sees the committed request only in a statement after the lock.
create function app_private.deletion_gate(p_uid uuid) returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('status', 'account_deleted', 'upgrade_required', false,
    'server_time', app_private.iso_utc(clock_timestamp()))
  where exists (select 1 from app_private.account_deletions d where d.user_id = p_uid)
$$;

-- Null when the caller may proceed; else the early response every client RPC returns as is.
-- A missing, non-integer or old version needs an upgrade. A newer one is a malformed request.
create function app_private.protocol_check(p jsonb) returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_range int[] := app_private.protocol_range();
  v_raw jsonb := p -> 'protocol_version';
  v_deleted jsonb := app_private.deletion_gate(auth.uid());
begin
  if v_deleted is not null then
    return v_deleted;
  end if;
  if jsonb_typeof(v_raw) = 'number' and v_raw::numeric = trunc(v_raw::numeric) and v_raw::numeric >= v_range[1] then
    if v_raw::numeric > v_range[2] then
      raise exception 'protocol_version % is newer than this server supports (%)', v_raw, v_range[2]
        using errcode = '22023';
    end if;
    return null;
  end if;
  return jsonb_build_object(
    'upgrade_required', true, 'min_protocol_version', v_range[1],
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

create function app_private.require_uid() returns uuid
language plpgsql
stable
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  return v_uid;
end;
$$;

create function app_private.require_object(p jsonb) returns void
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'p must be a JSON object' using errcode = '22023';
  end if;
end;
$$;

create function app_private.int_param(p jsonb, p_key text) returns bigint
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p -> p_key is null or p -> p_key = 'null'::jsonb then
    return null;
  end if;
  if jsonb_typeof(p -> p_key) <> 'number' or (p ->> p_key)::numeric <> trunc((p ->> p_key)::numeric)
     or (p ->> p_key)::numeric < 0 then
    raise exception '% must be a non-negative integer', p_key using errcode = '22023';
  end if;
  return (p ->> p_key)::bigint;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- sync_push (02 §3)
-- p: {protocol_version, device_id, cursor, client_now, changes: [{client_change_id, entity, id, op,
--     fields, versions}]}
-- returns: {acks, server_time, full_resync_required, clock_skew_seconds, upgrade_required}
-- ---------------------------------------------------------------------------------------------

create function public.sync_push(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_upgrade jsonb;
  v_device uuid;
  v_actor text;
  v_counters app_private.sync_counters;
  v_cursor bigint;
  v_change jsonb;
  v_ccid uuid;
  v_receipt_seq bigint;
  v_res jsonb;
  v_acks jsonb := '[]';
  v_max_seq bigint;
  v_now_ms bigint := app_private.epoch_ms(now());
  v_skew numeric;
  v_max_ms bigint;
begin
  perform app_private.require_object(p);
  v_upgrade := app_private.protocol_check(p);
  if v_upgrade is not null then
    return v_upgrade || jsonb_build_object('acks', '[]'::jsonb, 'full_resync_required', false,
      'clock_skew_seconds', null);
  end if;
  if octet_length(p::text) > 1048576 then
    raise exception 'push batch is larger than 1 MB' using errcode = '22023';
  end if;
  v_device := app_private.try_uuid(p ->> 'device_id');
  if v_device is null or not exists (
    select 1 from public.devices d where d.id = v_device and d.user_id = v_uid) then
    raise exception 'device_id is not a registered device of this user'
      using errcode = '22023', hint = 'Call register_device first.';
  end if;
  if jsonb_typeof(p -> 'changes') is distinct from 'array' then
    raise exception 'changes must be an array' using errcode = '22023';
  end if;
  v_cursor := app_private.int_param(p, 'cursor');
  v_actor := 'device:' || v_device;

  v_counters := app_private.lock_user(v_uid);
  v_upgrade := app_private.deletion_gate(v_uid);
  if v_upgrade is not null then
    return v_upgrade || jsonb_build_object('acks', '[]'::jsonb, 'full_resync_required', false,
      'clock_skew_seconds', null);
  end if;

  for v_change in select e from jsonb_array_elements(p -> 'changes') with ordinality as t(e, n) order by n loop
    v_ccid := app_private.try_uuid(v_change ->> 'client_change_id');
    if v_ccid is null then
      raise exception 'every change needs a client_change_id uuid' using errcode = '22023';
    end if;
    select r.seq into v_receipt_seq from app_private.change_receipts r
    where r.user_id = v_uid and r.client_change_id = v_ccid;
    if found then
      v_acks := v_acks || jsonb_build_object(
        'client_change_id', v_ccid, 'status', 'already_applied', 'seq', v_receipt_seq);
      continue;
    end if;
    if v_change ->> 'op' in ('upsert', 'delete', 'restore', 'purge') then
      v_res := app_private.apply_change(v_uid, v_change ->> 'entity', app_private.try_uuid(v_change ->> 'id'),
        v_change ->> 'op', v_change, v_actor);
    elsif v_change ->> 'op' = 'rerun' and v_change ->> 'entity' = 'jobs' then
      v_res := app_private.job_rerun(v_uid, v_change);  -- 0010
    else
      -- report arrives in WP-3.3.
      v_res := jsonb_build_object('status', 'invalid', 'detail', format('op %s is not supported', v_change ->> 'op'));
    end if;
    -- Receipts only for applied changes, so Retry re-evaluates a failed change.
    if v_res ->> 'status' = 'applied' then
      insert into app_private.change_receipts (user_id, client_change_id, seq, status)
      values (v_uid, v_ccid, (v_res ->> 'seq')::bigint, 'applied');
      if (v_res ->> 'changed')::boolean then
        v_max_seq := greatest(v_max_seq, (v_res ->> 'seq')::bigint);
      end if;
    end if;
    v_acks := v_acks || (jsonb_build_object('client_change_id', v_ccid) || (v_res - 'changed'));
  end loop;

  perform app_private.touch_device(v_uid, v_device, null);
  if v_max_seq is not null then
    -- Side effects (rule tags) take seqs above the acks: announce the last one.
    select c.next_seq - 1 into v_max_seq from app_private.sync_counters c where c.user_id = v_uid;
    perform app_private.broadcast(v_uid, v_max_seq);
  end if;

  -- 02 §3, §6: skew comes from client_now. Without it, from the newest version when it was clamped.
  -- Old far-future versions do not override a correct client_now.
  if p ->> 'client_now' is not null then
    v_skew := app_private.epoch_ms((p ->> 'client_now')::timestamptz) - v_now_ms;
  else
    select max(app_private.hlc_ms(v.value)) into v_max_ms
    from jsonb_array_elements(p -> 'changes') c,
         jsonb_each_text(case when jsonb_typeof(c -> 'versions') = 'object' then c -> 'versions' else '{}' end) v
    where app_private.hlc_valid(v.value);
    v_skew := case when v_max_ms > v_now_ms + 300000 then v_max_ms - v_now_ms end;
  end if;

  return jsonb_build_object(
    'acks', v_acks,
    'server_time', app_private.iso_utc(clock_timestamp()),
    'full_resync_required', coalesce(v_cursor < v_counters.compaction_floor, false),
    'clock_skew_seconds', case when abs(v_skew) > 300000 then round(v_skew / 1000) end,
    'upgrade_required', false);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- sync_pull (02 §4)
-- p: {protocol_version, since, limit, device_id}
-- returns: {changes: [{seq, entity, id, op, row}], cursor, has_more, full_resync_required, upgrade_required,
--           server_time}
-- ---------------------------------------------------------------------------------------------

create function public.sync_pull(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_upgrade jsonb;
  v_since bigint;
  v_limit int;
  v_floor bigint;
  v_cursor bigint;
  v_has_more boolean;
  v_page jsonb;
  v_rows jsonb := '{}';
  v_entity text;
  v_ids uuid[];
  v_found jsonb;
  v_changes jsonb;
begin
  perform app_private.require_object(p);
  v_upgrade := app_private.protocol_check(p);
  if v_upgrade is not null then
    return v_upgrade || jsonb_build_object('changes', '[]'::jsonb, 'cursor', p -> 'since', 'has_more', false,
      'full_resync_required', false);
  end if;
  v_since := coalesce(app_private.int_param(p, 'since'), 0);
  v_limit := least(greatest(coalesce(app_private.int_param(p, 'limit'), 500), 1), 1000);
  select c.compaction_floor into v_floor from app_private.sync_counters c where c.user_id = v_uid;

  if v_since < coalesce(v_floor, 0) then
    return jsonb_build_object('changes', '[]'::jsonb, 'cursor', v_since, 'has_more', false,
      'full_resync_required', true, 'upgrade_required', false,
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;

  -- The newest log entry per row within the page; the cursor covers every entry read. One statement,
  -- so has_more and the page come from the same snapshot.
  with ahead as (
    select l.seq, l.entity, l.entity_id, l.op from app_private.change_log l
    where l.user_id = v_uid and l.seq > v_since
    order by l.seq limit v_limit + 1
  ), page as (
    select * from ahead order by seq limit v_limit
  ), latest as (
    select distinct on (entity, entity_id) seq, entity, entity_id, op from page
    order by entity, entity_id, seq desc
  )
  select (select count(*) > v_limit from ahead), (select max(seq) from page),
         coalesce(jsonb_agg(jsonb_build_object('seq', seq, 'entity', entity, 'id', entity_id, 'op', op)
                            order by seq) filter (where entity <> 'reminder_schedule_state'), '[]')
  into v_has_more, v_cursor, v_page from latest;

  for v_entity, v_ids in
    select e ->> 'entity', array_agg((e ->> 'id')::uuid) from jsonb_array_elements(v_page) e
    where e ->> 'op' = 'upsert' group by 1
  loop
    execute format(
      'select coalesce(jsonb_object_agg(t.id::text, to_jsonb(t)), ''{}'') from public.%I t
       where t.user_id = $1 and t.id = any($2)', v_entity)
      into v_found using v_uid, v_ids;
    v_rows := v_rows || jsonb_build_object(v_entity, v_found);
  end loop;

  -- A row that no longer exists was hard-deleted: report it as a purge.
  select coalesce(jsonb_agg(
           case when e ->> 'op' = 'upsert' and v_rows -> (e ->> 'entity') ? (e ->> 'id')
             then e || jsonb_build_object('row',
                    app_private.row_json(e ->> 'entity', v_rows -> (e ->> 'entity') -> (e ->> 'id')))
             else e || '{"op": "purge"}'::jsonb end
           order by (e ->> 'seq')::bigint), '[]')
  into v_changes from jsonb_array_elements(v_page) e;

  v_cursor := coalesce(v_cursor, v_since);
  perform app_private.touch_device(v_uid, app_private.try_uuid(p ->> 'device_id'), v_cursor);

  return jsonb_build_object('changes', v_changes, 'cursor', v_cursor, 'has_more', v_has_more,
    'full_resync_required', false, 'upgrade_required', false,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- sync_snapshot (02 §5)
-- p: {protocol_version, snapshot_seq, cursor: {entity, id} | null, limit, device_id}
--   First call: no snapshot_seq. Later calls pass back snapshot_seq and cursor. cursor {entity, id}
--   resumes after that row; {entity, id: null} starts that entity.
-- returns: {snapshot_seq, rows: [{entity, id, row}], completed_entities, cursor, has_more,
--           full_resync_required, upgrade_required, server_time}
--   Pages return current state with no seq filter. Note revisions: leaves only (0008); pulls carry
--   every revision. After the last page the client pulls from snapshot_seq.
-- ---------------------------------------------------------------------------------------------

create function public.sync_snapshot(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_upgrade jsonb;
  v_entities text[] := app_private.pull_entities();
  v_snap bigint;
  v_floor bigint;
  v_limit int;
  v_remaining int;
  v_start int := 1;
  v_after uuid;
  v_batch jsonb;
  v_got int;
  v_rows jsonb := '[]';
  v_completed jsonb := '[]';
  v_next jsonb;
  v_last uuid;
  i int;
begin
  perform app_private.require_object(p);
  v_upgrade := app_private.protocol_check(p);
  if v_upgrade is not null then
    return v_upgrade || jsonb_build_object('rows', '[]'::jsonb, 'completed_entities', '[]'::jsonb,
      'cursor', null, 'has_more', false, 'full_resync_required', false);
  end if;
  v_limit := least(greatest(coalesce(app_private.int_param(p, 'limit'), 500), 1), 1000);
  select c.next_seq - 1, c.compaction_floor into v_snap, v_floor
  from app_private.sync_counters c where c.user_id = v_uid;
  -- The committed counter: every seq up to next_seq - 1 has committed.
  v_snap := coalesce(app_private.int_param(p, 'snapshot_seq'), v_snap, 0);
  if v_snap < coalesce(v_floor, 0) then
    return jsonb_build_object('snapshot_seq', v_snap, 'rows', '[]'::jsonb, 'completed_entities', '[]'::jsonb,
      'cursor', null, 'has_more', false, 'full_resync_required', true, 'upgrade_required', false,
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;

  if jsonb_typeof(p -> 'cursor') = 'object' then
    v_start := array_position(v_entities, p -> 'cursor' ->> 'entity');
    v_after := app_private.try_uuid(p -> 'cursor' ->> 'id');
    if v_start is null or (p -> 'cursor' ->> 'id' is not null and v_after is null) then
      raise exception 'cursor must be {entity, id} from a previous page' using errcode = '22023';
    end if;
  end if;

  v_remaining := v_limit;
  for i in v_start .. cardinality(v_entities) loop
    if v_remaining = 0 then
      v_next := jsonb_build_object('entity', v_entities[i], 'id', null);
      exit;
    end if;
    execute format(
      'select coalesce(jsonb_agg(to_jsonb(t) order by t.id), ''[]'') from (
         select * from public.%I t where t.user_id = $1 and ($2::uuid is null or t.id > $2)
           and (%L <> ''note_revisions'' or app_private.note_is_leaf(t.user_id, t.id))
         order by t.id limit $3) t', v_entities[i], v_entities[i])
      into v_batch using v_uid, case when i = v_start then v_after end, v_remaining + 1;
    v_got := jsonb_array_length(v_batch);
    select coalesce(jsonb_agg(jsonb_build_object('entity', v_entities[i], 'id', r -> 'id',
                                                 'row', app_private.row_json(v_entities[i], r)) order by n), '[]'),
           (array_agg((r ->> 'id')::uuid order by n desc))[1]
      into v_batch, v_last
      from jsonb_array_elements(v_batch) with ordinality as x(r, n) where n <= v_remaining;
    v_rows := v_rows || v_batch;
    if v_got > v_remaining then
      v_next := jsonb_build_object('entity', v_entities[i], 'id', v_last);
      exit;
    end if;
    v_completed := v_completed || to_jsonb(v_entities[i]);
    v_remaining := v_remaining - v_got;
  end loop;

  perform app_private.touch_device(v_uid, app_private.try_uuid(p ->> 'device_id'), null);

  return jsonb_build_object('snapshot_seq', v_snap, 'rows', v_rows, 'completed_entities', v_completed,
    'cursor', v_next, 'has_more', v_next is not null, 'full_resync_required', false,
    'upgrade_required', false, 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- register_device (02 devices, §11)
-- p: {protocol_version, device_id, platform, name, apns_token, apns_env, apns_topic, notifications,
--     app_version}. Absent keys stay unchanged; null clears.
-- returns: {status, seq, device, upgrade_required, server_time}
--   A token held by any other device row (any user) is removed from it first.
-- ---------------------------------------------------------------------------------------------

create function public.register_device(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_upgrade jsonb;
  v_device uuid;
  v_fields jsonb;
  v_token text;
  v_user uuid;
  v_holder record;
  v_res jsonb;
  v_row jsonb;
begin
  perform app_private.require_object(p);
  v_upgrade := app_private.protocol_check(p);
  if v_upgrade is not null then
    return v_upgrade;
  end if;
  v_device := app_private.try_uuid(p ->> 'device_id');
  if v_device is null then
    raise exception 'device_id must be a uuid' using errcode = '22023';
  end if;
  select coalesce(jsonb_object_agg(k, p -> k), '{}') into v_fields
  from jsonb_array_elements_text(app_private.entity_spec('devices') -> 'register') k
  where p ? k and k <> 'protocol_version';
  v_fields := v_fields || jsonb_build_object('protocol_version', p -> 'protocol_version');
  v_token := v_fields ->> 'apns_token';

  if exists (select 1 from public.devices d where d.id = v_device and d.user_id <> v_uid) then
    return jsonb_build_object('status', 'forbidden_reference', 'field', 'device_id', 'device', null,
      'upgrade_required', false, 'server_time', app_private.iso_utc(clock_timestamp()));
  end if;

  begin
    -- Lock every user whose device row changes, in uuid order, so crossing calls cannot deadlock.
    for v_user in
      select u from (
        select v_uid as u
        union select d.user_id from public.devices d where v_token is not null and d.apns_token = v_token) s
      order by u
    loop
      perform app_private.lock_user(v_user);
    end loop;
    v_upgrade := app_private.deletion_gate(v_uid);
    if v_upgrade is not null then
      return v_upgrade;
    end if;

    for v_holder in
      select d.id, d.user_id from public.devices d
      where v_token is not null and d.apns_token = v_token and d.id <> v_device
      for update
    loop
      v_res := app_private.apply_change(v_holder.user_id, 'devices', v_holder.id, 'upsert',
        jsonb_build_object('fields', jsonb_build_object('apns_token', null)), 'system');
      if (v_res ->> 'changed')::boolean and v_holder.user_id <> v_uid then
        perform app_private.broadcast(v_holder.user_id, (v_res ->> 'seq')::bigint);
      end if;
    end loop;

    v_res := app_private.apply_change(v_uid, 'devices', v_device, 'register',
      jsonb_build_object('fields', v_fields), 'device:' || v_device);
    if v_res ->> 'status' <> 'applied' then
      -- Undo the token move; v_res keeps the status.
      raise exception using errcode = 'SV001';
    end if;
    perform app_private.touch_device(v_uid, v_device, null);
    if (v_res ->> 'changed')::boolean then
      perform app_private.broadcast(v_uid, (v_res ->> 'seq')::bigint);
    end if;
    select app_private.row_json('devices', to_jsonb(d)) into v_row
    from public.devices d where d.id = v_device;
  exception
    when sqlstate 'SV001' then
      v_row := null;
  end;

  return (v_res - 'changed') || jsonb_build_object('device', v_row, 'upgrade_required', false,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

revoke all on function app_private.protocol_range() from public, anon, authenticated, service_role;
revoke all on function app_private.deletion_gate(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.protocol_check(jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.require_uid() from public, anon, authenticated, service_role;
revoke all on function app_private.require_object(jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.int_param(jsonb, text) from public, anon, authenticated, service_role;

revoke all on function public.sync_push(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.sync_pull(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.sync_snapshot(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.register_device(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.sync_push(jsonb) to authenticated;
grant execute on function public.sync_pull(jsonb) to authenticated;
grant execute on function public.sync_snapshot(jsonb) to authenticated;
grant execute on function public.register_device(jsonb) to authenticated;
