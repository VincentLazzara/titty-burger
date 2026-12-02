-- pgtap:smart_spaces (0041): collections.rule makes a collection a smart space. It is client-writable at create and
-- later, last-writer-wins; null is an ordinary collection; every shape smart-rule-cases.json calls invalid is refused
-- and leaves the stored rule; a delete keeps it on the tombstone; a pull carries it; the assistant-rule function logs
-- its call as mode rule, and the other modes still log.
-- Needs tools/fixtures mounted: make test-db (supabase/README.md).
begin;
select plan(23);

-- psql runs this file with supabase/tests as the working directory.
\set smart_rule_cases `cat ../../tools/fixtures/smart-rule-cases.json 2>/dev/null`
create temp table fx (body jsonb) on commit drop;
insert into fx values (nullif(:'smart_rule_cases', '')::jsonb);
grant select on fx to authenticated;

select tests.create_user('ss_a') as a \gset
select gen_random_uuid() as dev \gset
select gen_random_uuid() as space, gen_random_uuid() as plain, gen_random_uuid() as kitchen \gset

select tests.act_as('ss_a');
select tests.register_device(:'dev', 'web') as ignored \gset

-- Fixture and schema (9)
select ok((select jsonb_array_length(body -> 'cases') > 0 from fx),
  'smart-rule-cases.json is readable and has cases (run make test-db so tools/fixtures is mounted)');
select tests.act_as_postgres();
select is(
  (select coalesce(jsonb_agg(c ->> 'name'), '[]') from fx, jsonb_array_elements(body -> 'cases') c
   where app_private.smart_rule_valid(c -> 'rule') is distinct from (c ->> 'valid')::boolean),
  '[]'::jsonb, 'smart-rule-cases.json: smart_rule_valid agrees with every case');
select ok((select array_agg(w) from jsonb_array_elements_text(app_private.entity_spec('collections') -> 'write') w)
  @> array['name', 'parent_id', 'sort_key', 'rule'], 'clients write rule with the other collection fields');
-- Every entity change_log knows: only collections differs from 0039, and only by rule appended to write (0041's
-- entity_spec, renamed entity_spec_0041 by 0045).
select is(
  (select coalesce(array_agg(m[1] order by m[1]), '{}') from regexp_matches(
     (select pg_get_constraintdef(oid) from pg_constraint where conname = 'change_log_entity_check'),
     '''([a-z_]+)''', 'g') m
   where m[1] <> 'collections'
     and app_private.entity_spec_0041(m[1]) is distinct from app_private.entity_spec_0039(m[1])),
  '{}'::text[], 'every other entity is unchanged');
select is(app_private.entity_spec_0041('collections'),
  jsonb_set(app_private.entity_spec_0039('collections'), '{write}',
    (app_private.entity_spec_0039('collections') -> 'write') || '["rule"]'),
  'collections differs only by rule in write');
select is(
  (select array_agg(r || ':' || f order by r, f) from unnest(array['anon', 'authenticated', 'service_role']) r,
     unnest(array['app_private.smart_rule_valid(jsonb)', 'app_private.entity_spec_0039(text)',
                  'app_private.entity_spec(text)']) f
   where has_function_privilege(r, f, 'execute')),
  null, 'no client role can run smart_rule_valid, entity_spec or entity_spec_0039');
select ok((select provolatile = 'i' and proconfig @> array['search_path=""']
           from pg_proc where oid = 'app_private.smart_rule_valid(jsonb)'::regprocedure),
  'smart_rule_valid is immutable with an empty search_path');
-- JavaScript reads 7.0000000000000000001 as 7, so the shared fixture cannot hold this case (smart-rule-cases.json).
select is(app_private.smart_rule_valid(
  '{"v": 1, "match": "all", "when": [{"field": "saved", "days": 7.0000000000000000001}]}'), false,
  'a days value with a fraction JavaScript cannot see is refused');
select tests.act_as('ss_a');

-- Create and later writes (3)
select tests.push1(:'dev', tests.change('collections', :'kitchen', '{"name": "Kitchen", "sort_key": "a"}',
  tests.hlc(1, :'dev'))) as ignored \gset
select is(tests.push1(:'dev', tests.change('collections', :'space', jsonb_build_object('name', 'To cook',
  'sort_key', 'b', 'rule', '{"v": 1, "match": "all", "when": [{"field": "kind", "in": ["recipe"]},
  {"field": "read", "is": false}]}'::jsonb), tests.hlc(1, :'dev'))) ->> 'status', 'applied',
  'a collection is created with a rule');
select is(tests.push1(:'dev', tests.change('collections', :'space', jsonb_build_object('rule', jsonb_build_object(
  'v', 1, 'match', 'any', 'when', jsonb_build_array(jsonb_build_object('field', 'tag', 'in', '["dinner"]'::jsonb),
  jsonb_build_object('field', 'collection', 'in', jsonb_build_array(:'kitchen'), 'not', true)))),
  tests.hlc(2, :'dev'))) ->> 'status', 'applied', 'a later write changes the rule');
select is((select rule -> 'when' -> 1 ->> 'not' from public.collections where id = :'space'), 'true',
  'the new rule is stored');

-- Last-writer-wins and clearing (2)
select tests.push1(:'dev', tests.change('collections', :'space',
  '{"rule": {"v": 1, "match": "all", "when": [{"field": "saved", "days": 7}]}}', tests.hlc(5, :'dev'))) as ignored \gset
select tests.push1(:'dev', tests.change('collections', :'space',
  '{"rule": {"v": 1, "match": "all", "when": [{"field": "saved", "days": 30}]}}', tests.hlc(4, :'dev'))) as ignored \gset
select is((select (rule -> 'when' -> 0 ->> 'days')::int from public.collections where id = :'space'), 7,
  'the newer rule wins');
select tests.push1(:'dev', tests.change('collections', :'plain', '{"name": "Plain", "sort_key": "c",
  "rule": {"v": 1, "match": "all", "when": [{"field": "type", "in": ["note"]}]}}', tests.hlc(6, :'dev'))) as ignored \gset
select tests.push1(:'dev', tests.change('collections', :'plain', '{"rule": null}', tests.hlc(7, :'dev'))) as ignored \gset
select ok((select rule is null from public.collections where id = :'plain'),
  'a null rule makes it an ordinary collection again');

-- Checks (2)
select is(
  (select coalesce(jsonb_agg(c ->> 'name'), '[]') from fx, jsonb_array_elements(body -> 'cases') with ordinality x(c, n)
   where not (c ->> 'valid')::boolean
     and tests.push1(:'dev', tests.change('collections', :'space', jsonb_build_object('rule', c -> 'rule'),
           tests.hlc(100 + n::int, :'dev'))) ->> 'status' is distinct from 'invalid'),
  '[]'::jsonb, 'every invalid fixture rule is refused');
select is((select rule from public.collections where id = :'space'),
  '{"v": 1, "match": "all", "when": [{"field": "saved", "days": 7}]}'::jsonb, 'refused rules leave the stored one');

-- A delete keeps the rule on the tombstone (1)
select tests.push1(:'dev', tests.change('collections', :'plain', '{"rule": {"v": 1, "match": "all",
  "when": [{"field": "read", "is": true}]}}', tests.hlc(8, :'dev'))) as ignored \gset
select tests.push1(:'dev', tests.change('collections', :'plain', null, tests.hlc(9, :'dev'), 'delete')) as ignored \gset
select is((select (deleted_at is not null) || ' ' || (rule -> 'when' -> 0 ->> 'field') from public.collections
           where id = :'plain'), 'true read', 'a deleted collection keeps its rule');

-- Pull (3)
select public.sync_pull('{"protocol_version": 2, "since": 0, "limit": 1000}') as pall \gset
select is(
  (select c -> 'row' -> 'rule' from jsonb_array_elements(:'pall'::jsonb -> 'changes') c
   where c ->> 'entity' = 'collections' and c ->> 'id' = :'space'),
  '{"v": 1, "match": "all", "when": [{"field": "saved", "days": 7}]}'::jsonb, 'a pull carries the rule');
select is(
  (select c -> 'row' -> 'rule' from jsonb_array_elements(:'pall'::jsonb -> 'changes') c
   where c ->> 'entity' = 'collections' and c ->> 'id' = :'kitchen'),
  'null'::jsonb, 'an ordinary collection pulls rule null');
select is(
  (select c -> 'row' -> 'rule' from jsonb_array_elements(:'pall'::jsonb -> 'changes') c
   where c ->> 'entity' = 'collections' and c ->> 'id' = :'plain'),
  '{"v": 1, "match": "all", "when": [{"field": "read", "is": true}]}'::jsonb, 'a pulled tombstone carries its rule');

-- The call log (4)
select is(public.assistant_log('{"protocol_version": 2, "mode": "rule", "model": "deepseek/deepseek-v4.1-flash",
  "input_tokens": 900, "output_tokens": 80, "cost_usd": 0.0002, "target_kind": "global"}') ->> 'status', 'ok',
  'assistant_log accepts mode rule');
select is(
  (select array_agg(m order by m) from unnest(array['tag', 'research', 'chat', 'title']) m
   where public.assistant_log(jsonb_build_object('protocol_version', 2, 'mode', m, 'model', 'claude-haiku-5-5',
     'input_tokens', 1, 'output_tokens', 1, 'cost_usd', 0.0001, 'target_kind', 'global')) ->> 'status' = 'ok'),
  array['chat', 'research', 'tag', 'title'], 'the other modes, title among them, still log');
select is(public.assistant_log('{"protocol_version": 2, "mode": "poem", "model": "m", "target_kind": "global"}')
  ->> 'status', 'invalid', 'an unknown mode is still refused');
select ok((select convalidated from pg_constraint where conname = 'assistant_calls_mode_check'),
  'the replaced mode check is validated');

select * from finish();
rollback;
