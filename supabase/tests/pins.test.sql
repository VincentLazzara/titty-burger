-- pgtap:pins (WP-9.1, spec Rev 07 LIB-12, docs/dev-plan/02 "items"): items.pin_key is client-writable and
-- last-writer-wins; the key check rejects bad keys; unpin writes null; Trash keeps the key and Restore brings
-- the pin back; pulls carry the field; the strip order is pin_key bytewise, ties by id.
begin;
select plan(14);

select tests.create_user('pn_a') as a \gset
-- dev_lo sorts below dev_hi, so a tie on ms and counter goes to dev_hi.
select least(x::text, y::text)::uuid as dev_lo, greatest(x::text, y::text)::uuid as dev_hi
from (select gen_random_uuid() as x, gen_random_uuid() as y) d \gset
select gen_random_uuid() as lamp, gen_random_uuid() as chair, gen_random_uuid() as rug \gset

select tests.act_as('pn_a');
select tests.register_device(:'dev_lo', 'mac') as ignored \gset
select tests.register_device(:'dev_hi', 'mac') as ignored \gset
select tests.push(:'dev_lo', jsonb_build_array(
  tests.change('items', :'lamp', '{"type": "image", "captured_by": "mac", "title": "Lamp"}', tests.hlc(1, :'dev_lo')),
  tests.change('items', :'chair', '{"type": "image", "captured_by": "mac", "title": "Chair"}', tests.hlc(1, :'dev_lo')),
  tests.change('items', :'rug', '{"type": "image", "captured_by": "mac", "title": "Rug"}', tests.hlc(1, :'dev_lo'))
)) as r \gset
select is(
  array(select distinct a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a), array['applied'],
  'the starting rows are created');

-- ---------------------------------------------------------------------------------------------
-- Pin, order, check (6)
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev_lo', jsonb_build_array(
  tests.change('items', :'lamp', '{"pin_key": "a0"}', tests.hlc(2, :'dev_lo')),
  tests.change('items', :'chair', '{"pin_key": "a1"}', tests.hlc(2, :'dev_lo')),
  tests.change('items', :'rug', '{"pin_key": "a2"}', tests.hlc(2, :'dev_lo')))) as r \gset
select is(
  array(select distinct a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a), array['applied'],
  'a client pins three items');
select is(
  array(select title from public.items where user_id = :'a' and pin_key is not null order by pin_key, id),
  array['Lamp', 'Chair', 'Rug'], 'the strip order is pin_key');
select is(tests.push1(:'dev_lo', tests.change('items', :'lamp', '{"pin_key": "a 0"}', tests.hlc(3, :'dev_lo')))
  ->> 'status', 'invalid', 'a key with a space is rejected');
select is(tests.push1(:'dev_lo', tests.change('items', :'lamp', '{"pin_key": ""}', tests.hlc(3, :'dev_lo')))
  ->> 'status', 'invalid', 'an empty key is rejected');
select is(tests.push1(:'dev_lo', tests.change('items', :'lamp', jsonb_build_object('pin_key', repeat('a', 65)),
  tests.hlc(3, :'dev_lo'))) ->> 'status', 'invalid', 'a key longer than 64 characters is rejected');
select is((select pin_key from public.items where id = :'lamp'), 'a0', 'a rejected key leaves the pin');

-- ---------------------------------------------------------------------------------------------
-- Two devices (3)
-- ---------------------------------------------------------------------------------------------

-- dev_hi moves the rug to the front; dev_lo's older move of the rug to the end loses.
select tests.push1(:'dev_hi', tests.change('items', :'rug', '{"pin_key": "Z"}', tests.hlc(5, :'dev_hi')))
  as ignored \gset
select is(tests.push1(:'dev_lo', tests.change('items', :'rug', '{"pin_key": "a9"}', tests.hlc(4, :'dev_lo')))
  ->> 'status', 'applied', 'an older reorder is acknowledged');
select is(
  array(select title from public.items where user_id = :'a' and pin_key is not null order by pin_key, id),
  array['Rug', 'Lamp', 'Chair'], 'the newer reorder wins');
-- Both devices pick the same key for different items: both keep it, the id breaks the tie.
select tests.push1(:'dev_hi', tests.change('items', :'chair', '{"pin_key": "a0"}', tests.hlc(6, :'dev_hi')))
  as ignored \gset
select is(
  array(select id::text from public.items where user_id = :'a' and pin_key = 'a0' order by pin_key, id),
  array[least(:'lamp'::text, :'chair'::text), greatest(:'lamp'::text, :'chair'::text)],
  'equal keys order by id');

-- ---------------------------------------------------------------------------------------------
-- Unpin, Trash, pull (4)
-- ---------------------------------------------------------------------------------------------

select is(tests.push1(:'dev_lo', tests.change('items', :'chair', '{"pin_key": null}', tests.hlc(7, :'dev_lo')))
  ->> 'status', 'applied', 'unpin writes null');
select tests.push1(:'dev_lo', tests.change('items', :'lamp', null, tests.hlc(8, :'dev_lo'), 'delete')) as ignored \gset
select is((select pin_key from public.items where id = :'lamp'), 'a0', 'Trash keeps the key');
select tests.push1(:'dev_lo', tests.change('items', :'lamp', null, tests.hlc(9, :'dev_lo'), 'restore')) as ignored \gset
select ok((select deleted_at is null and pin_key = 'a0' from public.items where id = :'lamp'),
  'Restore brings the pin back');
select public.sync_pull('{"protocol_version": 1, "since": 0, "limit": 1000}') as pall \gset
select is(
  (select c -> 'row' ->> 'pin_key' from jsonb_array_elements(:'pall'::jsonb -> 'changes') c where c ->> 'id' = :'rug'),
  'Z', 'a pull carries pin_key');

select * from finish();
rollback;
