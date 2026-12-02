-- pgtap:link_previews (WP-10.12, spec Rev 09 LIB-15 / CAP-03, ADR-0013 §2, docs/dev-plan/02 "items", "assets"):
-- items.source_description, source_site_name, source_theme_color and preview_checked_at are client-writable at
-- create and later, last-writer-wins; a bad color and over-long text are refused and leave the stored value;
-- "Refresh preview" clears preview_checked_at; asset roles preview and icon are accepted (bucket derived); pulls
-- carry the fields; a purge nulls them.
begin;
select plan(22);

select tests.create_user('lp_a') as a \gset
-- dev_lo sorts below dev_hi, so a tie on ms and counter goes to dev_hi.
select least(x::text, y::text)::uuid as dev_lo, greatest(x::text, y::text)::uuid as dev_hi
from (select gen_random_uuid() as x, gen_random_uuid() as y) d \gset
select gen_random_uuid() as page, gen_random_uuid() as link, gen_random_uuid() as preview, gen_random_uuid() as icon,
       gen_random_uuid() as shot, gen_random_uuid() as gone \gset
select encode(sha256('lp-preview'::bytea), 'hex') as sha_preview, encode(sha256('lp-icon'::bytea), 'hex') as sha_icon,
       encode(sha256('lp-shot'::bytea), 'hex') as sha_shot \gset

create function pg_temp.asset(p_dev uuid, p_id uuid, p_item uuid, p_role text, p_sha text, p_bucket text,
  p_acquisition text default 'background_fetch')
returns jsonb
language sql
as $$
  select tests.change('assets', p_id, jsonb_build_object('item_id', p_item, 'role', p_role,
    'acquisition', p_acquisition, 'mime', 'image/png', 'bytes', 10, 'sha256', p_sha, 'bucket', p_bucket,
    'storage_path', (select auth.uid())::text || '/' || p_sha, 'state', 'pending_upload', 'origin_device_id', p_dev),
    tests.hlc(1, p_dev))
$$;
grant execute on function pg_temp.asset(uuid, uuid, uuid, text, text, text, text) to authenticated;

select tests.act_as('lp_a');
select tests.register_device(:'dev_lo', 'firefox') as ignored \gset
select tests.register_device(:'dev_hi', 'web') as ignored \gset

-- ---------------------------------------------------------------------------------------------
-- Create and later writes (5)
-- ---------------------------------------------------------------------------------------------

-- A page save: the item is created with what the head gave at once.
select tests.push1(:'dev_lo', tests.change('items', :'page', jsonb_build_object('type', 'bookmark',
  'captured_by', 'extension', 'source_url', 'https://www.example.com/lamps/brass', 'source_title', 'Brass lamp',
  'source_domain', 'example.com', 'source_description', 'Hand-spun brass, made to order.',
  'source_site_name', 'Example Lighting', 'source_theme_color', '#1f6f5c', 'preview_checked_at', now()),
  tests.hlc(1, :'dev_lo'))) as r \gset
select is(:'r'::jsonb ->> 'status', 'applied', 'a page save writes the four fields on create');
select is(
  (select array[source_description, source_site_name, source_theme_color] from public.items where id = :'page'),
  array['Hand-spun brass, made to order.', 'Example Lighting', '#1f6f5c'], 'the fields are stored');
select ok((select preview_checked_at = now() from public.items where id = :'page'), 'preview_checked_at is stored');

-- An old link gets its preview later, from another device (the web queue).
select tests.push1(:'dev_lo', tests.change('items', :'link', '{"type": "link", "captured_by": "extension",
  "source_url": "https://shop.example.org/chair", "source_domain": "shop.example.org"}', tests.hlc(1, :'dev_lo')))
  as ignored \gset
select is(tests.push1(:'dev_hi', tests.change('items', :'link', jsonb_build_object(
  'source_description', 'A chair', 'source_site_name', 'Example Shop', 'source_theme_color', '#000000',
  'preview_checked_at', now()), tests.hlc(2, :'dev_hi'))) ->> 'status', 'applied',
  'another device writes the fields after create');
select is((select source_site_name from public.items where id = :'link'), 'Example Shop',
  'the later write is stored');

-- ---------------------------------------------------------------------------------------------
-- Last-writer-wins (4)
-- ---------------------------------------------------------------------------------------------

select tests.push1(:'dev_hi', tests.change('items', :'page', '{"source_site_name": "Example"}',
  tests.hlc(5, :'dev_hi'))) as ignored \gset
select is(tests.push1(:'dev_lo', tests.change('items', :'page', '{"source_site_name": "Example Lighting Co."}',
  tests.hlc(4, :'dev_lo'))) ->> 'status', 'applied', 'an older site name is acknowledged');
select is((select source_site_name from public.items where id = :'page'), 'Example', 'the newer site name wins');
-- Different fields from two devices both land.
select tests.push1(:'dev_lo', tests.change('items', :'page', '{"source_description": "Brass, made to order."}',
  tests.hlc(6, :'dev_lo'))) as ignored \gset
select is(
  (select array[source_description, source_site_name] from public.items where id = :'page'),
  array['Brass, made to order.', 'Example'], 'different fields from two devices both land');
-- "Refresh preview" clears preview_checked_at so the queue looks again.
select tests.push1(:'dev_hi', tests.change('items', :'page', '{"preview_checked_at": null}', tests.hlc(7, :'dev_hi')))
  as ignored \gset
select ok((select preview_checked_at is null from public.items where id = :'page'), 'Refresh preview clears the time');

-- ---------------------------------------------------------------------------------------------
-- Checks (7)
-- ---------------------------------------------------------------------------------------------

select is(tests.push1(:'dev_lo', tests.change('items', :'page', '{"source_theme_color": "#1F6F5C"}',
  tests.hlc(8, :'dev_lo'))) ->> 'status', 'invalid', 'an upper-case color is refused');
select is(tests.push1(:'dev_lo', tests.change('items', :'page', '{"source_theme_color": "#fff"}',
  tests.hlc(8, :'dev_lo'))) ->> 'status', 'invalid', 'a short color is refused');
select is(tests.push1(:'dev_lo', tests.change('items', :'page', '{"source_theme_color": "teal"}',
  tests.hlc(8, :'dev_lo'))) ->> 'status', 'invalid', 'a color name is refused');
select is(tests.push1(:'dev_lo', tests.change('items', :'page', jsonb_build_object('source_description',
  repeat('é', 1001)), tests.hlc(8, :'dev_lo'))) ->> 'status', 'invalid', 'a description over 1000 characters is refused');
select is(tests.push1(:'dev_lo', tests.change('items', :'page', jsonb_build_object('source_site_name',
  repeat('n', 201)), tests.hlc(8, :'dev_lo'))) ->> 'status', 'invalid', 'a site name over 200 characters is refused');
select is(
  (select array[source_description, source_site_name, source_theme_color] from public.items where id = :'page'),
  array['Brass, made to order.', 'Example', '#1f6f5c'], 'refused values leave the stored ones');
select is(tests.push1(:'dev_lo', tests.change('items', :'page', jsonb_build_object('source_description',
  repeat('é', 1000), 'source_site_name', repeat('n', 200)), tests.hlc(9, :'dev_lo'))) ->> 'status', 'applied',
  'text at the limits is accepted');

-- ---------------------------------------------------------------------------------------------
-- Asset roles (4)
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev_lo', jsonb_build_array(
  pg_temp.asset(:'dev_lo', :'shot', :'page', 'screenshot', :'sha_shot', 'originals', 'screenshot'),
  pg_temp.asset(:'dev_lo', :'preview', :'page', 'preview', :'sha_preview', 'derived'),
  pg_temp.asset(:'dev_lo', :'icon', :'page', 'icon', :'sha_icon', 'derived', 'server_fetch'),
  tests.change('items', :'page', jsonb_build_object('cover_asset_id', :'shot'), tests.hlc(10, :'dev_lo')))) as r \gset
select is(
  array(select a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a),
  array['applied', 'applied', 'applied', 'applied'], 'a page screenshot, a preview, an icon and the cover are applied');
select is(array(select role from public.assets where item_id = :'page' order by role),
  array['icon', 'preview', 'screenshot'], 'roles preview and icon are stored');
select is(tests.push1(:'dev_lo', pg_temp.asset(:'dev_lo', gen_random_uuid(), :'page', 'preview',
  encode(sha256('lp-preview-2'::bytea), 'hex'), 'originals')) ->> 'status', 'invalid',
  'preview and icon assets live in bucket derived');
select is(tests.push1(:'dev_lo', pg_temp.asset(:'dev_lo', gen_random_uuid(), :'page', 'favicon',
  encode(sha256('lp-favicon'::bytea), 'hex'), 'derived')) ->> 'status', 'invalid', 'an unknown role is refused');

-- ---------------------------------------------------------------------------------------------
-- Pull and purge (2)
-- ---------------------------------------------------------------------------------------------

select public.sync_pull('{"protocol_version": 2, "since": 0, "limit": 1000}') as pall \gset
select ok(
  (select c -> 'row' ->> 'source_description' = 'A chair' and c -> 'row' ->> 'source_site_name' = 'Example Shop'
     and c -> 'row' ->> 'source_theme_color' = '#000000'
     and (c -> 'row' ->> 'preview_checked_at')::timestamptz = (select i.preview_checked_at from public.items i
                                                                where i.id = :'link')
   from jsonb_array_elements(:'pall'::jsonb -> 'changes') c where c ->> 'id' = :'link'),
  'a pull carries the four fields');

select tests.push1(:'dev_lo', tests.change('items', :'link', null, tests.hlc(11, :'dev_lo'), 'purge')) as ignored \gset
select is(
  (select array[source_description, source_site_name, source_theme_color] from public.items where id = :'link'),
  array[null, null, null]::text[], 'a purge nulls the description, site name and color');

select * from finish();
rollback;
