-- Merge rules (WP-0.5b, docs/dev-plan/02 §7, item_tags, tag_rules, collections): per-key last-writer-wins
-- for map fields, tag normalization, tag rules with UUIDv5 row ids, one-level collection nesting.
-- apply_change (0005) calls these helpers. Fixtures: tools/fixtures/tag-norm-cases.json,
-- tag-rule-cases.json, url-normalization.json, uuid-namespaces.json. Every function here is internal.

-- ---------------------------------------------------------------------------------------------
-- Tags
-- ---------------------------------------------------------------------------------------------

-- NS_RULE_TAG in tools/fixtures/uuid-namespaces.json.
create function app_private.ns_rule_tag() returns uuid
language sql
immutable
set search_path = ''
as $$
  select '7cd054a6-3829-4d0e-a155-3b375c11692a'::uuid
$$;

-- 02 item_tags: rule-added rows have id uuid_v5(NS_RULE_TAG, '<item_id>:<rule_id>').
create function app_private.rule_tag_id(p_item_id uuid, p_rule_id uuid) returns uuid
language sql
immutable
strict
set search_path = ''
as $$
  select app_private.uuid_v5(app_private.ns_rule_tag(), p_item_id::text || ':' || p_rule_id::text)
$$;

-- tag-norm-cases.json steps: NFKC; capital sigma to small sigma (no Final_Sigma rule); full Unicode lower
-- case with no locale (ICU root); each run of White_Space to one space; trim. '' means not a valid tag.
create function app_private.tag_norm(p_tag text) returns text
language sql
immutable
strict
set search_path = ''
as $$
  select btrim(regexp_replace(
    lower(replace(normalize(p_tag, nfkc), chr(931), chr(963)) collate "und-x-icu"),
    '[\x9-\xd\x20\x85\xa0\x1680\x2000-\x200a\x2028\x2029\x202f\x205f\x3000]+', ' ', 'g'), ' ')
$$;

-- url-normalization.json host_steps: a host, or a pasted URL, as domain rules compare it. Null when empty.
create function app_private.norm_host(p_host text) returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(
      regexp_replace(regexp_replace(
        lower(btrim(p_host, E' \t\r\n')),
        '^[a-z][a-z0-9+.-]*://', ''),
        '[/?#].*$', ''),
        '^.*@', ''),
        ':[0-9]*$', ''),
        '\.+$', ''),
      '^www\.', ''),
    '')
$$;

-- tag-rule-cases.json: does a rule match an item (and, for collection rules, the collection it joins)?
create function app_private.rule_matches(
  p_kind text, p_value text, p_type text, p_domain text, p_collection_id uuid
) returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(case p_kind
    when 'domain' then (
      select h is not null and (d = h or right(d, length(h) + 1) = '.' || h)
      from (select app_private.norm_host(p_value) as h, app_private.norm_host(p_domain) as d) x)
    when 'type' then p_value = p_type
    when 'collection' then app_private.try_uuid(p_value) = p_collection_id
  end, false)
$$;

-- 02 tag_rules: on item insert (p_collection_id null) domain and type rules apply; on membership insert
-- collection rules for that collection apply. A rule row that exists, live or removed, is left alone, so a
-- removed rule tag never comes back. Rows go through apply_change as 'system', each with its own seq.
create function app_private.apply_tag_rules(p_uid uuid, p_item_id uuid, p_collection_id uuid) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_item record;
  v_rule record;
  v_id uuid;
begin
  select i.type, i.source_domain into v_item from public.items i where i.user_id = p_uid and i.id = p_item_id;
  if not found then
    return;
  end if;
  for v_rule in
    select r.id, r.tag from public.tag_rules r
    where r.user_id = p_uid and r.enabled and r.deleted_at is null
      and (case when p_collection_id is null then r.match_kind in ('domain', 'type')
                else r.match_kind = 'collection' end)
      and app_private.rule_matches(r.match_kind, r.match_value, v_item.type, v_item.source_domain, p_collection_id)
    order by r.id
  loop
    v_id := app_private.rule_tag_id(p_item_id, v_rule.id);
    continue when exists (select 1 from public.item_tags t where t.id = v_id);
    perform app_private.apply_change(p_uid, 'item_tags', v_id, 'upsert',
      jsonb_build_object('fields', jsonb_build_object('item_id', p_item_id, 'tag', v_rule.tag, 'source', 'rule',
        'rule_id', v_rule.id, 'added_at', now())), 'system');
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Map fields (02 §7): field_versions keys '<field>.<key>'; a JSON null value removes the key.
-- ---------------------------------------------------------------------------------------------

create function app_private.map_fields(p_entity text) returns text[]
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'product_details' then array['polish_params']
    when 'auction_details' then array['user_overrides']
    when 'user_settings' then array['hover_save_sites']
    else '{}'::text[]
  end
$$;

-- Versions for the keys of one map field in a change: {"<field>.<key>": hlc}, or {status, field, detail}.
-- A client version comes from versions['<field>.<key>'], else versions['<field>'], and is clamped per key.
-- p_server is the change's server version (null for clients). A null map changes no key.
create function app_private.map_versions(
  p_field text, p_value jsonb, p_versions jsonb, p_fv jsonb, p_now_ms bigint, p_server text
) returns jsonb
language plpgsql
volatile
set search_path = ''
as $$
declare
  v_out jsonb := '{}';
  v_key text;
  v_path text;
  v_ver text;
begin
  if p_value is null or p_value = 'null'::jsonb then
    return v_out;
  end if;
  if jsonb_typeof(p_value) <> 'object' then
    return jsonb_build_object('status', 'invalid', 'field', p_field, 'detail', 'a map field must be an object');
  end if;
  for v_key in select jsonb_object_keys(p_value) loop
    v_path := p_field || '.' || v_key;
    if v_key = '' then
      return jsonb_build_object('status', 'invalid', 'field', p_field, 'detail', 'a map key must not be empty');
    end if;
    if p_server is null then
      v_ver := coalesce(p_versions ->> v_path, p_versions ->> p_field);
      if not app_private.hlc_valid(v_ver) then
        return jsonb_build_object('status', 'invalid', 'field', v_path, 'detail', 'missing or malformed version');
      end if;
      v_ver := app_private.hlc_clamp_over(v_ver, p_now_ms, p_fv ->> v_path);
    else
      v_ver := case when app_private.hlc_newer(p_server, p_fv ->> v_path) then p_server
                    else app_private.hlc_server_after(p_fv ->> v_path) end;
    end if;
    v_out := v_out || jsonb_build_object(v_path, v_ver);
  end loop;
  return v_out;
end;
$$;

-- Merges the keys of p_new into the stored map p_cur. With p_lww a key applies when its version in p_vers
-- beats p_fv; without it (server actors) when its value differs. Returns {value, versions}: the merged map
-- (null when empty) and the versions of the keys that applied ({} when none did).
create function app_private.map_apply(
  p_field text, p_cur jsonb, p_new jsonb, p_vers jsonb, p_fv jsonb, p_lww boolean
) returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_map jsonb := coalesce(nullif(p_cur, 'null'::jsonb), '{}');
  v_won jsonb := '{}';
  v_key text;
  v_val jsonb;
  v_path text;
begin
  if jsonb_typeof(p_new) = 'object' then
    for v_key, v_val in select * from jsonb_each(p_new) loop
      v_path := p_field || '.' || v_key;
      if p_lww then
        continue when not app_private.hlc_newer(p_vers ->> v_path, p_fv ->> v_path);
      else
        continue when v_map -> v_key is not distinct from nullif(v_val, 'null'::jsonb);
      end if;
      v_map := case when v_val = 'null'::jsonb then v_map - v_key else v_map || jsonb_build_object(v_key, v_val) end;
      v_won := v_won || jsonb_build_object(v_path, p_vers ->> v_path);
    end loop;
  end if;
  return jsonb_build_object('value', case when v_map = '{}'::jsonb then null else v_map end, 'versions', v_won);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Collections: one level of nesting (02 collections)
-- ---------------------------------------------------------------------------------------------

-- Null when collection p_id may have parent p_parent_id; otherwise the reason.
create function app_private.collection_nesting_error(p_uid uuid, p_id uuid, p_parent_id uuid) returns text
language sql
stable
set search_path = ''
as $$
  select case
    when p_parent_id is null then null
    when exists (select 1 from public.collections c
                 where c.user_id = p_uid and c.id = p_parent_id and c.parent_id is not null)
      then 'collections nest one level: the parent is a subcollection'
    when exists (select 1 from public.collections c
                 where c.user_id = p_uid and c.parent_id = p_id and c.deleted_at is null)
      then 'collections nest one level: this collection has subcollections'
  end
$$;

revoke all on function app_private.ns_rule_tag() from public, anon, authenticated, service_role;
revoke all on function app_private.rule_tag_id(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.tag_norm(text) from public, anon, authenticated, service_role;
revoke all on function app_private.norm_host(text) from public, anon, authenticated, service_role;
revoke all on function app_private.rule_matches(text, text, text, text, uuid)
  from public, anon, authenticated, service_role;
revoke all on function app_private.apply_tag_rules(uuid, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.map_fields(text) from public, anon, authenticated, service_role;
revoke all on function app_private.map_versions(text, jsonb, jsonb, jsonb, bigint, text)
  from public, anon, authenticated, service_role;
revoke all on function app_private.map_apply(text, jsonb, jsonb, jsonb, jsonb, boolean)
  from public, anon, authenticated, service_role;
revoke all on function app_private.collection_nesting_error(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
