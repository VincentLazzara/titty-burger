-- pgtap:web_platform (WP-10.1, spec Rev 08 LIB-13, ADR-0012): a web device registers; an item it creates is
-- `captured_by = 'web'`; the checks still refuse unknown platforms and capture sources; a web device is never a
-- reminder target, also when a reminder names it.
begin;
select plan(8);

select tests.create_user('wp_a') as a \gset
select gen_random_uuid() as web1, gen_random_uuid() as mac1, gen_random_uuid() as bad, gen_random_uuid() as idea \gset

select tests.act_as('wp_a');
select is(tests.register_device(:'web1', 'web', '{"name": "Web · Firefox on macOS", "notifications": "unknown"}')
  ->> 'status', 'applied', 'a web device registers');
select is((select platform from public.devices where id = :'web1'), 'web', 'its platform is web');
select is((select notifications from public.devices where id = :'web1'), 'unknown', 'it has not been asked about notifications');
select tests.register_device(:'mac1', 'mac') as ignored \gset

select is(tests.push1(:'web1', tests.change('items', :'idea', '{"type": "text", "captured_by": "web", "title": "Idea"}',
  tests.hlc(1, :'web1'))) ->> 'status', 'applied', 'a web device creates an item');
select is((select captured_by from public.items where id = :'idea'), 'web', 'the item is captured_by web');
select is(tests.push1(:'web1', tests.change('items', gen_random_uuid(), '{"type": "text", "captured_by": "browser"}',
  tests.hlc(2, :'web1'))) ->> 'status', 'invalid', 'an unknown captured_by is still refused');

select is(tests.register_device(:'bad', 'chrome') ->> 'status', 'invalid', 'an unknown platform is still refused');

select tests.act_as_postgres();
select is(
  array(select id from app_private.reminder_targets(:'a', array[:'web1', :'mac1']::uuid[])),
  array[:'mac1']::uuid[], 'a web device is not a reminder target, even when the reminder names it');

select * from finish();
rollback;
