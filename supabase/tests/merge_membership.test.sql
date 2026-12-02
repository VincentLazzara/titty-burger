-- pgtap:merge_membership (WP-0.5b, docs/dev-plan/02 item_collections, item_tags, collections, §7):
-- observed-remove sets for collection membership and tags; one level of collection nesting.
begin;
select plan(23);

select tests.create_user('mm_a') as a \gset
select gen_random_uuid() as dev1, gen_random_uuid() as dev2 \gset
select gen_random_uuid() as item1, gen_random_uuid() as c1, gen_random_uuid() as c2,
       gen_random_uuid() as add1, gen_random_uuid() as add2, gen_random_uuid() as add3,
       gen_random_uuid() as add4, gen_random_uuid() as add5, gen_random_uuid() as add6,
       gen_random_uuid() as t1, gen_random_uuid() as t2, gen_random_uuid() as t3, gen_random_uuid() as t4,
       gen_random_uuid() as ccid1 \gset

select tests.act_as('mm_a');
select tests.register_device(:'dev1', 'mac') as ignored \gset
select tests.register_device(:'dev2', 'ios') as ignored \gset
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'item1', '{"type": "image", "captured_by": "mac"}', tests.hlc(1, :'dev1')),
  tests.change('collections', :'c1', '{"name": "Apartment", "sort_key": "a0"}', tests.hlc(1, :'dev1')),
  tests.change('collections', :'c2', '{"name": "Office", "sort_key": "a1"}', tests.hlc(1, :'dev1')),
  tests.change('item_collections', :'add1', jsonb_build_object('item_id', :'item1', 'collection_id', :'c1',
    'added_at', now()), tests.hlc(2, :'dev1'), 'upsert', :'ccid1')
)) as r \gset
select is(
  array(select distinct a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a), array['applied'],
  'the item, two collections and one membership are created');

-- Live (item, collection) pairs and the Inbox test from 02 items.
create function pg_temp.live_pairs(p_item uuid) returns text[]
language sql
as $$
  select coalesce(array_agg(distinct c.name order by c.name), '{}')
  from public.item_collections ic join public.collections c on c.id = ic.collection_id
  where ic.item_id = p_item and ic.deleted_at is null
$$;
create function pg_temp.in_inbox(p_item uuid) returns boolean
language sql
as $$
  select i.deleted_at is null and not i.archived and not exists (
    select 1 from public.item_collections ic where ic.item_id = i.id and ic.deleted_at is null)
  from public.items i where i.id = p_item
$$;
grant execute on function pg_temp.live_pairs(uuid), pg_temp.in_inbox(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- item_collections
-- ---------------------------------------------------------------------------------------------

-- dev1 removes the pair (it knows add1). dev2, offline, added the pair again as add2. The add survives.
select tests.push1(:'dev1', tests.change('item_collections', :'add1', null, tests.hlc(3, :'dev1'), 'delete'))
  as ignored \gset
select tests.push1(:'dev2', tests.change('item_collections', :'add2', jsonb_build_object('item_id', :'item1',
  'collection_id', :'c1', 'added_at', now()), tests.hlc(1, :'dev2'))) as ignored \gset
select is(pg_temp.live_pairs(:'item1'), array['Apartment'], 'a concurrent add survives a remove');
select is(
  (select array_agg(deleted_at is not null order by id = :'add1' desc) from public.item_collections
   where id in (:'add1', :'add2')),
  array[true, false], 'the remove tombstoned only the add it named');

-- Both adds reach the server first; dev1 saw only add4, so its remove leaves add5 live.
select tests.push1(:'dev1', tests.change('item_collections', :'add4', jsonb_build_object('item_id', :'item1',
  'collection_id', :'c2', 'added_at', now()), tests.hlc(4, :'dev1'))) as ignored \gset
select tests.push1(:'dev2', tests.change('item_collections', :'add5', jsonb_build_object('item_id', :'item1',
  'collection_id', :'c2', 'added_at', now()), tests.hlc(2, :'dev2'))) as ignored \gset
select tests.push1(:'dev1', tests.change('item_collections', :'add4', null, tests.hlc(5, :'dev1'), 'delete'))
  as ignored \gset
select is(pg_temp.live_pairs(:'item1'), array['Apartment', 'Office'], 'a remove tombstones only the adds it saw');

-- Two live adds for one pair are legal and show once.
select tests.push1(:'dev1', tests.change('item_collections', :'add3', jsonb_build_object('item_id', :'item1',
  'collection_id', :'c1', 'added_at', now()), tests.hlc(6, :'dev1'))) as ignored \gset
select is(
  (select count(*) from public.item_collections where item_id = :'item1' and collection_id = :'c1'
     and deleted_at is null), 2::bigint, 'a pair can have two live adds');
select is(
  (select count(distinct (item_id, collection_id)) from public.item_collections
   where item_id = :'item1' and deleted_at is null), 2::bigint, 'each live pair counts once');
select ok(not pg_temp.in_inbox(:'item1'), 'an item with a live membership is not in the Inbox');

-- A replayed create after the remove leaves the add removed; a second remove changes nothing.
select tests.push1(:'dev1', tests.change('item_collections', :'add1', jsonb_build_object('item_id', :'item1',
  'collection_id', :'c1', 'added_at', now()), tests.hlc(2, :'dev1'), 'upsert', :'ccid1')) ->> 'status' as s \gset
select is(:'s'::text, 'already_applied', 'a replayed add returns its receipt');
select tests.push1(:'dev2', tests.change('item_collections', :'add1', jsonb_build_object('item_id', :'item1',
  'collection_id', :'c1', 'added_at', now()), tests.hlc(2, :'dev1'))) as r \gset
select ok(
  :'r'::jsonb ->> 'status' = 'applied' and not (:'r'::jsonb ? 'field')
  and (select deleted_at is not null from public.item_collections where id = :'add1'),
  'the same add without a receipt is a no-op and stays removed');
select is(
  tests.push1(:'dev2', tests.change('item_collections', :'add1', null, tests.hlc(1, :'dev2'), 'delete')) ->> 'seq',
  (select seq::text from public.item_collections where id = :'add1'), 'removing a removed add assigns no seq');

-- Adds are immutable: a different collection for an existing add id is refused.
select is(
  tests.push1(:'dev1', tests.change('item_collections', :'add2', jsonb_build_object('collection_id', :'c2'),
    tests.hlc(9, :'dev1'))) ->> 'status',
  'forbidden_field', 'an add cannot move to another collection');

-- Removing every live add empties the pair; the item returns to the Inbox.
select tests.push(:'dev1', jsonb_build_array(
  tests.change('item_collections', :'add2', null, tests.hlc(10, :'dev1'), 'delete'),
  tests.change('item_collections', :'add3', null, tests.hlc(10, :'dev1'), 'delete'),
  tests.change('item_collections', :'add5', null, tests.hlc(10, :'dev1'), 'delete'))) as ignored \gset
select is(pg_temp.live_pairs(:'item1'), '{}'::text[], 'removing every live add removes the pair');
select ok(pg_temp.in_inbox(:'item1'), 'the item is back in the Inbox');

-- ---------------------------------------------------------------------------------------------
-- item_tags
-- ---------------------------------------------------------------------------------------------

-- dev1 removes "Lamps" while dev2 adds "  lamps" (same tag_norm). The concurrent add survives.
select tests.push1(:'dev1', tests.change('item_tags', :'t1', jsonb_build_object('item_id', :'item1', 'tag', 'Lamps',
  'source', 'user', 'added_at', now()), tests.hlc(11, :'dev1'))) as ignored \gset
select tests.push1(:'dev1', tests.change('item_tags', :'t1', null, tests.hlc(12, :'dev1'), 'delete')) as ignored \gset
select tests.push1(:'dev2', tests.change('item_tags', :'t2', jsonb_build_object('item_id', :'item1',
  'tag', '  LAMPS', 'tag_norm', 'WRONG', 'source', 'user', 'added_at', now()), tests.hlc(11, :'dev2')))
  as ignored \gset
select is(
  (select array_agg(distinct tag_norm) from public.item_tags where item_id = :'item1' and deleted_at is null),
  array['lamps'], 'a concurrent tag add survives a remove');
select is((select (tag, tag_norm)::text from public.item_tags where id = :'t2'), '("  LAMPS",lamps)',
  'the server computes tag_norm and keeps the display form');

-- Two live rows with one tag_norm are one tag.
select tests.push1(:'dev1', tests.change('item_tags', :'t3', jsonb_build_object('item_id', :'item1', 'tag', 'Lamps',
  'source', 'user', 'added_at', now()), tests.hlc(13, :'dev1'))) as ignored \gset
select is(
  (select count(distinct tag_norm) from public.item_tags where item_id = :'item1' and deleted_at is null),
  1::bigint, 'two live rows with the same tag_norm are one tag');

-- Rename: tombstone the live rows of the old name and add the new name, in one push.
select tests.push(:'dev1', jsonb_build_array(
  tests.change('item_tags', :'t2', null, tests.hlc(14, :'dev1'), 'delete'),
  tests.change('item_tags', :'t3', null, tests.hlc(14, :'dev1'), 'delete'),
  tests.change('item_tags', :'t4', jsonb_build_object('item_id', :'item1', 'tag', 'Lighting', 'source', 'user',
    'added_at', now()), tests.hlc(14, :'dev1')))) as ignored \gset
select is(
  (select array_agg(tag_norm) from public.item_tags where item_id = :'item1' and deleted_at is null),
  array['lighting'], 'a rename in one push leaves only the new name');

select is(
  tests.push1(:'dev1', tests.change('item_tags', gen_random_uuid(), jsonb_build_object('item_id', :'item1',
    'tag', ' ' || chr(160) || E'\t', 'source', 'user', 'added_at', now()), tests.hlc(15, :'dev1'))) - 'client_change_id',
  '{"status": "invalid", "field": "tag", "detail": "tag is missing or empty"}'::jsonb,
  'a tag that is empty after normalization is invalid');

-- ---------------------------------------------------------------------------------------------
-- Collections nest any depth, never inside themselves (0031, ADR-0018)
-- ---------------------------------------------------------------------------------------------

select gen_random_uuid() as top, gen_random_uuid() as sub, gen_random_uuid() as sub2, gen_random_uuid() as other \gset
select tests.push(:'dev1', jsonb_build_array(
  tests.change('collections', :'top', '{"name": "Home", "sort_key": "b0"}', tests.hlc(20, :'dev1')),
  tests.change('collections', :'other', '{"name": "Projects", "sort_key": "b1"}', tests.hlc(20, :'dev1')),
  tests.change('collections', :'sub', jsonb_build_object('name', 'Kitchen', 'sort_key', 'b2', 'parent_id', :'top'),
    tests.hlc(20, :'dev1')))) as r \gset
select is(:'r'::jsonb -> 'acks' -> 2 ->> 'status', 'applied', 'a collection under a top-level collection is applied');

select is(
  tests.push1(:'dev1', tests.change('collections', :'sub2', jsonb_build_object('name', 'Drawer', 'sort_key', 'b3',
    'parent_id', :'sub'), tests.hlc(21, :'dev1'))) ->> 'status',
  'applied', 'a new collection under a subcollection is applied');

-- Home > Kitchen > Drawer: Home under its own grandchild would be a cycle.
select is(
  tests.push1(:'dev2', tests.change('collections', :'top', jsonb_build_object('parent_id', :'sub2'),
    tests.hlc(21, :'dev2'))) ->> 'detail',
  'collections cannot nest inside themselves',
  'a collection cannot get its own descendant as parent');

-- A collection with subcollections can get a parent.
select tests.push1(:'dev2', tests.change('collections', :'top', jsonb_build_object('parent_id', :'other'),
  tests.hlc(23, :'dev2'))) as r \gset
select is((select parent_id from public.collections where id = :'top'), :'other'::uuid,
  'a collection with subcollections can get a parent');

-- A parent change that loses last-writer-wins is not checked and changes nothing.
select tests.push1(:'dev1', tests.change('collections', :'top', jsonb_build_object('parent_id', :'sub'),
  tests.hlc(19, :'dev1'))) as r \gset
select ok(:'r'::jsonb ->> 'status' = 'applied'
          and (select parent_id from public.collections where id = :'top') = :'other'::uuid,
  'a stale parent change is applied without effect, even when it would be a cycle');

select * from finish();
rollback;
