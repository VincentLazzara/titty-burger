-- pgtap:collection_pages (WP-10.14, spec Rev 09 LIB-14, ADR-0013 §3, docs/dev-plan/02 "Collection page tables"):
-- page_blocks and collection_places are client-writable; two browsers write the same page block and the same place
-- (uuidv5 ids); moves are last-writer-wins and block_props merge per key; kind, collection and item are
-- create-only; bad kinds, keys and props (not an object, over 64 KiB, also once merged) are refused; another
-- user's collection, item or block is refused while a missing parent is tolerated; places are never deleted and a
-- deleted row keeps its places; pulls carry both tables after collections and items; a purged item's places stay
-- (0025: a Mac build from before pages cannot apply a purge of an entity it does not know), so neither an item
-- purge nor the Trash sweep logs a purge of either table; a deleted collection keeps its page rows; the account purge empties both before collections and items; RLS
-- shows each user only their own rows. Needs tools/fixtures mounted: make test-db (supabase/README.md).
begin;
select plan(40);

-- psql runs this file with supabase/tests as the working directory.
\set uuid_namespaces `cat ../../tools/fixtures/uuid-namespaces.json 2>/dev/null`
select (nullif(:'uuid_namespaces', '')::jsonb -> 'namespaces' ->> 'NS_COLLECTION_PAGE') as ns_page,
       (nullif(:'uuid_namespaces', '')::jsonb -> 'namespaces' ->> 'NS_COLLECTION_PLACE') as ns_place \gset

select tests.create_user('cp_a') as a \gset
select tests.create_user('cp_b') as b \gset
-- dev_lo sorts below dev_hi, so a tie on ms and counter goes to dev_hi.
select least(x::text, y::text)::uuid as dev_lo, greatest(x::text, y::text)::uuid as dev_hi
from (select gen_random_uuid() as x, gen_random_uuid() as y) d \gset
select gen_random_uuid() as dev_b, gen_random_uuid() as lamp, gen_random_uuid() as chair, gen_random_uuid() as rug,
       gen_random_uuid() as home, gen_random_uuid() as attic, gen_random_uuid() as row1, gen_random_uuid() as text1,
       gen_random_uuid() as tab1, gen_random_uuid() as orphan, gen_random_uuid() as big, gen_random_uuid() as item_b,
       gen_random_uuid() as coll_b \gset
select app_private.uuid_v5(:'ns_page'::uuid, :'home') as page,
       app_private.uuid_v5(:'ns_place'::uuid, :'home' || ':' || :'lamp') as p_lamp,
       app_private.uuid_v5(:'ns_place'::uuid, :'home' || ':' || :'chair') as p_chair,
       app_private.uuid_v5(:'ns_place'::uuid, :'home' || ':' || :'rug') as p_rug,
       app_private.uuid_v5(:'ns_place'::uuid, :'attic' || ':' || :'rug') as p_attic_rug,
       app_private.uuid_v5(:'ns_page'::uuid, :'attic') as page_attic,
       app_private.uuid_v5(:'ns_page'::uuid, :'coll_b') as page_b \gset

select tests.act_as('cp_a');
select tests.register_device(:'dev_lo', 'web') as ignored \gset
select tests.register_device(:'dev_hi', 'web') as ignored \gset

-- ---------------------------------------------------------------------------------------------
-- Create (7)
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev_lo', jsonb_build_array(
  tests.change('items', :'lamp', '{"type": "image", "captured_by": "web", "title": "Lamp"}', tests.hlc(1, :'dev_lo')),
  tests.change('items', :'chair', '{"type": "image", "captured_by": "web", "title": "Chair"}', tests.hlc(1, :'dev_lo')),
  tests.change('items', :'rug', '{"type": "image", "captured_by": "web", "title": "Rug"}', tests.hlc(1, :'dev_lo')),
  tests.change('collections', :'home', '{"name": "Home", "sort_key": "V"}', tests.hlc(1, :'dev_lo')),
  tests.change('collections', :'attic', '{"name": "Attic", "sort_key": "k"}', tests.hlc(1, :'dev_lo')),
  tests.change('page_blocks', :'page', jsonb_build_object('collection_id', :'home', 'kind', 'page',
    'block_props', jsonb_build_object('preset', 'linen', 'wide', true)), tests.hlc(1, :'dev_lo')),
  tests.change('page_blocks', :'row1', jsonb_build_object('collection_id', :'home', 'kind', 'row', 'sort_key', 'V',
    'block_props', jsonb_build_object('title', 'Living room', 'layout', 'row')), tests.hlc(1, :'dev_lo')),
  tests.change('page_blocks', :'tab1', jsonb_build_object('collection_id', :'home', 'kind', 'tab', 'sort_key', 'a',
    'block_props', jsonb_build_object('name', 'Ideas')), tests.hlc(1, :'dev_lo')),
  tests.change('page_blocks', :'text1', jsonb_build_object('collection_id', :'home', 'kind', 'text', 'sort_key', 'k',
    'block_props', jsonb_build_object('style', 'heading', 'doc', jsonb_build_object('type', 'paragraph',
      'content', jsonb_build_array(jsonb_build_object('type', 'text', 'text', 'Brass and wood'))))),
    tests.hlc(1, :'dev_lo')),
  tests.change('collection_places', :'p_lamp', jsonb_build_object('collection_id', :'home', 'item_id', :'lamp',
    'block_id', :'row1', 'sort_key', 'V'), tests.hlc(1, :'dev_lo')),
  tests.change('collection_places', :'p_chair', jsonb_build_object('collection_id', :'home', 'item_id', :'chair',
    'block_id', :'row1', 'sort_key', 'k'), tests.hlc(1, :'dev_lo')))) as r \gset
select is(
  (select count(*) from jsonb_array_elements(:'r'::jsonb -> 'acks') a where a ->> 'status' <> 'applied'),
  0::bigint, 'a page, a row, a tab, a text block and two places are applied');
select is(
  array(select kind from public.page_blocks where collection_id = :'home' order by sort_key nulls first),
  array['page', 'row', 'tab', 'text'], 'the blocks are stored');
select is(
  array(select i.title from public.collection_places p join public.items i on i.id = p.item_id
        where p.collection_id = :'home' and p.block_id = :'row1' order by p.sort_key, p.item_id),
  array['Lamp', 'Chair'], 'the row holds its items by sort key');

-- The second browser writes the page block under the same id (uuidv5 of the collection): one row, merged.
select is(tests.push1(:'dev_hi', tests.change('page_blocks', :'page', jsonb_build_object('collection_id', :'home',
  'kind', 'page', 'block_props', jsonb_build_object('font', 'serif')), tests.hlc(2, :'dev_hi'))) ->> 'status',
  'applied', 'a second browser creates the same page block');
select is((select block_props from public.page_blocks where id = :'page'),
  '{"font": "serif", "wide": true, "preset": "linen"}'::jsonb, 'both browsers'' page props are kept');

select is(tests.push1(:'dev_hi', tests.change('page_blocks', :'row1', '{"kind": "board"}', tests.hlc(3, :'dev_hi')))
  ->> 'status', 'forbidden_field', 'kind is create-only');
select is(tests.push1(:'dev_hi', tests.change('collection_places', :'p_lamp', jsonb_build_object('item_id', :'rug'),
  tests.hlc(3, :'dev_hi'))) ->> 'status', 'forbidden_field', 'a place''s item is create-only');

-- ---------------------------------------------------------------------------------------------
-- Moves and props (7)
-- ---------------------------------------------------------------------------------------------

-- dev_hi moves the lamp after the chair; dev_lo's older move of the lamp loses.
select tests.push1(:'dev_hi', tests.change('collection_places', :'p_lamp', '{"sort_key": "t"}',
  tests.hlc(5, :'dev_hi'))) as ignored \gset
select is(tests.push1(:'dev_lo', tests.change('collection_places', :'p_lamp', '{"sort_key": "F"}',
  tests.hlc(4, :'dev_lo'))) ->> 'status', 'applied', 'an older move is acknowledged');
-- dev_lo moves the chair to "Everything else"; dev_hi's lamp move stays.
select tests.push1(:'dev_lo', tests.change('collection_places', :'p_chair', '{"block_id": null, "sort_key": "V"}',
  tests.hlc(6, :'dev_lo'))) as ignored \gset
select is(
  (select jsonb_object_agg(item_id, jsonb_build_object('block', block_id, 'key', sort_key))
   from public.collection_places where collection_id = :'home'),
  jsonb_build_object(:'lamp', jsonb_build_object('block', :'row1', 'key', 't'),
                     :'chair', jsonb_build_object('block', null, 'key', 'V')),
  'the newer move wins and moves of different items both land');

-- Two browsers change different props of one row.
select tests.push1(:'dev_lo', tests.change('page_blocks', :'row1', '{"block_props": {"subtitle": "By the window"}}',
  tests.hlc(7, :'dev_lo'))) as ignored \gset
select tests.push1(:'dev_hi', tests.change('page_blocks', :'row1', '{"block_props": {"layout": "grid", "size": 2}}',
  tests.hlc(7, :'dev_hi'))) as ignored \gset
select is((select block_props from public.page_blocks where id = :'row1'),
  '{"title": "Living room", "layout": "grid", "size": 2, "subtitle": "By the window"}'::jsonb,
  'different props of one row both survive');
select tests.push1(:'dev_lo', tests.change('page_blocks', :'row1', '{"block_props": {"layout": "film"}}',
  tests.hlc(6, :'dev_lo'))) as ignored \gset
select is((select block_props ->> 'layout' from public.page_blocks where id = :'row1'), 'grid',
  'an older value of a prop loses');
select tests.push1(:'dev_hi', tests.change('page_blocks', :'row1', '{"block_props": {"subtitle": null}}',
  tests.hlc(8, :'dev_hi'))) as ignored \gset
select ok((select not block_props ? 'subtitle' from public.page_blocks where id = :'row1'), 'a null prop is removed');

select is(tests.push1(:'dev_hi', tests.change('page_blocks', :'text1', jsonb_build_object('parent_id', :'tab1',
  'sort_key', 'V'), tests.hlc(9, :'dev_hi'))) ->> 'status', 'applied', 'a block moves onto a tab');
select is(tests.push1(:'dev_hi', tests.change('page_blocks', gen_random_uuid(), jsonb_build_object(
  'collection_id', :'home', 'kind', 'node', 'parent_id', :'orphan', 'block_props', '{"el": {"type": "rectangle"}}'::jsonb),
  tests.hlc(9, :'dev_hi'))) ->> 'status', 'applied', 'a missing parent is tolerated');

-- ---------------------------------------------------------------------------------------------
-- Checks (9)
-- ---------------------------------------------------------------------------------------------

select is(tests.push1(:'dev_lo', tests.change('page_blocks', gen_random_uuid(), jsonb_build_object(
  'collection_id', :'home', 'kind', 'gallery'), tests.hlc(10, :'dev_lo'))) ->> 'status', 'invalid',
  'a kind outside the enumeration is refused');
select is(tests.push1(:'dev_lo', tests.change('page_blocks', :'row1', '{"sort_key": "a b"}', tests.hlc(10, :'dev_lo')))
  ->> 'status', 'invalid', 'a key with a space is refused');
select is(tests.push1(:'dev_lo', tests.change('collection_places', :'p_lamp', jsonb_build_object('sort_key',
  repeat('a', 65)), tests.hlc(10, :'dev_lo'))) ->> 'status', 'invalid', 'a key over 64 characters is refused');
select is(tests.push1(:'dev_lo', tests.change('page_blocks', :'row1', jsonb_build_object('parent_id', :'row1'),
  tests.hlc(10, :'dev_lo'))) ->> 'status', 'invalid', 'a block cannot be its own parent');
select is(tests.push1(:'dev_lo', tests.change('page_blocks', :'row1', '{"block_props": ["grid"]}',
  tests.hlc(10, :'dev_lo'))) ->> 'status', 'invalid', 'props that are not an object are refused');
select is(tests.push1(:'dev_lo', tests.change('page_blocks', :'big', jsonb_build_object('collection_id', :'home',
  'kind', 'text', 'block_props', jsonb_build_object('doc', repeat('x', 65537))), tests.hlc(10, :'dev_lo')))
  ->> 'status', 'invalid', 'props over 64 KiB are refused');
-- Each change is small; together the merged props pass the cap.
select tests.push1(:'dev_lo', tests.change('page_blocks', :'big', jsonb_build_object('collection_id', :'home',
  'kind', 'text', 'block_props', jsonb_build_object('doc', repeat('x', 40000))), tests.hlc(11, :'dev_lo')))
  as ignored \gset
select is(tests.push1(:'dev_lo', tests.change('page_blocks', :'big', jsonb_build_object('block_props',
  jsonb_build_object('note', repeat('y', 30000))), tests.hlc(12, :'dev_lo'))) ->> 'status', 'invalid',
  'props that pass 64 KiB once merged are refused');
select is(
  (select jsonb_build_object('key', sort_key, 'parent', parent_id, 'layout', block_props ->> 'layout')
   from public.page_blocks where id = :'row1'),
  '{"key": "V", "parent": null, "layout": "grid"}'::jsonb, 'refused changes leave the row');
select is(tests.push1(:'dev_lo', tests.change('collection_places', :'p_lamp', null, tests.hlc(13, :'dev_lo'),
  'delete')) ->> 'status', 'invalid', 'places are never deleted: a move to "Everything else" writes block_id null');

-- ---------------------------------------------------------------------------------------------
-- Deleted row (2)
-- ---------------------------------------------------------------------------------------------

select is(tests.push1(:'dev_hi', tests.change('page_blocks', :'row1', null, tests.hlc(14, :'dev_hi'), 'delete'))
  ->> 'status', 'applied', 'a row is deleted');
select ok(
  (select deleted_at is null and block_id = :'row1' from public.collection_places where id = :'p_lamp'),
  'its places stay as they were, so the lamp counts as "Everything else"');

-- ---------------------------------------------------------------------------------------------
-- Other users (6)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('cp_b');
select tests.register_device(:'dev_b', 'web') as ignored \gset
select tests.push(:'dev_b', jsonb_build_array(
  tests.change('items', :'item_b', '{"type": "image", "captured_by": "web"}', tests.hlc(1, :'dev_b')),
  tests.change('collections', :'coll_b', '{"name": "B", "sort_key": "V"}', tests.hlc(1, :'dev_b')),
  tests.change('page_blocks', :'page_b', jsonb_build_object(
    'collection_id', :'coll_b', 'kind', 'page'), tests.hlc(1, :'dev_b')))) as ignored \gset
select is(tests.push1(:'dev_b', tests.change('page_blocks', gen_random_uuid(), jsonb_build_object(
  'collection_id', :'home', 'kind', 'row'), tests.hlc(2, :'dev_b'))) ->> 'status', 'forbidden_reference',
  'a block cannot join another user''s collection');
select is(tests.push1(:'dev_b', tests.change('collection_places', gen_random_uuid(), jsonb_build_object(
  'collection_id', :'coll_b', 'item_id', :'lamp'), tests.hlc(2, :'dev_b'))) ->> 'status', 'forbidden_reference',
  'a place cannot hold another user''s item');
select is(tests.push1(:'dev_b', tests.change('collection_places', gen_random_uuid(), jsonb_build_object(
  'collection_id', :'coll_b', 'item_id', :'item_b', 'block_id', :'tab1'), tests.hlc(2, :'dev_b'))) ->> 'status',
  'forbidden_reference', 'a place cannot name another user''s block');
select is(tests.push1(:'dev_b', tests.change('page_blocks', gen_random_uuid(), jsonb_build_object(
  'collection_id', :'coll_b', 'kind', 'text', 'parent_id', :'tab1'), tests.hlc(2, :'dev_b'))) ->> 'status',
  'forbidden_reference', 'a block cannot have another user''s parent');
select is(tests.push1(:'dev_b', tests.change('page_blocks', :'row1', '{"sort_key": "a"}', tests.hlc(2, :'dev_b')))
  ->> 'status', 'forbidden_reference', 'another user''s block cannot be written');
select is(
  array(select distinct user_id::text from public.page_blocks)
    || array(select distinct user_id::text from public.collection_places),
  array[:'b'], 'RLS: a user reads their own blocks and none of another user''s blocks and places');

-- ---------------------------------------------------------------------------------------------
-- Pull (2)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('cp_a');
select public.sync_pull('{"protocol_version": 2, "since": 0, "limit": 1000}') as pall \gset
select is(
  (select array[c -> 'row' -> 'block_props' ->> 'layout', (c -> 'row' ->> 'deleted_at' is not null)::text]
   from jsonb_array_elements(:'pall'::jsonb -> 'changes') c where c ->> 'entity' = 'page_blocks' and c ->> 'id' = :'row1')
   || (select array[c -> 'row' ->> 'block_id', c -> 'row' ->> 'sort_key']
       from jsonb_array_elements(:'pall'::jsonb -> 'changes') c
       where c ->> 'entity' = 'collection_places' and c ->> 'id' = :'p_lamp'),
  array['grid', 'true', :'row1', 't'], 'a pull carries blocks and places');
select tests.act_as_postgres();
select ok(
  array_position(app_private.pull_entities(), 'page_blocks') > array_position(app_private.pull_entities(), 'items')
  and array_position(app_private.pull_entities(), 'page_blocks') > array_position(app_private.pull_entities(), 'collections')
  and array_position(app_private.pull_entities(), 'collection_places') > array_position(app_private.pull_entities(), 'page_blocks'),
  'pulls and snapshots carry blocks and places after collections and items');

-- ---------------------------------------------------------------------------------------------
-- Purge (5)
-- ---------------------------------------------------------------------------------------------

-- 0025: a place carries no content, and a purge op of collection_places stops the pull of a Mac build from before
-- collection pages (it runs DELETE FROM a table it does not have). Clients ignore a place whose item is gone.

select tests.act_as('cp_a');
select tests.push(:'dev_lo', jsonb_build_array(
  tests.change('collection_places', :'p_rug', jsonb_build_object('collection_id', :'home', 'item_id', :'rug',
    'sort_key', 'a'), tests.hlc(15, :'dev_lo')),
  tests.change('collection_places', :'p_attic_rug', jsonb_build_object('collection_id', :'attic', 'item_id', :'rug'),
    tests.hlc(15, :'dev_lo')),
  tests.change('items', :'rug', null, tests.hlc(16, :'dev_lo'), 'purge'))) as r \gset
select tests.act_as_postgres();
select is(
  (select count(*) from public.collection_places where item_id = :'rug'), 2::bigint,
  'a purged item''s places stay in every collection');
select is(
  (select count(*) from app_private.change_log l where l.user_id = :'a'
   and l.entity in ('collection_places', 'page_blocks') and l.op = 'purge'), 0::bigint,
  'an item purge logs no purge of a place or a block');
select tests.act_as('cp_a');
-- Clients send collection_id and item_id with every place write (02), so the server finds the item.
select is(tests.push1(:'dev_hi', tests.change('collection_places', :'p_rug', jsonb_build_object(
  'collection_id', :'home', 'item_id', :'rug', 'sort_key', 'b'), tests.hlc(17, :'dev_hi'))) ->> 'status',
  'target_deleted', 'a move of a purged item''s place is target_deleted');

-- The Trash sweep purges the chair after 30 days in Trash; its place stays and no pull says otherwise.
select tests.push1(:'dev_lo', tests.change('items', :'chair', null, tests.hlc(17, :'dev_lo'), 'delete')) as ignored \gset
select tests.act_as_postgres();
select is(app_private.sweep_trash_user(:'a', now() + interval '31 days'), 1, 'the sweep purges the chair');
select tests.act_as('cp_a');
select public.sync_pull('{"protocol_version": 2, "since": 0, "limit": 1000}') as pswept \gset
select ok(
  exists (select 1 from jsonb_array_elements(:'pswept'::jsonb -> 'changes') c
          where c ->> 'entity' = 'collection_places' and c ->> 'id' = :'p_chair' and c ->> 'op' = 'upsert')
  and not exists (select 1 from jsonb_array_elements(:'pswept'::jsonb -> 'changes') c
                  where c ->> 'entity' in ('collection_places', 'page_blocks') and c ->> 'op' = 'purge'),
  'after the sweep a pull carries the chair''s place and no purge of a place or a block');

-- A deleted collection keeps its page rows, as it keeps its memberships; clients show neither.
select tests.push1(:'dev_lo', tests.change('collections', :'attic', null, tests.hlc(18, :'dev_lo'), 'delete'))
  as ignored \gset
select tests.push1(:'dev_lo', tests.change('page_blocks', :'page_attic',
  jsonb_build_object('collection_id', :'attic', 'kind', 'page'), tests.hlc(19, :'dev_lo'))) as late \gset
select is(:'late'::jsonb ->> 'status', 'applied', 'a late page write for a deleted collection still applies');

-- ---------------------------------------------------------------------------------------------
-- Account purge (1)
-- ---------------------------------------------------------------------------------------------

-- Collections are hard-deleted only with the account: account_tables lists both tables before collections
-- and items, so purge_account_rows deletes a library with pages in that order.
select tests.act_as_postgres();
create function pg_temp.empty_account(p_uid uuid) returns boolean
language plpgsql
as $$
declare
  v_table text;
begin
  foreach v_table in array app_private.account_tables() loop
    execute format('delete from public.%I t where t.user_id = $1', v_table) using p_uid;
  end loop;
  return not exists (select 1 from public.page_blocks where user_id = p_uid)
    and not exists (select 1 from public.collection_places where user_id = p_uid)
    and not exists (select 1 from public.collections where user_id = p_uid);
end;
$$;
select ok(
  array_position(app_private.account_tables(), 'collection_places') < array_position(app_private.account_tables(), 'items')
  and array_position(app_private.account_tables(), 'page_blocks') < array_position(app_private.account_tables(), 'collections')
  and pg_temp.empty_account(:'a'),
  'the account purge empties blocks and places before collections and items');

select * from finish();
rollback;
