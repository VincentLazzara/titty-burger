-- Single write path (WP-0.5a, docs/dev-plan/02 §0, §1, §6, §7): the per-user lock, seq, change_log,
-- field allow-lists, reference ownership checks and scalar last-writer-wins for every entity.
-- apply_change calls the 0.5b merge helpers in 0007_merge_rules.sql (map keys, tag_norm, tag rules,
-- collection nesting), the 0.5c note helpers in 0008_note_revisions.sql, and the 0.5d ops restore and purge
-- (purge_item in 0009_tombstones_retention.sql) and job side effects (after_change in 0010_jobs.sql).
-- Every function here is internal: no role has EXECUTE.

-- ---------------------------------------------------------------------------------------------
-- Small helpers
-- ---------------------------------------------------------------------------------------------

create function app_private.try_uuid(p text) returns uuid
language sql
immutable
set search_path = ''
as $$
  select case when p ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then p::uuid end
$$;

create function app_private.epoch_ms(p_ts timestamptz) returns bigint
language sql
immutable
set search_path = ''
as $$
  select floor(extract(epoch from p_ts) * 1000)::bigint
$$;

-- ISO 8601 UTC with milliseconds, the wire format for server_time.
create function app_private.iso_utc(p_ts timestamptz) returns text
language sql
immutable
set search_path = ''
as $$
  select to_char(p_ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
$$;

-- 02 §6: an ms more than 300 s ahead of the server becomes the server ms; counter and device stay.
create function app_private.hlc_clamp(p_hlc text, p_now_ms bigint) returns text
language sql
immutable
set search_path = ''
as $$
  select case when app_private.hlc_ms(p_hlc) > p_now_ms + 300000
    then lpad(p_now_ms::text, 15, '0') || substr(p_hlc, 16)
    else p_hlc end
$$;

-- hlc_clamp for a client version compared with the stored p_prev. A clamped version that is not
-- above p_prev becomes the successor of p_prev, so a fast device's later edits in one push still win.
create function app_private.hlc_clamp_over(p_hlc text, p_now_ms bigint, p_prev text) returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_hlc text := app_private.hlc_clamp(p_hlc, p_now_ms);
  v_counter int;
begin
  if v_hlc = p_hlc or app_private.hlc_newer(v_hlc, p_prev) then
    return v_hlc;
  end if;
  v_counter := split_part(p_prev, ':', 2)::int;
  if v_counter >= 99999 then
    return app_private.hlc_make(app_private.hlc_ms(p_prev) + 1, 0, split_part(p_hlc, ':', 3));
  end if;
  return app_private.hlc_make(app_private.hlc_ms(p_prev), v_counter + 1, split_part(p_hlc, ':', 3));
end;
$$;

-- A server version (device part 'server') that is newer than p_prev, so server writes always win.
create function app_private.hlc_server_after(p_prev text) returns text
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_ts timestamptz := clock_timestamp();
  v_hlc text := app_private.hlc_make(
    app_private.epoch_ms(v_ts), (floor(extract(epoch from v_ts) * 1000000)::bigint % 1000)::int, 'server');
  v_counter int;
begin
  if p_prev is null or app_private.hlc_newer(v_hlc, p_prev) then
    return v_hlc;
  end if;
  v_counter := split_part(p_prev, ':', 2)::int;
  if v_counter >= 99999 then
    return app_private.hlc_make(app_private.hlc_ms(p_prev) + 1, 0, 'server');
  end if;
  return app_private.hlc_make(app_private.hlc_ms(p_prev), v_counter + 1, 'server');
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Lock, seq, change_log, broadcast
-- ---------------------------------------------------------------------------------------------

-- 02 §1: every writer locks the user's counter row first, inserting it on first use.
create function app_private.lock_user(p_uid uuid) returns app_private.sync_counters
language plpgsql
set search_path = ''
as $$
declare
  v_row app_private.sync_counters;
begin
  select * into v_row from app_private.sync_counters where user_id = p_uid for update;
  if not found then
    insert into app_private.sync_counters (user_id) values (p_uid) on conflict (user_id) do nothing;
    select * into v_row from app_private.sync_counters where user_id = p_uid for update;
  end if;
  return v_row;
end;
$$;

create function app_private.next_seq(p_uid uuid) returns bigint
language sql
set search_path = ''
as $$
  update app_private.sync_counters set next_seq = next_seq + 1
  where user_id = p_uid
  returning next_seq - 1
$$;

create function app_private.log_change(
  p_uid uuid, p_seq bigint, p_entity text, p_id uuid, p_op text, p_actor text
) returns void
language sql
set search_path = ''
as $$
  insert into app_private.change_log (user_id, seq, entity, entity_id, op, actor, at)
  values (p_uid, p_seq, p_entity, p_id, p_op, p_actor, now())
$$;

-- Stub until WP-0.5e sends {seq} on topic 'user:<uid>'. Callers invoke it once per RPC.
create function app_private.broadcast(p_uid uuid, p_seq bigint) returns void
language plpgsql
set search_path = ''
as $$
begin
  null;
end;
$$;

-- Silent fields (02 devices): no seq, no change_log, no broadcast.
create function app_private.touch_device(p_uid uuid, p_device_id uuid, p_pull_seq bigint) returns void
language sql
set search_path = ''
as $$
  update public.devices
  set last_seen_at = now(), last_pull_seq = coalesce(p_pull_seq, last_pull_seq)
  where id = p_device_id and user_id = p_uid
$$;

-- ---------------------------------------------------------------------------------------------
-- Entity catalog (02 "Client-writable fields")
--   create:     client may write on insert; later writes must match or be stale, else forbidden_field
--   write:      client may write at any time (last-writer-wins)
--   register:   devices, through register_device only
--   refs:       column -> entity whose row must belong to the user
--   array_refs: uuid[] column -> entity
--   item:       how to find the parent item for the purged check: id | item_id | reminder_id
--   delete:     op delete allowed (items also take restore and purge)
-- ---------------------------------------------------------------------------------------------

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select (case p_entity
    when 'items' then '{
      "create": ["type", "captured_by", "source_url", "source_title", "source_domain"],
      "write": ["title", "dominant_color", "favorite", "archived", "cover_asset_id"],
      "refs": {"cover_asset_id": "assets"}, "item": "id", "delete": true}'
    when 'assets' then '{
      "create": ["item_id", "role", "acquisition", "source_image_url", "mime", "width", "height", "bytes",
                 "sha256", "bucket", "storage_path", "state", "origin_device_id"],
      "write": [],
      "refs": {"item_id": "items", "origin_device_id": "devices"}, "item": "item_id", "delete": false}'
    when 'collections' then '{
      "create": [], "write": ["name", "parent_id", "sort_key"],
      "refs": {"parent_id": "collections"}, "delete": true}'
    when 'item_collections' then '{
      "create": ["item_id", "collection_id", "added_at"], "write": [],
      "refs": {"item_id": "items", "collection_id": "collections"}, "item": "item_id", "delete": true}'
    when 'item_tags' then '{
      "create": ["item_id", "tag", "tag_norm", "source", "rule_id", "added_at"], "write": [],
      "refs": {"item_id": "items", "rule_id": "tag_rules"}, "item": "item_id", "delete": true}'
    when 'tag_rules' then '{
      "create": [], "write": ["match_kind", "match_value", "tag", "enabled"], "delete": true}'
    when 'note_revisions' then '{
      "create": ["item_id", "parent_rev_id", "resolves", "device_id", "body_md"], "write": [],
      "refs": {"item_id": "items", "parent_rev_id": "note_revisions", "device_id": "devices"},
      "array_refs": {"resolves": "note_revisions"}, "item": "item_id", "delete": false}'
    when 'item_links' then '{
      "create": [], "write": ["item_id", "related_item_id", "url", "relation", "note"],
      "refs": {"item_id": "items", "related_item_id": "items"}, "item": "item_id", "delete": true}'
    when 'product_details' then '{
      "create": [],
      "write": ["site", "listing_id", "shop", "price", "currency", "condition", "variant", "category",
                "gallery", "polish_params"],
      "array_refs": {"gallery": "assets"}, "item": "id", "delete": false}'
    when 'auction_details' then '{
      "create": ["observed_starts_at", "observed_ends_at", "observed_tz_assumed", "observed_current_bid",
                 "observed_starting_bid", "observed_bid_count", "observed_status", "observed_at",
                 "observed_by"],
      "write": ["kind", "house", "auction_title", "lot_number", "parent_url", "pickup_location", "pickup_lat",
                "pickup_lng", "buyers_premium_pct", "estimate_low", "estimate_high", "currency",
                "user_overrides", "refresh_enabled", "refresh_capability"],
      "refs": {"last_refreshed_by": "devices"}, "item": "id", "delete": false}'
    when 'price_observations' then '{
      "client": false, "refs": {"item_id": "items", "device_id": "devices"}, "item": "item_id",
      "delete": false}'
    when 'reminders' then '{
      "create": ["item_id"], "write": ["kind", "lead_seconds", "fire_at_requested", "anchor", "devices"],
      "refs": {"item_id": "items"}, "array_refs": {"devices": "devices"}, "item": "item_id", "delete": true}'
    when 'reminder_deliveries' then '{
      "client": false, "refs": {"reminder_id": "reminders", "device_id": "devices"}, "item": "reminder_id",
      "delete": false}'
    when 'reading_content' then '{
      "create": ["state"], "write": [], "refs": {"html_asset_id": "assets"}, "item": "id", "delete": false}'
    when 'transcripts' then '{
      "create": ["state"], "write": [], "refs": {"segments_asset_id": "assets"}, "item": "id",
      "delete": false}'
    when 'devices' then '{
      "client": false,
      "register": ["platform", "name", "apns_token", "apns_env", "apns_topic", "notifications",
                   "protocol_version", "app_version"],
      "delete": false}'
    when 'user_settings' then '{
      "create": [],
      "write": ["home_label", "home_lat", "home_lng", "default_collection_id", "hover_save_sites", "min_image_px",
                "reminder_default_lead_seconds", "reminder_default_devices", "refresh_enabled", "server_refresh"],
      "refs": {"default_collection_id": "collections"}, "array_refs": {"reminder_default_devices": "devices"},
      "delete": false}'
    when 'reminder_schedule_state' then '{
      "create": ["reminder_id", "device_id"],
      "write": ["scheduled_rev", "presented_rev", "opened_rev", "scheduled_at", "presented_at", "opened_at"],
      "refs": {"reminder_id": "reminders", "device_id": "devices"}, "item": "reminder_id", "delete": false}'
  end)::jsonb
$$;

-- Entities clients pull, in snapshot order (parents before children). reminder_schedule_state is
-- push-only.
create function app_private.pull_entities() returns text[]
language sql
immutable
set search_path = ''
as $$
  select array[
    'devices', 'items', 'collections', 'tag_rules', 'assets', 'item_collections', 'item_tags',
    'note_revisions', 'item_links', 'product_details', 'auction_details', 'price_observations', 'reminders',
    'reminder_deliveries', 'reading_content', 'transcripts', 'user_settings']
$$;

-- The row as clients receive it: server-only columns removed; a purged item is only its tombstone.
create function app_private.row_json(p_entity text, p_row jsonb) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when p_entity = 'items' and p_row ->> 'purged_at' is not null then jsonb_build_object(
      'id', p_row -> 'id', 'seq', p_row -> 'seq', 'deleted_at', p_row -> 'deleted_at',
      'purged_at', p_row -> 'purged_at')
    else p_row - array['search', 'content_text', 'text']
  end
$$;

create function app_private.owns(p_uid uuid, p_entity text, p_id uuid) returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  v_found boolean;
begin
  execute format('select exists (select 1 from public.%I where id = $1 and user_id = $2)', p_entity)
    into v_found using p_id, p_uid;
  return v_found;
end;
$$;

-- Columns a server actor may write: real, non-generated, not maintained by apply_change itself.
create function app_private.server_columns(p_entity text) returns text[]
language sql
stable
set search_path = ''
as $$
  select coalesce(array_agg(a.attname::text), '{}')
  from pg_catalog.pg_attribute a
  where a.attrelid = pg_catalog.to_regclass('public.' || p_entity)
    and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
    and a.attname not in ('id', 'user_id', 'created_at', 'updated_at', 'deleted_at', 'field_versions', 'seq')
$$;

-- ---------------------------------------------------------------------------------------------
-- apply_change
-- ---------------------------------------------------------------------------------------------

-- p_payload: {fields, versions} for upsert and register; {versions: {deleted_at}} for delete and restore
-- (items); nothing for purge (items).
-- p_actor: 'device:<id>' (client allow-lists, client versions, clamp) or worker | cron | system (any
-- server column, server versions that always win).
-- Returns {status, seq, changed} or {status, field, detail}; target_deleted and purged add deleted_at, purged_at.
create function app_private.apply_change(
  p_uid uuid, p_entity text, p_id uuid, p_op text, p_payload jsonb, p_actor text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_spec jsonb := app_private.entity_spec(p_entity);
  v_client boolean;
  v_device uuid;
  v_now timestamptz := now();
  v_now_ms bigint := app_private.epoch_ms(now());
  v_cur jsonb;
  v_fv jsonb;
  v_fields jsonb;
  v_versions jsonb;
  v_vers jsonb := '{}';
  v_norm jsonb;
  v_allowed jsonb;
  v_key text;
  v_target text;
  v_ver text;
  v_apply text[] := '{}';
  v_item_id uuid;
  v_item record;
  v_seq bigint;
  v_ids uuid[];
  v_kind text;
  v_value text;
  v_cols text;
  v_server text := app_private.hlc_server_after(null);
  v_maps text[] := app_private.map_fields(p_entity);
  v_map jsonb;
begin
  if p_uid is null then
    raise exception 'apply_change: user id is required' using errcode = '22004';
  end if;
  if p_actor ~ '^device:' then
    v_client := true;
    v_device := app_private.try_uuid(substr(p_actor, 8));
    if v_device is null then
      raise exception 'apply_change: bad actor %', p_actor using errcode = '22023';
    end if;
  elsif p_actor in ('worker', 'cron', 'system') then
    v_client := false;
  else
    raise exception 'apply_change: bad actor %', p_actor using errcode = '22023';
  end if;

  perform app_private.lock_user(p_uid);

  if v_spec is null then
    return jsonb_build_object('status', 'invalid', 'detail', 'unknown entity');
  end if;
  if p_id is null then
    return jsonb_build_object('status', 'invalid', 'detail', 'id must be a uuid');
  end if;
  if p_op is null or p_op not in ('upsert', 'delete', 'register', 'restore', 'purge')
     or (p_op = 'register' and (p_entity <> 'devices' or not v_client))
     or (p_op in ('restore', 'purge') and p_entity <> 'items')
     or (p_op = 'upsert' and v_client and coalesce((v_spec ->> 'client')::boolean, true) = false)
     or (p_op = 'delete' and not (v_spec ->> 'delete')::boolean) then
    return jsonb_build_object('status', 'invalid', 'detail', format('op %s is not supported for %s', p_op, p_entity));
  end if;

  execute format('select to_jsonb(t) from public.%I t where t.id = $1', p_entity) into v_cur using p_id;
  if v_cur is not null and (v_cur ->> 'user_id')::uuid <> p_uid then
    return jsonb_build_object('status', 'forbidden_reference', 'field', 'id');
  end if;
  v_fv := coalesce(v_cur -> 'field_versions', '{}');

  v_fields := coalesce(p_payload -> 'fields', '{}');
  v_versions := coalesce(p_payload -> 'versions', '{}');
  if jsonb_typeof(v_fields) <> 'object' or jsonb_typeof(v_versions) <> 'object' then
    return jsonb_build_object('status', 'invalid', 'detail', 'fields and versions must be objects');
  end if;
  -- 02 conventions: user_id never comes from a payload. A matching id is redundant.
  if v_fields ? 'id' and app_private.try_uuid(v_fields ->> 'id') is distinct from p_id then
    return jsonb_build_object('status', 'invalid', 'detail', 'fields.id differs from id');
  end if;
  v_fields := v_fields - 'user_id' - 'id';

  -- 02 §3 step 2: a purged item (or a child of one) rejects every change.
  v_item_id := case v_spec ->> 'item'
    when 'id' then p_id
    when 'item_id' then coalesce((v_cur ->> 'item_id')::uuid, app_private.try_uuid(v_fields ->> 'item_id'))
    when 'reminder_id' then (
      select r.item_id from public.reminders r
      where r.user_id = p_uid
        and r.id = coalesce((v_cur ->> 'reminder_id')::uuid, app_private.try_uuid(v_fields ->> 'reminder_id')))
  end;
  if v_item_id is not null then
    select i.deleted_at, i.purged_at, i.seq into v_item from public.items i where i.id = v_item_id and i.user_id = p_uid;
    -- 02 §7: a restore after purge is purged; a repeated purge changes nothing.
    if v_item.purged_at is not null and p_op = 'purge' then
      return jsonb_build_object('status', 'applied', 'seq', v_item.seq, 'changed', false);
    elsif v_item.purged_at is not null then
      return jsonb_build_object('status', case when p_op = 'restore' then 'purged' else 'target_deleted' end,
        'deleted_at', app_private.iso_utc(v_item.deleted_at), 'purged_at', app_private.iso_utc(v_item.purged_at));
    end if;
  end if;

  if p_op = 'purge' then
    if v_cur is null then
      return jsonb_build_object('status', 'invalid', 'detail', 'row not found');
    end if;
    v_seq := app_private.purge_item(p_uid, p_id, p_actor);
    perform app_private.after_change(p_uid, p_entity, p_id, p_op, p_actor);
    return jsonb_build_object('status', 'applied', 'seq', v_seq, 'changed', true);
  end if;

  -- 02 §7: deleted_at is last-writer-wins between delete and restore. Other fields never clear it.
  if p_op in ('delete', 'restore') then
    if v_client then
      v_ver := v_versions ->> 'deleted_at';
      if not app_private.hlc_valid(v_ver) then
        return jsonb_build_object('status', 'invalid', 'field', 'deleted_at', 'detail', 'missing or malformed version');
      end if;
      v_ver := app_private.hlc_clamp_over(v_ver, v_now_ms, v_fv ->> 'deleted_at');
    else
      v_ver := case when app_private.hlc_newer(v_server, v_fv ->> 'deleted_at') then v_server
                    else app_private.hlc_server_after(v_fv ->> 'deleted_at') end;
    end if;
    if v_cur is null then
      return jsonb_build_object('status', 'invalid', 'detail', 'row not found');
    end if;
    if not app_private.hlc_newer(v_ver, v_fv ->> 'deleted_at') then
      return jsonb_build_object('status', 'applied', 'seq', (v_cur ->> 'seq')::bigint, 'changed', false);
    end if;
    v_seq := app_private.next_seq(p_uid);
    execute format(
      'update public.%I set deleted_at = case when $5 = ''delete'' then coalesce(deleted_at, $1) end,
         field_versions = $2, seq = $3, updated_at = $1
       where id = $4', p_entity)
      using v_now, v_fv || jsonb_build_object('deleted_at', v_ver), v_seq, p_id, p_op;
    perform app_private.log_change(p_uid, v_seq, p_entity, p_id, 'upsert', p_actor);
    perform app_private.after_change(p_uid, p_entity, p_id, p_op, p_actor);
    return jsonb_build_object('status', 'applied', 'seq', v_seq, 'changed', true);
  end if;

  -- upsert and register: allow-list, then versions.
  v_allowed := case
    when p_op = 'register' then v_spec -> 'register'
    when v_client then coalesce(v_spec -> 'create', '[]') || coalesce(v_spec -> 'write', '[]')
    else to_jsonb(app_private.server_columns(p_entity))
  end;
  for v_key in select jsonb_object_keys(v_fields) loop
    if not v_allowed ? v_key then
      return jsonb_build_object('status', 'forbidden_field', 'field', v_key);
    end if;
    if v_key = any(v_maps) then
      -- Map fields: one version per key, '<field>.<key>' (0007).
      v_map := app_private.map_versions(v_key, v_fields -> v_key, v_versions, v_fv, v_now_ms,
        case when v_client then null else v_server end);
      if v_map ? 'status' then
        return v_map;
      end if;
      v_vers := v_vers || v_map;
    elsif v_client and p_op = 'upsert' then
      v_ver := v_versions ->> v_key;
      if not app_private.hlc_valid(v_ver) then
        return jsonb_build_object('status', 'invalid', 'field', v_key, 'detail', 'missing or malformed version');
      end if;
      v_vers := v_vers || jsonb_build_object(v_key, app_private.hlc_clamp_over(v_ver, v_now_ms, v_fv ->> v_key));
    else
      v_vers := v_vers || jsonb_build_object(v_key, case when app_private.hlc_newer(v_server, v_fv ->> v_key)
        then v_server else app_private.hlc_server_after(v_fv ->> v_key) end);
    end if;
  end loop;

  begin
    execute format('select to_jsonb(r) from jsonb_populate_record(null::public.%I, $1) r', p_entity)
      into v_norm using v_fields;
    select coalesce(jsonb_object_agg(k, v_norm -> k), '{}') into v_norm from jsonb_object_keys(v_fields) k;

    -- 02 note_revisions: a missing parent or resolved revision is invalid; another user's stays
    -- forbidden_reference below.
    if p_entity = 'note_revisions' and v_cur is null then
      v_map := app_private.note_ref_error(v_norm, false);
      if v_map is not null then
        return v_map;
      end if;
    end if;

    -- 02 §1: every referenced id belongs to the user, already or earlier in the batch.
    for v_key, v_target in select * from jsonb_each_text(coalesce(v_spec -> 'refs', '{}')) loop
      if v_norm ->> v_key is not null and not app_private.owns(p_uid, v_target, (v_norm ->> v_key)::uuid) then
        return jsonb_build_object('status', 'forbidden_reference', 'field', v_key);
      end if;
    end loop;
    for v_key, v_target in select * from jsonb_each_text(coalesce(v_spec -> 'array_refs', '{}')) loop
      if jsonb_typeof(v_norm -> v_key) = 'array' then
        select array_agg(distinct e::uuid) filter (where e is not null) into v_ids
          from jsonb_array_elements_text(v_norm -> v_key) e;
        if v_ids is not null and not app_private.owns_all(p_uid, v_target, v_ids) then
          return jsonb_build_object('status', 'forbidden_reference', 'field', v_key);
        end if;
      end if;
    end loop;
    if v_spec ->> 'item' = 'id' and p_entity <> 'items' and not app_private.owns(p_uid, 'items', p_id) then
      return jsonb_build_object('status', 'forbidden_reference', 'field', 'id');
    end if;
    if p_entity = 'user_settings' and p_id <> p_uid then
      return jsonb_build_object('status', 'forbidden_reference', 'field', 'id');
    end if;
    -- A collection rule's match_value is a collection id. Updates check the merged row below.
    if p_entity = 'tag_rules' and v_cur is null and v_norm ->> 'match_kind' = 'collection'
       and not coalesce(app_private.owns(p_uid, 'collections', app_private.try_uuid(v_norm ->> 'match_value')), false) then
      return jsonb_build_object('status', 'forbidden_reference', 'field', 'match_value');
    end if;
    if p_entity = 'reminder_schedule_state' and v_client
       and coalesce(v_norm ->> 'device_id', v_cur ->> 'device_id') is distinct from v_device::text then
      return jsonb_build_object('status', 'forbidden_reference', 'field', 'device_id');
    end if;

    if v_cur is null then
      -- Initial states that clients may set; later states are server-maintained.
      if v_client and (
           (p_entity = 'assets' and v_norm ->> 'state' not in ('pending_upload', 'failed'))
        or (p_entity = 'reading_content' and v_norm ->> 'state' <> 'link_saved')
        or (p_entity = 'transcripts' and v_norm ->> 'state' <> 'queued')) then
        return jsonb_build_object('status', 'forbidden_field', 'field', 'state');
      end if;
      foreach v_key in array v_maps loop
        continue when not v_fields ? v_key;
        v_fields := jsonb_set(v_fields, array[v_key],
          app_private.map_apply(v_key, null, v_fields -> v_key, v_vers, '{}', true) -> 'value');
      end loop;
      if p_entity = 'collections' then
        v_value := app_private.collection_nesting_error(p_uid, p_id, (v_norm ->> 'parent_id')::uuid);
        if v_value is not null then
          return jsonb_build_object('status', 'invalid', 'field', 'parent_id', 'detail', v_value);
        end if;
      elsif p_entity = 'note_revisions' then
        v_map := app_private.note_ref_error(v_norm, true);
        if v_map is not null then
          return v_map;
        end if;
      elsif p_entity = 'tag_rules' and coalesce(app_private.tag_norm(v_norm ->> 'tag'), '') = '' then
        return jsonb_build_object('status', 'invalid', 'field', 'tag', 'detail', 'tag is missing or empty');
      elsif p_entity = 'item_tags' then
        -- 02 item_tags: the server computes tag_norm; a rule row's id is uuid_v5(NS_RULE_TAG, item:rule).
        v_value := app_private.tag_norm(v_norm ->> 'tag');
        if coalesce(v_value, '') = '' then
          return jsonb_build_object('status', 'invalid', 'field', 'tag', 'detail', 'tag is missing or empty');
        end if;
        v_fields := v_fields || jsonb_build_object('tag_norm', v_value);
        v_vers := v_vers || jsonb_build_object('tag_norm', coalesce(v_vers ->> 'tag_norm', v_vers ->> 'tag'));
        if v_norm ->> 'source' = 'rule' and v_norm ->> 'item_id' is not null and v_norm ->> 'rule_id' is not null
           and p_id <> app_private.rule_tag_id((v_norm ->> 'item_id')::uuid, (v_norm ->> 'rule_id')::uuid) then
          return jsonb_build_object('status', 'invalid', 'field', 'id',
            'detail', 'a rule tag id is uuid_v5(NS_RULE_TAG, item_id:rule_id)');
        end if;
      end if;
      select string_agg(format('%I', k), ', '), string_agg(format('r.%I', k), ', ')
        into v_cols, v_value from jsonb_object_keys(v_fields) k;
      v_seq := app_private.next_seq(p_uid);
      execute format(
        'insert into public.%I (id, user_id, seq, field_versions, created_at, updated_at%s)
         select $1, $2, $3, $4, $5, $5%s from jsonb_populate_record(null::public.%I, $6) r',
        p_entity, coalesce(', ' || v_cols, ''), coalesce(', ' || v_value, ''), p_entity)
        using p_id, p_uid, v_seq, v_vers, v_now, v_fields;
      perform app_private.log_change(p_uid, v_seq, p_entity, p_id, 'upsert', p_actor);
      -- 02 tag_rules: rules apply on item insert and on membership insert.
      if p_entity = 'items' then
        perform app_private.apply_tag_rules(p_uid, p_id, null);
      elsif p_entity = 'item_collections' then
        perform app_private.apply_tag_rules(p_uid, (v_norm ->> 'item_id')::uuid, (v_norm ->> 'collection_id')::uuid);
      elsif p_entity = 'note_revisions' then
        -- 02 note_revisions: the leaves decide items.body_md and items.conflict.
        perform app_private.note_sync_item(p_uid, (v_norm ->> 'item_id')::uuid);
      end if;
      perform app_private.after_change(p_uid, p_entity, p_id, p_op, p_actor);
      return jsonb_build_object('status', 'applied', 'seq', v_seq, 'changed', true);
    end if;

    -- 02 note_revisions: immutable once pushed, whatever the version. The same values change nothing.
    if p_entity = 'note_revisions' then
      v_value := app_private.note_changed_field(v_cur, v_norm);
      if v_value is not null then
        return jsonb_build_object('status', 'invalid', 'field', v_value, 'detail', 'a pushed note revision cannot change');
      end if;
      return jsonb_build_object('status', 'applied', 'seq', (v_cur ->> 'seq')::bigint, 'changed', false);
    end if;

    -- 02 item_tags: the server may have added this rule row already. A client's copy changes nothing.
    if p_entity = 'item_tags' and v_client and v_cur ->> 'source' = 'rule' then
      foreach v_key in array array['item_id', 'source', 'rule_id'] loop
        if v_norm ? v_key and v_norm -> v_key is distinct from v_cur -> v_key then
          return jsonb_build_object('status', 'forbidden_field', 'field', v_key);
        end if;
      end loop;
      return jsonb_build_object('status', 'applied', 'seq', (v_cur ->> 'seq')::bigint, 'changed', false);
    end if;

    for v_key in select jsonb_object_keys(v_fields) loop
      if v_key = any(v_maps) then
        v_map := app_private.map_apply(v_key, v_cur -> v_key, v_fields -> v_key, v_vers, v_fv, v_client);
        continue when v_map -> 'versions' = '{}'::jsonb;
        v_fields := jsonb_set(v_fields, array[v_key], v_map -> 'value');
        v_fv := v_fv || (v_map -> 'versions');
        v_apply := v_apply || v_key;
        continue;
      end if;
      v_ver := v_vers ->> v_key;
      if v_client and p_op = 'upsert' and v_spec -> 'create' ? v_key then
        -- A replayed create matches or is stale. Only the origin device may later mark an asset failed.
        continue when v_norm -> v_key = v_cur -> v_key or not app_private.hlc_newer(v_ver, v_fv ->> v_key);
        if not (p_entity = 'assets' and v_key = 'state' and v_norm ->> v_key = 'failed'
                and v_cur ->> 'origin_device_id' = v_device::text) then
          return jsonb_build_object('status', 'forbidden_field', 'field', v_key);
        end if;
        -- uploaded is server-maintained (02 §8): the bytes are on the server, so failed loses.
        continue when v_cur ->> 'state' = 'uploaded';
      elsif v_client and p_op = 'upsert' then
        continue when not app_private.hlc_newer(v_ver, v_fv ->> v_key);
      else
        continue when v_norm -> v_key is not distinct from v_cur -> v_key;
      end if;
      v_apply := v_apply || v_key;
      v_fv := v_fv || jsonb_build_object(v_key, v_ver);
    end loop;

    if p_entity = 'tag_rules' and v_apply && array['match_kind', 'match_value'] then
      v_kind := case when 'match_kind' = any(v_apply) then v_norm else v_cur end ->> 'match_kind';
      v_value := case when 'match_value' = any(v_apply) then v_norm else v_cur end ->> 'match_value';
      if v_kind = 'collection'
         and not coalesce(app_private.owns(p_uid, 'collections', app_private.try_uuid(v_value)), false) then
        return jsonb_build_object('status', 'forbidden_reference', 'field', 'match_value');
      end if;
    end if;
    if p_entity = 'tag_rules' and 'tag' = any(v_apply) and coalesce(app_private.tag_norm(v_norm ->> 'tag'), '') = '' then
      return jsonb_build_object('status', 'invalid', 'field', 'tag', 'detail', 'tag is missing or empty');
    end if;
    if p_entity = 'collections' and 'parent_id' = any(v_apply) then
      v_value := app_private.collection_nesting_error(p_uid, p_id, (v_norm ->> 'parent_id')::uuid);
      if v_value is not null then
        return jsonb_build_object('status', 'invalid', 'field', 'parent_id', 'detail', v_value);
      end if;
    end if;
    if cardinality(v_apply) = 0 then
      return jsonb_build_object('status', 'applied', 'seq', (v_cur ->> 'seq')::bigint, 'changed', false);
    end if;
    select string_agg(format('%I = r.%I', k, k), ', ') into v_cols from unnest(v_apply) k;
    v_seq := app_private.next_seq(p_uid);
    execute format(
      'update public.%I t set %s, field_versions = $1, seq = $2, updated_at = $3
       from jsonb_populate_record(null::public.%I, $4) r where t.id = $5',
      p_entity, v_cols, p_entity)
      using v_fv, v_seq, v_now, v_fields, p_id;
    perform app_private.log_change(p_uid, v_seq, p_entity, p_id, 'upsert', p_actor);
    perform app_private.after_change(p_uid, p_entity, p_id, p_op, p_actor);
    return jsonb_build_object('status', 'applied', 'seq', v_seq, 'changed', true);
  exception
    when foreign_key_violation then
      return jsonb_build_object('status', 'forbidden_reference', 'detail', sqlerrm);
    when integrity_constraint_violation or data_exception then
      return jsonb_build_object('status', 'invalid', 'detail', sqlerrm, 'sqlstate', sqlstate);
  end;
end;
$$;

create function app_private.owns_all(p_uid uuid, p_entity text, p_ids uuid[]) returns boolean
language plpgsql
stable
set search_path = ''
as $$
declare
  v_count bigint;
begin
  execute format('select count(*) from public.%I where user_id = $1 and id = any($2)', p_entity)
    into v_count using p_uid, p_ids;
  return v_count = cardinality(p_ids);
end;
$$;

revoke all on function app_private.try_uuid(text) from public, anon, authenticated, service_role;
revoke all on function app_private.epoch_ms(timestamptz) from public, anon, authenticated, service_role;
revoke all on function app_private.iso_utc(timestamptz) from public, anon, authenticated, service_role;
revoke all on function app_private.hlc_clamp(text, bigint) from public, anon, authenticated, service_role;
revoke all on function app_private.hlc_clamp_over(text, bigint, text) from public, anon, authenticated, service_role;
revoke all on function app_private.hlc_server_after(text) from public, anon, authenticated, service_role;
revoke all on function app_private.lock_user(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.next_seq(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.log_change(uuid, bigint, text, uuid, text, text)
  from public, anon, authenticated, service_role;
revoke all on function app_private.broadcast(uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function app_private.touch_device(uuid, uuid, bigint) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
revoke all on function app_private.pull_entities() from public, anon, authenticated, service_role;
revoke all on function app_private.row_json(text, jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.owns(uuid, text, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.owns_all(uuid, text, uuid[]) from public, anon, authenticated, service_role;
revoke all on function app_private.server_columns(text) from public, anon, authenticated, service_role;
revoke all on function app_private.apply_change(uuid, text, uuid, text, jsonb, text)
  from public, anon, authenticated, service_role;
