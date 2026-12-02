-- Reminders (WP-3.4, docs/dev-plan/04, ADR-0006): fire_at and occurrence_rev, the per-minute dispatcher with
-- alert, wake, retry and expiry, the pg_net call to send-apns, and the service_role RPCs that send-apns calls
-- (21, WP-0.10 open item). reminder_schedule_state merges per field by maximum (02).

create index reminders_fire_at_idx on public.reminders (fire_at) where deleted_at is null;

-- reminder_deliveries ids: uuid_v5(NS, '<reminder_id>:<occurrence_rev>:<device_id>:<channel>'), so a second
-- dispatcher run finds the row it made.
create function app_private.ns_reminder_delivery() returns uuid
language sql
immutable
set search_path = ''
as $$
  select '4f0c9a52-6d1e-4b8a-9c3f-2e7d5a1b8c60'::uuid
$$;

-- ---------------------------------------------------------------------------------------------
-- fire_at and occurrence_rev (04 Server side)
-- ---------------------------------------------------------------------------------------------

-- p_reminder and p_auction are rows as jsonb (p_auction may be null). Absolute: fire_at_requested. Relative:
-- the effective anchor time minus lead_seconds. The anchor column picks the time; without it a live auction
-- uses its start, any other its end. No anchor time gives null (nothing fires).
create function app_private.reminder_fire_at(p_reminder jsonb, p_auction jsonb, p_default_lead int)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
declare
  v_eff jsonb := app_private.auction_effective(p_auction);
  v_anchor text;
  v_at timestamptz;
begin
  if p_reminder ->> 'kind' = 'absolute' then
    return app_private.try_timestamptz(p_reminder ->> 'fire_at_requested');
  end if;
  v_anchor := coalesce(p_reminder ->> 'anchor', case when v_eff ->> 'kind' = 'live' then 'starts_at' else 'ends_at' end);
  v_at := app_private.try_timestamptz(v_eff ->> v_anchor);
  return v_at - make_interval(secs => coalesce((p_reminder ->> 'lead_seconds')::int, p_default_lead, 1800));
end;
$$;

-- Recomputes one live reminder as actor system. p_force: the reminder's own fields changed, so any new
-- fire_at is written. Otherwise the item's effective times moved, and a move of 60 s or less writes nothing:
-- a refresh computes the end from the seconds left, so it shifts by a second or two at every check.
-- occurrence_rev: 1 at the first fire_at, +1 when fire_at moves by more than 60 s or comes back after null.
-- A new occurrence that is already past the dispatch window (fire_at + 10 min), or that an edit of the
-- reminder put in the past, is marked dispatched: it never alerts, and the sheet shows "Reminder passed"
-- (REMINDERS-09). A move of the item's times into the window leaves it to the dispatcher, which alerts.
create function app_private.reminder_recompute(p_uid uuid, p_id uuid, p_force boolean) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_rem jsonb;
  v_auction jsonb;
  v_lead int;
  v_old timestamptz;
  v_new timestamptz;
  v_rev int;
  v_moved boolean;
  v_fields jsonb;
begin
  select to_jsonb(r) into v_rem from public.reminders r where r.id = p_id and r.user_id = p_uid and r.deleted_at is null;
  if v_rem is null then
    return;
  end if;
  select to_jsonb(a) into v_auction from public.auction_details a
  where a.id = (v_rem ->> 'item_id')::uuid and a.user_id = p_uid;
  select s.reminder_default_lead_seconds into v_lead from public.user_settings s where s.id = p_uid and s.user_id = p_uid;
  v_new := app_private.reminder_fire_at(v_rem, v_auction, v_lead);
  v_old := (v_rem ->> 'fire_at')::timestamptz;
  v_rev := (v_rem ->> 'occurrence_rev')::int;
  if v_new is not distinct from v_old and v_rev is not null then
    return;
  end if;
  v_moved := v_old is null or v_new is null or abs(extract(epoch from v_new - v_old)) > 60;
  if not v_moved and not p_force and v_rev is not null then
    return;
  end if;
  v_fields := jsonb_build_object('fire_at', v_new);
  if v_new is not null and (v_rev is null or v_moved) then
    v_rev := coalesce(v_rev + 1, 1);
    v_fields := v_fields || jsonb_build_object('occurrence_rev', v_rev);
    if v_new <= now() - (case when p_force then interval '0' else interval '10 minutes' end) then
      v_fields := v_fields || jsonb_build_object('dispatched_rev', v_rev);
    end if;
  end if;
  perform app_private.apply_change(p_uid, 'reminders', p_id, 'upsert', jsonb_build_object('fields', v_fields), 'system');
end;
$$;

-- Redefined from 0015: the relative reminders of the item follow its effective start and end.
create or replace function app_private.refresh_effective_times_changed(p_uid uuid, p_item_id uuid) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
begin
  for v_id in
    select r.id from public.reminders r
    where r.user_id = p_uid and r.item_id = p_item_id and r.deleted_at is null and r.kind = 'relative'
    order by r.id
  loop
    perform app_private.reminder_recompute(p_uid, v_id, false);
  end loop;
end;
$$;

-- Redefined from 0010 (the only definition): a client write to a reminder recomputes it. Only device actors
-- recompute, so the system write of reminder_recompute does not come back here.
create or replace function app_private.after_change(p_uid uuid, p_entity text, p_id uuid, p_op text, p_actor text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_kind text;
  v_item uuid := p_id;
begin
  if p_entity = 'reminders' then
    if p_op = 'upsert' and p_actor ~ '^device:' then
      perform app_private.reminder_recompute(p_uid, p_id, true);
    end if;
    return;
  end if;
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

-- 02: reminder_schedule_state merges per field by maximum. A rev never goes down; its time stays with it.
create function app_private.reminder_schedule_state_max() returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.scheduled_rev is null or new.scheduled_rev < old.scheduled_rev then
    new.scheduled_rev := old.scheduled_rev;
    new.scheduled_at := old.scheduled_at;
  end if;
  if new.presented_rev is null or new.presented_rev < old.presented_rev then
    new.presented_rev := old.presented_rev;
    new.presented_at := old.presented_at;
  end if;
  if new.opened_rev is null or new.opened_rev < old.opened_rev then
    new.opened_rev := old.opened_rev;
    new.opened_at := old.opened_at;
  end if;
  return new;
end;
$$;

create trigger reminder_schedule_state_max before update on public.reminder_schedule_state
  for each row execute function app_private.reminder_schedule_state_max();

-- ---------------------------------------------------------------------------------------------
-- Dispatcher (04 Wake, Dispatch, Results)
-- ---------------------------------------------------------------------------------------------

-- The target devices of a reminder: its devices, else every Apple device of the user; live devices only.
create function app_private.reminder_targets(p_uid uuid, p_devices uuid[]) returns setof public.devices
language sql
stable
set search_path = ''
as $$
  select d.* from public.devices d
  where d.user_id = p_uid and d.deleted_at is null and d.platform in ('mac', 'ios', 'ipad')
    and (p_devices is null or d.id = any(p_devices))
  order by d.id
$$;

-- Inserts one delivery as actor cron unless the row exists. Returns the id when it was inserted.
create function app_private.reminder_delivery_add(
  p_uid uuid, p_reminder uuid, p_rev int, p_device uuid, p_channel text, p_state text
) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid := app_private.uuid_v5(app_private.ns_reminder_delivery(),
    p_reminder || ':' || p_rev || ':' || p_device || ':' || p_channel);
  v_res jsonb;
begin
  if exists (select 1 from public.reminder_deliveries x where x.id = v_id) then
    return null;
  end if;
  v_res := app_private.apply_change(p_uid, 'reminder_deliveries', v_id, 'upsert', jsonb_build_object('fields',
    jsonb_build_object('reminder_id', p_reminder, 'occurrence_rev', p_rev, 'device_id', p_device,
      'channel', p_channel, 'state', p_state)), 'cron');
  if v_res ->> 'status' <> 'applied' then
    raise exception 'reminder delivery: %', v_res using errcode = 'P0001';
  end if;
  return v_id;
end;
$$;

-- POSTs {delivery_ids} to send-apns through pg_net, at most 500 ids per call, with the shared-secret header.
-- URL and secret come from Vault (send_apns_url, send_apns_secret; docs/ops/supabase-setup.md section 5).
-- Without them nothing is sent and the rows stay queued until they expire. pg_net sends after commit; results
-- come back through apns_record_results. Returns the pg_net request ids.
create function app_private.send_apns_dispatch(p_ids uuid[]) returns bigint[]
language plpgsql
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_out bigint[] := '{}';
  v_from int := 1;
begin
  if coalesce(cardinality(p_ids), 0) = 0 then
    return v_out;
  end if;
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'send_apns_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'send_apns_secret';
  if v_url is null or v_secret is null then
    raise log 'dispatch_due_reminders: send_apns_url or send_apns_secret is not in Vault; % deliveries wait',
      cardinality(p_ids);
    return v_out;
  end if;
  while v_from <= cardinality(p_ids) loop
    v_out := v_out || net.http_post(
      url := v_url,
      body := jsonb_build_object('delivery_ids', to_jsonb(p_ids[v_from:v_from + 499])),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-send-apns-secret', v_secret),
      timeout_milliseconds := 30000);
    v_from := v_from + 500;
  end loop;
  return v_out;
end;
$$;

-- One user's run at p_now. In order:
-- 1. queued push rows past fire_at + 10 min, or of an older occurrence_rev, become expired (retries stop
--    after the window of their own occurrence; a newer revision has its own rows);
-- 2. wake: a reminder whose occurrence_rev went above 1 and whose fire_at is ahead gets one apns_wake per target
--    device that has a token, has not denied notifications and has not reported scheduled_rev = occurrence_rev;
-- 3. due reminders (fire_at in (p_now - 10 min, p_now], dispatched_rev below occurrence_rev, reminder and item
--    live): per target device skipped_denied, local_expected (scheduled_rev = occurrence_rev), skipped_no_token,
--    or apns_alert queued; then dispatched_rev = occurrence_rev;
-- 4. send-apns gets the rows queued in this run and the queued rows of the current revision not changed for
--    50 s (send-apns left them queued after a retryable failure, or the call never arrived).
-- Returns {wakes, alerts, local_expected, skipped, expired, sent, requests}.
create function app_private.dispatch_due_reminders_user(p_uid uuid, p_now timestamptz) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_window constant interval := interval '10 minutes';
  v_rem record;
  v_dev record;
  v_id uuid;
  v_new uuid[] := '{}';
  v_send uuid[];
  v_state text;
  v_sched int;
  v_wakes int := 0;
  v_alerts int := 0;
  v_local int := 0;
  v_skipped int := 0;
  v_expired int := 0;
  v_requests bigint[];
begin
  perform app_private.lock_user(p_uid);

  for v_id, v_state in
    select x.id, coalesce(x.error, case when x.occurrence_rev < r.occurrence_rev then 'superseded' else 'window_passed' end)
    from public.reminder_deliveries x
    join public.reminders r on r.id = x.reminder_id and r.user_id = x.user_id
    where x.user_id = p_uid and x.state = 'queued' and x.channel in ('apns_alert', 'apns_wake')
      and (r.fire_at is null or r.fire_at + v_window <= p_now or x.occurrence_rev < r.occurrence_rev)
    order by x.id
  loop
    -- The last retryable error stays; a row that was never answered says why it stopped.
    perform app_private.apply_change(p_uid, 'reminder_deliveries', v_id, 'upsert', jsonb_build_object('fields',
      jsonb_build_object('state', 'expired', 'error', v_state)), 'cron');
    v_expired := v_expired + 1;
  end loop;

  for v_rem in
    select r.id, r.occurrence_rev, r.devices from public.reminders r
    join public.items i on i.id = r.item_id and i.user_id = r.user_id
    where r.user_id = p_uid and r.deleted_at is null and i.deleted_at is null and i.purged_at is null
      and r.occurrence_rev > 1 and r.fire_at > p_now
    order by r.fire_at, r.id
  loop
    for v_dev in select * from app_private.reminder_targets(p_uid, v_rem.devices) loop
      continue when v_dev.apns_token is null or v_dev.notifications = 'denied';
      select s.scheduled_rev into v_sched from public.reminder_schedule_state s
      where s.reminder_id = v_rem.id and s.device_id = v_dev.id;
      continue when v_sched is not distinct from v_rem.occurrence_rev;
      v_id := app_private.reminder_delivery_add(p_uid, v_rem.id, v_rem.occurrence_rev, v_dev.id, 'apns_wake', 'queued');
      if v_id is not null then
        v_new := v_new || v_id;
        v_wakes := v_wakes + 1;
      end if;
    end loop;
  end loop;

  for v_rem in
    select r.id, r.occurrence_rev, r.devices from public.reminders r
    join public.items i on i.id = r.item_id and i.user_id = r.user_id
    where r.user_id = p_uid and r.deleted_at is null and i.deleted_at is null and i.purged_at is null
      and r.occurrence_rev is not null and coalesce(r.dispatched_rev, 0) < r.occurrence_rev
      and r.fire_at <= p_now and r.fire_at > p_now - v_window
    order by r.fire_at, r.id
  loop
    for v_dev in select * from app_private.reminder_targets(p_uid, v_rem.devices) loop
      select s.scheduled_rev into v_sched from public.reminder_schedule_state s
      where s.reminder_id = v_rem.id and s.device_id = v_dev.id;
      v_state := case
        when v_dev.notifications = 'denied' then 'skipped_denied'
        when v_sched is not distinct from v_rem.occurrence_rev then 'local_expected'
        when v_dev.apns_token is null then 'skipped_no_token'
        else 'queued' end;
      v_id := app_private.reminder_delivery_add(p_uid, v_rem.id, v_rem.occurrence_rev, v_dev.id,
        case v_state when 'local_expected' then 'local_expected' else 'apns_alert' end,
        case v_state when 'local_expected' then 'accepted' else v_state end);
      continue when v_id is null;
      case v_state
        when 'queued' then
          v_new := v_new || v_id;
          v_alerts := v_alerts + 1;
        when 'local_expected' then
          v_local := v_local + 1;
        else
          v_skipped := v_skipped + 1;
      end case;
    end loop;
    perform app_private.apply_change(p_uid, 'reminders', v_rem.id, 'upsert',
      jsonb_build_object('fields', jsonb_build_object('dispatched_rev', v_rem.occurrence_rev)), 'cron');
  end loop;

  select coalesce(array_agg(x.id order by x.id), '{}') into v_send
  from public.reminder_deliveries x
  join public.reminders r on r.id = x.reminder_id and r.user_id = x.user_id
  where x.user_id = p_uid and x.state = 'queued' and x.channel in ('apns_alert', 'apns_wake')
    and r.fire_at + v_window > p_now and x.occurrence_rev = r.occurrence_rev
    and (x.id = any(v_new) or x.updated_at <= p_now - interval '50 seconds');
  v_requests := app_private.send_apns_dispatch(v_send);

  if v_expired + v_wakes + v_alerts + v_local + v_skipped > 0 then
    perform app_private.broadcast_latest(p_uid);
  end if;
  return jsonb_build_object('wakes', v_wakes, 'alerts', v_alerts, 'local_expected', v_local, 'skipped', v_skipped,
    'expired', v_expired, 'sent', to_jsonb(v_send), 'requests', to_jsonb(v_requests));
end;
$$;

-- Redefined from the 0012 stub. Every minute (pg_cron saver-dispatch-due-reminders); commits after each user.
create or replace procedure app_private.dispatch_due_reminders(p_now timestamptz default now(), p_commit boolean default true)
language plpgsql
as $$
declare
  v_uid uuid;
begin
  for v_uid in
    select r.user_id from public.reminders r
    where r.deleted_at is null and r.occurrence_rev is not null and r.fire_at > p_now - interval '10 minutes'
      and (r.fire_at <= p_now and coalesce(r.dispatched_rev, 0) < r.occurrence_rev or r.occurrence_rev > 1)
    union
    select x.user_id from public.reminder_deliveries x
    where x.state = 'queued' and x.channel in ('apns_alert', 'apns_wake')
    order by 1
  loop
    perform app_private.dispatch_due_reminders_user(v_uid, p_now);
    if p_commit then
      commit;
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- send-apns RPCs (service_role; 21 "WP-0.10: send-apns needs service_role RPCs")
-- ---------------------------------------------------------------------------------------------

-- p: {id} (the APNs key id) -> {jwt, issued_at} or null
create function public.apns_jwt_get(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_row app_private.apns_jwt_cache;
begin
  perform app_private.require_object(p);
  select * into v_row from app_private.apns_jwt_cache c where c.id = p ->> 'id';
  if not found then
    return null;
  end if;
  return jsonb_build_object('jwt', v_row.jwt, 'issued_at', app_private.iso_utc(v_row.issued_at));
end;
$$;

-- p: {id, jwt, issued_at, replace_older_than_seconds} -> {jwt, issued_at} of the row after the call. An existing
-- row is replaced only when it was issued more than replace_older_than_seconds ago, so of two instances that
-- mint together only the first replaces it; the second gets the first one's token.
create function public.apns_jwt_put(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_id text;
  v_issued timestamptz;
  v_older bigint;
  v_row app_private.apns_jwt_cache;
begin
  perform app_private.require_object(p);
  v_id := p ->> 'id';
  v_issued := app_private.try_timestamptz(p ->> 'issued_at');
  v_older := app_private.int_param(p, 'replace_older_than_seconds');
  if coalesce(v_id, '') = '' or coalesce(p ->> 'jwt', '') = '' or v_issued is null or v_older is null or v_older < 0 then
    raise exception 'apns_jwt_put needs id, jwt, issued_at and replace_older_than_seconds' using errcode = '22023';
  end if;
  insert into app_private.apns_jwt_cache as c (id, jwt, issued_at) values (v_id, p ->> 'jwt', v_issued)
  on conflict (id) do update set jwt = excluded.jwt, issued_at = excluded.issued_at
    where c.issued_at < now() - make_interval(secs => v_older);
  select * into v_row from app_private.apns_jwt_cache c where c.id = v_id;
  return jsonb_build_object('jwt', v_row.jwt, 'issued_at', app_private.iso_utc(v_row.issued_at));
end;
$$;

-- p: {results: [{delivery_id, device_id, state, error, clear_token, apns_token}]} -> {updated}
-- Each row that is still queued and belongs to device_id gets state and error (actor system; the user comes from
-- the delivery row). clear_token clears the device's token only while it still equals apns_token, so a token
-- registered again after the push keeps working.
create function public.apns_record_results(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_r jsonb;
  v_row public.reminder_deliveries;
  v_state text;
  v_updated int := 0;
  v_users uuid[] := '{}';
  v_uid uuid;
begin
  perform app_private.require_object(p);
  if jsonb_typeof(p -> 'results') is distinct from 'array' then
    raise exception 'results must be an array' using errcode = '22023';
  end if;
  for v_r in select e from jsonb_array_elements(p -> 'results') e loop
    v_state := v_r ->> 'state';
    if jsonb_typeof(v_r) <> 'object'
       or v_state is null or v_state not in ('accepted', 'failed', 'queued', 'expired', 'skipped_no_token') then
      raise exception 'each result needs a state: accepted, failed, queued, expired or skipped_no_token'
        using errcode = '22023';
    end if;
    select * into v_row from public.reminder_deliveries x where x.id = app_private.try_uuid(v_r ->> 'delivery_id');
    continue when not found or v_row.state <> 'queued' or v_row.channel = 'local_expected'
      or v_row.device_id is distinct from app_private.try_uuid(v_r ->> 'device_id');
    perform app_private.lock_user(v_row.user_id);
    perform app_private.apply_change(v_row.user_id, 'reminder_deliveries', v_row.id, 'upsert', jsonb_build_object(
      'fields', jsonb_build_object('state', v_state, 'error', left(v_r ->> 'error', 500))), 'system');
    if (v_r ->> 'clear_token')::boolean is true and v_r ->> 'apns_token' is not null and exists (
      select 1 from public.devices d
      where d.id = v_row.device_id and d.user_id = v_row.user_id and d.apns_token = v_r ->> 'apns_token') then
      perform app_private.apply_change(v_row.user_id, 'devices', v_row.device_id, 'upsert',
        '{"fields": {"apns_token": null, "apns_env": null}}', 'system');
    end if;
    v_updated := v_updated + 1;
    if not v_row.user_id = any(v_users) then
      v_users := v_users || v_row.user_id;
    end if;
  end loop;
  foreach v_uid in array v_users loop
    perform app_private.broadcast_latest(v_uid);
  end loop;
  return jsonb_build_object('updated', v_updated);
end;
$$;

revoke all on function app_private.ns_reminder_delivery() from public, anon, authenticated, service_role;
revoke all on function app_private.reminder_fire_at(jsonb, jsonb, int) from public, anon, authenticated, service_role;
revoke all on function app_private.reminder_recompute(uuid, uuid, boolean) from public, anon, authenticated, service_role;
revoke all on function app_private.refresh_effective_times_changed(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function app_private.after_change(uuid, text, uuid, text, text) from public, anon, authenticated, service_role;
revoke all on function app_private.reminder_schedule_state_max() from public, anon, authenticated, service_role;
revoke all on function app_private.reminder_targets(uuid, uuid[]) from public, anon, authenticated, service_role;
revoke all on function app_private.reminder_delivery_add(uuid, uuid, int, uuid, text, text)
  from public, anon, authenticated, service_role;
revoke all on function app_private.send_apns_dispatch(uuid[]) from public, anon, authenticated, service_role;
revoke all on function app_private.dispatch_due_reminders_user(uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on procedure app_private.dispatch_due_reminders(timestamptz, boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.apns_jwt_get(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.apns_jwt_put(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.apns_record_results(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.apns_jwt_get(jsonb) to service_role;
grant execute on function public.apns_jwt_put(jsonb) to service_role;
grant execute on function public.apns_record_results(jsonb) to service_role;
