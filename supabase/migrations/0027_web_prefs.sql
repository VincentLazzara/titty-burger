-- 0027 (WP-10.28, R-52, ADR-0015 §5): the web library's synced preferences.
--
-- user_settings.web_prefs is a map field merged per key with the key's HLC, like hover_save_sites. Its keys are
-- flat: 'theme', 'preset', 'accent', 'font', 'cards', 'homeSet', 'rollGroup' and one 'display.<view key>' per view
-- with its own Display settings (web/src/prefs/synced.ts). The whole map is at most 16 KiB as jsonb text. Clients
-- write only the keys they change; a write of web_prefs changes no other field, and SaverCore, which decodes
-- user_settings without this column, never writes it.

alter table public.user_settings add column web_prefs jsonb
  constraint user_settings_web_prefs_check check (
    web_prefs is null or (jsonb_typeof(web_prefs) = 'object' and octet_length(web_prefs::text) <= 16384));

comment on column public.user_settings.web_prefs is
  'The web library''s synced preferences (WP-10.28): a map merged per key, at most 16 KiB as jsonb text.';

-- ---------------------------------------------------------------------------------------------
-- Entity catalog and map fields
-- ---------------------------------------------------------------------------------------------

alter function app_private.entity_spec(text) rename to entity_spec_0024;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'user_settings' then jsonb_set(
      app_private.entity_spec_0024(p_entity), '{write}',
      (app_private.entity_spec_0024(p_entity) -> 'write') || '["web_prefs"]'::jsonb)
    else app_private.entity_spec_0024(p_entity)
  end
$$;

alter function app_private.map_fields(text) rename to map_fields_0024;

create function app_private.map_fields(p_entity text) returns text[]
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'user_settings' then app_private.map_fields_0024(p_entity) || array['web_prefs']
    else app_private.map_fields_0024(p_entity)
  end
$$;

revoke all on function app_private.entity_spec_0024(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
revoke all on function app_private.map_fields_0024(text) from public, anon, authenticated, service_role;
revoke all on function app_private.map_fields(text) from public, anon, authenticated, service_role;
