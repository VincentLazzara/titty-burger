-- Web Push for ending-soon alerts (WP-10.26, ADR-0015 §3, docs/dev-plan/07 §5 "Due alerts", R-38 to R-41, R-54).
-- A browser that turned on "Notify me when lots are ending" registers its push subscription; every minute the
-- server finds the alerts that are due (24 h, 1 h and 10 min before a lot's effective end time) and the
-- auction-alerts Edge Function sends them with VAPID, then records them. The server reads only stored end times
-- (the reminders' rule: the user's override over the observed value); it never reads an auction site. Device
-- reminders (DEC-07, `reminders` rows, Apple devices) are a separate channel and do not change.
--
-- Not synced: both tables are server-only (app_private, RLS on, no grants). Clients reach them only through
-- push_subscribe and push_unsubscribe (authenticated; the user is auth.uid()); the Edge Function only through
-- auction_alerts_pending and auction_alerts_record (service_role; the user comes from the subscription row).
-- Rows go with the account: both cascade from auth.users, and a sent alert from its item.
--
-- push_subscribe({protocol_version, endpoint, p256dh, auth, scope, device_id}) -> {status: ok, scope} | invalid
--   endpoint: an https URL of a browser push service (FCM, Mozilla, Apple, Windows), at most 1024 characters.
--   p256dh and auth: the subscription's keys, base64url. scope: all (default) or priority. device_id: the
--   caller's own device, else ignored. An endpoint belongs to one browser profile: subscribing with an endpoint
--   another account registered moves it to the caller (the browser now belongs to the caller; the other account
--   stops pushing to it). Subscribing again updates the keys and scope and turns a disabled subscription on.
-- push_unsubscribe({protocol_version, endpoint}) -> {status: ok, removed}: removes the caller's subscription with
--   that endpoint; another account's is left alone.
-- auction_alerts_pending({now}) -> {subscriptions: [{id, endpoint, p256dh, auth, alerts: [{item_id, title,
--   threshold, covered, ends_at, as_of}]}], server_time}: the due alerts of every live subscription, scope
--   applied (priority: lots with a plan tier only). threshold is in seconds; covered lists every due threshold
--   of the lot (the smallest is shown, the others are recorded with it). now is for tests; it defaults to now().
-- auction_alerts_record({results: [{subscription_id, status: sent | gone | failed, error, alerts: [{item_id,
--   covered, ends_at}]}]}) -> {recorded, disabled, failed}: sent records each alert once per (user, item,
--   threshold, ends_at) and marks the subscription ok; gone (404/410 from the push service) disables it; failed
--   counts a failure and disables at 5. An alert of an item that is not the subscription's user's is skipped.
--
-- Cron: saver-auction-alerts runs auction_alerts_dispatch every minute. It forgets sent alerts a week after
-- their end and, when an alert is due for a live subscription, POSTs {} to the Edge Function through pg_net
-- with the shared secret header; URL and secret come from Vault (auction_alerts_url, auction_alerts_secret).
-- Without them nothing is posted (the local stack until the deploy step, R-54).

create table app_private.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  device_id uuid,
  endpoint text not null unique check (char_length(endpoint) between 12 and 1024),
  p256dh text not null check (p256dh ~ '^[A-Za-z0-9_-]{80,100}={0,2}$'),
  auth text not null check (auth ~ '^[A-Za-z0-9_-]{16,44}={0,2}$'),
  scope text not null default 'all' check (scope in ('all', 'priority')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_ok_at timestamptz,
  failures int not null default 0 check (failures >= 0),
  last_error text check (char_length(last_error) <= 500),
  disabled_at timestamptz
);
create index push_subscriptions_user_idx on app_private.push_subscriptions (user_id) where disabled_at is null;
alter table app_private.push_subscriptions enable row level security;
revoke all on table app_private.push_subscriptions from public, anon, authenticated, service_role;

create table app_private.push_alerts_sent (
  user_id uuid not null references auth.users (id) on delete cascade,
  item_id uuid not null,
  threshold int not null check (threshold in (86400, 3600, 600)),
  ends_at timestamptz not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, item_id, threshold, ends_at),
  foreign key (user_id, item_id) references public.items (user_id, id) on delete cascade
);
create index push_alerts_sent_ends_idx on app_private.push_alerts_sent (ends_at);
alter table app_private.push_alerts_sent enable row level security;
revoke all on table app_private.push_alerts_sent from public, anon, authenticated, service_role;

-- The alert thresholds in seconds, largest first (R-38).
create function app_private.auction_alert_thresholds() returns int[]
language sql
immutable
set search_path = ''
as $$
  select array[86400, 3600, 600]
$$;

-- Whether an endpoint is an https URL of a browser push service: the Edge Function posts only there.
create function app_private.push_endpoint_ok(p text) returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(char_length(p) between 12 and 1024 and p !~ '[[:space:][:cntrl:]\\]'
    and substring(lower(p) from '^https://([a-z0-9.-]+)(?::443)?(?:[/?#]|$)')
      ~ '(^|\.)(fcm\.googleapis\.com|android\.googleapis\.com|push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com)$',
    false)
$$;

-- The due alerts at p_now with a late window of p_late (07 §5): for each live, not trashed, not archived auction
-- item with an effective end time and a status other than closed, and each threshold T: due when
-- ends_at - T <= p_now < ends_at, not yet in push_alerts_sent for (item, T, ends_at), and the window opened less
-- than p_late ago (a missed window is skipped, not sent late). One row per lot: threshold is the smallest due
-- one, covered every due one. as_of is when the end time was read; ranked says the lot has a plan tier.
create function app_private.auction_alerts_due_at(p_now timestamptz, p_late interval)
returns table (user_id uuid, item_id uuid, title text, threshold int, covered int[], ends_at timestamptz,
  as_of timestamptz, ranked boolean)
language sql
stable
set search_path = ''
as $$
  with lots as (
    select i.user_id, i.id as item_id, i.title,
      app_private.auction_effective(to_jsonb(a)) as eff,
      coalesce(a.last_refreshed_at, a.observed_at) as as_of
    from public.auction_details a
    join public.items i on i.user_id = a.user_id and i.id = a.id
    where i.type = 'auction' and i.deleted_at is null and i.purged_at is null and not coalesce(i.archived, false)
      and a.deleted_at is null
      and (a.observed_ends_at > p_now and a.observed_ends_at <= p_now + interval '25 hours'
           or a.user_overrides ? 'ends_at')
  ), timed as (
    select l.user_id, l.item_id, l.title, l.as_of, app_private.try_timestamptz(l.eff ->> 'ends_at') as ends_at
    from lots l
    where coalesce(l.eff ->> 'status', 'open') <> 'closed'
  ), due as (
    select t.*, s.threshold
    from timed t
    cross join unnest(app_private.auction_alert_thresholds()) as s(threshold)
    where t.ends_at is not null and p_now < t.ends_at
      and t.ends_at - make_interval(secs => s.threshold) <= p_now
      and p_now - (t.ends_at - make_interval(secs => s.threshold)) < p_late
      and not exists (
        select 1 from app_private.push_alerts_sent x
        where x.user_id = t.user_id and x.item_id = t.item_id and x.threshold = s.threshold and x.ends_at = t.ends_at)
  )
  select d.user_id, d.item_id, max(d.title), min(d.threshold), array_agg(d.threshold order by d.threshold),
    d.ends_at, max(d.as_of),
    exists (select 1 from public.plan_entries e
            where e.user_id = d.user_id and e.item_id = d.item_id and e.deleted_at is null and e.tier is not null)
  from due d
  group by d.user_id, d.item_id, d.ends_at
  order by d.user_id, d.ends_at, d.item_id
$$;

-- The due alerts at p_now (07 §5): a window missed by 15 minutes or more is skipped.
create function app_private.auction_alerts_due(p_now timestamptz default now())
returns table (user_id uuid, item_id uuid, title text, threshold int, covered int[], ends_at timestamptz,
  as_of timestamptz, ranked boolean)
language sql
stable
set search_path = ''
as $$
  select * from app_private.auction_alerts_due_at(p_now, interval '15 minutes')
$$;

-- Every minute (pg_cron saver-auction-alerts). Forgets sent alerts a week after their end; when an alert is due
-- for a live subscription, POSTs {} to auction-alerts with the shared-secret header. Returns the pg_net request
-- id, or null when nothing was posted (nothing due, or no URL or secret in Vault).
create function app_private.auction_alerts_dispatch(p_now timestamptz default now()) returns bigint
language plpgsql
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  delete from app_private.push_alerts_sent s where s.ends_at < p_now - interval '7 days';
  if not exists (
      select 1 from app_private.auction_alerts_due(p_now) d
      where exists (select 1 from app_private.push_subscriptions s
                    where s.user_id = d.user_id and s.disabled_at is null)) then
    return null;
  end if;
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'auction_alerts_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'auction_alerts_secret';
  if v_url is null or v_secret is null then
    raise log 'auction_alerts_dispatch: auction_alerts_url or auction_alerts_secret is not in Vault; nothing sent';
    return null;
  end if;
  return net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-auction-alerts-secret', v_secret),
    timeout_milliseconds := 30000);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Client RPCs (authenticated)
-- ---------------------------------------------------------------------------------------------

create function public.push_subscribe(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_gate jsonb;
  v_endpoint text;
  v_scope text;
  v_device uuid;
begin
  perform app_private.require_object(p);
  v_gate := app_private.protocol_check(p);
  if v_gate is not null then
    return v_gate;
  end if;
  v_endpoint := p ->> 'endpoint';
  v_scope := coalesce(p ->> 'scope', 'all');
  if not app_private.push_endpoint_ok(v_endpoint)
     or coalesce(p ->> 'p256dh', '') !~ '^[A-Za-z0-9_-]{80,100}={0,2}$'
     or coalesce(p ->> 'auth', '') !~ '^[A-Za-z0-9_-]{16,44}={0,2}$'
     or v_scope not in ('all', 'priority') then
    return jsonb_build_object('status', 'invalid',
      'detail', 'push_subscribe needs a push service endpoint, its p256dh and auth keys, and scope all or priority',
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  select d.id into v_device from public.devices d
  where d.id = app_private.try_uuid(p ->> 'device_id') and d.user_id = v_uid and d.deleted_at is null;
  insert into app_private.push_subscriptions as s (user_id, device_id, endpoint, p256dh, auth, scope)
  values (v_uid, v_device, v_endpoint, p ->> 'p256dh', p ->> 'auth', v_scope)
  on conflict (endpoint) do update set
    user_id = excluded.user_id, device_id = excluded.device_id, p256dh = excluded.p256dh, auth = excluded.auth,
    scope = excluded.scope, updated_at = now(), failures = 0, last_error = null, disabled_at = null;
  return jsonb_build_object('status', 'ok', 'scope', v_scope, 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

create function public.push_unsubscribe(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_gate jsonb;
  v_removed int;
begin
  perform app_private.require_object(p);
  v_gate := app_private.protocol_check(p);
  if v_gate is not null then
    return v_gate;
  end if;
  delete from app_private.push_subscriptions s where s.user_id = v_uid and s.endpoint = p ->> 'endpoint';
  get diagnostics v_removed = row_count;
  return jsonb_build_object('status', 'ok', 'removed', v_removed,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- auction-alerts RPCs (service_role)
-- ---------------------------------------------------------------------------------------------

create function public.auction_alerts_pending(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_now timestamptz;
  v_out jsonb;
begin
  perform app_private.require_object(p);
  v_now := coalesce(app_private.try_timestamptz(p ->> 'now'), now());
  with due as (
    select * from app_private.auction_alerts_due(v_now)
  ), subs as (
    select s.id, s.endpoint, s.p256dh, s.auth,
      (select jsonb_agg(jsonb_build_object('item_id', d.item_id, 'title', d.title, 'threshold', d.threshold,
                'covered', to_jsonb(d.covered), 'ends_at', app_private.iso_utc(d.ends_at),
                'as_of', app_private.iso_utc(d.as_of)) order by d.ends_at, d.item_id)
       from due d where d.user_id = s.user_id and (s.scope = 'all' or d.ranked)) as alerts
    from app_private.push_subscriptions s
    where s.disabled_at is null and exists (select 1 from due d where d.user_id = s.user_id)
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh,
           'auth', s.auth, 'alerts', s.alerts) order by s.id), '[]'::jsonb)
    into v_out
  from subs s where s.alerts is not null;
  return jsonb_build_object('subscriptions', v_out, 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

create function public.auction_alerts_record(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_r jsonb;
  v_a jsonb;
  v_sub app_private.push_subscriptions;
  v_status text;
  v_item uuid;
  v_ends timestamptz;
  v_t int;
  v_n int;
  v_recorded int := 0;
  v_disabled int := 0;
  v_failed int := 0;
begin
  perform app_private.require_object(p);
  if jsonb_typeof(p -> 'results') is distinct from 'array' then
    raise exception 'results must be an array' using errcode = '22023';
  end if;
  for v_r in select e from jsonb_array_elements(p -> 'results') e loop
    v_status := v_r ->> 'status';
    if jsonb_typeof(v_r) <> 'object' or v_status is null or v_status not in ('sent', 'gone', 'failed') then
      raise exception 'each result needs a status: sent, gone or failed' using errcode = '22023';
    end if;
    select * into v_sub from app_private.push_subscriptions s
    where s.id = app_private.try_uuid(v_r ->> 'subscription_id') for update;
    continue when not found;
    if v_status = 'sent' then
      update app_private.push_subscriptions s set last_ok_at = now(), failures = 0, last_error = null
      where s.id = v_sub.id;
      for v_a in select e from jsonb_array_elements(coalesce(v_r -> 'alerts', '[]')) e loop
        v_item := app_private.try_uuid(v_a ->> 'item_id');
        v_ends := app_private.try_timestamptz(v_a ->> 'ends_at');
        -- Only the subscription's user's own items.
        continue when v_item is null or v_ends is null or not exists (
          select 1 from public.items i where i.user_id = v_sub.user_id and i.id = v_item);
        for v_t in
          select (x #>> '{}')::int from jsonb_array_elements(
            case jsonb_typeof(v_a -> 'covered') when 'array' then v_a -> 'covered'
              else jsonb_build_array(v_a -> 'threshold') end) x
          where x #>> '{}' in ('86400', '3600', '600')
        loop
          insert into app_private.push_alerts_sent (user_id, item_id, threshold, ends_at)
          values (v_sub.user_id, v_item, v_t, v_ends)
          on conflict do nothing;
          get diagnostics v_n = row_count;
          v_recorded := v_recorded + v_n;
        end loop;
      end loop;
    elsif v_status = 'gone' then
      update app_private.push_subscriptions s set disabled_at = coalesce(s.disabled_at, now()),
        last_error = left(v_r ->> 'error', 500)
      where s.id = v_sub.id;
      v_disabled := v_disabled + 1;
    else
      update app_private.push_subscriptions s set failures = s.failures + 1,
        last_error = left(v_r ->> 'error', 500),
        disabled_at = case when s.failures + 1 >= 5 then coalesce(s.disabled_at, now()) else s.disabled_at end
      where s.id = v_sub.id;
      v_failed := v_failed + 1;
      if v_sub.failures + 1 >= 5 then
        v_disabled := v_disabled + 1;
      end if;
    end if;
  end loop;
  return jsonb_build_object('recorded', v_recorded, 'disabled', v_disabled, 'failed', v_failed);
end;
$$;

revoke all on function app_private.auction_alert_thresholds() from public, anon, authenticated, service_role;
revoke all on function app_private.push_endpoint_ok(text) from public, anon, authenticated, service_role;
revoke all on function app_private.auction_alerts_due_at(timestamptz, interval)
  from public, anon, authenticated, service_role;
revoke all on function app_private.auction_alerts_due(timestamptz) from public, anon, authenticated, service_role;
revoke all on function app_private.auction_alerts_dispatch(timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.push_subscribe(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.push_unsubscribe(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.auction_alerts_pending(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.auction_alerts_record(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.push_subscribe(jsonb) to authenticated;
grant execute on function public.push_unsubscribe(jsonb) to authenticated;
grant execute on function public.auction_alerts_pending(jsonb) to service_role;
grant execute on function public.auction_alerts_record(jsonb) to service_role;

-- cron.schedule with a job name replaces an entry of the same name, so a reset applies this file again cleanly.
select cron.schedule('saver-auction-alerts', '* * * * *', 'select app_private.auction_alerts_dispatch(now())');
