-- Link previews (WP-10.12, spec Rev 09 LIB-15 / CAP-03, ADR-0013 §2, docs/dev-plan/02 "items", "assets"): what
-- a saved website looks like.
--
-- items.source_description: the page's search description (else its homepage's), at most 1000 characters.
-- items.source_site_name: the site's name, at most 200 characters. items.source_theme_color: its theme color
-- (`#rrggbb`, lower case). items.preview_checked_at: when previews were last looked up, so no device asks
-- again; "Refresh preview" clears it. All client-writable at create and later, last-writer-wins.
-- assets.role gains `preview` (the page's preview image) and `icon` (the chosen site icon), both in bucket
-- derived. A purge nulls the three text fields with the other content columns.

alter table public.items add column source_description text
  check (source_description is null or char_length(source_description) <= 1000);
alter table public.items add column source_site_name text
  check (source_site_name is null or char_length(source_site_name) <= 200);
alter table public.items add column source_theme_color text
  check (source_theme_color is null or source_theme_color ~ '^#[0-9a-f]{6}$');
alter table public.items add column preview_checked_at timestamptz;

alter table public.assets drop constraint assets_role_check;
alter table public.assets add constraint assets_role_check check (role in (
  'original', 'screenshot', 'thumbnail', 'polished', 'article_image', 'article_html', 'transcript', 'snapshot',
  'preview', 'icon'));

-- ---------------------------------------------------------------------------------------------
-- Entity catalog
-- ---------------------------------------------------------------------------------------------

alter function app_private.entity_spec(text) rename to entity_spec_0022;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'items' then jsonb_set(app_private.entity_spec_0022(p_entity), '{write}',
      (app_private.entity_spec_0022(p_entity) -> 'write')
        || '["source_description", "source_site_name", "source_theme_color", "preview_checked_at"]'::jsonb)
    else app_private.entity_spec_0022(p_entity)
  end
$$;

-- ---------------------------------------------------------------------------------------------
-- Purge
-- ---------------------------------------------------------------------------------------------

alter function app_private.purge_item(uuid, uuid, text) rename to purge_item_0019;

-- 02 §7: a purge nulls the content columns. purge_item_0019 writes the tombstone (its seq is the ack), so the
-- new columns are nulled first; clients receive a purged item as its tombstone only.
create function app_private.purge_item(p_uid uuid, p_item_id uuid, p_actor text) returns bigint
language plpgsql
set search_path = ''
as $$
begin
  update public.items i set source_description = null, source_site_name = null, source_theme_color = null
  where i.user_id = p_uid and i.id = p_item_id;
  return app_private.purge_item_0019(p_uid, p_item_id, p_actor);
end;
$$;

revoke all on function app_private.entity_spec_0022(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
revoke all on function app_private.purge_item_0019(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.purge_item(uuid, uuid, text) from public, anon, authenticated, service_role;
