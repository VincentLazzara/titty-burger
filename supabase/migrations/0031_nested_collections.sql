-- 0031: nested collections (ADR-0018 §1, §4, §5; WP-10.31; spec Rev 12 LIB-18).
--
-- Collections nest to any depth. The server's bound is 32 levels, a safety bound for the server and the Mac, not a
-- product limit (the web has none). The read rule matches web/src/core/hierarchy.ts and
-- tools/fixtures/collection-tree-cases.json: a collection whose parent is deleted is a root, and every collection on
-- a parent cycle is a root (a cycle cannot be written through apply_change, but the rule holds for any data).
--
-- (a) app_private.collection_nesting_error keeps its signature: the parent must belong to the user, walking up from
--     the parent must not reach the collection, and the parent's depth + 1 + the height of the collection's subtree
--     must be at most 32. lock_user serializes a user's writes, so two devices that cross-nest A and B at once get
--     one applied and one refused.
-- (b) app_private.collection_subtree(uid, id): the collection and its live descendants; public.search's collection
--     filter reads it ("the collection or any descendant").
-- (c) page_blocks.kind gains 'collection' (a child collection card; block_props.collection_id).
-- (d) collection_places.featured: a featured link from a page to an item of a descendant (no membership, no copy);
--     null means false; a last-writer-wins write field.
--
-- The Mac: old builds ignore page_blocks and collection_places, nest one level from their own writes (which the
-- server still allows), and list roots with their direct children; a grandchild's rows, memberships and items
-- still sync and stay.

-- ---------------------------------------------------------------------------------------------
-- (a) Nesting: no cycle, at most 32 deep
-- ---------------------------------------------------------------------------------------------

-- The collection (depth 0) and its live ancestors with their distance, nearest first; a repeat ends the walk.
create function app_private.collection_chain(p_uid uuid, p_id uuid) returns table (id uuid, depth int)
language sql
stable
set search_path = ''
as $$
  with recursive up (id, depth, seen) as (
    select c.id, 0, array[c.id]
    from public.collections c
    where c.user_id = p_uid and c.id = p_id and c.deleted_at is null
    union all
    select p.id, u.depth + 1, u.seen || p.id
    from up u
    join public.collections c on c.user_id = p_uid and c.id = u.id
    join public.collections p on p.user_id = p_uid and p.id = c.parent_id and p.deleted_at is null
    where not p.id = any(u.seen)
  )
  select up.id, up.depth from up
$$;

-- True when the collection is on a parent cycle (walking up from it returns to it).
create function app_private.collection_on_cycle(p_uid uuid, p_id uuid) returns boolean
language sql
stable
set search_path = ''
as $$
  with recursive up (id, seen) as (
    select c.parent_id, array[c.id]
    from public.collections c
    where c.user_id = p_uid and c.id = p_id and c.deleted_at is null and c.parent_id is not null
    union all
    select c.parent_id, u.seen || c.id
    from up u
    join public.collections c on c.user_id = p_uid and c.id = u.id and c.deleted_at is null
    where c.parent_id is not null and u.id <> p_id and not c.id = any(u.seen)
  )
  select exists (select 1 from up where id = p_id)
$$;

-- (b) The collection and its live descendants. A child on a parent cycle is a root, so it is not followed.
create function app_private.collection_subtree(p_uid uuid, p_id uuid) returns setof uuid
language sql
stable
set search_path = ''
as $$
  with recursive down (id, seen) as (
    select c.id, array[c.id]
    from public.collections c
    where c.user_id = p_uid and c.id = p_id and c.deleted_at is null
    union all
    select c.id, d.seen || c.id
    from down d
    join public.collections c on c.user_id = p_uid and c.parent_id = d.id and c.deleted_at is null
    where not c.id = any(d.seen) and not app_private.collection_on_cycle(p_uid, c.id)
  )
  select id from down
$$;

-- Levels below the collection: 0 for a leaf.
create function app_private.collection_height(p_uid uuid, p_id uuid) returns int
language sql
stable
set search_path = ''
as $$
  with recursive down (id, level, seen) as (
    select p_id, 0, array[p_id]
    union all
    select c.id, d.level + 1, d.seen || c.id
    from down d
    join public.collections c on c.user_id = p_uid and c.parent_id = d.id and c.deleted_at is null
    where not c.id = any(d.seen)
  )
  select max(level) from down
$$;

-- Null when collection p_id may have parent p_parent_id; otherwise the reason (0007's signature). Depth counts
-- from 0 at a root; no collection may end deeper than 32.
create or replace function app_private.collection_nesting_error(p_uid uuid, p_id uuid, p_parent_id uuid) returns text
language sql
stable
set search_path = ''
as $$
  select case
    when p_parent_id is null then null
    when p_parent_id = p_id
      or exists (select 1 from app_private.collection_chain(p_uid, p_parent_id) ch where ch.id = p_id)
      then 'collections cannot nest inside themselves'
    when not exists (select 1 from public.collections c where c.user_id = p_uid and c.id = p_parent_id)
      then null -- refs: another user's id is refused by the reference check; one the server lacks is tolerated
    when coalesce((select max(ch.depth) from app_private.collection_chain(p_uid, p_parent_id) ch), 0)
         + 1 + app_private.collection_height(p_uid, p_id) > 32
      then 'collections nest at most 32 deep'
  end
$$;

create or replace function public.search(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_upgrade jsonb;
  v_words text[];
  v_trash boolean;
  v_types text[];
  v_collection uuid;
  v_from timestamptz;
  v_to timestamptz;
  v_limit int;
  v_any tsquery;
  v_results jsonb;
  v_count int;
begin
  perform app_private.require_object(p);
  v_upgrade := app_private.protocol_check(p);
  if v_upgrade is not null then
    return v_upgrade || jsonb_build_object('results', '[]'::jsonb, 'truncated', false);
  end if;
  if jsonb_typeof(p -> 'query') is distinct from 'string' then
    raise exception 'query must be a string' using errcode = '22023';
  end if;
  if length(p ->> 'query') > 1000 then
    raise exception 'query is longer than 1000 characters' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p -> 'trash'), 'null') not in ('boolean', 'null') then
    raise exception 'trash must be a boolean' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p -> 'types'), 'null') not in ('array', 'null')
     or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(p -> 'types') = 'array' then p -> 'types'
                                                    else '[]' end) t where jsonb_typeof(t) <> 'string') then
    raise exception 'types must be an array of strings' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p -> 'collection_id'), 'null') not in ('string', 'null')
     or (jsonb_typeof(p -> 'collection_id') = 'string' and app_private.try_uuid(p ->> 'collection_id') is null) then
    raise exception 'collection_id must be a uuid' using errcode = '22023';
  end if;

  v_words := app_private.search_words(p ->> 'query');
  v_trash := coalesce((p ->> 'trash')::boolean, false);
  v_types := case when jsonb_typeof(p -> 'types') = 'array'
                  then array(select jsonb_array_elements_text(p -> 'types')) end;
  v_collection := app_private.try_uuid(p ->> 'collection_id');
  v_from := app_private.search_time(p, 'created_from');
  v_to := app_private.search_time(p, 'created_to');
  v_limit := least(greatest(coalesce(app_private.int_param(p, 'limit'), 200), 1), 1000);

  if cardinality(v_words) = 0 then
    return jsonb_build_object('results', '[]'::jsonb, 'truncated', false, 'upgrade_required', false,
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  v_any := app_private.search_any(v_words);

  -- One GIN lookup per word and source; an item matches when every word hit one of its fields.
  with words as (
    select n, to_tsquery('simple'::regconfig, quote_literal(w) || ':*') as q
    from unnest(v_words) with ordinality u(w, n)
  ), hits as (
    select x.n, i.id as item_id from words x join public.items i on i.user_id = v_uid and i.search @@ x.q
    union all
    select x.n, g.item_id from words x join public.item_tags g
      on g.user_id = v_uid and g.deleted_at is null and to_tsvector('simple'::regconfig, g.tag_norm) @@ x.q
    union all
    select x.n, r.id from words x join public.reading_content r
      on r.user_id = v_uid and r.deleted_at is null and r.search @@ x.q
    union all
    select x.n, s.id from words x join public.transcripts s
      on s.user_id = v_uid and s.deleted_at is null and s.search @@ x.q
  ), matched as (
    select item_id from hits group by item_id having count(distinct n) = cardinality(v_words)
  ), found as (
    select i.id, i.created_at, i.search from matched m
    join public.items i on i.user_id = v_uid and i.id = m.item_id
    where i.purged_at is null
      and (i.deleted_at is not null) = v_trash
      and (v_types is null or i.type = any(v_types))
      and (v_from is null or i.created_at >= v_from)
      and (v_to is null or i.created_at < v_to)
      and (v_collection is null or exists (
        select 1 from public.item_collections ic
        join public.collections c on c.user_id = ic.user_id and c.id = ic.collection_id
        where ic.user_id = v_uid and ic.item_id = i.id and ic.deleted_at is null and c.deleted_at is null
          and c.id in (select app_private.collection_subtree(v_uid, v_collection))))
    order by i.created_at desc, i.id desc
    limit v_limit + 1
  ), page as (
    select * from found order by created_at desc, id desc limit v_limit
  )
  select (select count(*) from found),
    coalesce(jsonb_agg(jsonb_build_object('item_id', f.id, 'matched', to_jsonb(array_remove(array[
      case when f.search @@ app_private.search_any(v_words, 'A') then 'title' end,
      case when f.search @@ app_private.search_any(v_words, 'C') then 'notes' end,
      case when f.search @@ app_private.search_any(v_words, 'BD') then 'source' end,
      case when exists (select 1 from public.item_tags g where g.user_id = v_uid and g.item_id = f.id
                          and g.deleted_at is null and to_tsvector('simple'::regconfig, g.tag_norm) @@ v_any)
        then 'tags' end,
      case when exists (select 1 from public.reading_content r where r.user_id = v_uid and r.id = f.id
                          and r.deleted_at is null and r.search @@ v_any) then 'article' end,
      case when exists (select 1 from public.transcripts s where s.user_id = v_uid and s.id = f.id
                          and s.deleted_at is null and s.search @@ v_any) then 'transcript' end], null)))
      order by f.created_at desc, f.id desc), '[]'::jsonb)
  into v_count, v_results
  from page f;

  return jsonb_build_object('results', v_results, 'truncated', v_count > v_limit, 'upgrade_required', false,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;


-- ---------------------------------------------------------------------------------------------
-- (c) A child collection card block, (d) featured links
-- ---------------------------------------------------------------------------------------------

-- The wider check is added NOT VALID (no scan under the lock that swaps it), then validated, which
-- scans the table without blocking writes.
alter table public.page_blocks drop constraint page_blocks_kind_check;
alter table public.page_blocks add constraint page_blocks_kind_check
  check (kind in ('page', 'tab', 'row', 'text', 'divider', 'link', 'board', 'node', 'collection')) not valid;
alter table public.page_blocks validate constraint page_blocks_kind_check;

alter table public.collection_places add column featured boolean;

alter function app_private.entity_spec(text) rename to entity_spec_0030;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'collection_places' then jsonb_set(app_private.entity_spec_0030(p_entity), '{write}',
      (app_private.entity_spec_0030(p_entity) -> 'write') || '["featured"]'::jsonb)
    else app_private.entity_spec_0030(p_entity)
  end
$$;

revoke all on function app_private.entity_spec_0030(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
revoke all on function app_private.collection_chain(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.collection_on_cycle(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.collection_subtree(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.collection_height(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.collection_nesting_error(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
