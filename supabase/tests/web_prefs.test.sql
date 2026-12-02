-- pgtap:web_prefs (WP-10.28, R-52, ADR-0015 §5, 0027): user_settings.web_prefs is a map field of the web
-- library's synced preferences ('theme', 'display.home', ...). It merges per key by HLC like hover_save_sites,
-- is at most 16 KiB as jsonb text, is read only by its owner, and a write of it leaves every other
-- user_settings field alone (and the other way round, for the Mac's fields).
begin;
select plan(19);

select tests.create_user('wp_a') as a \gset
select tests.create_user('wp_b') as b \gset
-- dev_lo sorts below dev_hi, so a tie on ms and counter goes to dev_hi.
select least(x::text, y::text)::uuid as dev_lo, greatest(x::text, y::text)::uuid as dev_hi
from (select gen_random_uuid() as x, gen_random_uuid() as y) d \gset
select gen_random_uuid() as mac \gset

-- ---------------------------------------------------------------------------------------------
-- Schema and the function chain (4)
-- ---------------------------------------------------------------------------------------------

select col_type_is('public', 'user_settings', 'web_prefs', 'jsonb', 'user_settings.web_prefs is jsonb');
select tests.act_as_postgres();
select ok(app_private.map_fields('user_settings') @> array['hover_save_sites', 'web_prefs'],
  'web_prefs is a map field beside hover_save_sites');
select ok(
  (select array_agg(w) from jsonb_array_elements_text(app_private.entity_spec('user_settings') -> 'write') w)
    @> array['web_prefs', 'hover_save_sites', 'reminder_default_lead_seconds', 'default_collection_id'],
  'clients write web_prefs, and the other user_settings fields stay writable');
select ok(app_private.map_fields('page_blocks') = array['block_props']
  and app_private.entity_spec('page_blocks') ->> 'delete' = 'true',
  'the earlier map fields and entity specs still answer through the renamed versions');

-- ---------------------------------------------------------------------------------------------
-- Per-key merge (6)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('wp_a');
select tests.register_device(:'dev_lo', 'web') as ignored \gset
select tests.register_device(:'dev_hi', 'web') as ignored \gset
select tests.register_device(:'mac', 'mac') as ignored \gset

-- The first web write creates the row (id = the user's id), with the Mac's defaults.
select tests.push1(:'dev_lo', tests.change_v('user_settings', :'a', '{"web_prefs": {"theme": "dark"}}',
  jsonb_build_object('web_prefs.theme', tests.hlc(10, :'dev_lo')))) as r \gset
select is(:'r'::jsonb ->> 'status', 'applied', 'a web write creates the user_settings row');
select is((select reminder_default_lead_seconds from public.user_settings where id = :'a'), 1800,
  'the created row keeps the default of the Mac''s fields');

-- Two browsers change different keys: both stay.
select tests.push1(:'dev_hi', tests.change_v('user_settings', :'a',
  '{"web_prefs": {"display.home": {"layout": "grid", "size": 300}}}',
  jsonb_build_object('web_prefs.display.home', tests.hlc(11, :'dev_hi')))) as ignored \gset
select is((select web_prefs from public.user_settings where id = :'a'),
  '{"theme": "dark", "display.home": {"layout": "grid", "size": 300}}'::jsonb,
  'keys written by two browsers merge');
select is((select field_versions ->> 'web_prefs.display.home' from public.user_settings where id = :'a'),
  tests.hlc(11, :'dev_hi'), 'a key with dots has its own version');

-- The same key: the newer version wins, whichever arrives last.
select tests.push1(:'dev_hi', tests.change_v('user_settings', :'a', '{"web_prefs": {"theme": "light"}}',
  jsonb_build_object('web_prefs.theme', tests.hlc(30, :'dev_hi')))) as ignored \gset
select tests.push1(:'dev_lo', tests.change_v('user_settings', :'a', '{"web_prefs": {"theme": "system"}}',
  jsonb_build_object('web_prefs.theme', tests.hlc(20, :'dev_lo')))) as r \gset
select is((select web_prefs ->> 'theme' from public.user_settings where id = :'a'), 'light',
  'the newer write of one key wins against an older one that arrives later');
select is(:'r'::jsonb ->> 'status', 'applied', 'the losing write is acknowledged');

-- ---------------------------------------------------------------------------------------------
-- Size and shape (4)
-- ---------------------------------------------------------------------------------------------

select tests.push1(:'dev_lo', tests.change_v('user_settings', :'a',
  jsonb_build_object('web_prefs', jsonb_build_object('display.big', repeat('x', 16400))),
  jsonb_build_object('web_prefs.display.big', tests.hlc(40, :'dev_lo')))) as r \gset
select is(:'r'::jsonb ->> 'status', 'invalid', 'a map over 16 KiB is refused');
select is((select web_prefs from public.user_settings where id = :'a'),
  '{"theme": "light", "display.home": {"layout": "grid", "size": 300}}'::jsonb,
  'a refused write changes nothing');
select is(tests.push1(:'dev_lo', tests.change('user_settings', :'a', '{"web_prefs": "dark"}',
  tests.hlc(41, :'dev_lo'))) ->> 'detail', 'a map field must be an object', 'web_prefs must be an object');
select tests.act_as_postgres();
select throws_ok(
  format('update public.user_settings set web_prefs = %L::jsonb where id = %L',
    jsonb_build_object('k', repeat('y', 16384)), :'a'),
  '23514', null, 'the column check holds for any writer');

-- ---------------------------------------------------------------------------------------------
-- Other fields are unaffected, both ways (3)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('wp_a');
select tests.push1(:'mac', tests.change('user_settings', :'a',
  '{"reminder_default_lead_seconds": 3600, "hover_save_sites": {"example.com": true}}', tests.hlc(50, :'mac')))
  as ignored \gset
select is(
  (select (web_prefs ->> 'theme', reminder_default_lead_seconds, hover_save_sites)::text
   from public.user_settings where id = :'a'),
  '(light,3600,"{""example.com"": true}")', 'a Mac write leaves web_prefs alone');
select tests.push1(:'dev_lo', tests.change_v('user_settings', :'a', '{"web_prefs": {"accent": "#0f766e"}}',
  jsonb_build_object('web_prefs.accent', tests.hlc(60, :'dev_lo')))) as ignored \gset
select is(
  (select (reminder_default_lead_seconds, hover_save_sites, web_prefs ->> 'accent')::text
   from public.user_settings where id = :'a'),
  '(3600,"{""example.com"": true}",#0f766e)', 'a web_prefs write leaves the other fields alone');
select ok(
  exists (select 1 from jsonb_array_elements(
    public.sync_pull('{"protocol_version": 2, "since": 0, "limit": 1000}') -> 'changes') c
    where c ->> 'entity' = 'user_settings' and c -> 'row' -> 'web_prefs' ->> 'accent' = '#0f766e'),
  'pulls carry web_prefs');

-- ---------------------------------------------------------------------------------------------
-- Select-own (2)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('wp_b');
select is((select count(*) from public.user_settings where id = :'a'), 0::bigint,
  'another user cannot read the row');
select tests.act_as_anon();
select throws_ok('select count(*) from public.user_settings', '42501', null, 'anon cannot read the table');

select * from finish();
rollback;
