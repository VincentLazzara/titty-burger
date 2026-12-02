-- Auction tracker (WP-6.1, spec Rev 06 SHOP-10 / LIB-10, docs/dev-plan/02 "Tracker tables", ADR-0011):
-- tracked auctions and their lots, suggested attributes of library items, and the log of Claude calls with
-- a monthly cap. Lots are not items: a lot becomes an auction item only when the user saves it.
--
-- The catalog functions of 0005 (entity_spec, pull_entities), 0007 (map_fields) and 0009 (purge_item) are
-- renamed with their migration number and wrapped, so each later migration adds its entities in one place.

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

-- id = uuid_v5(NS_AUCTION, '<site>:<site_auction_id>') (tools/fixtures/uuid-namespaces.json), so two
-- devices that track one catalog write one row. "Remove from tracker" sets hidden; rows are never deleted.
create table public.auctions (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  site text not null check (site in ('hibid')),
  url text not null,
  site_auction_id text,
  house text,
  title text,
  observed_starts_at timestamptz,
  observed_ends_at timestamptz,
  observed_tz_assumed boolean,
  pickup_text text,
  pickup_at timestamptz,
  pickup_location text,
  pickup_lat double precision,
  pickup_lng double precision,
  lot_count int check (lot_count >= 0),
  last_pulled_at timestamptz,
  last_pull_error text,
  last_pulled_by uuid,
  hidden boolean not null default false,
  state text not null default 'open' check (state in ('open', 'closed', 'archived')),
  archived_at timestamptz,
  unique (user_id, id),
  foreign key (user_id, last_pulled_by) references public.devices (user_id, id)
);
create index auctions_user_seq_idx on public.auctions (user_id, seq);

-- id = uuid_v5(NS_AUCTION_LOT, '<auction_id>:<site_lot_id, else lot_number>').
create table public.auction_lots (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  auction_id uuid not null,
  lot_number text not null,
  site_lot_id text,
  url text,
  title text,
  description text,
  image_urls jsonb check (jsonb_typeof(image_urls) = 'array'),
  site_category text,
  estimate_low numeric(14, 2),
  estimate_high numeric(14, 2),
  currency text,
  observed_current_bid numeric(14, 2),
  observed_starting_bid numeric(14, 2),
  observed_bid_count int,
  observed_ends_at timestamptz,
  observed_status text check (observed_status in ('open', 'closing', 'closed', 'removed', 'unknown')),
  observed_at timestamptz,
  final_bid numeric(14, 2),
  attributes jsonb check (jsonb_typeof(attributes) = 'object'),
  user_overrides jsonb check (jsonb_typeof(user_overrides) = 'object'),
  user_flags jsonb check (jsonb_typeof(user_flags) = 'object'),
  item_id uuid,
  unique (user_id, id),
  foreign key (user_id, auction_id) references public.auctions (user_id, id),
  foreign key (user_id, item_id) references public.items (user_id, id)
);
create index auction_lots_user_seq_idx on public.auction_lots (user_id, seq);
create index auction_lots_auction_idx on public.auction_lots (user_id, auction_id);
create index auction_lots_item_idx on public.auction_lots (user_id, item_id) where item_id is not null;

-- id = item_id. attributes: AI suggestions (LIB-10); user_overrides: the user's values, same keys.
create table public.item_attributes (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  attributes jsonb check (jsonb_typeof(attributes) = 'object'),
  user_overrides jsonb check (jsonb_typeof(user_overrides) = 'object'),
  unique (user_id, id),
  foreign key (user_id, id) references public.items (user_id, id)
);
create index item_attributes_user_seq_idx on public.item_attributes (user_id, seq);

-- One row per Claude call, written by assistant_log as actor system; pulled read-only.
create table public.assistant_calls (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  mode text not null check (mode in ('tag', 'research', 'chat')),
  model text not null,
  input_tokens int not null check (input_tokens >= 0),
  output_tokens int not null check (output_tokens >= 0),
  cost_usd numeric(10, 4) not null check (cost_usd >= 0),
  target_kind text check (target_kind in ('item', 'lot', 'auction', 'global')),
  target_id uuid,
  at timestamptz not null,
  unique (user_id, id)
);
create index assistant_calls_user_seq_idx on public.assistant_calls (user_id, seq);
create index assistant_calls_user_at_idx on public.assistant_calls (user_id, at);

alter table public.auction_details add column pickup_text text;

alter table app_private.change_log drop constraint change_log_entity_check;
alter table app_private.change_log add constraint change_log_entity_check check (entity in (
  'items', 'assets', 'collections', 'item_collections', 'item_tags', 'tag_rules', 'note_revisions',
  'item_links', 'product_details', 'auction_details', 'price_observations', 'reminders',
  'reminder_deliveries', 'reading_content', 'transcripts', 'devices', 'user_settings',
  'reminder_schedule_state', 'auctions', 'auction_lots', 'item_attributes', 'assistant_calls'));

-- RLS and grants as in 0002.
alter table public.auctions enable row level security;
revoke all on table public.auctions from public, anon, authenticated;
grant select on table public.auctions to authenticated;
create policy auctions_select_own on public.auctions
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.auction_lots enable row level security;
revoke all on table public.auction_lots from public, anon, authenticated;
grant select on table public.auction_lots to authenticated;
create policy auction_lots_select_own on public.auction_lots
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.item_attributes enable row level security;
revoke all on table public.item_attributes from public, anon, authenticated;
grant select on table public.item_attributes to authenticated;
create policy item_attributes_select_own on public.item_attributes
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.assistant_calls enable row level security;
revoke all on table public.assistant_calls from public, anon, authenticated;
grant select on table public.assistant_calls to authenticated;
create policy assistant_calls_select_own on public.assistant_calls
  for select to authenticated using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Entity catalog, pull order, map fields
-- ---------------------------------------------------------------------------------------------

alter function app_private.entity_spec(text) rename to entity_spec_0005;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'auctions' then '{
      "create": ["site", "url", "site_auction_id"],
      "write": ["house", "title", "observed_starts_at", "observed_ends_at", "observed_tz_assumed", "pickup_text",
                "pickup_at", "pickup_location", "pickup_lat", "pickup_lng", "lot_count", "last_pulled_at",
                "last_pull_error", "last_pulled_by", "hidden"],
      "refs": {"last_pulled_by": "devices"}, "delete": false}'::jsonb
    when 'auction_lots' then '{
      "create": ["auction_id", "lot_number", "site_lot_id"],
      "write": ["url", "title", "description", "image_urls", "site_category", "estimate_low", "estimate_high",
                "currency", "observed_current_bid", "observed_starting_bid", "observed_bid_count",
                "observed_ends_at", "observed_status", "observed_at", "attributes", "user_overrides",
                "user_flags", "item_id"],
      "refs": {"auction_id": "auctions", "item_id": "items"}, "delete": false}'::jsonb
    when 'item_attributes' then '{
      "create": [], "write": ["attributes", "user_overrides"], "item": "id", "delete": false}'::jsonb
    when 'assistant_calls' then '{"client": false, "delete": false}'::jsonb
    when 'auction_details' then jsonb_set(app_private.entity_spec_0005(p_entity), '{write}',
      (app_private.entity_spec_0005(p_entity) -> 'write') || '["pickup_text"]'::jsonb)
    else app_private.entity_spec_0005(p_entity)
  end
$$;

alter function app_private.pull_entities() rename to pull_entities_0005;

-- Parents before children: auction_lots after auctions and items.
create function app_private.pull_entities() returns text[]
language sql
immutable
set search_path = ''
as $$
  select app_private.pull_entities_0005() || array['auctions', 'auction_lots', 'item_attributes', 'assistant_calls']
$$;

alter function app_private.map_fields(text) rename to map_fields_0007;

create function app_private.map_fields(p_entity text) returns text[]
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'auction_lots' then array['attributes', 'user_overrides', 'user_flags']
    when 'item_attributes' then array['attributes', 'user_overrides']
    else app_private.map_fields_0007(p_entity)
  end
$$;

-- 02 §13: protocol 2 adds the tracker entities. Protocol 1 clients keep working and ignore them.
create or replace function app_private.protocol_range() returns int[]
language sql
immutable
set search_path = ''
as $$
  select array[1, 2]
$$;

-- ---------------------------------------------------------------------------------------------
-- Purge
-- ---------------------------------------------------------------------------------------------

alter function app_private.purge_item(uuid, uuid, text) rename to purge_item_0009;

-- A purged item's suggested attributes go; a lot saved as that item forgets it, so it can be saved again.
-- The item's tombstone (purge_item_0009) still takes the highest seq.
create function app_private.purge_item(p_uid uuid, p_item_id uuid, p_actor text) returns bigint
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
  v_res jsonb;
begin
  perform app_private.purge_rows(p_uid, 'item_attributes', array[p_item_id], p_actor);
  for v_id in
    select l.id from public.auction_lots l where l.user_id = p_uid and l.item_id = p_item_id order by l.id
  loop
    v_res := app_private.apply_change(p_uid, 'auction_lots', v_id, 'upsert',
      jsonb_build_object('fields', jsonb_build_object('item_id', null)), 'system');
  end loop;
  return app_private.purge_item_0009(p_uid, p_item_id, p_actor);
end;
$$;

-- The tables purge_account_rows empties, children first. Later migrations replace this list only.
create function app_private.account_tables() returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'assistant_calls', 'item_attributes', 'auction_lots', 'auctions',
    'reminder_deliveries', 'reminder_schedule_state', 'reminders', 'price_observations', 'reading_content',
    'transcripts', 'item_links', 'item_tags', 'item_collections', 'note_revisions', 'product_details',
    'auction_details', 'user_settings', 'assets', 'tag_rules', 'collections', 'items', 'devices']
$$;

-- Redefined from 0011: the table list comes from account_tables().
create or replace function public.purge_account_rows(p jsonb) returns jsonb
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
  foreach v_table in array app_private.account_tables() loop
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

-- ---------------------------------------------------------------------------------------------
-- assistant_log (ADR-0011 cost guard)
-- p: {protocol_version, peek, mode, model, input_tokens, output_tokens, cost_usd, target_kind, target_id}
-- returns: {status: ok | invalid, month_usd, cap_usd, call_id, upgrade_required, server_time}
--   peek: true returns this calendar month's (UTC) spend and the cap without writing. Otherwise one
--   assistant_calls row is written as actor system and month_usd includes it. The Edge Functions call it
--   with the user's JWT before (peek) and after each Claude call; it guards the user's own budget.
-- ---------------------------------------------------------------------------------------------

-- The monthly cap in USD. WP-7.1 reads assistant_profile.monthly_budget_usd.
create function app_private.assistant_cap_usd(p_uid uuid) returns numeric
language sql
stable
set search_path = ''
as $$
  select 20.00::numeric
$$;

create function app_private.assistant_month_usd(p_uid uuid, p_now timestamptz) returns numeric
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(c.cost_usd), 0) from public.assistant_calls c
  where c.user_id = p_uid and c.at >= date_trunc('month', p_now at time zone 'UTC') at time zone 'UTC'
$$;

create function public.assistant_log(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_upgrade jsonb;
  v_id uuid;
  v_res jsonb;
  v_fields jsonb;
begin
  perform app_private.require_object(p);
  v_upgrade := app_private.protocol_check(p);
  if v_upgrade is not null then
    return v_upgrade;
  end if;
  if coalesce((p ->> 'peek')::boolean, false) then
    return jsonb_build_object('status', 'ok', 'month_usd', app_private.assistant_month_usd(v_uid, now()),
      'cap_usd', app_private.assistant_cap_usd(v_uid), 'upgrade_required', false,
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;

  perform app_private.lock_user(v_uid);
  v_upgrade := app_private.deletion_gate(v_uid);
  if v_upgrade is not null then
    return v_upgrade;
  end if;
  v_id := app_private.uuid_v7();
  v_fields := jsonb_build_object(
    'mode', p -> 'mode', 'model', p -> 'model', 'input_tokens', coalesce(p -> 'input_tokens', '0'),
    'output_tokens', coalesce(p -> 'output_tokens', '0'), 'cost_usd', coalesce(p -> 'cost_usd', '0'),
    'target_kind', p -> 'target_kind', 'target_id', p -> 'target_id', 'at', to_jsonb(now()));
  v_res := app_private.apply_change(v_uid, 'assistant_calls', v_id, 'upsert',
    jsonb_build_object('fields', v_fields), 'system');
  if v_res ->> 'status' <> 'applied' then
    return (v_res - 'changed') || jsonb_build_object('upgrade_required', false,
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  perform app_private.broadcast(v_uid, (v_res ->> 'seq')::bigint);
  return jsonb_build_object('status', 'ok', 'call_id', v_id, 'month_usd', app_private.assistant_month_usd(v_uid, now()),
    'cap_usd', app_private.assistant_cap_usd(v_uid), 'upgrade_required', false,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- archive_auctions (hourly) and prune_archived_lots (nightly), 02 §9
-- ---------------------------------------------------------------------------------------------

-- An auction whose end has passed is closed; 24 h after the end it is archived and each lot with a bid
-- gets final_bid (the last observed bid). Hidden auctions follow the same rule.
create function app_private.archive_auctions_user(p_uid uuid, p_now timestamptz) returns int
language plpgsql
set search_path = ''
as $$
declare
  v_auction record;
  v_lot record;
  v_state text;
  v_res jsonb;
  v_count int := 0;
begin
  perform app_private.lock_user(p_uid);
  for v_auction in
    select a.id, a.state, a.observed_ends_at from public.auctions a
    where a.user_id = p_uid and a.deleted_at is null and a.state <> 'archived' and a.observed_ends_at <= p_now
    order by a.id
  loop
    v_state := case when v_auction.observed_ends_at + interval '24 hours' <= p_now then 'archived' else 'closed' end;
    continue when v_state = v_auction.state;
    if v_state = 'archived' then
      for v_lot in
        select l.id, l.observed_current_bid from public.auction_lots l
        where l.user_id = p_uid and l.auction_id = v_auction.id and l.final_bid is null
          and l.observed_current_bid is not null and coalesce(l.observed_bid_count, 1) > 0
          and coalesce(l.observed_status, 'unknown') <> 'removed'
        order by l.id
      loop
        v_res := app_private.apply_change(p_uid, 'auction_lots', v_lot.id, 'upsert',
          jsonb_build_object('fields', jsonb_build_object('final_bid', v_lot.observed_current_bid)), 'cron');
      end loop;
    end if;
    v_res := app_private.apply_change(p_uid, 'auctions', v_auction.id, 'upsert',
      jsonb_build_object('fields', jsonb_build_object('state', v_state,
        'archived_at', case when v_state = 'archived' then p_now end)), 'cron');
    if v_res ->> 'status' <> 'applied' then
      raise exception 'archive_auctions: auction % not updated: %', v_auction.id, v_res;
    end if;
    v_count := v_count + 1;
  end loop;
  if v_count > 0 then
    perform app_private.broadcast_latest(p_uid);
  end if;
  return v_count;
end;
$$;

create procedure app_private.archive_auctions(p_now timestamptz default now(), p_commit boolean default true)
language plpgsql
as $$
declare
  v_uid uuid;
begin
  for v_uid in
    select distinct a.user_id from public.auctions a
    where a.deleted_at is null and a.state <> 'archived' and a.observed_ends_at <= p_now
  loop
    perform app_private.archive_auctions_user(v_uid, p_now);
    if p_commit then
      commit;
    end if;
  end loop;
end;
$$;

-- 30 days after an auction is archived its lots keep only what comparisons need: the description goes and
-- only the first image URL stays.
create function app_private.prune_archived_lots_user(p_uid uuid, p_now timestamptz) returns int
language plpgsql
set search_path = ''
as $$
declare
  v_lot record;
  v_res jsonb;
  v_count int := 0;
begin
  perform app_private.lock_user(p_uid);
  for v_lot in
    select l.id, l.image_urls from public.auction_lots l
    join public.auctions a on a.user_id = l.user_id and a.id = l.auction_id
    where l.user_id = p_uid and a.state = 'archived' and a.archived_at < p_now - interval '30 days'
      and (l.description is not null or jsonb_array_length(coalesce(l.image_urls, '[]')) > 1)
    order by l.id
  loop
    v_res := app_private.apply_change(p_uid, 'auction_lots', v_lot.id, 'upsert',
      jsonb_build_object('fields', jsonb_build_object('description', null,
        'image_urls', case when v_lot.image_urls is null then null
                           else jsonb_path_query_array(v_lot.image_urls, '$[0]') end)), 'cron');
    v_count := v_count + 1;
  end loop;
  if v_count > 0 then
    perform app_private.broadcast_latest(p_uid);
  end if;
  return v_count;
end;
$$;

create procedure app_private.prune_archived_lots(p_now timestamptz default now(), p_commit boolean default true)
language plpgsql
as $$
declare
  v_uid uuid;
begin
  for v_uid in
    select distinct a.user_id from public.auctions a
    where a.state = 'archived' and a.archived_at < p_now - interval '30 days'
  loop
    perform app_private.prune_archived_lots_user(v_uid, p_now);
    if p_commit then
      commit;
    end if;
  end loop;
end;
$$;

revoke all on function app_private.entity_spec_0005(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
revoke all on function app_private.pull_entities_0005() from public, anon, authenticated, service_role;
revoke all on function app_private.pull_entities() from public, anon, authenticated, service_role;
revoke all on function app_private.map_fields_0007(text) from public, anon, authenticated, service_role;
revoke all on function app_private.map_fields(text) from public, anon, authenticated, service_role;
revoke all on function app_private.purge_item_0009(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.purge_item(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.account_tables() from public, anon, authenticated, service_role;
revoke all on function app_private.assistant_cap_usd(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.assistant_month_usd(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app_private.archive_auctions_user(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app_private.prune_archived_lots_user(uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on procedure app_private.archive_auctions(timestamptz, boolean) from public, anon, authenticated, service_role;
revoke all on procedure app_private.prune_archived_lots(timestamptz, boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.assistant_log(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.assistant_log(jsonb) to authenticated;

select cron.schedule('saver-archive-auctions', '5 * * * *', 'call app_private.archive_auctions(now())');
select cron.schedule('saver-prune-archived-lots', '30 3 * * *', 'call app_private.prune_archived_lots(now())');
