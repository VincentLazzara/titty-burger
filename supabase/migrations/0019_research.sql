-- Research reports, the priority list and the assistant's write path (WP-7.1, spec Rev 06 SHOP-11 / 12 / 14,
-- docs/dev-plan/02 "Research and plan tables", ADR-0011).
--
-- Tables: research_reports, plan_entries, assistant_profile, past_purchases; items.budget and budget_currency.
-- Actor 'assistant': apply_change (0005) is wrapped. An assistant change applies as a server actor (server
-- versions, which win) and its change_log entries name 'assistant'. Server actors bypass entity_spec's field
-- lists, so assistant_apply (below) is the gate with its own allow-list.
-- Client RPCs: assistant_context (read-only rows for a prompt) and assistant_apply (assistant writes).

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

create table public.research_reports (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  target_kind text not null check (target_kind in ('item', 'lot')),
  item_id uuid,
  lot_id uuid,
  kind text not null check (kind in ('used', 'new', 'essential')),
  effort text not null check (effort in ('quick', 'deep')),
  status text not null default 'running' check (status in ('running', 'done', 'failed')),
  error text,
  label text,
  scores jsonb check (jsonb_typeof(scores) = 'array'),
  summary text,
  body_md text,
  est_value_low numeric(14, 2),
  est_value_high numeric(14, 2),
  suggested_max_bid numeric(14, 2),
  currency text,
  sources jsonb check (jsonb_typeof(sources) = 'array'),
  model text,
  input_tokens int,
  output_tokens int,
  cost_usd numeric(8, 4),
  unique (user_id, id),
  constraint research_reports_target_check check (
    (target_kind = 'item' and item_id is not null and lot_id is null)
    or (target_kind = 'lot' and lot_id is not null and item_id is null)),
  foreign key (user_id, item_id) references public.items (user_id, id),
  foreign key (user_id, lot_id) references public.auction_lots (user_id, id)
);
create index research_reports_user_seq_idx on public.research_reports (user_id, seq);
create index research_reports_item_idx on public.research_reports (user_id, item_id) where item_id is not null;
create index research_reports_lot_idx on public.research_reports (user_id, lot_id) where lot_id is not null;

-- id = uuid_v5(NS_PLAN_ENTRY, '<item|lot>:<target id>'): one entry per target on every device. "Remove from
-- the list" sets tier to null; rows are never deleted.
create table public.plan_entries (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  target_kind text not null check (target_kind in ('item', 'lot')),
  item_id uuid,
  lot_id uuid,
  tier text check (tier in ('S', 'A', 'B', 'C')),
  sort_key text collate "C",
  min_bid numeric(14, 2),
  max_bid numeric(14, 2),
  currency text,
  note text,
  set_by text not null default 'user' check (set_by in ('user', 'assistant')),
  unique (user_id, id),
  constraint plan_entries_target_check check (
    (target_kind = 'item' and item_id is not null and lot_id is null)
    or (target_kind = 'lot' and lot_id is not null and item_id is null)),
  foreign key (user_id, item_id) references public.items (user_id, id),
  foreign key (user_id, lot_id) references public.auction_lots (user_id, id)
);
create index plan_entries_user_seq_idx on public.plan_entries (user_id, seq);

-- One row per user, id = user_id.
create table public.assistant_profile (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  profile_md text,
  memory_md text,
  monthly_budget_usd numeric(8, 2) not null default 20 check (monthly_budget_usd >= 0),
  unique (user_id, id),
  constraint assistant_profile_id_check check (id = user_id)
);
create index assistant_profile_user_seq_idx on public.assistant_profile (user_id, seq);

create table public.past_purchases (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  title text not null,
  category text,
  house text,
  price_paid numeric(14, 2),
  currency text,
  bought_at date,
  verdict text not null default 'neutral' check (verdict in ('glad', 'regret', 'neutral')),
  note text,
  item_id uuid,
  unique (user_id, id),
  foreign key (user_id, item_id) references public.items (user_id, id)
);
create index past_purchases_user_seq_idx on public.past_purchases (user_id, seq);

alter table public.items add column budget numeric(14, 2) check (budget >= 0);
alter table public.items add column budget_currency text;

alter table app_private.change_log drop constraint change_log_entity_check;
alter table app_private.change_log add constraint change_log_entity_check check (entity in (
  'items', 'assets', 'collections', 'item_collections', 'item_tags', 'tag_rules', 'note_revisions',
  'item_links', 'product_details', 'auction_details', 'price_observations', 'reminders',
  'reminder_deliveries', 'reading_content', 'transcripts', 'devices', 'user_settings',
  'reminder_schedule_state', 'auctions', 'auction_lots', 'item_attributes', 'assistant_calls',
  'research_reports', 'plan_entries', 'assistant_profile', 'past_purchases'));
alter table app_private.change_log drop constraint change_log_actor_check;
alter table app_private.change_log add constraint change_log_actor_check
  check (actor ~ '^(device:[0-9A-Fa-f-]{36}|worker|cron|system|assistant)$');

alter table public.research_reports enable row level security;
revoke all on table public.research_reports from public, anon, authenticated;
grant select on table public.research_reports to authenticated;
create policy research_reports_select_own on public.research_reports
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.plan_entries enable row level security;
revoke all on table public.plan_entries from public, anon, authenticated;
grant select on table public.plan_entries to authenticated;
create policy plan_entries_select_own on public.plan_entries
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.assistant_profile enable row level security;
revoke all on table public.assistant_profile from public, anon, authenticated;
grant select on table public.assistant_profile to authenticated;
create policy assistant_profile_select_own on public.assistant_profile
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.past_purchases enable row level security;
revoke all on table public.past_purchases from public, anon, authenticated;
grant select on table public.past_purchases to authenticated;
create policy past_purchases_select_own on public.past_purchases
  for select to authenticated using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Entity catalog, pull order
-- ---------------------------------------------------------------------------------------------

alter function app_private.entity_spec(text) rename to entity_spec_0018;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'research_reports' then '{
      "create": ["target_kind", "item_id", "lot_id", "kind", "effort"],
      "write": ["status", "error", "label", "scores", "summary", "body_md", "est_value_low", "est_value_high",
                "suggested_max_bid", "currency", "sources", "model", "input_tokens", "output_tokens", "cost_usd"],
      "refs": {"item_id": "items", "lot_id": "auction_lots"}, "item": "item_id", "delete": false}'::jsonb
    when 'plan_entries' then '{
      "create": ["target_kind", "item_id", "lot_id"],
      "write": ["tier", "sort_key", "min_bid", "max_bid", "currency", "note", "set_by"],
      "refs": {"item_id": "items", "lot_id": "auction_lots"}, "item": "item_id", "delete": false}'::jsonb
    when 'assistant_profile' then '{
      "create": [], "write": ["profile_md", "memory_md", "monthly_budget_usd"], "delete": false}'::jsonb
    when 'past_purchases' then '{
      "create": [],
      "write": ["title", "category", "house", "price_paid", "currency", "bought_at", "verdict", "note", "item_id"],
      "refs": {"item_id": "items"}, "delete": true}'::jsonb
    when 'items' then jsonb_set(app_private.entity_spec_0018(p_entity), '{write}',
      (app_private.entity_spec_0018(p_entity) -> 'write') || '["budget", "budget_currency"]'::jsonb)
    else app_private.entity_spec_0018(p_entity)
  end
$$;

alter function app_private.pull_entities() rename to pull_entities_0018;

create function app_private.pull_entities() returns text[]
language sql
immutable
set search_path = ''
as $$
  select app_private.pull_entities_0018()
    || array['research_reports', 'plan_entries', 'assistant_profile', 'past_purchases']
$$;

-- ---------------------------------------------------------------------------------------------
-- Actor assistant
-- ---------------------------------------------------------------------------------------------

alter function app_private.apply_change(uuid, text, uuid, text, jsonb, text) rename to apply_change_0005;

-- 'assistant' applies as a server actor (server versions; after_change skips system writes) and its
-- change_log entries, side effects included, name 'assistant'. Every other actor goes to apply_change_0005.
create function app_private.apply_change(
  p_uid uuid, p_entity text, p_id uuid, p_op text, p_payload jsonb, p_actor text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before bigint;
  v_res jsonb;
begin
  if p_actor is distinct from 'assistant' then
    return app_private.apply_change_0005(p_uid, p_entity, p_id, p_op, p_payload, p_actor);
  end if;
  v_before := (app_private.lock_user(p_uid)).next_seq;
  v_res := app_private.apply_change_0005(p_uid, p_entity, p_id, p_op, p_payload, 'system');
  update app_private.change_log l set actor = 'assistant'
  where l.user_id = p_uid and l.seq >= v_before and l.actor = 'system';
  return v_res;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Purge, account purge, cap
-- ---------------------------------------------------------------------------------------------

alter function app_private.purge_item(uuid, uuid, text) rename to purge_item_0018;

-- A purged item's reports and plan entry go; a past purchase forgets the item.
create function app_private.purge_item(p_uid uuid, p_item_id uuid, p_actor text) returns bigint
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
  v_res jsonb;
begin
  perform app_private.purge_rows(p_uid, 'research_reports', array(
    select r.id from public.research_reports r where r.user_id = p_uid and r.item_id = p_item_id), p_actor);
  perform app_private.purge_rows(p_uid, 'plan_entries', array(
    select e.id from public.plan_entries e where e.user_id = p_uid and e.item_id = p_item_id), p_actor);
  for v_id in
    select pp.id from public.past_purchases pp where pp.user_id = p_uid and pp.item_id = p_item_id order by pp.id
  loop
    v_res := app_private.apply_change(p_uid, 'past_purchases', v_id, 'upsert',
      jsonb_build_object('fields', jsonb_build_object('item_id', null)), 'system');
  end loop;
  return app_private.purge_item_0018(p_uid, p_item_id, p_actor);
end;
$$;

create or replace function app_private.account_tables() returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'plan_entries', 'research_reports', 'past_purchases', 'assistant_profile',
    'assistant_calls', 'item_attributes', 'auction_lots', 'auctions',
    'reminder_deliveries', 'reminder_schedule_state', 'reminders', 'price_observations', 'reading_content',
    'transcripts', 'item_links', 'item_tags', 'item_collections', 'note_revisions', 'product_details',
    'auction_details', 'user_settings', 'assets', 'tag_rules', 'collections', 'items', 'devices']
$$;

-- The user's monthly cap, 20 USD until they set one.
create or replace function app_private.assistant_cap_usd(p_uid uuid) returns numeric
language sql
stable
set search_path = ''
as $$
  select coalesce(
    (select p.monthly_budget_usd from public.assistant_profile p where p.user_id = p_uid and p.deleted_at is null),
    20.00::numeric)
$$;

-- ---------------------------------------------------------------------------------------------
-- assistant_apply
-- p: {protocol_version, changes: [{client_change_id, entity, id, op: upsert, fields}]}
-- returns: {acks: [{client_change_id, status, seq} | {client_change_id, status, field, detail}],
--           upgrade_required, server_time}
-- The assistant's writes (research results, plan changes from chat, attributes, memory). Each field must be
-- in the entity's assistant allow-list, else forbidden_field and nothing of that change is written. Receipts
-- as in sync_push: a replay answers already_applied. plan_entries.set_by is always 'assistant'.
-- ---------------------------------------------------------------------------------------------

create function app_private.assistant_fields(p_entity text) returns text[]
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'plan_entries' then array['target_kind', 'item_id', 'lot_id', 'tier', 'sort_key', 'min_bid', 'max_bid',
                                   'currency', 'note', 'set_by']
    when 'items' then array['budget', 'budget_currency']
    when 'auction_lots' then array['user_flags', 'attributes']
    when 'item_attributes' then array['attributes']
    when 'research_reports' then array['target_kind', 'item_id', 'lot_id', 'kind', 'effort', 'status', 'error',
                                       'label', 'scores', 'summary', 'body_md', 'est_value_low', 'est_value_high',
                                       'suggested_max_bid', 'currency', 'sources', 'model', 'input_tokens',
                                       'output_tokens', 'cost_usd']
    when 'assistant_profile' then array['memory_md']
    else '{}'::text[]
  end
$$;

create function public.assistant_apply(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_upgrade jsonb;
  v_change jsonb;
  v_ccid uuid;
  v_id uuid;
  v_entity text;
  v_fields jsonb;
  v_key text;
  v_allowed text[];
  v_receipt_seq bigint;
  v_res jsonb;
  v_acks jsonb := '[]';
  v_changed boolean := false;
begin
  perform app_private.require_object(p);
  v_upgrade := app_private.protocol_check(p);
  if v_upgrade is not null then
    return v_upgrade || jsonb_build_object('acks', '[]'::jsonb);
  end if;
  if jsonb_typeof(p -> 'changes') is distinct from 'array' then
    raise exception 'changes must be an array' using errcode = '22023';
  end if;
  perform app_private.lock_user(v_uid);
  v_upgrade := app_private.deletion_gate(v_uid);
  if v_upgrade is not null then
    return v_upgrade || jsonb_build_object('acks', '[]'::jsonb);
  end if;

  for v_change in select e from jsonb_array_elements(p -> 'changes') with ordinality as t(e, n) order by n loop
    v_ccid := app_private.try_uuid(v_change ->> 'client_change_id');
    if v_ccid is null then
      raise exception 'every change needs a client_change_id uuid' using errcode = '22023';
    end if;
    select r.seq into v_receipt_seq from app_private.change_receipts r
    where r.user_id = v_uid and r.client_change_id = v_ccid;
    if found then
      v_acks := v_acks || jsonb_build_object('client_change_id', v_ccid, 'status', 'already_applied',
        'seq', v_receipt_seq);
      continue;
    end if;
    v_entity := v_change ->> 'entity';
    v_id := app_private.try_uuid(v_change ->> 'id');
    v_fields := coalesce(v_change -> 'fields', '{}');
    v_allowed := app_private.assistant_fields(v_entity);
    v_res := null;
    if v_change ->> 'op' is distinct from 'upsert' or v_id is null or jsonb_typeof(v_fields) <> 'object'
       or cardinality(v_allowed) = 0 then
      v_res := jsonb_build_object('status', 'invalid', 'detail', 'the assistant writes upserts of its entities only');
    else
      for v_key in select jsonb_object_keys(v_fields) loop
        if not v_key = any(v_allowed) then
          v_res := jsonb_build_object('status', 'forbidden_field', 'field', v_key);
          exit;
        end if;
      end loop;
    end if;
    if v_res is null then
      if v_entity = 'plan_entries' then
        v_fields := v_fields || '{"set_by": "assistant"}'::jsonb;
      elsif v_entity = 'assistant_profile' and v_id <> v_uid then
        v_res := jsonb_build_object('status', 'forbidden_reference', 'field', 'id');
      end if;
    end if;
    if v_res is null then
      v_res := app_private.apply_change(v_uid, v_entity, v_id, 'upsert', jsonb_build_object('fields', v_fields),
        'assistant');
    end if;
    if v_res ->> 'status' = 'applied' then
      insert into app_private.change_receipts (user_id, client_change_id, seq, status)
      values (v_uid, v_ccid, (v_res ->> 'seq')::bigint, 'applied');
      v_changed := v_changed or coalesce((v_res ->> 'changed')::boolean, false);
    end if;
    v_acks := v_acks || (jsonb_build_object('client_change_id', v_ccid) || (v_res - 'changed'));
  end loop;

  if v_changed then
    perform app_private.broadcast_latest(v_uid);
  end if;
  return jsonb_build_object('acks', v_acks, 'upgrade_required', false,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- assistant_context
-- p: {protocol_version, scope: item | lot | auction | global, item_id | lot_id | auction_id, limit}
-- returns: {target, auction, lots, attributes, report, plan_entry, similar_items, sold_comps, profile,
--           past_purchases, plan, upgrade_required, server_time}
-- The caller's rows a prompt needs, read-only: the target with its auction, its effective category, the
-- newest report, its plan entry; library items of the same category; archived lots of the same category
-- with a final bid (local sold comparisons); the profile; past purchases; the live plan. An id of another
-- user gives target null.
-- ---------------------------------------------------------------------------------------------

create function app_private.effective_category(p_attributes jsonb, p_overrides jsonb) returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(lower(coalesce(nullif(p_overrides ->> 'category', ''), p_attributes ->> 'category')), '')
$$;

create function public.assistant_context(p jsonb) returns jsonb
language plpgsql
security definer
stable
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_upgrade jsonb;
  v_scope text;
  v_limit int;
  v_target jsonb;
  v_auction jsonb;
  v_lots jsonb;
  v_attributes jsonb;
  v_category text;
  v_report jsonb;
  v_plan_entry jsonb;
  v_id uuid;
  v_auction_id uuid;
begin
  perform app_private.require_object(p);
  v_upgrade := app_private.protocol_check(p);
  if v_upgrade is not null then
    return v_upgrade;
  end if;
  v_scope := p ->> 'scope';
  if v_scope is null or v_scope not in ('item', 'lot', 'auction', 'global') then
    raise exception 'scope must be item, lot, auction or global' using errcode = '22023';
  end if;
  v_limit := least(greatest(coalesce(app_private.int_param(p, 'limit'), 20), 1), 100);

  if v_scope = 'item' then
    v_id := app_private.try_uuid(p ->> 'item_id');
    select jsonb_build_object('kind', 'item', 'item', app_private.row_json('items', to_jsonb(i)),
             'product', to_jsonb(pd), 'auction_details', to_jsonb(ad) - 'raw_snapshot')
      into v_target
    from public.items i
    left join public.product_details pd on pd.user_id = i.user_id and pd.id = i.id
    left join public.auction_details ad on ad.user_id = i.user_id and ad.id = i.id
    where i.user_id = v_uid and i.id = v_id and i.purged_at is null;
    select coalesce(a.attributes, '{}') || coalesce(a.user_overrides, '{}'),
           app_private.effective_category(a.attributes, a.user_overrides)
      into v_attributes, v_category
    from public.item_attributes a where a.user_id = v_uid and a.id = v_id and a.deleted_at is null;
    select to_jsonb(r) into v_report from public.research_reports r
    where r.user_id = v_uid and r.item_id = v_id and r.deleted_at is null order by r.created_at desc limit 1;
    select to_jsonb(e) into v_plan_entry from public.plan_entries e
    where e.user_id = v_uid and e.item_id = v_id and e.deleted_at is null;
  elsif v_scope = 'lot' then
    v_id := app_private.try_uuid(p ->> 'lot_id');
    select jsonb_build_object('kind', 'lot', 'lot', to_jsonb(l)), l.auction_id,
           coalesce(l.attributes, '{}') || coalesce(l.user_overrides, '{}'),
           app_private.effective_category(l.attributes, l.user_overrides)
      into v_target, v_auction_id, v_attributes, v_category
    from public.auction_lots l where l.user_id = v_uid and l.id = v_id;
    select to_jsonb(r) into v_report from public.research_reports r
    where r.user_id = v_uid and r.lot_id = v_id and r.deleted_at is null order by r.created_at desc limit 1;
    select to_jsonb(e) into v_plan_entry from public.plan_entries e
    where e.user_id = v_uid and e.lot_id = v_id and e.deleted_at is null;
  elsif v_scope = 'auction' then
    v_auction_id := app_private.try_uuid(p ->> 'auction_id');
    select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'lot_number', l.lot_number, 'title', l.title,
             'observed_current_bid', l.observed_current_bid, 'observed_ends_at', l.observed_ends_at,
             'category', app_private.effective_category(l.attributes, l.user_overrides),
             'junk', coalesce((l.user_flags ->> 'junk')::boolean, (l.attributes ->> 'junk')::boolean, false),
             'starred', coalesce((l.user_flags ->> 'starred')::boolean, false))
           order by l.lot_number) filter (where l.id is not null), '[]')
      into v_lots
    from public.auction_lots l
    where l.user_id = v_uid and l.auction_id = v_auction_id and l.deleted_at is null
      and coalesce(l.observed_status, 'unknown') <> 'removed';
  end if;

  if v_auction_id is not null then
    select to_jsonb(a) into v_auction from public.auctions a where a.user_id = v_uid and a.id = v_auction_id;
    if v_scope = 'auction' then
      v_target := case when v_auction is null then null else jsonb_build_object('kind', 'auction') end;
    end if;
  end if;

  return jsonb_build_object(
    'target', v_target,
    'auction', v_auction,
    'lots', v_lots,
    'attributes', v_attributes,
    'report', v_report,
    'plan_entry', v_plan_entry,
    'similar_items', (
      select coalesce(jsonb_agg(s order by s.created_at desc), '[]') from (
        select i.id, i.title, i.type, i.created_at, i.budget, pd.price, pd.currency, pd.shop,
               coalesce(a.attributes, '{}') || coalesce(a.user_overrides, '{}') as attributes
        from public.item_attributes a
        join public.items i on i.user_id = a.user_id and i.id = a.id
        left join public.product_details pd on pd.user_id = i.user_id and pd.id = i.id
        where a.user_id = v_uid and v_category is not null and i.deleted_at is null and i.purged_at is null
          and app_private.effective_category(a.attributes, a.user_overrides) = v_category
          and i.id is distinct from v_id
        order by i.created_at desc limit v_limit) s),
    'sold_comps', (
      select coalesce(jsonb_agg(c order by c.ended desc), '[]') from (
        select l.title, l.final_bid, l.currency, au.house, coalesce(l.observed_ends_at, au.observed_ends_at) as ended
        from public.auction_lots l join public.auctions au on au.user_id = l.user_id and au.id = l.auction_id
        where l.user_id = v_uid and v_category is not null and l.final_bid is not null and au.state = 'archived'
          and app_private.effective_category(l.attributes, l.user_overrides) = v_category
          and l.id is distinct from v_id
        order by ended desc nulls last limit v_limit) c),
    'profile', (
      select jsonb_build_object('profile_md', pr.profile_md, 'memory_md', pr.memory_md,
               'monthly_budget_usd', pr.monthly_budget_usd)
      from public.assistant_profile pr where pr.user_id = v_uid and pr.deleted_at is null),
    'past_purchases', (
      select coalesce(jsonb_agg(pp order by pp.bought_at desc nulls last), '[]') from (
        select p2.title, p2.category, p2.house, p2.price_paid, p2.currency, p2.bought_at, p2.verdict, p2.note
        from public.past_purchases p2
        where p2.user_id = v_uid and p2.deleted_at is null
          and (v_category is null or v_scope = 'global' or lower(coalesce(p2.category, '')) = v_category
               or p2.verdict = 'regret')
        order by p2.bought_at desc nulls last limit 200) pp),
    'plan', (
      select coalesce(jsonb_agg(e order by e.tier, e.sort_key), '[]') from (
        select pe.id, pe.target_kind, pe.item_id, pe.lot_id, pe.tier, pe.sort_key, pe.min_bid, pe.max_bid,
               pe.currency, pe.note, pe.set_by, coalesce(i.title, l.title) as title
        from public.plan_entries pe
        left join public.items i on i.user_id = pe.user_id and i.id = pe.item_id
        left join public.auction_lots l on l.user_id = pe.user_id and l.id = pe.lot_id
        where pe.user_id = v_uid and pe.tier is not null and pe.deleted_at is null) e),
    'upgrade_required', false,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

revoke all on function app_private.entity_spec_0018(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
revoke all on function app_private.pull_entities_0018() from public, anon, authenticated, service_role;
revoke all on function app_private.pull_entities() from public, anon, authenticated, service_role;
revoke all on function app_private.apply_change_0005(uuid, text, uuid, text, jsonb, text)
  from public, anon, authenticated, service_role;
revoke all on function app_private.apply_change(uuid, text, uuid, text, jsonb, text)
  from public, anon, authenticated, service_role;
revoke all on function app_private.purge_item_0018(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.purge_item(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.assistant_fields(text) from public, anon, authenticated, service_role;
revoke all on function app_private.effective_category(jsonb, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.assistant_apply(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.assistant_context(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.assistant_apply(jsonb) to authenticated;
grant execute on function public.assistant_context(jsonb) to authenticated;
