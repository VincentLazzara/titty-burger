-- A cover without an item (WP-10.35, spec LIB-14, LIB-18, ADR-0018 §7, feedback N1): a picture uploaded as a
-- collection page's cover is a collection_media row, not an assets row. SaverCore's Asset.itemId is required, so an
-- item-less assets row would break every Mac pull; the Mac and old clients ignore this entity as they ignore pages.
--
-- collection_media: collection_id, role, mime, width, height, bytes, sha256, bucket and storage_path are
-- create-only; state is last-writer-wins. The bytes live with the other originals under
-- originals/{user_id}/{sha256} (storage policy 0003 unchanged), so a cover that is also an item's picture shares one
-- object. The page's `page` block names the row in block_props.cover_media.
--
-- Upload: the browser writes the row with state pending_upload, uploads the bytes through the BlobStore (TUS), and
-- media_mark_uploaded (below) checks the object and writes state uploaded, as asset_mark_uploaded does for assets.
-- The BlobStore cannot verify a blob that no assets row names through asset_mark_uploaded, so it calls this RPC for
-- a media upload.
--
-- Rows are soft-deleted (replace or remove a cover) and never purged by a sweep; purge_account_rows deletes them
-- with the account (account_tables, below). storage_gc_candidates keeps an object that a live row or one deleted
-- less than 30 days ago names (Undo and restore find their bytes); storage_gc_done sends such a row that lost its
-- object back to pending_upload.

-- ---------------------------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------------------------

create table public.collection_media (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  field_versions jsonb not null default '{}'::jsonb check (jsonb_typeof(field_versions) = 'object'),
  seq bigint not null,
  collection_id uuid not null,
  role text not null check (role in ('cover')),
  mime text not null check (mime in ('image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif')),
  width int check (width is null or width > 0),
  height int check (height is null or height > 0),
  bytes bigint not null check (bytes between 1 and 52428800),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bucket text not null check (bucket = 'originals'),
  storage_path text not null,
  state text not null check (state in ('pending_upload', 'uploaded', 'failed')),
  check (storage_path = user_id::text || '/' || sha256),
  unique (user_id, id),
  foreign key (user_id, collection_id) references public.collections (user_id, id)
);
create index collection_media_user_seq_idx on public.collection_media (user_id, seq);
create index collection_media_collection_idx on public.collection_media (user_id, collection_id);
-- storage_gc_candidates and storage_gc_done look rows up by object.
create index collection_media_object_idx on public.collection_media (bucket, storage_path);

-- not valid, then validate: the check of the existing rows takes a SHARE UPDATE EXCLUSIVE lock, not the ACCESS
-- EXCLUSIVE one of a plain add, so pushes go on while change_log is scanned.
alter table app_private.change_log drop constraint change_log_entity_check;
alter table app_private.change_log add constraint change_log_entity_check check (entity in (
  'items', 'assets', 'collections', 'item_collections', 'item_tags', 'tag_rules', 'note_revisions',
  'item_links', 'product_details', 'auction_details', 'price_observations', 'reminders',
  'reminder_deliveries', 'reading_content', 'transcripts', 'devices', 'user_settings',
  'reminder_schedule_state', 'auctions', 'auction_lots', 'item_attributes', 'assistant_calls',
  'research_reports', 'plan_entries', 'assistant_profile', 'past_purchases', 'page_blocks', 'collection_places',
  'stacks', 'collection_media')) not valid;
alter table app_private.change_log validate constraint change_log_entity_check;

-- RLS and grants as in 0002: select own; writes through apply_change only.
alter table public.collection_media enable row level security;
revoke all on table public.collection_media from public, anon, authenticated;
grant select on table public.collection_media to authenticated;
create policy collection_media_select_own on public.collection_media
  for select to authenticated using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------------------------
-- Entity catalog, pull order, account tables
-- ---------------------------------------------------------------------------------------------

-- 0031 (WP-10.31) defines the version before this one.
alter function app_private.entity_spec(text) rename to entity_spec_0031;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'collection_media' then '{
      "create": ["collection_id", "role", "mime", "width", "height", "bytes", "sha256", "bucket", "storage_path"],
      "write": ["state"], "refs": {"collection_id": "collections"}, "delete": true}'::jsonb
    else app_private.entity_spec_0031(p_entity)
  end
$$;

alter function app_private.pull_entities() rename to pull_entities_0028;

-- After page_blocks (and every entity before it): a row names its collection. Old clients load an entity they do
-- not know as nothing.
create function app_private.pull_entities() returns text[]
language sql
immutable
set search_path = ''
as $$
  select app_private.pull_entities_0028() || array['collection_media']
$$;

create or replace function app_private.account_tables() returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'collection_media', 'stacks', 'collection_places', 'page_blocks',
    'plan_entries', 'research_reports', 'past_purchases', 'assistant_profile',
    'assistant_calls', 'item_attributes', 'auction_lots', 'auctions',
    'reminder_deliveries', 'reminder_schedule_state', 'reminders', 'price_observations', 'reading_content',
    'transcripts', 'item_links', 'item_tags', 'item_collections', 'note_revisions', 'product_details',
    'auction_details', 'user_settings', 'assets', 'tag_rules', 'collections', 'items', 'devices']
$$;

-- ---------------------------------------------------------------------------------------------
-- apply_change: uploaded is server-maintained
-- ---------------------------------------------------------------------------------------------

-- As for assets (0005, 02 §8): only media_mark_uploaded writes state uploaded, after it checked the object. A client
-- that creates or writes a row uploaded is refused (forbidden_field); a client's state write to a row already
-- uploaded loses (the bytes are on the server) and the rest of the change applies. Other writes go to the 0019
-- version unchanged.
alter function app_private.apply_change(uuid, text, uuid, text, jsonb, text) rename to apply_change_0019;

create function app_private.apply_change(
  p_uid uuid, p_entity text, p_id uuid, p_op text, p_payload jsonb, p_actor text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_state text;
begin
  if p_entity = 'collection_media' and p_op = 'upsert' and p_actor ~ '^device:'
     and jsonb_typeof(p_payload -> 'fields') = 'object' and p_payload -> 'fields' ? 'state' then
    if p_payload -> 'fields' ->> 'state' = 'uploaded' then
      return jsonb_build_object('status', 'forbidden_field', 'field', 'state');
    end if;
    select m.state into v_state from public.collection_media m where m.id = p_id and m.user_id = p_uid;
    if v_state = 'uploaded' then
      p_payload := jsonb_set(p_payload, '{fields}', (p_payload -> 'fields') - 'state');
      if jsonb_typeof(p_payload -> 'versions') = 'object' then
        p_payload := jsonb_set(p_payload, '{versions}', (p_payload -> 'versions') - 'state');
      end if;
    end if;
  end if;
  return app_private.apply_change_0019(p_uid, p_entity, p_id, p_op, p_payload, p_actor);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- media_mark_uploaded
-- ---------------------------------------------------------------------------------------------

-- media_mark_uploaded({protocol_version, media_id}) -> {status: applied, seq, media} | object_missing |
--   size_mismatch | forbidden_reference | account_deleted, upgrade_required, server_time}
-- The asset_mark_uploaded of a collection_media row (0010): the object must exist with the row's size. A deleted
-- row is marked too (a replaced cover that Undo restores keeps its bytes).
create function public.media_mark_uploaded(p jsonb) returns jsonb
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
  v_media public.collection_media;
  v_size text;
  v_res jsonb;
  v_row jsonb;
  v_tail jsonb := jsonb_build_object('upgrade_required', false, 'server_time', app_private.iso_utc(clock_timestamp()));
begin
  perform app_private.require_object(p);
  v_gate := app_private.protocol_check(p);
  if v_gate is not null then
    return v_gate;
  end if;
  v_id := app_private.try_uuid(p ->> 'media_id');
  if v_id is null then
    raise exception 'media_id must be a uuid' using errcode = '22023';
  end if;
  perform app_private.lock_user(v_uid);
  v_gate := app_private.deletion_gate(v_uid);
  if v_gate is not null then
    return v_gate;
  end if;
  select * into v_media from public.collection_media m where m.id = v_id;
  if v_media.id is null or v_media.user_id <> v_uid then
    return jsonb_build_object('status', 'forbidden_reference', 'field', 'media_id') || v_tail;
  end if;
  select o.metadata ->> 'size' into v_size from storage.objects o
  where o.bucket_id = v_media.bucket and o.name = v_media.storage_path;
  if not found then
    return jsonb_build_object('status', 'object_missing') || v_tail;
  end if;
  if v_size is distinct from v_media.bytes::text then
    return jsonb_build_object('status', 'size_mismatch', 'expected_bytes', v_media.bytes,
      'actual_bytes', case when v_size ~ '^[0-9]{1,18}$' then v_size::bigint end) || v_tail;
  end if;
  if v_media.state <> 'uploaded' then
    v_res := app_private.apply_change(v_uid, 'collection_media', v_id, 'upsert',
      '{"fields": {"state": "uploaded"}}', 'system');
    if v_res ->> 'status' <> 'applied' then
      return (v_res - 'changed') || v_tail;
    end if;
    perform app_private.broadcast_latest(v_uid);
  end if;
  select to_jsonb(m) into v_row from public.collection_media m where m.id = v_id;
  return jsonb_build_object('status', 'applied', 'seq', (v_row ->> 'seq')::bigint,
    'media', app_private.row_json('collection_media', v_row)) || v_tail;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Storage GC (0011)
-- ---------------------------------------------------------------------------------------------

-- storage_gc_candidates({limit}) -> {objects: [{bucket, path, bytes, created_at}], server_time}
-- As in 0011, and an object that a collection_media row names is kept while the row is live or was deleted less
-- than 30 days ago.
create or replace function public.storage_gc_candidates(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_limit int;
  v_objects jsonb;
begin
  perform app_private.require_object(p);
  v_limit := least(greatest(coalesce(app_private.int_param(p, 'limit'), 1000), 1), 1000);
  select coalesce(jsonb_agg(jsonb_build_object('bucket', o.bucket_id, 'path', o.name,
           'bytes', (o.metadata ->> 'size')::bigint, 'created_at', app_private.iso_utc(o.created_at))
           order by o.bucket_id, o.name), '[]')
  into v_objects
  from (
    select o.bucket_id, o.name, o.metadata, o.created_at from storage.objects o
    where o.bucket_id in ('originals', 'derived') and o.created_at < now() - interval '24 hours'
      and not exists (select 1 from public.assets a where a.bucket = o.bucket_id and a.storage_path = o.name)
      and not exists (select 1 from public.collection_media m
        where m.bucket = o.bucket_id and m.storage_path = o.name
          and (m.deleted_at is null or m.deleted_at > now() - interval '30 days'))
    order by o.bucket_id, o.name
    limit v_limit) o;
  return jsonb_build_object('objects', v_objects, 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

alter function public.storage_gc_done(jsonb) rename to storage_gc_done_0011;
alter function public.storage_gc_done_0011(jsonb) set schema app_private;

-- storage_gc_done({objects}) -> as in 0011; rearmed also lists the collection_media rows that lost their object:
-- each uploaded row naming a removed object goes back to pending_upload, so the browser that still has the bytes
-- uploads them again (others show the cover's empty band).
create function public.storage_gc_done(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_out jsonb;
  v_obj record;
  v_media record;
  v_res jsonb;
  v_rearmed jsonb := '[]';
  v_users uuid[] := '{}';
  v_user uuid;
begin
  v_out := app_private.storage_gc_done_0011(p);
  for v_obj in
    select distinct e ->> 'bucket' as bucket, e ->> 'path' as path
    from jsonb_array_elements(p -> 'objects') e order by 1, 2
  loop
    continue when exists (select 1 from storage.objects o where o.bucket_id = v_obj.bucket and o.name = v_obj.path);
    for v_media in
      select m.id, m.user_id from public.collection_media m
      where m.bucket = v_obj.bucket and m.storage_path = v_obj.path and m.state = 'uploaded'
      order by m.user_id, m.id
    loop
      perform app_private.lock_user(v_media.user_id);
      v_res := app_private.apply_change(v_media.user_id, 'collection_media', v_media.id, 'upsert',
        '{"fields": {"state": "pending_upload"}}', 'system');
      continue when v_res ->> 'status' <> 'applied';
      v_users := v_users || v_media.user_id;
      v_rearmed := v_rearmed || to_jsonb(v_media.id);
    end loop;
  end loop;
  foreach v_user in array array(select distinct u from unnest(v_users) u) loop
    perform app_private.broadcast_latest(v_user);
  end loop;
  return jsonb_set(v_out, '{rearmed}', (v_out -> 'rearmed') || v_rearmed);
end;
$$;

revoke all on function app_private.apply_change_0019(uuid, text, uuid, text, jsonb, text)
  from public, anon, authenticated, service_role;
revoke all on function app_private.apply_change(uuid, text, uuid, text, jsonb, text)
  from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec_0031(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
revoke all on function app_private.pull_entities_0028() from public, anon, authenticated, service_role;
revoke all on function app_private.pull_entities() from public, anon, authenticated, service_role;
revoke all on function app_private.account_tables() from public, anon, authenticated, service_role;
revoke all on function public.media_mark_uploaded(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.media_mark_uploaded(jsonb) to authenticated;
revoke all on function public.storage_gc_candidates(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.storage_gc_candidates(jsonb) to service_role;
revoke all on function app_private.storage_gc_done_0011(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.storage_gc_done(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.storage_gc_done(jsonb) to service_role;
