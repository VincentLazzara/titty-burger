-- Note revisions (WP-0.5c, docs/dev-plan/02 note_revisions, §5, §7): an insert-only graph per item. Leaves are
-- revisions that are nobody's parent and in nobody's resolves. They decide items.body_md and items.conflict.
-- apply_change (0005) calls these helpers; sync_snapshot (0006) returns leaves only. Every function is internal.

-- note_is_leaf looks up resolves by containment.
create index note_revisions_resolves_idx on public.note_revisions using gin (resolves);

create function app_private.note_is_leaf(p_uid uuid, p_id uuid) returns boolean
language sql
stable
set search_path = ''
as $$
  select not exists (select 1 from public.note_revisions c where c.user_id = p_uid and c.parent_rev_id = p_id)
     and not exists (select 1 from public.note_revisions c where c.user_id = p_uid and c.resolves @> array[p_id])
$$;

-- The item columns the leaves give: {body_md, conflict}. body_md is the body of the leaf with the highest hlc
-- (field_versions.body_md), ties on the higher id. No revisions: body_md null, conflict false.
create function app_private.note_head(p_uid uuid, p_item_id uuid) returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'body_md', (array_agg(r.body_md order by r.field_versions ->> 'body_md' collate pg_catalog."C" desc, r.id desc))[1],
    'conflict', count(*) > 1)
  from public.note_revisions r
  where r.user_id = p_uid and r.item_id = p_item_id and app_private.note_is_leaf(p_uid, r.id)
$$;

-- Writes note_head into the item through apply_change as 'system': a new seq only when a value changes.
create function app_private.note_sync_item(p_uid uuid, p_item_id uuid) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_res jsonb;
begin
  v_res := app_private.apply_change(p_uid, 'items', p_item_id, 'upsert',
    jsonb_build_object('fields', app_private.note_head(p_uid, p_item_id)), 'system');
  if v_res ->> 'status' <> 'applied' then
    raise exception 'note_sync_item: item % not updated: %', p_item_id, v_res;
  end if;
end;
$$;

-- Insert checks on a new revision's references (p_norm: the typed fields of the change).
--   p_same_item false: parent_rev_id and every resolves id exist (for any user). Runs before the ownership
--     check, so a missing revision is invalid and another user's revision stays forbidden_reference.
--   p_same_item true: they are revisions of the same item.
-- Returns {status, field, detail} or null.
create function app_private.note_ref_error(p_norm jsonb, p_same_item boolean) returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_key text;
  v_ids uuid[];
  v_item uuid := (p_norm ->> 'item_id')::uuid;
begin
  foreach v_key in array array['parent_rev_id', 'resolves'] loop
    continue when p_norm -> v_key is null or p_norm -> v_key = 'null'::jsonb;
    v_ids := case when v_key = 'parent_rev_id' then array[(p_norm ->> v_key)::uuid]
      else array(select e::uuid from jsonb_array_elements_text(p_norm -> v_key) e) end;
    if array_position(v_ids, null) is not null then
      return jsonb_build_object('status', 'invalid', 'field', v_key, 'detail', 'resolves must not hold null');
    end if;
    if not p_same_item and exists (
      select 1 from unnest(v_ids) i where not exists (select 1 from public.note_revisions r where r.id = i)) then
      return jsonb_build_object('status', 'invalid', 'field', v_key, 'detail', 'the referenced revision does not exist');
    end if;
    if p_same_item and v_item is not null and exists (
      select 1 from public.note_revisions r where r.id = any(v_ids) and r.item_id <> v_item) then
      return jsonb_build_object('status', 'invalid', 'field', v_key,
        'detail', 'the referenced revision belongs to another item');
    end if;
  end loop;
  return null;
end;
$$;

-- 02 note_revisions: immutable once pushed. The first field of the change that differs from the stored row,
-- or null. resolves compares as a set.
create function app_private.note_changed_field(p_cur jsonb, p_norm jsonb) returns text
language sql
immutable
set search_path = ''
as $$
  select k from jsonb_object_keys(p_norm) k
  where case when k = 'resolves' and jsonb_typeof(p_norm -> k) = 'array' then
      array(select distinct e from jsonb_array_elements_text(p_norm -> k) e order by e)
      is distinct from array(select distinct e from jsonb_array_elements_text(p_cur -> k) e order by e)
    else p_norm -> k is distinct from p_cur -> k end
  order by k
  limit 1
$$;

revoke all on function app_private.note_is_leaf(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.note_head(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.note_sync_item(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.note_ref_error(jsonb, boolean) from public, anon, authenticated, service_role;
revoke all on function app_private.note_changed_field(jsonb, jsonb) from public, anon, authenticated, service_role;
