-- Pinned items (WP-9.1, spec Rev 07 LIB-12, docs/dev-plan/02 "items").
--
-- items.pin_key: null = not pinned; else a fractional index (like collections.sort_key) that orders the
-- pinned strip bytewise, ties by id. Client-writable, last-writer-wins like favorite. Trash keeps the key,
-- so Restore brings the pin back; a purged item's row keeps it as a tombstone, and clients show live
-- items only.

alter table public.items add column pin_key text collate "C"
  check (pin_key is null or pin_key ~ '^[0-9A-Za-z]{1,64}$');

-- The strip reads the pinned items of one user in order.
create index items_user_pin_idx on public.items (user_id, pin_key) where pin_key is not null;

-- ---------------------------------------------------------------------------------------------
-- Entity catalog
-- ---------------------------------------------------------------------------------------------

alter function app_private.entity_spec(text) rename to entity_spec_0019;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'items' then jsonb_set(app_private.entity_spec_0019(p_entity), '{write}',
      (app_private.entity_spec_0019(p_entity) -> 'write') || '["pin_key"]'::jsonb)
    else app_private.entity_spec_0019(p_entity)
  end
$$;

revoke all on function app_private.entity_spec_0019(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
