-- pgtap:note_revisions (WP-0.5c, docs/dev-plan/02 note_revisions, §5, §7): an insert-only revision graph per item.
-- The leaves decide items.body_md and items.conflict; a fork keeps both bodies; Keep A, Keep B and Combine clear
-- the conflict; a pushed revision never changes.
begin;
select plan(40);

select tests.create_user('nr_a') as a \gset
-- Sorted, so an hlc tie between devices (same ms and counter) always goes to the later device.
select d[1] as dev1, d[2] as dev2, d[3] as dev3
from (select array(select gen_random_uuid() as u from generate_series(1, 3) order by u) as d) x \gset
select gen_random_uuid() as note1, gen_random_uuid() as img1, gen_random_uuid() as other_item \gset
select gen_random_uuid() as r1, gen_random_uuid() as r2, gen_random_uuid() as r3, gen_random_uuid() as r4a,
       gen_random_uuid() as r4b, gen_random_uuid() as r5, gen_random_uuid() as r6a, gen_random_uuid() as r6b,
       gen_random_uuid() as r7, gen_random_uuid() as r8a, gen_random_uuid() as r8b, gen_random_uuid() as r8c,
       gen_random_uuid() as r9, gen_random_uuid() as r10, gen_random_uuid() as r11, gen_random_uuid() as x1,
       gen_random_uuid() as i1, gen_random_uuid() as i2a, gen_random_uuid() as i2b, gen_random_uuid() as i3,
       gen_random_uuid() as ccid1 \gset

-- One revision change. Every field gets the hlc (p_counter, p_device).
create function pg_temp.rev(
  p_id uuid, p_item uuid, p_parent uuid, p_resolves uuid[], p_device uuid, p_body text, p_counter int,
  p_ccid uuid default null
) returns jsonb
language sql
volatile
as $$
  select tests.change('note_revisions', p_id,
    jsonb_build_object('item_id', p_item, 'device_id', p_device, 'body_md', p_body)
    || case when p_parent is null then '{}' else jsonb_build_object('parent_rev_id', p_parent) end
    || case when cardinality(p_resolves) > 0 then jsonb_build_object('resolves', to_jsonb(p_resolves)) else '{}' end,
    tests.hlc(p_counter, p_device), 'upsert', p_ccid)
$$;
-- Leaves from the 02 definition, computed here and not with the helpers under test.
create function pg_temp.leaves(p_item uuid) returns uuid[]
language sql
as $$
  select coalesce(array_agg(r.id order by r.id), '{}') from public.note_revisions r
  where r.item_id = p_item and not exists (
    select 1 from public.note_revisions c where c.parent_rev_id = r.id or r.id = any(c.resolves))
$$;
create function pg_temp.ids(variadic p uuid[]) returns uuid[]
language sql
as $$
  select array_agg(u order by u) from unnest(p) u
$$;
create function pg_temp.note(p_item uuid) returns text
language sql
as $$
  select coalesce(body_md, '<null>') || ' | conflict ' || conflict from public.items where id = p_item
$$;
grant execute on function pg_temp.rev(uuid, uuid, uuid, uuid[], uuid, text, int, uuid), pg_temp.leaves(uuid),
  pg_temp.ids(uuid[]), pg_temp.note(uuid) to authenticated;

select tests.act_as('nr_a');
select tests.register_device(:'dev1', 'mac') as ignored \gset
select tests.register_device(:'dev2', 'ios') as ignored \gset
select tests.register_device(:'dev3', 'ios') as ignored \gset

-- ---------------------------------------------------------------------------------------------
-- Linear chain
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'note1', '{"type": "note", "captured_by": "mac"}', tests.hlc(1, :'dev1')),
  tests.change('items', :'img1', '{"type": "image", "captured_by": "mac"}', tests.hlc(1, :'dev1')),
  tests.change('items', :'other_item', '{"type": "note", "captured_by": "mac"}', tests.hlc(1, :'dev1')),
  pg_temp.rev(:'r1', :'note1', null, null, :'dev1', 'v1', 2, :'ccid1'),
  pg_temp.rev(:'x1', :'other_item', null, null, :'dev1', 'other', 2))) as r \gset
select is(
  array(select distinct a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a), array['applied'],
  'items and first revisions are created');
select is(pg_temp.note(:'note1'), 'v1 | conflict false', 'the first revision is the note body');
select is(pg_temp.note(:'img1'), '<null> | conflict false', 'an item without revisions has no body');

select (public.sync_pull('{"protocol_version": 1, "limit": 1000}') ->> 'cursor') as cur \gset

-- A chain in one batch: the server does not depend on client coalescing.
select tests.push(:'dev1', jsonb_build_array(
  pg_temp.rev(:'r2', :'note1', :'r1', null, :'dev1', 'v2', 3),
  pg_temp.rev(:'r3', :'note1', :'r2', null, :'dev1', 'v3', 4))) as r \gset
select is(pg_temp.note(:'note1'), 'v3 | conflict false', 'a linear chain: the body is the last revision');
select is(pg_temp.leaves(:'note1'), array[:'r3']::uuid[], 'a linear chain has one leaf');

-- The item change takes its own seq above the revision acks, and pulls carry every revision.
select public.sync_pull(jsonb_build_object('protocol_version', 1, 'since', :'cur'::bigint)) as p \gset
select is(
  array(select x ->> 'id' from jsonb_array_elements(:'p'::jsonb -> 'changes') x
        where x ->> 'entity' = 'note_revisions' order by (x ->> 'seq')::bigint),
  array[:'r2', :'r3'], 'a pull carries every new revision, also one that is no longer a leaf');
select ok(
  (select (x ->> 'seq')::bigint > (:'r'::jsonb -> 'acks' -> 1 ->> 'seq')::bigint
          and x -> 'row' ->> 'body_md' = 'v3' and (x -> 'row' ->> 'conflict')::boolean = false
   from jsonb_array_elements(:'p'::jsonb -> 'changes') x where x ->> 'id' = :'note1'),
  'the item with the new body follows the revisions with its own seq');

-- ---------------------------------------------------------------------------------------------
-- Fork
-- ---------------------------------------------------------------------------------------------

-- Two devices edit v3 offline. dev2 (higher hlc) reconnects first, dev1 second.
select tests.push1(:'dev2', pg_temp.rev(:'r4b', :'note1', :'r3', null, :'dev2', 'desk B', 11)) as ignored \gset
select tests.push1(:'dev1', pg_temp.rev(:'r4a', :'note1', :'r3', null, :'dev1', 'desk A', 10)) as r \gset
select is(:'r'::jsonb ->> 'status', 'applied', 'the second fork is applied');
select is(pg_temp.leaves(:'note1'), pg_temp.ids(:'r4a', :'r4b'), 'a fork has two leaves');
select is(pg_temp.note(:'note1'), 'desk B | conflict true',
  'a fork sets conflict; body_md is the leaf with the highest hlc, not the last push');
select is(
  (select array_agg(body_md order by body_md) from public.note_revisions where id = any(pg_temp.leaves(:'note1'))),
  array['desk A', 'desk B'], 'both bodies are kept');

-- ---------------------------------------------------------------------------------------------
-- Resolutions
-- ---------------------------------------------------------------------------------------------

-- Keep A: the body of the lower-hlc leaf, parent A, resolves B.
select tests.push1(:'dev2', pg_temp.rev(:'r5', :'note1', :'r4a', array[:'r4b']::uuid[], :'dev2', 'desk A', 12))
  as ignored \gset
select is(pg_temp.note(:'note1'), 'desk A | conflict false', 'Keep A clears conflict and keeps A');
select is(pg_temp.leaves(:'note1'), array[:'r5']::uuid[], 'after Keep A one leaf is left');

-- Keep B: parent B, resolves both leaves.
select tests.push(:'dev1', jsonb_build_array(pg_temp.rev(:'r6a', :'note1', :'r5', null, :'dev1', 'lamp A', 13)))
  as ignored \gset
select tests.push(:'dev2', jsonb_build_array(pg_temp.rev(:'r6b', :'note1', :'r5', null, :'dev2', 'lamp B', 13)))
  as ignored \gset
select is(pg_temp.note(:'note1'), 'lamp B | conflict true', 'a second fork sets conflict again');
select tests.push1(:'dev1', pg_temp.rev(:'r7', :'note1', :'r6b', array[:'r6a', :'r6b']::uuid[], :'dev1', 'lamp B', 14))
  as ignored \gset
select is(pg_temp.note(:'note1'), 'lamp B | conflict false', 'Keep B clears conflict and keeps B');

-- Combine: a three-way fork; one revision resolves every leaf.
select tests.push(:'dev1', jsonb_build_array(pg_temp.rev(:'r8a', :'note1', :'r7', null, :'dev1', 'rug A', 15)))
  as ignored \gset
select tests.push(:'dev2', jsonb_build_array(pg_temp.rev(:'r8b', :'note1', :'r7', null, :'dev2', 'rug B', 15)))
  as ignored \gset
select tests.push(:'dev3', jsonb_build_array(pg_temp.rev(:'r8c', :'note1', :'r7', null, :'dev3', 'rug C', 15)))
  as ignored \gset
select is(pg_temp.leaves(:'note1'), pg_temp.ids(:'r8a', :'r8b', :'r8c'), 'a three-way fork has three leaves');
select tests.push1(:'dev1', pg_temp.rev(:'r9', :'note1', null, array[:'r8a', :'r8b', :'r8c']::uuid[], :'dev1',
  'rug A and B and C', 16)) as ignored \gset
select is(pg_temp.note(:'note1'), 'rug A and B and C | conflict false', 'Combine clears conflict with the combined body');

-- dev2 edited rug B offline while dev1 combined. The edit survives the resolution.
select tests.push1(:'dev2', pg_temp.rev(:'r10', :'note1', :'r8b', null, :'dev2', 'rug B, longer', 15)) as ignored \gset
select is(pg_temp.leaves(:'note1'), pg_temp.ids(:'r9', :'r10'), 'an edit concurrent with a resolution stays a leaf');
select is(pg_temp.note(:'note1'), 'rug A and B and C | conflict true', 'the resolution and the late edit conflict');
-- resolves may name a revision that is no longer a leaf.
select tests.push1(:'dev1', pg_temp.rev(:'r11', :'note1', :'r9', array[:'r9', :'r10', :'r8b']::uuid[], :'dev1',
  'rug, final', 17)) as r \gset
select is(:'r'::jsonb ->> 'status', 'applied', 'resolves may hold a revision that is no longer a leaf');
select is(pg_temp.note(:'note1'), 'rug, final | conflict false', 'resolving every leaf clears conflict');

-- ---------------------------------------------------------------------------------------------
-- Immutability after push
-- ---------------------------------------------------------------------------------------------

select seq as r1_seq from public.note_revisions where id = :'r1' \gset
select seq as note1_seq from public.items where id = :'note1' \gset
select is(
  tests.push1(:'dev1', pg_temp.rev(:'r1', :'note1', null, null, :'dev1', 'v1, edited', 2)) - 'client_change_id',
  '{"status": "invalid", "field": "body_md", "detail": "a pushed note revision cannot change"}'::jsonb,
  're-pushing a revision with a different body is invalid');
select is(
  tests.push1(:'dev1', pg_temp.rev(:'r1', :'note1', null, null, :'dev1', 'v1, edited', 99)) ->> 'status',
  'invalid', 'a newer version does not make a different body valid');
select is(
  tests.push1(:'dev1', pg_temp.rev(:'r2', :'note1', :'x1', null, :'dev1', 'v2', 3)) ->> 'field',
  'parent_rev_id', 'a different parent is invalid');
select is(
  tests.push1(:'dev1', pg_temp.rev(:'r1', :'note1', null, null, :'dev1', 'v1', 2, :'ccid1')) ->> 'status',
  'already_applied', 'a replay with its receipt is already_applied');
select is(
  tests.push1(:'dev2', pg_temp.rev(:'r1', :'note1', null, null, :'dev1', 'v1', 2)) - 'client_change_id',
  jsonb_build_object('status', 'applied', 'seq', :'r1_seq'::bigint),
  'the same revision without a receipt is applied with its seq and no change');
select is(
  tests.push1(:'dev1', pg_temp.rev(:'r9', :'note1', null, array[:'r8c', :'r8a', :'r8b']::uuid[], :'dev1',
    'rug A and B and C', 16)) ->> 'status',
  'applied', 'resolves compares as a set');
select ok(
  (select body_md = 'v1' and seq = :'r1_seq'::bigint from public.note_revisions where id = :'r1')
  and (select seq = :'note1_seq'::bigint from public.items where id = :'note1'),
  'the revision and the item are unchanged');
select is(
  tests.push1(:'dev1', tests.change('note_revisions', :'r1', null, tests.hlc(30, :'dev1'), 'delete')) ->> 'status',
  'invalid', 'a revision cannot be deleted');

-- ---------------------------------------------------------------------------------------------
-- References
-- ---------------------------------------------------------------------------------------------

select is(
  tests.push1(:'dev1', pg_temp.rev(gen_random_uuid(), :'note1', gen_random_uuid(), null, :'dev1', 'x', 31))
    - 'client_change_id',
  '{"status": "invalid", "field": "parent_rev_id", "detail": "the referenced revision does not exist"}'::jsonb,
  'a revision whose parent does not exist is invalid');
select is(
  tests.push1(:'dev1', pg_temp.rev(gen_random_uuid(), :'note1', :'r11', array[:'r11', gen_random_uuid()], :'dev1',
    'x', 31)) ->> 'field',
  'resolves', 'a resolves id that does not exist is invalid');
select is(
  tests.push1(:'dev1', pg_temp.rev(:'i1', :'note1', :'i1', null, :'dev1', 'x', 31)) ->> 'status',
  'invalid', 'a revision cannot be its own parent');
select is(
  tests.push1(:'dev1', pg_temp.rev(gen_random_uuid(), :'note1', :'x1', null, :'dev1', 'x', 31)) - 'client_change_id',
  '{"status": "invalid", "field": "parent_rev_id", "detail": "the referenced revision belongs to another item"}'::jsonb,
  'a parent from another item is invalid');
select is(
  tests.push1(:'dev1', pg_temp.rev(gen_random_uuid(), :'note1', :'r11', array[:'x1']::uuid[], :'dev1', 'x', 31))
    ->> 'detail',
  'the referenced revision belongs to another item', 'resolving a revision of another item is invalid');
select is(pg_temp.note(:'note1'), 'rug, final | conflict false', 'refused revisions change nothing');
select is(
  tests.push1(:'dev1', tests.change('items', :'note1', '{"body_md": "mine", "conflict": false}', tests.hlc(32, :'dev1')))
    - 'client_change_id',
  '{"status": "forbidden_field", "field": "body_md"}'::jsonb, 'clients cannot write items.body_md');

-- ---------------------------------------------------------------------------------------------
-- An attached note on another item type, also in Trash
-- ---------------------------------------------------------------------------------------------

select tests.push(:'dev1', jsonb_build_array(
  pg_temp.rev(:'i1', :'img1', null, null, :'dev1', 'teak, 1960s', 40))) as ignored \gset
select tests.push1(:'dev1', pg_temp.rev(:'i2a', :'img1', :'i1', null, :'dev1', 'teak, 1962', 41)) as ignored \gset
select tests.push1(:'dev2', pg_temp.rev(:'i2b', :'img1', :'i1', null, :'dev2', 'teak, Danish', 41)) as ignored \gset
select is(pg_temp.note(:'img1'), 'teak, Danish | conflict true', 'an image note forks like a note');
select tests.push1(:'dev1', tests.change('items', :'img1', null, tests.hlc(42, :'dev1'), 'delete')) as ignored \gset
select tests.push1(:'dev1', pg_temp.rev(:'i3', :'img1', :'i2a', array[:'i2b']::uuid[], :'dev1',
  'teak, 1962, Danish', 43)) as ignored \gset
select ok(
  (select deleted_at is not null from public.items where id = :'img1')
  and pg_temp.note(:'img1') = 'teak, 1962, Danish | conflict false',
  'a resolution on an item in Trash clears conflict and the item stays deleted');

-- ---------------------------------------------------------------------------------------------
-- Snapshots carry leaves only
-- ---------------------------------------------------------------------------------------------

select public.sync_snapshot('{"protocol_version": 1, "limit": 1000}') as snap \gset
select is(
  array(select (r ->> 'id')::uuid from jsonb_array_elements(:'snap'::jsonb -> 'rows') r
        where r ->> 'entity' = 'note_revisions' order by 1),
  pg_temp.ids(:'r11', :'x1', :'i3'), 'a snapshot carries the leaves of every item and no other revision');
select public.sync_snapshot(jsonb_build_object('protocol_version', 1, 'limit', 1,
  'cursor', jsonb_build_object('entity', 'note_revisions', 'id', null))) as snap \gset
select is(
  (select (r ->> 'id')::uuid from jsonb_array_elements(:'snap'::jsonb -> 'rows') r),
  (pg_temp.ids(:'r11', :'x1', :'i3'))[1], 'snapshot pages walk the leaves by id');

select * from finish();
rollback;
