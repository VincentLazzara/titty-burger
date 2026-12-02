-- pgtap:stacks (WP-10.24, spec Rev 11 LIB-16, ADR-0016, docs/dev-plan/02 "stacks"): stacks and the members'
-- items.stack_id and items.stack_key go through apply_change; a post stack written on two devices under its uuidv5
-- id is one row; name and cover are last-writer-wins and origin and source_url create-only; members move and leave
-- by last-writer-wins; bad keys, origins and names are refused; another user's stack, cover item or stack row is
-- refused while a stack the server does not hold yet is tolerated; stacks are soft-deleted and a deleted stack keeps
-- its members' rows; pulls and snapshots carry stacks after items; an item purge and the Trash sweep log no purge of
-- stacks and leave the stack row; the account purge empties stacks; RLS shows each user only their own stacks.
-- Needs tools/fixtures mounted: make test-db (supabase/README.md).
begin;
select plan(32);

-- psql runs this file with supabase/tests as the working directory.
\set uuid_namespaces `cat ../../tools/fixtures/uuid-namespaces.json 2>/dev/null`
select (nullif(:'uuid_namespaces', '')::jsonb -> 'namespaces' ->> 'NS_POST_STACK') as ns_post \gset

select tests.create_user('st_a') as a \gset
select tests.create_user('st_b') as b \gset
-- dev_lo sorts below dev_hi, so a tie on ms and counter goes to dev_hi.
select least(x::text, y::text)::uuid as dev_lo, greatest(x::text, y::text)::uuid as dev_hi
from (select gen_random_uuid() as x, gen_random_uuid() as y) d \gset
select gen_random_uuid() as dev_b, gen_random_uuid() as lamp, gen_random_uuid() as chair, gen_random_uuid() as rug,
       gen_random_uuid() as vase, gen_random_uuid() as pile, gen_random_uuid() as later, gen_random_uuid() as item_b,
       gen_random_uuid() as stack_b, gen_random_uuid() as photo1, gen_random_uuid() as photo2 \gset
-- A post stack's id names the account (uuid-namespaces.json): stacks.id is global, and two accounts save from one post.
select app_private.uuid_v5(:'ns_post'::uuid, :'a' || ':https://x.com/nasa/status/1850000000000000001') as post,
       app_private.uuid_v5(:'ns_post'::uuid, :'b' || ':https://x.com/nasa/status/1850000000000000001') as post_b \gset

select tests.act_as('st_a');
select tests.register_device(:'dev_lo', 'web') as ignored \gset
select tests.register_device(:'dev_hi', 'firefox') as ignored \gset

-- ---------------------------------------------------------------------------------------------
-- Create (6)
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev_lo', jsonb_build_array(
  tests.change('items', :'lamp', '{"type": "image", "captured_by": "web", "title": "Lamp"}', tests.hlc(1, :'dev_lo')),
  tests.change('items', :'chair', '{"type": "image", "captured_by": "web", "title": "Chair"}', tests.hlc(1, :'dev_lo')),
  tests.change('items', :'rug', '{"type": "image", "captured_by": "web", "title": "Rug"}', tests.hlc(1, :'dev_lo')),
  tests.change('items', :'vase', '{"type": "image", "captured_by": "web", "title": "Vase"}', tests.hlc(1, :'dev_lo')),
  tests.change('stacks', :'pile', jsonb_build_object('origin', 'manual', 'name', 'Brass'), tests.hlc(1, :'dev_lo')),
  tests.change('items', :'lamp', jsonb_build_object('stack_id', :'pile', 'stack_key', 'V'), tests.hlc(2, :'dev_lo')),
  tests.change('items', :'chair', jsonb_build_object('stack_id', :'pile', 'stack_key', 'k'), tests.hlc(2, :'dev_lo'))
)) as r \gset
select is(
  (select count(*) from jsonb_array_elements(:'r'::jsonb -> 'acks') a where a ->> 'status' <> 'applied'),
  0::bigint, 'a stack and two members are applied');
select is(
  array(select i.title from public.items i where i.stack_id = :'pile' order by i.stack_key, i.id),
  array['Lamp', 'Chair'], 'the members are read in stack_key order');
select is((select array[origin, name] from public.stacks where id = :'pile'), array['manual', 'Brass'],
  'the stack is stored with its origin and name');

-- A post stack: two devices save images of one post, each writes the stack under the same uuidv5 id.
select tests.push(:'dev_hi', jsonb_build_array(
  tests.change('stacks', :'post', '{"origin": "post", "name": "@nasa",
    "source_url": "https://x.com/nasa/status/1850000000000000001"}', tests.hlc(3, :'dev_hi')),
  tests.change('items', :'photo1', jsonb_build_object('type', 'image', 'captured_by', 'extension',
    'stack_id', :'post', 'stack_key', 'V'), tests.hlc(3, :'dev_hi')))) as ignored \gset
-- The second device sends its item first: a stack the server does not hold yet is tolerated.
select tests.push(:'dev_lo', jsonb_build_array(
  tests.change('items', :'photo2', jsonb_build_object('type', 'image', 'captured_by', 'extension',
    'stack_id', :'post', 'stack_key', 'k'), tests.hlc(3, :'dev_lo')),
  tests.change('stacks', :'post', '{"origin": "post", "name": "@NASA",
    "source_url": "https://x.com/nasa/status/1850000000000000001"}', tests.hlc(3, :'dev_lo')))) as r2 \gset
select is(
  (select count(*) from jsonb_array_elements(:'r2'::jsonb -> 'acks') a where a ->> 'status' <> 'applied'),
  0::bigint, 'the second device''s item and stack create are applied');
select is(
  (select count(*) from public.stacks where id = :'post') || ':'
    || (select count(*) from public.items where stack_id = :'post'),
  '1:2', 'a post stack written on two devices is one row with both images');
select is((select name from public.stacks where id = :'post'), '@nasa',
  'the newer name wins (dev_hi''s, at the same ms and counter)');

-- ---------------------------------------------------------------------------------------------
-- Edits (7)
-- ---------------------------------------------------------------------------------------------

select is(tests.push1(:'dev_hi', tests.change('stacks', :'pile', '{"origin": "post"}', tests.hlc(4, :'dev_hi')))
  ->> 'status', 'forbidden_field', 'origin is create-only');
select is(tests.push1(:'dev_hi', tests.change('stacks', :'post', '{"source_url": "https://x.com/a/status/2"}',
  tests.hlc(4, :'dev_hi'))) ->> 'status', 'forbidden_field', 'source_url is create-only');

-- Two devices rename and reorder concurrently: each field's newer write wins.
select tests.push1(:'dev_hi', tests.change('stacks', :'pile', jsonb_build_object('name', 'Brass and wood',
  'cover_item_id', :'chair'), tests.hlc(6, :'dev_hi'))) as ignored \gset
select is(tests.push1(:'dev_lo', tests.change('stacks', :'pile', '{"name": "Old"}', tests.hlc(5, :'dev_lo')))
  ->> 'status', 'applied', 'an older rename is acknowledged');
select is((select array[name, cover_item_id::text] from public.stacks where id = :'pile'),
  array['Brass and wood', :'chair'], 'the newer name and the cover hold');
select tests.push1(:'dev_lo', tests.change('items', :'lamp', '{"stack_key": "t"}', tests.hlc(7, :'dev_lo')))
  as ignored \gset
select tests.push1(:'dev_hi', tests.change('items', :'rug', jsonb_build_object('stack_id', :'pile', 'stack_key', 'z'),
  tests.hlc(7, :'dev_hi'))) as ignored \gset
select is(
  array(select i.title from public.items i where i.stack_id = :'pile' order by i.stack_key, i.id),
  array['Chair', 'Lamp', 'Rug'], 'a move and an add on two devices both land');
-- Remove: the member's stack_id is cleared (last-writer-wins against an older re-add).
select tests.push1(:'dev_hi', tests.change('items', :'rug', '{"stack_id": null, "stack_key": null}',
  tests.hlc(9, :'dev_hi'))) as ignored \gset
select tests.push1(:'dev_lo', tests.change('items', :'rug', jsonb_build_object('stack_id', :'pile'),
  tests.hlc(8, :'dev_lo'))) as ignored \gset
select ok((select stack_id is null and stack_key is null from public.items where id = :'rug'),
  'a newer remove wins over an older add');
select is(tests.push1(:'dev_lo', tests.change('stacks', :'pile', null, tests.hlc(10, :'dev_lo'), 'delete'))
  ->> 'status', 'applied', 'a stack is soft-deleted');

-- ---------------------------------------------------------------------------------------------
-- Checks (5)
-- ---------------------------------------------------------------------------------------------

select is(tests.push1(:'dev_lo', tests.change('items', :'vase', '{"stack_key": "a b"}', tests.hlc(11, :'dev_lo')))
  ->> 'status', 'invalid', 'a stack_key with a space is refused');
select is(tests.push1(:'dev_lo', tests.change('items', :'vase', jsonb_build_object('stack_key', repeat('a', 65)),
  tests.hlc(11, :'dev_lo'))) ->> 'status', 'invalid', 'a stack_key over 64 characters is refused');
select is(tests.push1(:'dev_lo', tests.change('stacks', gen_random_uuid(), '{"origin": "album"}',
  tests.hlc(11, :'dev_lo'))) ->> 'status', 'invalid', 'an origin outside the enumeration is refused');
select is(tests.push1(:'dev_lo', tests.change('stacks', gen_random_uuid(), jsonb_build_object('name', repeat('n', 201)),
  tests.hlc(11, :'dev_lo'))) ->> 'status', 'invalid', 'a name over 200 characters is refused');
select is(tests.push1(:'dev_lo', tests.change('stacks', gen_random_uuid(), jsonb_build_object('origin', 'post',
  'source_url', 'https://x.com/' || repeat('p', 2040)), tests.hlc(11, :'dev_lo'))) ->> 'status', 'invalid',
  'a source_url over 2048 characters is refused');

-- ---------------------------------------------------------------------------------------------
-- Deleted stack (1)
-- ---------------------------------------------------------------------------------------------

select ok(
  (select deleted_at is not null from public.stacks where id = :'pile')
  and (select count(*) = 2 from public.items where stack_id = :'pile' and deleted_at is null),
  'a deleted stack stays a tombstone and its members'' rows are untouched (clients hide it and show them one by one)');

-- ---------------------------------------------------------------------------------------------
-- Other users (6)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('st_b');
select tests.register_device(:'dev_b', 'web') as ignored \gset
select tests.push(:'dev_b', jsonb_build_array(
  tests.change('items', :'item_b', '{"type": "image", "captured_by": "web"}', tests.hlc(1, :'dev_b')),
  tests.change('stacks', :'stack_b', '{"origin": "manual"}', tests.hlc(1, :'dev_b')))) as ignored \gset
-- The same post saved by a second account lands in that account's own stack, and every row is applied.
select is(
  (select array_agg(a ->> 'status' order by ord) from jsonb_array_elements(tests.push(:'dev_b', jsonb_build_array(
    tests.change('stacks', :'post_b', '{"origin": "post", "source_url": "https://x.com/nasa/status/1850000000000000001"}',
      tests.hlc(1, :'dev_b')),
    tests.change('items', gen_random_uuid(), jsonb_build_object('type', 'image', 'captured_by', 'extension',
      'stack_id', :'post_b', 'stack_key', 'V'), tests.hlc(1, :'dev_b')))) -> 'acks') with ordinality t(a, ord)),
  array['applied', 'applied'], 'a second account saves from the same post into its own post stack');
select is(tests.push1(:'dev_b', tests.change('items', :'item_b', jsonb_build_object('stack_id', :'post'),
  tests.hlc(2, :'dev_b'))) ->> 'status', 'forbidden_reference', 'an item cannot join another user''s stack');
select is(tests.push1(:'dev_b', tests.change('stacks', :'stack_b', jsonb_build_object('cover_item_id', :'lamp'),
  tests.hlc(2, :'dev_b'))) ->> 'status', 'forbidden_reference', 'a stack cannot show another user''s item');
select is(tests.push1(:'dev_b', tests.change('stacks', :'post', '{"name": "mine"}', tests.hlc(2, :'dev_b')))
  ->> 'status', 'forbidden_reference', 'another user''s stack cannot be written');
select is(tests.push1(:'dev_b', tests.change('items', :'lamp', jsonb_build_object('stack_id', :'stack_b'),
  tests.hlc(2, :'dev_b'))) ->> 'status', 'forbidden_reference', 'another user''s item cannot join a stack');
select is(array(select distinct user_id::text from public.stacks), array[:'b'],
  'RLS: a user reads their own stacks and none of another user''s');

-- ---------------------------------------------------------------------------------------------
-- Pull (2)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('st_a');
select public.sync_pull('{"protocol_version": 2, "since": 0, "limit": 1000}') as pall \gset
select is(
  (select array[c -> 'row' ->> 'name', (c -> 'row' ->> 'deleted_at' is not null)::text]
   from jsonb_array_elements(:'pall'::jsonb -> 'changes') c where c ->> 'entity' = 'stacks' and c ->> 'id' = :'pile')
   || (select array[c -> 'row' ->> 'stack_id', c -> 'row' ->> 'stack_key']
       from jsonb_array_elements(:'pall'::jsonb -> 'changes') c
       where c ->> 'entity' = 'items' and c ->> 'id' = :'lamp'),
  array['Brass and wood', 'true', :'pile', 't'], 'a pull carries stacks and the members'' stack fields');
select tests.act_as_postgres();
select ok(
  array_position(app_private.pull_entities(), 'stacks') > array_position(app_private.pull_entities(), 'items'),
  'pulls and snapshots carry stacks after items');

-- ---------------------------------------------------------------------------------------------
-- Purge (4)
-- ---------------------------------------------------------------------------------------------

-- An item purge takes the item out of its stack and leaves the stack row: a Mac build from before stacks cannot
-- apply a purge of an entity it does not know (0025's rule).
select tests.act_as('st_a');
select tests.push1(:'dev_hi', tests.change('items', :'photo1', null, tests.hlc(12, :'dev_hi'), 'purge')) as ignored \gset
select tests.act_as_postgres();
select ok(
  (select deleted_at is null from public.stacks where id = :'post')
  and (select count(*) = 1 from public.items where stack_id = :'post' and purged_at is null),
  'a purged item leaves the stack and the stack row stays');

-- The Trash sweep purges the second image after 30 days in Trash; the stack row stays and no pull says otherwise.
select tests.act_as('st_a');
select tests.push1(:'dev_lo', tests.change('items', :'photo2', null, tests.hlc(13, :'dev_lo'), 'delete')) as ignored \gset
select tests.act_as_postgres();
select is(app_private.sweep_trash_user(:'a', now() + interval '31 days'), 1, 'the sweep purges the second image');
select is(
  (select count(*) from app_private.change_log l where l.user_id = :'a' and l.entity = 'stacks' and l.op = 'purge')
    || ':' || (select count(*) from public.stacks where id = :'post'),
  '0:1', 'neither an item purge nor the Trash sweep logs a purge of a stack, and the stack row stays');
select tests.act_as('st_a');
select public.sync_pull('{"protocol_version": 2, "since": 0, "limit": 1000}') as pswept \gset
select ok(
  exists (select 1 from jsonb_array_elements(:'pswept'::jsonb -> 'changes') c
          where c ->> 'entity' = 'stacks' and c ->> 'id' = :'post' and c ->> 'op' = 'upsert')
  and not exists (select 1 from jsonb_array_elements(:'pswept'::jsonb -> 'changes') c
                  where c ->> 'entity' = 'stacks' and c ->> 'op' = 'purge')
  and not exists (select 1 from jsonb_array_elements(:'pswept'::jsonb -> 'changes') c
                  where c ->> 'entity' = 'items' and c ->> 'id' = :'photo2' and c -> 'row' ? 'stack_id'),
  'after the sweep a pull carries the stack, no purge of it, and the purged image as a bare tombstone');

-- ---------------------------------------------------------------------------------------------
-- Account purge (1)
-- ---------------------------------------------------------------------------------------------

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
  return not exists (select 1 from public.stacks where user_id = p_uid)
    and not exists (select 1 from public.items where user_id = p_uid);
end;
$$;
select ok(
  'stacks' = any(app_private.account_tables()) and pg_temp.empty_account(:'a'),
  'the account purge empties stacks');

select * from finish();
rollback;
