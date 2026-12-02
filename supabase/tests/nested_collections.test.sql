-- pgtap:nested_collections (WP-10.31, spec Rev 12 LIB-18, ADR-0018 §1, §4, §5; migration 0031): the tree read rule
-- of tools/fixtures/collection-tree-cases.json (collection_subtree and collection_nesting_error); a cycle and a 33rd
-- level are refused with their reasons; two devices that cross-nest A and B get one applied and one refused; search
-- inside a root finds an item three levels down; collection_places.featured round-trips by last-writer-wins; page
-- block kind 'collection' is accepted. Needs tools/fixtures mounted: make test-db (supabase/README.md).
begin;
select plan(12);

-- psql runs this file with supabase/tests as the working directory.
\set tree_cases `cat ../../tools/fixtures/collection-tree-cases.json 2>/dev/null`
\set uuid_namespaces `cat ../../tools/fixtures/uuid-namespaces.json 2>/dev/null`
select (nullif(:'uuid_namespaces', '')::jsonb -> 'namespaces' ->> 'NS_COLLECTION_PLACE') as ns_place \gset

select tests.create_user('nc_a') as a \gset
select gen_random_uuid() as dev1, gen_random_uuid() as dev2 \gset

-- Each fixture case the server can hold, written straight to the table (a cycle cannot pass apply_change), then
-- read back through collection_subtree and collection_nesting_error. Returns one line per disagreement.
create function pg_temp.tree_failures(p_uid uuid, p_cases jsonb) returns text[]
language plpgsql
as $$
declare
  v_case jsonb;
  v_row jsonb;
  v_q jsonb;
  v_ids jsonb;
  v_ref text;
  v_want text[];
  v_got text[];
  v_out text[] := '{}';
begin
  for v_case in select * from jsonb_array_elements(p_cases -> 'cases') loop
    continue when (v_case -> 'server') = 'false'::jsonb;
    v_ids := '{}';
    for v_row in select * from jsonb_array_elements(v_case -> 'collections') loop
      v_ids := v_ids || jsonb_build_object(v_row ->> 'ref', gen_random_uuid());
    end loop;
    for v_row in select * from jsonb_array_elements(v_case -> 'collections') loop
      insert into public.collections (id, user_id, seq, name, sort_key, deleted_at)
      values ((v_ids ->> (v_row ->> 'ref'))::uuid, p_uid, 0, v_row ->> 'ref', v_row ->> 'sort_key',
              case when (v_row ->> 'deleted')::boolean then now() end);
    end loop;
    for v_row in select * from jsonb_array_elements(v_case -> 'collections') loop
      update public.collections set parent_id = (v_ids ->> (v_row ->> 'parent'))::uuid
      where id = (v_ids ->> (v_row ->> 'ref'))::uuid;
    end loop;
    for v_ref in select * from jsonb_object_keys(v_case -> 'descendants') loop
      select coalesce(array_agg(x order by x), '{}') into v_want
      from jsonb_array_elements_text(v_case -> 'descendants' -> v_ref) x;
      select coalesce(array_agg(c.name order by c.name), '{}') into v_got
      from app_private.collection_subtree(p_uid, (v_ids ->> v_ref)::uuid) s
      join public.collections c on c.id = s
      where c.id <> (v_ids ->> v_ref)::uuid;
      if v_got <> v_want then
        v_out := v_out || format('%s: descendants of %s are %s, want %s', v_case ->> 'name', v_ref, v_got, v_want);
      end if;
    end loop;
    for v_q in select * from jsonb_array_elements(v_case -> 'can_nest') loop
      if (app_private.collection_nesting_error(p_uid, (v_ids ->> (v_q ->> 'ref'))::uuid,
            (v_ids ->> (v_q ->> 'parent'))::uuid) is null) <> (v_q ->> 'ok')::boolean then
        v_out := v_out || format('%s: can_nest %s under %s', v_case ->> 'name', v_q ->> 'ref', v_q ->> 'parent');
      end if;
    end loop;
  end loop;
  return v_out;
end;
$$;

select is(pg_temp.tree_failures(:'a', :'tree_cases'::jsonb), '{}'::text[],
  'collection-tree-cases.json: descendants and can_nest agree with the web');

select tests.act_as('nc_a');
select tests.register_device(:'dev1', 'web') as ignored \gset
select tests.register_device(:'dev2', 'firefox') as ignored \gset

-- ---------------------------------------------------------------------------------------------
-- Depth: no collection deeper than 32 (root = 0)
-- ---------------------------------------------------------------------------------------------

reset role;
select array_agg(gen_random_uuid()) as chain from generate_series(0, 32) \gset
insert into public.collections (id, user_id, seq, name, sort_key)
select c, :'a'::uuid, 0, 'level ' || n, 'a' from unnest(:'chain'::uuid[]) with ordinality u(c, n);
update public.collections c set parent_id = (:'chain'::uuid[])[u.n - 1]
from unnest(:'chain'::uuid[]) with ordinality u(id, n) where c.id = u.id and u.n > 1;
select tests.act_as('nc_a');

select is(tests.push1(:'dev1', tests.change('collections', gen_random_uuid(), jsonb_build_object('name', 'Deep',
  'sort_key', 'b', 'parent_id', (:'chain'::uuid[])[32]), tests.hlc(1, :'dev1'))) ->> 'status', 'applied',
  'a collection at depth 32 is applied');
select is(tests.push1(:'dev1', tests.change('collections', gen_random_uuid(), jsonb_build_object('name', 'Deeper',
  'sort_key', 'c', 'parent_id', (:'chain'::uuid[])[33]), tests.hlc(1, :'dev1'))) ->> 'detail',
  'collections nest at most 32 deep', 'a collection at depth 33 is refused');
select gen_random_uuid() as root2 \gset
select tests.push1(:'dev1', tests.change('collections', :'root2', '{"name": "Root", "sort_key": "z"}',
  tests.hlc(1, :'dev1'))) as ignored \gset
select is(tests.push1(:'dev1', tests.change('collections', (:'chain'::uuid[])[1],
  jsonb_build_object('parent_id', :'root2'), tests.hlc(2, :'dev1'))) ->> 'detail',
  'collections nest at most 32 deep', 'moving a 33-level tree under a root is refused (its height counts)');

-- ---------------------------------------------------------------------------------------------
-- Cycles: refused; two devices cross-nest A and B
-- ---------------------------------------------------------------------------------------------

select gen_random_uuid() as ca, gen_random_uuid() as cb \gset
select tests.push(:'dev1', jsonb_build_array(
  tests.change('collections', :'ca', '{"name": "A", "sort_key": "d"}', tests.hlc(3, :'dev1')),
  tests.change('collections', :'cb', '{"name": "B", "sort_key": "e"}', tests.hlc(3, :'dev1')))) as ignored \gset
select is(tests.push1(:'dev1', tests.change('collections', :'ca', jsonb_build_object('parent_id', :'ca'),
  tests.hlc(4, :'dev1'))) ->> 'detail', 'collections cannot nest inside themselves', 'a self parent is refused');
select is(tests.push1(:'dev1', tests.change('collections', :'ca', jsonb_build_object('parent_id', :'cb'),
  tests.hlc(5, :'dev1'))) ->> 'status', 'applied', 'device 1 nests A in B');
select is(tests.push1(:'dev2', tests.change('collections', :'cb', jsonb_build_object('parent_id', :'ca'),
  tests.hlc(5, :'dev2'))) ->> 'detail', 'collections cannot nest inside themselves',
  'device 2 nesting B in A, after it, is refused');

-- ---------------------------------------------------------------------------------------------
-- Search inside a root reads every level
-- ---------------------------------------------------------------------------------------------

select gen_random_uuid() as apt, gen_random_uuid() as bath, gen_random_uuid() as vanity, gen_random_uuid() as sink
\gset
select tests.push(:'dev1', jsonb_build_array(
  tests.change('collections', :'apt', '{"name": "Apartment", "sort_key": "f"}', tests.hlc(6, :'dev1')),
  tests.change('collections', :'bath', jsonb_build_object('name', 'Bathroom', 'sort_key', 'a', 'parent_id', :'apt'),
    tests.hlc(6, :'dev1')),
  tests.change('collections', :'vanity', jsonb_build_object('name', 'Vanity', 'sort_key', 'a', 'parent_id', :'bath'),
    tests.hlc(6, :'dev1')),
  tests.change('items', :'sink', '{"type": "image", "captured_by": "web", "title": "Brass faucet"}',
    tests.hlc(6, :'dev1')),
  tests.change('item_collections', gen_random_uuid(), jsonb_build_object('item_id', :'sink', 'collection_id', :'vanity',
    'added_at', '2026-11-08T12:00:00.000Z'), tests.hlc(6, :'dev1')))) as ignored \gset
select is(
  (select array_agg((r ->> 'item_id')::uuid) from jsonb_array_elements(public.search(jsonb_build_object(
    'protocol_version', 1, 'query', 'faucet', 'collection_id', :'apt')) -> 'results') r),
  array[:'sink']::uuid[], 'search inside the root finds an item three levels down');

-- ---------------------------------------------------------------------------------------------
-- Featured links and collection cards
-- ---------------------------------------------------------------------------------------------

reset role;
select app_private.uuid_v5(:'ns_place'::uuid, :'apt' || ':' || :'sink') as link \gset
select tests.act_as('nc_a');
select tests.push1(:'dev1', tests.change('collection_places', :'link', jsonb_build_object('collection_id', :'apt',
  'item_id', :'sink', 'featured', true, 'sort_key', 'V'), tests.hlc(7, :'dev1'))) as ignored \gset
select is((select featured from public.collection_places where id = :'link'), true,
  'a featured place is stored without a membership');
select tests.push1(:'dev2', tests.change('collection_places', :'link', '{"featured": null}', tests.hlc(8, :'dev2')))
  as ignored \gset
select ok((select featured is null from public.collection_places where id = :'link')
          and not exists (select 1 from public.item_collections where item_id = :'sink' and collection_id = :'apt'),
  'Remove from page clears featured by last-writer-wins and writes no membership');

select is(tests.push1(:'dev1', tests.change('page_blocks', gen_random_uuid(), jsonb_build_object('collection_id', :'apt',
  'kind', 'collection', 'block_props', jsonb_build_object('collection_id', :'bath', 'size', 'm')),
  tests.hlc(9, :'dev1'))) ->> 'status', 'applied', 'a collection card block is accepted');
select isnt(tests.push1(:'dev1', tests.change('page_blocks', gen_random_uuid(), jsonb_build_object('collection_id', :'apt',
  'kind', 'folder'), tests.hlc(9, :'dev1'))) ->> 'status', 'applied', 'an unknown block kind is still refused');

select * from finish();
rollback;
