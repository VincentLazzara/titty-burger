-- Stacks (WP-10.24, spec Rev 11 LIB-16, ADR-0016, docs/dev-plan/02 "stacks"): a small pile of two or more items
-- shown as one tile on the web. Old clients and the Mac ignore the table and the two item columns.
--
-- stacks: a synced row per stack. origin ('manual' or 'post') and source_url are create-only; name and
-- cover_item_id are last-writer-wins. A manual stack's id is a UUIDv7; a post stack's id is
-- uuid_v5(NS_POST_STACK, '<user_id>:<canonical post URL>') (tools/fixtures/uuid-namespaces.json), so the same post
-- saved on two devices of one account writes one row; the user id keeps two accounts off one global id.
-- items.stack_id and items.stack_key: the stack an item belongs to (at most one) and its place among the members
-- (a fractional index like pin_key). Client-writable at any time, last-writer-wins.
--
-- Membership is derived: a stack shows while at least two of its members are live; the client whose action leaves
-- fewer soft-deletes the stack row and clears the last member's stack_id, and every client hides an underfilled
-- stack on read (ADR-0016). stack_id has no foreign key: an item may name a stack the server does not hold yet (the
-- extension writes a post stack and its first image in one outbox), but never another user's stack
-- (stack_ref_check below, as block_ref_check in 0024).
--
-- No purge of stacks is ever logged (the rule 0025 set for page tables): a Mac build from before stacks applies a
-- purge of any entity with DELETE FROM <entity>, has no stacks table, and its pull would stop for good. Stacks are
-- tombstoned (op delete), never hard-deleted by a sweep. A purged item takes its stack_id with it: clients receive a
-- purged item as {id, seq, deleted_at, purged_at} only, so it leaves the stack, and the stack row stays.
-- purge_account_rows deletes stacks together with the account's change_log (account_tables, below).

-- ---------------------------------------------------------------------------------------------
-- Table and item columns
-- ---------------------------------------------------------------------------------------------

create table public.stacks (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  name text check (name is null or char_length(name) <= 200),
  origin text not null default 'manual' check (origin in ('manual', 'post')),
  source_url text check (source_url is null or char_length(source_url) <= 2048),
  -- The member whose face the tile shows; null = the first member by stack_key. No foreign key (stack_ref_check).
  cover_item_id uuid,
  unique (user_id, id)
);
create index stacks_user_seq_idx on public.stacks (user_id, seq);

alter table public.items add column stack_id uuid;
alter table public.items add column stack_key text collate "C"
  check (stack_key is null or stack_key ~ '^[0-9A-Za-z]{1,64}$');

-- A stack reads its members.
create index items_user_stack_idx on public.items (user_id, stack_id) where stack_id is not null;

-- 02 §1: a referenced id never belongs to another user. The named row may be one the server does not hold yet.
-- The foreign_key_violation becomes forbidden_reference in apply_change.
create function app_private.stack_ref_check() returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_ref uuid := (to_jsonb(new) ->> tg_argv[0])::uuid;
  v_found boolean;
begin
  if v_ref is not null then
    execute format('select exists (select 1 from public.%I t where t.id = $1 and t.user_id <> $2)', tg_argv[1])
      into v_found using v_ref, new.user_id;
    if v_found then
      raise exception '% names another user''s row', tg_argv[0] using errcode = 'foreign_key_violation';
    end if;
  end if;
  return new;
end;
$$;

create trigger items_stack_check before insert or update of stack_id on public.items
  for each row execute function app_private.stack_ref_check('stack_id', 'stacks');
create trigger stacks_cover_check before insert or update of cover_item_id on public.stacks
  for each row execute function app_private.stack_ref_check('cover_item_id', 'items');

alter table app_private.change_log drop constraint change_log_entity_check;
alter table app_private.change_log add constraint change_log_entity_check check (entity in (
  'items', 'assets', 'collections', 'item_collections', 'item_tags', 'tag_rules', 'note_revisions',
  'item_links', 'product_details', 'auction_details', 'price_observations', 'reminders',
  'reminder_deliveries', 'reading_content', 'transcripts', 'devices', 'user_settings',
  'reminder_schedule_state', 'auctions', 'auction_lots', 'item_attributes', 'assistant_calls',
  'research_reports', 'plan_entries', 'assistant_profile', 'past_purchases', 'page_blocks', 'collection_places',
  'stacks'));

-- RLS and grants as in 0002.
alter table public.stacks enable row level security;
revoke all on table public.stacks from public, anon, authenticated;
grant select on table public.stacks to authenticated;
create policy stacks_select_own on public.stacks
  for select to authenticated using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Entity catalog, pull order
-- ---------------------------------------------------------------------------------------------

-- 0027 (WP-10.28) defines the version before this one; `grep -n "rename to" supabase/migrations/*.sql` shows the
-- chain.
alter function app_private.entity_spec(text) rename to entity_spec_0027;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'items' then jsonb_set(app_private.entity_spec_0027(p_entity), '{write}',
      (app_private.entity_spec_0027(p_entity) -> 'write') || '["stack_id", "stack_key"]'::jsonb)
    when 'stacks' then '{
      "create": ["origin", "source_url"], "write": ["name", "cover_item_id"], "delete": true}'::jsonb
    else app_private.entity_spec_0027(p_entity)
  end
$$;

alter function app_private.pull_entities() rename to pull_entities_0024;

-- After items: a stack names its cover item. Old clients load an entity they do not know as nothing.
create function app_private.pull_entities() returns text[]
language sql
immutable
set search_path = ''
as $$
  select app_private.pull_entities_0024() || array['stacks']
$$;

create or replace function app_private.account_tables() returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'stacks', 'collection_places', 'page_blocks',
    'plan_entries', 'research_reports', 'past_purchases', 'assistant_profile',
    'assistant_calls', 'item_attributes', 'auction_lots', 'auctions',
    'reminder_deliveries', 'reminder_schedule_state', 'reminders', 'price_observations', 'reading_content',
    'transcripts', 'item_links', 'item_tags', 'item_collections', 'note_revisions', 'product_details',
    'auction_details', 'user_settings', 'assets', 'tag_rules', 'collections', 'items', 'devices']
$$;

revoke all on function app_private.stack_ref_check() from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec_0027(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
revoke all on function app_private.pull_entities_0024() from public, anon, authenticated, service_role;
revoke all on function app_private.pull_entities() from public, anon, authenticated, service_role;
revoke all on function app_private.account_tables() from public, anon, authenticated, service_role;
