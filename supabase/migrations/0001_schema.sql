-- Schema v1 (WP-0.4): extensions, default privileges, app_private helpers and every table
-- from docs/dev-plan/02 and 03. RLS and grants: 0002. Storage: 0003. Queues, Realtime: 0004.

create extension if not exists "uuid-ossp" with schema extensions;
create extension if not exists pgmq;
create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

-- Before any table or function: new objects get no grants unless a migration adds them.
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public
  revoke execute on functions from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;

create schema app_private;
revoke all on schema app_private from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

create function app_private.uuid_v7() returns uuid
language sql
volatile
set search_path = ''
as $$
  select encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
        placing substring(int8send(floor(extract(epoch from clock_timestamp()) * 1000)::bigint) from 3)
        from 1 for 6),
      52, 1), 53, 1),
    'hex')::uuid
$$;

create function app_private.uuid_v5(p_namespace uuid, p_name text) returns uuid
language sql
immutable
strict
set search_path = ''
as $$
  select extensions.uuid_generate_v5(p_namespace, p_name)
$$;

-- HLC: lpad(ms, 15) || ':' || lpad(counter, 5) || ':' || device id or 'server' (02 §6).
create function app_private.hlc_valid(p_hlc text) returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_hlc ~ '^[0-9]{15}:[0-9]{5}:(server|[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12})$', false)
$$;

create function app_private.hlc_make(p_ms bigint, p_counter int, p_device text) returns text
language plpgsql
immutable
set search_path = ''
as $$
begin
  if p_ms is null or p_ms < 0 or p_ms > 999999999999999
     or p_counter is null or p_counter < 0 or p_counter > 99999
     or p_device is null or p_device = '' then
    raise exception 'hlc_make: value out of range (ms %, counter %, device %)', p_ms, p_counter, p_device
      using errcode = '22003';
  end if;
  return lpad(p_ms::text, 15, '0') || ':' || lpad(p_counter::text, 5, '0') || ':' || p_device;
end;
$$;

create function app_private.hlc_ms(p_hlc text) returns bigint
language sql
immutable
strict
set search_path = ''
as $$
  select split_part(p_hlc, ':', 1)::bigint
$$;

-- -1, 0 or 1. Bytewise order, so ms, then counter, then device id. Null sorts lowest.
create function app_private.hlc_cmp(p_a text, p_b text) returns int
language sql
immutable
set search_path = ''
as $$
  select case
    when p_a is null and p_b is null then 0
    when p_a is null then -1
    when p_b is null then 1
    when p_a collate pg_catalog."C" < p_b collate pg_catalog."C" then -1
    when p_a collate pg_catalog."C" > p_b collate pg_catalog."C" then 1
    else 0
  end
$$;

-- True when p_a wins last-writer-wins over p_b.
create function app_private.hlc_newer(p_a text, p_b text) returns boolean
language sql
immutable
set search_path = ''
as $$
  select app_private.hlc_cmp(p_a, p_b) > 0
$$;

create function app_private.hlc_max(p_a text, p_b text) returns text
language sql
immutable
set search_path = ''
as $$
  select case when app_private.hlc_cmp(p_b, p_a) > 0 then p_b else p_a end
$$;

revoke all on function app_private.uuid_v7() from public, anon, authenticated, service_role;
revoke all on function app_private.uuid_v5(uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.hlc_valid(text) from public, anon, authenticated, service_role;
revoke all on function app_private.hlc_make(bigint, int, text) from public, anon, authenticated, service_role;
revoke all on function app_private.hlc_ms(text) from public, anon, authenticated, service_role;
revoke all on function app_private.hlc_cmp(text, text) from public, anon, authenticated, service_role;
revoke all on function app_private.hlc_newer(text, text) from public, anon, authenticated, service_role;
revoke all on function app_private.hlc_max(text, text) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Synced tables (public). Every table has the common columns from 02 "Conventions".
-- Composite foreign keys (user_id, x_id) keep every reference inside one account.
-- ---------------------------------------------------------------------------------------------

create table public.items (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  type text not null check (type in (
    'image', 'snip', 'bookmark', 'link', 'note', 'text', 'file', 'product', 'auction', 'article', 'video')),
  title text,
  body_md text,
  source_url text,
  source_title text,
  source_domain text,
  captured_by text not null check (captured_by in ('extension', 'mac', 'ios', 'share', 'import')),
  dominant_color text,
  favorite boolean not null default false,
  archived boolean not null default false,
  cover_asset_id uuid, -- no foreign key: it would form a cycle with assets.item_id
  conflict boolean not null default false,
  purged_at timestamptz,
  search tsvector generated always as (
    setweight(to_tsvector('simple'::regconfig, coalesce(title, '')), 'A')
    || setweight(to_tsvector('simple'::regconfig, coalesce(source_title, '')), 'B')
    || setweight(to_tsvector('simple'::regconfig, coalesce(body_md, '')), 'C')
    || setweight(to_tsvector('simple'::regconfig,
         coalesce(source_domain, '') || ' ' || coalesce(source_url, '')), 'D')
  ) stored,
  unique (user_id, id)
);
create index items_user_seq_idx on public.items (user_id, seq);
create index items_search_idx on public.items using gin (search);

create table public.devices (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  platform text not null check (platform in ('mac', 'ios', 'ipad', 'firefox')),
  name text,
  apns_token text unique,
  apns_env text check (apns_env in ('development', 'production')),
  apns_topic text,
  notifications text not null default 'unknown' check (notifications in ('unknown', 'allowed', 'denied')),
  protocol_version int,
  app_version text,
  last_seen_at timestamptz,
  last_pull_seq bigint,
  unique (user_id, id)
);
create index devices_user_seq_idx on public.devices (user_id, seq);

create table public.collections (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  name text not null,
  parent_id uuid check (parent_id <> id),
  sort_key text collate "C" not null,
  unique (user_id, id),
  foreign key (user_id, parent_id) references public.collections (user_id, id)
);
create index collections_user_seq_idx on public.collections (user_id, seq);
create index collections_parent_idx on public.collections (user_id, parent_id);

create table public.tag_rules (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  match_kind text not null check (match_kind in ('domain', 'type', 'collection')),
  match_value text not null,
  tag text not null,
  enabled boolean not null default true,
  unique (user_id, id)
);
create index tag_rules_user_seq_idx on public.tag_rules (user_id, seq);

create table public.assets (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  item_id uuid not null,
  role text not null check (role in (
    'original', 'screenshot', 'thumbnail', 'polished', 'article_image', 'article_html', 'transcript', 'snapshot')),
  acquisition text not null check (acquisition in (
    'page_local', 'page_local_reencoded', 'background_fetch', 'server_fetch', 'screenshot', 'share', 'import',
    'worker')),
  source_image_url text,
  mime text not null,
  width int,
  height int,
  bytes bigint not null check (bytes >= 0),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bucket text not null check (bucket in ('originals', 'derived')),
  storage_path text not null,
  state text not null check (state in ('pending_upload', 'uploaded', 'failed')),
  origin_device_id uuid,
  job_id uuid,
  unique (user_id, id),
  foreign key (user_id, item_id) references public.items (user_id, id),
  foreign key (user_id, origin_device_id) references public.devices (user_id, id),
  constraint assets_bucket_role_check check (
    bucket = case when role in ('original', 'screenshot', 'snapshot') then 'originals' else 'derived' end),
  constraint assets_storage_path_check check (storage_path = user_id::text || '/' || sha256)
);
create index assets_user_seq_idx on public.assets (user_id, seq);
create index assets_item_idx on public.assets (user_id, item_id);
create index assets_object_idx on public.assets (bucket, storage_path);

create table public.item_collections (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  item_id uuid not null,
  collection_id uuid not null,
  added_at timestamptz not null,
  unique (user_id, id),
  foreign key (user_id, item_id) references public.items (user_id, id),
  foreign key (user_id, collection_id) references public.collections (user_id, id)
);
create index item_collections_user_seq_idx on public.item_collections (user_id, seq);
create index item_collections_item_idx on public.item_collections (user_id, item_id);
create index item_collections_collection_idx on public.item_collections (user_id, collection_id);

create table public.item_tags (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  item_id uuid not null,
  tag text not null,
  tag_norm text not null,
  source text not null check (source in ('user', 'rule')),
  rule_id uuid,
  added_at timestamptz not null,
  unique (user_id, id),
  foreign key (user_id, item_id) references public.items (user_id, id),
  foreign key (user_id, rule_id) references public.tag_rules (user_id, id),
  constraint item_tags_rule_check check ((source = 'rule') = (rule_id is not null))
);
create index item_tags_user_seq_idx on public.item_tags (user_id, seq);
create index item_tags_item_idx on public.item_tags (user_id, item_id);
create index item_tags_norm_idx on public.item_tags (user_id, tag_norm);

create table public.note_revisions (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  item_id uuid not null,
  parent_rev_id uuid,
  resolves uuid[] not null default '{}',
  device_id uuid not null,
  body_md text not null,
  unique (user_id, id),
  foreign key (user_id, item_id) references public.items (user_id, id),
  foreign key (user_id, parent_rev_id) references public.note_revisions (user_id, id),
  foreign key (user_id, device_id) references public.devices (user_id, id)
);
create index note_revisions_user_seq_idx on public.note_revisions (user_id, seq);
create index note_revisions_item_idx on public.note_revisions (user_id, item_id);
create index note_revisions_parent_idx on public.note_revisions (user_id, parent_rev_id);

create table public.item_links (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  item_id uuid not null,
  related_item_id uuid,
  url text,
  relation text not null check (relation in ('same_variant', 'alternative', 'comparable')),
  note text,
  unique (user_id, id),
  foreign key (user_id, item_id) references public.items (user_id, id),
  foreign key (user_id, related_item_id) references public.items (user_id, id)
);
create index item_links_user_seq_idx on public.item_links (user_id, seq);
create index item_links_item_idx on public.item_links (user_id, item_id);
create index item_links_related_idx on public.item_links (user_id, related_item_id);

-- id = item_id
create table public.product_details (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  site text check (site in ('amazon', 'hibid', 'liveauctioneers', 'proxibid', 'generic')),
  listing_id text,
  shop text,
  price numeric(14, 2),
  currency text,
  condition text,
  variant text,
  category text,
  gallery uuid[],
  seen_price numeric(14, 2),
  seen_at timestamptz,
  polish_state text not null default 'none' check (polish_state in (
    'none', 'waiting_for_input', 'pending', 'ready', 'failed', 'disabled')),
  polish_params jsonb check (jsonb_typeof(polish_params) = 'object'),
  unique (user_id, id),
  foreign key (user_id, id) references public.items (user_id, id)
);
create index product_details_user_seq_idx on public.product_details (user_id, seq);

-- id = item_id
create table public.auction_details (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  kind text check (kind in ('timed', 'live')),
  house text,
  auction_title text,
  lot_number text,
  parent_url text,
  pickup_location text,
  pickup_lat double precision,
  pickup_lng double precision,
  buyers_premium_pct numeric(5, 2),
  estimate_low numeric(14, 2),
  estimate_high numeric(14, 2),
  currency text,
  observed_starts_at timestamptz,
  observed_ends_at timestamptz,
  observed_tz_assumed boolean,
  observed_current_bid numeric(14, 2),
  observed_starting_bid numeric(14, 2),
  observed_bid_count int,
  observed_status text check (observed_status in ('open', 'closing', 'closed', 'unknown')),
  observed_at timestamptz,
  observed_by text check (observed_by in ('capture', 'refresh', 'visit')),
  user_overrides jsonb check (jsonb_typeof(user_overrides) = 'object'),
  refresh_enabled boolean not null default true,
  refresh_capability text check (refresh_capability in ('unattended', 'open_page_only', 'visit_only')),
  refresh_state text check (refresh_state in ('ok', 'blocked', 'challenge', 'failed', 'disabled')),
  last_checked_at timestamptz,
  last_refreshed_at timestamptz,
  last_check_error text,
  last_refreshed_by uuid,
  ends_at_changed_at timestamptz,
  next_refresh_at timestamptz,
  raw_snapshot jsonb,
  unique (user_id, id),
  foreign key (user_id, id) references public.items (user_id, id),
  foreign key (user_id, last_refreshed_by) references public.devices (user_id, id)
);
create index auction_details_user_seq_idx on public.auction_details (user_id, seq);

create table public.price_observations (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  item_id uuid not null,
  observed_at timestamptz not null,
  amount numeric(14, 2) not null,
  currency text not null,
  kind text not null check (kind in ('own_refresh', 'visit', 'external')),
  source text,
  device_id uuid,
  unique (user_id, id),
  foreign key (user_id, item_id) references public.items (user_id, id),
  foreign key (user_id, device_id) references public.devices (user_id, id)
);
create index price_observations_user_seq_idx on public.price_observations (user_id, seq);
create index price_observations_item_idx on public.price_observations (user_id, item_id, observed_at);

create table public.reminders (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  item_id uuid not null,
  kind text not null check (kind in ('relative', 'absolute')),
  lead_seconds int,
  fire_at_requested timestamptz,
  anchor text check (anchor in ('ends_at', 'starts_at')),
  devices uuid[],
  fire_at timestamptz,
  occurrence_rev int,
  dispatched_rev int,
  unique (user_id, id),
  foreign key (user_id, item_id) references public.items (user_id, id)
);
create index reminders_user_seq_idx on public.reminders (user_id, seq);
create index reminders_item_idx on public.reminders (user_id, item_id);

create table public.reminder_deliveries (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  reminder_id uuid not null,
  occurrence_rev int not null,
  device_id uuid not null,
  channel text not null check (channel in ('local_expected', 'apns_alert', 'apns_wake')),
  state text not null check (state in (
    'queued', 'accepted', 'failed', 'expired', 'skipped_denied', 'skipped_no_token')),
  error text,
  unique (user_id, id),
  unique (reminder_id, occurrence_rev, device_id, channel),
  foreign key (user_id, reminder_id) references public.reminders (user_id, id),
  foreign key (user_id, device_id) references public.devices (user_id, id)
);
create index reminder_deliveries_user_seq_idx on public.reminder_deliveries (user_id, seq);
create index reminder_deliveries_device_idx on public.reminder_deliveries (user_id, device_id);

create table public.reading_content (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  state text not null check (state in ('link_saved', 'preparing', 'available', 'failed', 'unsupported')),
  extracted_by text check (extracted_by in ('extension_dom', 'server_fetch')),
  html_asset_id uuid,
  word_count int,
  byline text,
  error text,
  content_text text, -- server-only, never pulled
  search tsvector generated always as (to_tsvector('simple'::regconfig, coalesce(content_text, ''))) stored,
  unique (user_id, id),
  foreign key (user_id, id) references public.items (user_id, id),
  foreign key (user_id, html_asset_id) references public.assets (user_id, id)
);
create index reading_content_user_seq_idx on public.reading_content (user_id, seq);
create index reading_content_search_idx on public.reading_content using gin (search);

create table public.transcripts (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  state text not null check (state in ('queued', 'preparing', 'available', 'failed', 'unsupported')),
  source text check (source in ('captions', 'asr')),
  language text,
  segments_asset_id uuid,
  error text,
  "text" text, -- server-only, never pulled
  search tsvector generated always as (to_tsvector('simple'::regconfig, coalesce("text", ''))) stored,
  unique (user_id, id),
  foreign key (user_id, id) references public.items (user_id, id),
  foreign key (user_id, segments_asset_id) references public.assets (user_id, id)
);
create index transcripts_user_seq_idx on public.transcripts (user_id, seq);
create index transcripts_search_idx on public.transcripts using gin (search);

-- One row per user, id = user_id.
create table public.user_settings (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  home_label text,
  home_lat double precision,
  home_lng double precision,
  default_collection_id uuid,
  hover_save_sites jsonb check (jsonb_typeof(hover_save_sites) = 'object'),
  min_image_px int default 200,
  reminder_default_lead_seconds int default 1800,
  reminder_default_devices uuid[],
  refresh_enabled boolean default true,
  server_refresh boolean default false,
  unique (user_id, id),
  constraint user_settings_id_check check (id = user_id),
  foreign key (user_id, default_collection_id) references public.collections (user_id, id)
);
create index user_settings_user_seq_idx on public.user_settings (user_id, seq);

-- Push-only: clients write their own device's row through sync_push; clients do not pull it.
create table public.reminder_schedule_state (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  reminder_id uuid not null,
  device_id uuid not null,
  scheduled_rev int,
  presented_rev int,
  opened_rev int,
  scheduled_at timestamptz,
  presented_at timestamptz,
  opened_at timestamptz,
  unique (user_id, id),
  unique (reminder_id, device_id),
  foreign key (user_id, reminder_id) references public.reminders (user_id, id),
  foreign key (user_id, device_id) references public.devices (user_id, id)
);
create index reminder_schedule_state_user_seq_idx on public.reminder_schedule_state (user_id, seq);
create index reminder_schedule_state_device_idx on public.reminder_schedule_state (user_id, device_id);

-- ---------------------------------------------------------------------------------------------
-- Server-only tables (app_private). PostgREST does not expose the schema. Only SECURITY DEFINER
-- functions owned by postgres read or write them.
-- jobs and account_deletions have no foreign key to auth.users: the purge_account job and its
-- account_deletions row must outlive the Auth user until the last step records 'done'.
-- ---------------------------------------------------------------------------------------------

create table app_private.sync_counters (
  user_id uuid primary key references auth.users (id) on delete cascade,
  next_seq bigint not null default 1 check (next_seq >= 1),
  compaction_floor bigint not null default 0 check (compaction_floor >= 0)
);

create table app_private.change_log (
  user_id uuid not null references auth.users (id) on delete cascade,
  seq bigint not null,
  entity text not null check (entity in (
    'items', 'assets', 'collections', 'item_collections', 'item_tags', 'tag_rules', 'note_revisions',
    'item_links', 'product_details', 'auction_details', 'price_observations', 'reminders',
    'reminder_deliveries', 'reading_content', 'transcripts', 'devices', 'user_settings',
    'reminder_schedule_state')),
  entity_id uuid not null,
  op text not null check (op in ('upsert', 'purge')),
  actor text not null check (actor ~ '^(device:[0-9A-Fa-f-]{36}|worker|cron|system)$'),
  at timestamptz not null default now(),
  primary key (user_id, seq)
);

create table app_private.change_receipts (
  user_id uuid not null references auth.users (id) on delete cascade,
  client_change_id uuid not null,
  seq bigint,
  status text not null check (status in (
    'applied', 'target_deleted', 'purged', 'forbidden_reference', 'forbidden_field', 'invalid')),
  at timestamptz not null default now(),
  primary key (user_id, client_change_id)
);
create index change_receipts_at_idx on app_private.change_receipts (at);

create table app_private.jobs (
  id uuid primary key default app_private.uuid_v7(),
  user_id uuid not null,
  kind text not null check (kind in ('polish', 'archive', 'transcribe', 'purge_account')),
  item_id uuid,
  input_key text not null,
  params jsonb,
  state text not null check (state in (
    'waiting_for_input', 'queued', 'running', 'done', 'failed', 'cancelled', 'superseded')),
  attempts int not null default 0 check (attempts >= 0),
  max_attempts int not null default 5 check (max_attempts >= 1),
  next_attempt_at timestamptz,
  claim_token uuid,
  claimed_at timestamptz,
  heartbeat_at timestamptz,
  waiting_since timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (item_id, kind, input_key),
  constraint jobs_item_check check ((kind = 'purge_account') = (item_id is null)),
  foreign key (user_id, item_id) references public.items (user_id, id) on delete cascade
);
create index jobs_user_item_idx on app_private.jobs (user_id, item_id);
create index jobs_waiting_idx on app_private.jobs (waiting_since) where state = 'waiting_for_input';

create table app_private.refresh_leases (
  item_id uuid primary key,
  user_id uuid not null,
  device_id uuid not null,
  token uuid not null,
  until timestamptz not null,
  foreign key (user_id, item_id) references public.items (user_id, id) on delete cascade,
  foreign key (user_id, device_id) references public.devices (user_id, id) on delete cascade
);
create index refresh_leases_device_idx on app_private.refresh_leases (user_id, device_id);

create table app_private.account_deletions (
  user_id uuid primary key,
  state text not null check (state in ('requested', 'storage', 'rows', 'auth', 'done')),
  requested_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  error text
);

create table app_private.apns_jwt_cache (
  id text primary key,
  jwt text not null,
  issued_at timestamptz not null
);
