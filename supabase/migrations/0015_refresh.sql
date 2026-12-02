-- Device-side refresh (WP-3.3, docs/dev-plan/05, 02 "Operations in sync_push"): the cadence, the
-- server-maintained schedule fields of auction_details (next_refresh_at, ends_at_changed_at), the report
-- op in sync_push, and refresh_claim with its leases (app_private.refresh_leases, 0001). No server code
-- fetches a listing: the devices read the pages and report what they saw.

-- ---------------------------------------------------------------------------------------------
-- Cadence and effective values
-- ---------------------------------------------------------------------------------------------

-- 05 Cadence, and tools/fixtures/refresh-cadence-cases.json. interval_seconds is the check interval of the
-- current phase; next_refresh_at is the next check, or the next phase boundary when that comes first. Both
-- null: no more checks. A null kind counts as timed; a null or unknown status counts as open.
create function app_private.refresh_cadence(
  p_kind text, p_status text, p_starts timestamptz, p_ends timestamptz, p_now timestamptz,
  out interval_seconds int, out next_refresh_at timestamptz
)
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_left interval;
begin
  if p_status = 'closed' then
    return;
  end if;
  if p_kind = 'live' then
    if p_starts is null then
      interval_seconds := 86400;
      next_refresh_at := p_now + interval '24 hours';
    elsif p_now < p_starts - interval '24 hours' then
      interval_seconds := 86400;
      next_refresh_at := least(p_now + interval '24 hours', p_starts - interval '24 hours');
    elsif p_now < p_starts + interval '24 hours' then
      interval_seconds := 3600;
      next_refresh_at := p_now + interval '1 hour';
    end if;
    return;
  end if;
  if p_ends is null then
    interval_seconds := 21600;
    next_refresh_at := p_now + interval '6 hours';
    return;
  end if;
  v_left := p_ends - p_now;
  if v_left > interval '24 hours' then
    interval_seconds := 21600;
    next_refresh_at := least(p_now + interval '6 hours', p_ends - interval '24 hours');
  elsif v_left > interval '1 hour' then
    interval_seconds := 3600;
    next_refresh_at := least(p_now + interval '1 hour', p_ends - interval '1 hour');
  elsif v_left > interval '10 minutes' then
    interval_seconds := 300;
    next_refresh_at := least(p_now + interval '5 minutes', p_ends - interval '10 minutes');
  elsif v_left > interval '-30 minutes' then
    interval_seconds := 60;
    next_refresh_at := p_now + interval '1 minute';
  end if;
end;
$$;

create function app_private.try_timestamptz(p text) returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
begin
  return p::timestamptz;
exception when others then
  return null;
end;
$$;

-- 05 "Observed values versus user corrections": the user's override, else the observed value.
create function app_private.auction_effective(p_row jsonb) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case when p_row is not null then jsonb_build_object(
    'kind', coalesce(p_row -> 'user_overrides' ->> 'kind', p_row ->> 'kind'),
    'status', coalesce(p_row -> 'user_overrides' ->> 'status', p_row ->> 'observed_status'),
    'starts_at', coalesce(p_row -> 'user_overrides' ->> 'starts_at', p_row ->> 'observed_starts_at'),
    'ends_at', coalesce(p_row -> 'user_overrides' ->> 'ends_at', p_row ->> 'observed_ends_at')) end
$$;

-- The schedule fields of an auction_details row (p_row, after the write). p_before is auction_effective of
-- the row before the write (null for a new row). next_refresh_at is null when no runner may check the item:
-- refresh off, or a capability other than unattended (05 capability table). ends_at_changed_at is set when a
-- known effective end moves by more than 60 s: a refresh computes the end from the seconds left, so the
-- observed end shifts by a second or two at every check.
create function app_private.refresh_schedule_fields(p_row jsonb, p_before jsonb, p_now timestamptz) returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_eff jsonb := app_private.auction_effective(p_row);
  v_old timestamptz := app_private.try_timestamptz(p_before ->> 'ends_at');
  v_new timestamptz := app_private.try_timestamptz(v_eff ->> 'ends_at');
  v_next timestamptz;
  v_out jsonb;
begin
  if (p_row ->> 'refresh_enabled')::boolean is distinct from false and p_row ->> 'refresh_capability' = 'unattended' then
    select c.next_refresh_at into v_next from app_private.refresh_cadence(
      v_eff ->> 'kind', v_eff ->> 'status', app_private.try_timestamptz(v_eff ->> 'starts_at'), v_new, p_now) c;
  end if;
  v_out := jsonb_build_object('next_refresh_at', v_next);
  if v_old is not null and v_new is not null and abs(extract(epoch from v_new - v_old)) > 60 then
    v_out := v_out || jsonb_build_object('ends_at_changed_at', p_now);
  end if;
  return v_out;
end;
$$;

-- True when the effective start or end differs between two auction_effective values (compared as times).
create function app_private.effective_times_moved(p_before jsonb, p_after jsonb) returns boolean
language sql
stable
set search_path = ''
as $$
  select p_before is null
    or app_private.try_timestamptz(p_before ->> 'starts_at') is distinct from app_private.try_timestamptz(p_after ->> 'starts_at')
    or app_private.try_timestamptz(p_before ->> 'ends_at') is distinct from app_private.try_timestamptz(p_after ->> 'ends_at')
$$;

-- Called when the effective start or end of an item moved (null to a value included). WP-3.4 replaces this
-- function to recompute reminders (fire_at, occurrence_rev, 04); until then it does nothing.
create function app_private.refresh_effective_times_changed(p_uid uuid, p_item_id uuid) returns void
language plpgsql
set search_path = ''
as $$
begin
  null;
end;
$$;

-- After a client write to auction_details (sync_push): the schedule fields as actor system, then the
-- reminder hook when the effective times moved. p_before: auction_effective of the row before the write.
create function app_private.refresh_after_write(p_uid uuid, p_id uuid, p_before jsonb) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_row jsonb;
begin
  select to_jsonb(a) into v_row from public.auction_details a where a.id = p_id and a.user_id = p_uid;
  if v_row is null then
    return;
  end if;
  -- apply_change skips values that did not change, so an unchanged schedule takes no seq.
  perform app_private.apply_change(p_uid, 'auction_details', p_id, 'upsert',
    jsonb_build_object('fields', app_private.refresh_schedule_fields(v_row, p_before, now())), 'system');
  if app_private.effective_times_moved(p_before, app_private.auction_effective(v_row)) then
    perform app_private.refresh_effective_times_changed(p_uid, p_id);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Op report (02, 05 Coordination)
-- {entity: auction_details | product_details, id, op: report,
--  observation: {id, observed_at, kind: capture | refresh | visit | external, fields, status: ok | blocked |
--                challenge | failed, error, source, lease_token}}
-- fields (auction): current_bid, starting_bid, bid_count, starts_at, ends_at, tz_assumed, status, currency.
-- fields (product): price, currency.
-- A check that is the newest one sets last_checked_at, refresh_state and last_check_error. A successful
-- observation newer than observed_at sets the observed_* keys it carries (a missing or null key keeps its
-- value), and last_refreshed_at and last_refreshed_by when newer. Every successful observation with an amount
-- and a currency appends one price_observations row with id = observation.id. A failed check never changes
-- observed_* or last_refreshed_at; an auction report `ok` with no bid, time or status counts as failed
-- (no_values). User overrides are never touched. A report is accepted after its lease expired; a matching
-- lease is released.
-- ---------------------------------------------------------------------------------------------

create function app_private.apply_report(p_uid uuid, p_device uuid, p_change jsonb) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_entity text := p_change ->> 'entity';
  v_id uuid := app_private.try_uuid(p_change ->> 'id');
  v_obs jsonb := p_change -> 'observation';
  v_obs_id uuid;
  v_at timestamptz;
  v_kind text;
  v_status text;
  v_fields jsonb;
  v_item record;
  v_cur jsonb;
  v_before jsonb;
  v_set jsonb := '{}';
  v_key text;
  v_amount numeric;
  v_currency text;
  v_res jsonb;
  v_seq bigint;
  v_changed boolean := false;
begin
  if v_entity is null or v_entity not in ('auction_details', 'product_details') then
    return jsonb_build_object('status', 'invalid', 'field', 'entity',
      'detail', 'report is for product_details and auction_details');
  end if;
  if v_id is null then
    return jsonb_build_object('status', 'invalid', 'field', 'id', 'detail', 'id must be a uuid');
  end if;
  if jsonb_typeof(v_obs) is distinct from 'object' then
    return jsonb_build_object('status', 'invalid', 'field', 'observation', 'detail', 'observation must be an object');
  end if;
  v_obs_id := app_private.try_uuid(v_obs ->> 'id');
  v_at := app_private.try_timestamptz(v_obs ->> 'observed_at');
  v_kind := v_obs ->> 'kind';
  v_status := v_obs ->> 'status';
  v_fields := coalesce(nullif(v_obs -> 'fields', 'null'::jsonb), '{}');
  if v_obs_id is null then
    return jsonb_build_object('status', 'invalid', 'field', 'observation.id', 'detail', 'must be a uuid');
  elsif v_at is null then
    return jsonb_build_object('status', 'invalid', 'field', 'observation.observed_at', 'detail', 'must be a time');
  elsif v_kind is null or v_kind not in ('capture', 'refresh', 'visit', 'external') then
    return jsonb_build_object('status', 'invalid', 'field', 'observation.kind',
      'detail', 'capture, refresh, visit or external');
  elsif v_status is null or v_status not in ('ok', 'blocked', 'challenge', 'failed') then
    return jsonb_build_object('status', 'invalid', 'field', 'observation.status',
      'detail', 'ok, blocked, challenge or failed');
  elsif jsonb_typeof(v_fields) <> 'object' then
    return jsonb_build_object('status', 'invalid', 'field', 'observation.fields', 'detail', 'must be an object');
  end if;
  -- 02 §6: a device clock ahead of the server does not make an observation newer than the server's now.
  v_at := least(v_at, now());
  -- 05: a page with no bid, time or status is a failed check (no_values), never a fresh one.
  if v_entity = 'auction_details' and v_status = 'ok' and v_kind <> 'external' and not exists (
    select 1 from jsonb_each(v_fields) f
    where f.key in ('current_bid', 'starting_bid', 'bid_count', 'starts_at', 'ends_at', 'status')
      and f.value <> 'null'::jsonb) then
    v_status := 'failed';
    v_obs := v_obs || '{"error": "no_values"}';
  end if;

  perform app_private.lock_user(p_uid);
  select i.user_id, i.deleted_at, i.purged_at into v_item from public.items i where i.id = v_id;
  if found and v_item.user_id <> p_uid then
    return jsonb_build_object('status', 'forbidden_reference', 'field', 'id');
  elsif found and v_item.purged_at is not null then
    return jsonb_build_object('status', 'target_deleted',
      'deleted_at', app_private.iso_utc(v_item.deleted_at), 'purged_at', app_private.iso_utc(v_item.purged_at));
  end if;
  execute format('select to_jsonb(t) from public.%I t where t.id = $1', v_entity) into v_cur using v_id;
  if v_cur is null then
    return jsonb_build_object('status', 'invalid', 'field', 'id', 'detail', 'row not found');
  end if;

  if v_entity = 'auction_details' then
    v_before := app_private.auction_effective(v_cur);
    if v_cur ->> 'last_checked_at' is null or v_at >= (v_cur ->> 'last_checked_at')::timestamptz then
      v_set := jsonb_build_object('last_checked_at', v_at, 'refresh_state', v_status,
        'last_check_error', case when v_status <> 'ok' then coalesce(left(v_obs ->> 'error', 200), v_status) end);
    end if;
    if v_status = 'ok' and v_kind <> 'external' then
      if v_cur ->> 'observed_at' is null or v_at > (v_cur ->> 'observed_at')::timestamptz then
        -- A null value is a value the page did not give (05 missing): it keeps the last one, like a missing key.
        for v_key in select f.key from jsonb_each(v_fields) f
                     where f.key in ('current_bid', 'starting_bid', 'bid_count', 'starts_at', 'ends_at', 'tz_assumed', 'status')
                       and f.value <> 'null'::jsonb
        loop
          v_set := v_set || jsonb_build_object('observed_' || v_key, v_fields -> v_key);
        end loop;
        v_set := v_set || jsonb_build_object('observed_at', v_at,
          'observed_by', case v_kind when 'capture' then 'capture' when 'visit' then 'visit' else 'refresh' end);
      end if;
      if v_cur ->> 'last_refreshed_at' is null or v_at > (v_cur ->> 'last_refreshed_at')::timestamptz then
        v_set := v_set || jsonb_build_object('last_refreshed_at', v_at, 'last_refreshed_by', p_device);
      end if;
      v_amount := case when jsonb_typeof(v_fields -> 'current_bid') = 'number' then (v_fields ->> 'current_bid')::numeric end;
    end if;
    v_set := v_set || app_private.refresh_schedule_fields(v_cur || v_set, v_before, now());
  else
    if v_status = 'ok' then
      v_amount := case when jsonb_typeof(v_fields -> 'price') = 'number' then (v_fields ->> 'price')::numeric end;
      -- 02 product_details: seen_price is the latest visit or external observation.
      if v_kind in ('visit', 'external') and v_amount is not null
         and (v_cur ->> 'seen_at' is null or v_at > (v_cur ->> 'seen_at')::timestamptz) then
        v_set := jsonb_build_object('seen_price', v_amount, 'seen_at', v_at);
      end if;
    end if;
  end if;

  v_res := app_private.apply_change(p_uid, v_entity, v_id, 'upsert', jsonb_build_object('fields', v_set), 'system');
  if v_res ->> 'status' <> 'applied' then
    return v_res;
  end if;
  v_seq := (v_res ->> 'seq')::bigint;
  v_changed := (v_res ->> 'changed')::boolean;

  v_currency := upper(coalesce(v_fields ->> 'currency', v_cur ->> 'currency'));
  if v_amount is not null and v_currency ~ '^[A-Z]{3}$'
     and not exists (select 1 from public.price_observations o where o.id = v_obs_id and o.user_id = p_uid) then
    v_res := app_private.apply_change(p_uid, 'price_observations', v_obs_id, 'upsert', jsonb_build_object('fields',
      jsonb_build_object('item_id', v_id, 'observed_at', v_at, 'amount', v_amount, 'currency', v_currency,
        'kind', case v_kind when 'refresh' then 'own_refresh' when 'external' then 'external' else 'visit' end,
        'source', left(v_obs ->> 'source', 100), 'device_id', p_device)), 'system');
    if v_res ->> 'status' <> 'applied' then
      return v_res;
    end if;
    v_seq := (v_res ->> 'seq')::bigint;
    v_changed := true;
  end if;

  if v_entity = 'auction_details' then
    if app_private.effective_times_moved(v_before, app_private.auction_effective(v_cur || v_set)) then
      perform app_private.refresh_effective_times_changed(p_uid, v_id);
    end if;
    delete from app_private.refresh_leases l
    where l.item_id = v_id and l.user_id = p_uid and l.token = app_private.try_uuid(v_obs ->> 'lease_token');
  end if;
  return jsonb_build_object('status', 'applied', 'seq', v_seq, 'changed', v_changed);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- sync_push (02 §3), redefined from 0006: op report, and the schedule side effects of client writes to
-- auction_details (a capture create, user_overrides, refresh_enabled, refresh_capability).
-- ---------------------------------------------------------------------------------------------

create or replace function public.sync_push(p jsonb) returns jsonb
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
  v_id uuid;
  v_auction boolean;
  v_before jsonb;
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
      v_id := app_private.try_uuid(v_change ->> 'id');
      v_auction := v_change ->> 'entity' = 'auction_details' and v_change ->> 'op' = 'upsert';
      v_before := null;
      if v_auction then
        select app_private.auction_effective(to_jsonb(a)) into v_before
        from public.auction_details a where a.id = v_id and a.user_id = v_uid;
      end if;
      v_res := app_private.apply_change(v_uid, v_change ->> 'entity', v_id, v_change ->> 'op', v_change, v_actor);
      if v_auction and v_res ->> 'status' = 'applied' and (v_res ->> 'changed')::boolean then
        perform app_private.refresh_after_write(v_uid, v_id, v_before);  -- WP-3.3
      end if;
    elsif v_change ->> 'op' = 'rerun' and v_change ->> 'entity' = 'jobs' then
      v_res := app_private.job_rerun(v_uid, v_change);  -- 0010
    elsif v_change ->> 'op' = 'report' then
      v_res := app_private.apply_report(v_uid, v_device, v_change);  -- WP-3.3
    else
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
    -- Side effects (rule tags, refresh schedule) take seqs above the acks: announce the last one.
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
-- refresh_claim (05 Coordination)
-- p: {protocol_version, device_id, item_ids, ttl_seconds, limit, force}
--   Without force: the due items (next_refresh_at <= now) with refresh on (item and user_settings) and
--   capability unattended, optionally only those in item_ids. force (with item_ids, "Refresh now"): those
--   items whatever their schedule and refresh setting. An item that another device leased and whose lease
--   has not expired is left out. ttl_seconds 30-900 (default 120); limit 1-100 (default 20).
-- returns: {items: [{item_id, url, site, lease_token, until, next_refresh_at}], upgrade_required, server_time}
-- Leases are server-only (not synced): claims change no synced row and take no seq.
-- ---------------------------------------------------------------------------------------------

create function public.refresh_claim(p jsonb) returns jsonb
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
  v_ids uuid[];
  v_ttl bigint;
  v_limit bigint;
  v_force boolean := false;
  v_until timestamptz;
  v_settings_on boolean;
  v_row record;
  v_token uuid;
  v_items jsonb := '[]';
begin
  perform app_private.require_object(p);
  v_upgrade := app_private.protocol_check(p);
  if v_upgrade is not null then
    return v_upgrade || jsonb_build_object('items', '[]'::jsonb);
  end if;
  v_device := app_private.try_uuid(p ->> 'device_id');
  if v_device is null or not exists (
    select 1 from public.devices d where d.id = v_device and d.user_id = v_uid) then
    raise exception 'device_id is not a registered device of this user'
      using errcode = '22023', hint = 'Call register_device first.';
  end if;
  if p -> 'item_ids' is not null and p -> 'item_ids' <> 'null'::jsonb then
    if jsonb_typeof(p -> 'item_ids') <> 'array'
       or exists (select 1 from jsonb_array_elements(p -> 'item_ids') e
                  where jsonb_typeof(e) <> 'string' or app_private.try_uuid(e #>> '{}') is null) then
      raise exception 'item_ids must be an array of uuids' using errcode = '22023';
    end if;
    select coalesce(array_agg((e #>> '{}')::uuid), '{}') into v_ids from jsonb_array_elements(p -> 'item_ids') e;
  end if;
  if p -> 'force' is not null and p -> 'force' <> 'null'::jsonb then
    if jsonb_typeof(p -> 'force') <> 'boolean' then
      raise exception 'force must be a boolean' using errcode = '22023';
    end if;
    v_force := (p ->> 'force')::boolean;
  end if;
  if v_force and v_ids is null then
    raise exception 'force needs item_ids' using errcode = '22023';
  end if;
  v_ttl := least(greatest(coalesce(app_private.int_param(p, 'ttl_seconds'), 120), 30), 900);
  v_limit := least(greatest(coalesce(app_private.int_param(p, 'limit'), 20), 1), 100);

  -- 02 §1: the user lock serializes claims, so two devices that claim together get disjoint items.
  perform app_private.lock_user(v_uid);
  v_upgrade := app_private.deletion_gate(v_uid);
  if v_upgrade is not null then
    return v_upgrade || jsonb_build_object('items', '[]'::jsonb);
  end if;
  v_until := now() + make_interval(secs => v_ttl);
  select s.refresh_enabled into v_settings_on from public.user_settings s where s.id = v_uid and s.user_id = v_uid;
  delete from app_private.refresh_leases l where l.user_id = v_uid and l.until < now() - interval '1 day';

  for v_row in
    select a.id, i.source_url, d.site, a.next_refresh_at
    from public.auction_details a
    join public.items i on i.id = a.id and i.user_id = a.user_id
    left join public.product_details d on d.id = a.id and d.user_id = a.user_id
    left join app_private.refresh_leases l on l.item_id = a.id
    where a.user_id = v_uid and a.deleted_at is null and i.deleted_at is null and i.purged_at is null
      and i.source_url is not null and a.refresh_capability = 'unattended'
      and (v_ids is null or a.id = any(v_ids))
      and (v_force or (a.refresh_enabled and coalesce(v_settings_on, true) and a.next_refresh_at <= now()))
      and (l.item_id is null or l.device_id = v_device or l.until <= now())
    order by a.next_refresh_at nulls last, a.id
    limit v_limit
  loop
    v_token := gen_random_uuid();
    insert into app_private.refresh_leases (item_id, user_id, device_id, token, until)
    values (v_row.id, v_uid, v_device, v_token, v_until)
    on conflict (item_id) do update
      set user_id = excluded.user_id, device_id = excluded.device_id, token = excluded.token, until = excluded.until;
    v_items := v_items || jsonb_build_object('item_id', v_row.id, 'url', v_row.source_url, 'site', v_row.site,
      'lease_token', v_token, 'until', app_private.iso_utc(v_until),
      'next_refresh_at', app_private.iso_utc(v_row.next_refresh_at));
  end loop;

  perform app_private.touch_device(v_uid, v_device, null);
  return jsonb_build_object('items', v_items, 'upgrade_required', false,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

revoke all on function app_private.refresh_cadence(text, text, timestamptz, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function app_private.try_timestamptz(text) from public, anon, authenticated, service_role;
revoke all on function app_private.auction_effective(jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.refresh_schedule_fields(jsonb, jsonb, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function app_private.effective_times_moved(jsonb, jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.refresh_effective_times_changed(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function app_private.refresh_after_write(uuid, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.apply_report(uuid, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.refresh_claim(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.refresh_claim(jsonb) to authenticated;
