-- Collection pages (WP-10.14, spec Rev 09 LIB-14, ADR-0013 §3, docs/dev-plan/02 "Collection page tables"): a
-- collection opens as a page of blocks the user arranges, and each item of the collection has a place on it.
-- Both tables sync between the user's browsers; old clients and the Mac ignore them.
--
-- page_blocks: the blocks of a collection's page. kind and collection_id are create-only; parent_id, sort_key and
-- block_props (a map field, merged per key) are last-writer-wins. One `page` block per collection holds the page
-- style; its id is uuid_v5(NS_COLLECTION_PAGE, '<collection_id>'), so two browsers write one row.
-- collection_places: where an item sits on a collection's page; id = uuid_v5(NS_COLLECTION_PLACE,
-- '<collection_id>:<item_id>'). block_id (a row, or null for "Everything else") and sort_key are
-- last-writer-wins. A child of its item: purged with it. Places are never deleted: a move to "Everything else"
-- writes block_id null, and a place whose block is deleted or whose item left the collection is ignored.
-- A deleted collection keeps its page rows, as it keeps its memberships; collections are hard-deleted only with
-- the account (account_tables, below).

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

create table public.page_blocks (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  collection_id uuid not null,
  -- null for a top-level block, else a tab, board or other container block. No foreign key: a missing parent
  -- shows its children at the top level (block_ref_check below refuses another user's block).
  parent_id uuid check (parent_id <> id),
  kind text not null check (kind in ('page', 'tab', 'row', 'text', 'divider', 'link', 'board', 'node')),
  -- A fractional index among siblings (like items.pin_key), bytewise, ties by id.
  sort_key text collate "C" check (sort_key is null or sort_key ~ '^[0-9A-Za-z]{1,64}$'),
  -- Validated on read by the clients; the server checks the shape and the size of the merged value (64 KiB of
  -- its jsonb text).
  block_props jsonb check (
    block_props is null or (jsonb_typeof(block_props) = 'object' and octet_length(block_props::text) <= 65536)),
  unique (user_id, id),
  foreign key (user_id, collection_id) references public.collections (user_id, id)
);
create index page_blocks_user_seq_idx on public.page_blocks (user_id, seq);
create index page_blocks_collection_idx on public.page_blocks (user_id, collection_id);

create table public.collection_places (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  collection_id uuid not null,
  item_id uuid not null,
  -- A row block, or null for "Everything else". No foreign key, as page_blocks.parent_id.
  block_id uuid,
  sort_key text collate "C" check (sort_key is null or sort_key ~ '^[0-9A-Za-z]{1,64}$'),
  unique (user_id, id),
  foreign key (user_id, collection_id) references public.collections (user_id, id),
  foreign key (user_id, item_id) references public.items (user_id, id)
);
create index collection_places_user_seq_idx on public.collection_places (user_id, seq);
create index collection_places_collection_idx on public.collection_places (user_id, collection_id);
create index collection_places_item_idx on public.collection_places (user_id, item_id);

-- 02 §1: a referenced id never belongs to another user. parent_id and block_id may name a block the server does
-- not hold, but not another user's block. The foreign_key_violation becomes forbidden_reference in apply_change.
create function app_private.block_ref_check() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_ref uuid := (to_jsonb(new) ->> tg_argv[0])::uuid;
begin
  if v_ref is not null
     and exists (select 1 from public.page_blocks b where b.id = v_ref and b.user_id <> new.user_id) then
    raise exception '% names another user''s block', tg_argv[0] using errcode = 'foreign_key_violation';
  end if;
  return new;
end;
$$;

create trigger page_blocks_parent_check before insert or update of parent_id on public.page_blocks
  for each row execute function app_private.block_ref_check('parent_id');
create trigger collection_places_block_check before insert or update of block_id on public.collection_places
  for each row execute function app_private.block_ref_check('block_id');

alter table app_private.change_log drop constraint change_log_entity_check;
alter table app_private.change_log add constraint change_log_entity_check check (entity in (
  'items', 'assets', 'collections', 'item_collections', 'item_tags', 'tag_rules', 'note_revisions',
  'item_links', 'product_details', 'auction_details', 'price_observations', 'reminders',
  'reminder_deliveries', 'reading_content', 'transcripts', 'devices', 'user_settings',
  'reminder_schedule_state', 'auctions', 'auction_lots', 'item_attributes', 'assistant_calls',
  'research_reports', 'plan_entries', 'assistant_profile', 'past_purchases', 'page_blocks', 'collection_places'));

-- RLS and grants as in 0002.
alter table public.page_blocks enable row level security;
revoke all on table public.page_blocks from public, anon, authenticated;
grant select on table public.page_blocks to authenticated;
create policy page_blocks_select_own on public.page_blocks
  for select to authenticated using (user_id = (select auth.uid()));

alter table public.collection_places enable row level security;
revoke all on table public.collection_places from public, anon, authenticated;
grant select on table public.collection_places to authenticated;
create policy collection_places_select_own on public.collection_places
  for select to authenticated using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Entity catalog, pull order, map fields
-- ---------------------------------------------------------------------------------------------

alter function app_private.entity_spec(text) rename to entity_spec_0023;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'page_blocks' then '{
      "create": ["collection_id", "kind"], "write": ["parent_id", "sort_key", "block_props"],
      "refs": {"collection_id": "collections"}, "delete": true}'::jsonb
    when 'collection_places' then '{
      "create": ["collection_id", "item_id"], "write": ["block_id", "sort_key"],
      "refs": {"collection_id": "collections", "item_id": "items"}, "item": "item_id", "delete": false}'::jsonb
    else app_private.entity_spec_0023(p_entity)
  end
$$;

alter function app_private.pull_entities() rename to pull_entities_0019;

-- Parents before children: both after collections and items, places after blocks.
create function app_private.pull_entities() returns text[]
language sql
immutable
set search_path = ''
as $$
  select app_private.pull_entities_0019() || array['page_blocks', 'collection_places']
$$;

alter function app_private.map_fields(text) rename to map_fields_0018;

create function app_private.map_fields(p_entity text) returns text[]
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'page_blocks' then array['block_props']
    else app_private.map_fields_0018(p_entity)
  end
$$;

-- ---------------------------------------------------------------------------------------------
-- Purge
-- ---------------------------------------------------------------------------------------------

alter function app_private.purge_item(uuid, uuid, text) rename to purge_item_0023;

-- A purged item's places go, in every collection. Blocks that name the item in their props stay; clients
-- ignore a missing item.
create function app_private.purge_item(p_uid uuid, p_item_id uuid, p_actor text) returns bigint
language plpgsql
set search_path = ''
as $$
begin
  perform app_private.purge_rows(p_uid, 'collection_places', array(
    select p.id from public.collection_places p where p.user_id = p_uid and p.item_id = p_item_id), p_actor);
  return app_private.purge_item_0023(p_uid, p_item_id, p_actor);
end;
$$;

create or replace function app_private.account_tables() returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'collection_places', 'page_blocks',
    'plan_entries', 'research_reports', 'past_purchases', 'assistant_profile',
    'assistant_calls', 'item_attributes', 'auction_lots', 'auctions',
    'reminder_deliveries', 'reminder_schedule_state', 'reminders', 'price_observations', 'reading_content',
    'transcripts', 'item_links', 'item_tags', 'item_collections', 'note_revisions', 'product_details',
    'auction_details', 'user_settings', 'assets', 'tag_rules', 'collections', 'items', 'devices']
$$;

revoke all on function app_private.block_ref_check() from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec_0023(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
revoke all on function app_private.pull_entities_0019() from public, anon, authenticated, service_role;
revoke all on function app_private.pull_entities() from public, anon, authenticated, service_role;
revoke all on function app_private.map_fields_0018(text) from public, anon, authenticated, service_role;
revoke all on function app_private.map_fields(text) from public, anon, authenticated, service_role;
revoke all on function app_private.purge_item_0023(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.purge_item(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.account_tables() from public, anon, authenticated, service_role;
