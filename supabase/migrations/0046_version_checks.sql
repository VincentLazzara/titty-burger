-- Version checks, tightened (WP-10.68 review, 2026-11-17). 0045's apply_change wrapper:
--   assets delete: the role check (only `effect`) ran only when the asset's item existed and was not purged; in any
--     other case the call went on to apply_change_0032, which takes asset deletes since 0045's catalog change. The
--     role check now runs for every existing asset; the shown-version check is unchanged.
--   assets create with source_asset_id: the same-item check ran with no item at all (a missing or another user's
--     item_id) and answered `invalid` on source_asset_id; it now leaves that case to 0032, which answers on item_id,
--     as 0045's header said.
-- Nothing else changes. The function keeps its name, arguments and grants (create or replace).

create or replace function app_private.apply_change(
  p_uid uuid, p_entity text, p_id uuid, p_op text, p_payload jsonb, p_actor text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fields jsonb := case when jsonb_typeof(p_payload -> 'fields') = 'object' then p_payload -> 'fields' end;
  v_asset public.assets;
  v_item public.items;
  v_ref uuid;
  v_ver text;
begin
  if p_uid is null or p_id is null or p_entity is null or p_entity not in ('assets', 'items') then
    return app_private.apply_change_0032(p_uid, p_entity, p_id, p_op, p_payload, p_actor);
  end if;

  if p_entity = 'assets' and p_op = 'delete' then
    perform app_private.lock_user(p_uid);
    select * into v_asset from public.assets a where a.id = p_id and a.user_id = p_uid;
    if v_asset.id is not null then
      -- Whatever state its item is in: 0045 skipped this for a purged or missing item, and 0032 then took the
      -- delete (the catalog allows assets deletes since 0045).
      if v_asset.role <> 'effect' then
        return jsonb_build_object('status', 'invalid', 'detail', 'op delete is not supported for assets');
      end if;
      if exists (select 1 from public.items i where i.id = v_asset.item_id and i.shown_asset_id = p_id) then
        return jsonb_build_object('status', 'invalid', 'field', 'id',
          'detail', 'the item shows this version; show another one first');
      end if;
    end if;

  elsif p_entity = 'assets' and p_op = 'upsert' and jsonb_typeof(v_fields -> 'source_asset_id') = 'string' then
    v_ref := app_private.try_uuid(v_fields ->> 'source_asset_id');
    perform app_private.lock_user(p_uid);
    select * into v_item from public.items i
    where i.user_id = p_uid and i.id = app_private.try_uuid(v_fields ->> 'item_id');
    -- Only with the user's live item: a missing or another user's item_id gets 0032's answer about item_id.
    if v_ref is not null and v_item.id is not null and v_item.purged_at is null
       and not exists (select 1 from public.assets a where a.id = p_id) then
      select * into v_asset from public.assets a where a.id = v_ref;
      if v_asset.id is null or v_asset.user_id <> p_uid then
        return jsonb_build_object('status', 'forbidden_reference', 'field', 'source_asset_id');
      end if;
      if v_asset.item_id is distinct from v_item.id or v_asset.deleted_at is not null then
        return jsonb_build_object('status', 'invalid', 'field', 'source_asset_id',
          'detail', 'source_asset_id must be a live asset of the same item');
      end if;
    end if;

  elsif p_entity = 'items' and p_op = 'upsert' and jsonb_typeof(v_fields -> 'shown_asset_id') = 'string' then
    v_ref := app_private.try_uuid(v_fields ->> 'shown_asset_id');
    perform app_private.lock_user(p_uid);
    select * into v_item from public.items i where i.id = p_id;
    v_ver := p_payload -> 'versions' ->> 'shown_asset_id';
    if v_ref is not null and v_item.purged_at is null
       and (v_item.id is null or v_item.user_id = p_uid)
       and not (p_actor ~ '^device:' and v_item.id is not null and app_private.hlc_valid(v_ver)
                and not app_private.hlc_newer(
                  app_private.hlc_clamp_over(v_ver, app_private.epoch_ms(now()), v_item.field_versions ->> 'shown_asset_id'),
                  v_item.field_versions ->> 'shown_asset_id')) then
      select * into v_asset from public.assets a where a.id = v_ref;
      if v_asset.id is null or v_asset.user_id <> p_uid then
        return jsonb_build_object('status', 'forbidden_reference', 'field', 'shown_asset_id');
      end if;
      if v_asset.item_id <> p_id or v_asset.deleted_at is not null or v_asset.state <> 'uploaded'
         or v_asset.mime not like 'image/%'
         or v_asset.role not in ('original', 'screenshot', 'preview', 'polished', 'cutout', 'effect') then
        return jsonb_build_object('status', 'invalid', 'field', 'shown_asset_id',
          'detail', 'shown_asset_id must be a live, uploaded image of the same item');
      end if;
    end if;
  end if;
  return app_private.apply_change_0032(p_uid, p_entity, p_id, p_op, p_payload, p_actor);
end;
$$;

revoke all on function app_private.apply_change(uuid, text, uuid, text, jsonb, text)
  from public, anon, authenticated, service_role;
