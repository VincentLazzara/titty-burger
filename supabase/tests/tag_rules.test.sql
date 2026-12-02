-- pgtap:tag_rules (WP-0.5b, docs/dev-plan/02 item_tags, tag_rules; TEST-04): rule tags from the client and
-- from sync_push are one row with source = rule and its rule_id; a removed rule tag stays removed; the
-- shared fixtures pass. Needs tools/fixtures mounted: make test-db (supabase/README.md).
begin;
select plan(26);

-- psql runs this file with supabase/tests as the working directory.
\set tag_rule_cases `cat ../../tools/fixtures/tag-rule-cases.json 2>/dev/null`
\set tag_norm_cases `cat ../../tools/fixtures/tag-norm-cases.json 2>/dev/null`
\set uuid_namespaces `cat ../../tools/fixtures/uuid-namespaces.json 2>/dev/null`
\set url_normalization `cat ../../tools/fixtures/url-normalization.json 2>/dev/null`

create temp table fx (name text primary key, body jsonb) on commit drop;
insert into fx values
  ('tag-rule-cases', nullif(:'tag_rule_cases', '')::jsonb),
  ('tag-norm-cases', nullif(:'tag_norm_cases', '')::jsonb),
  ('uuid-namespaces', nullif(:'uuid_namespaces', '')::jsonb),
  ('url-normalization', nullif(:'url_normalization', '')::jsonb);

select is(
  (select array_agg(name order by name) from fx
   where jsonb_array_length(coalesce(body -> 'cases', body -> 'host_cases')) > 0),
  array['tag-norm-cases', 'tag-rule-cases', 'url-normalization', 'uuid-namespaces'],
  'the four fixtures are readable and have cases (run make test-db so tools/fixtures is mounted)');

-- ---------------------------------------------------------------------------------------------
-- Shared fixtures: pure functions
-- ---------------------------------------------------------------------------------------------

select is((select body -> 'namespaces' ->> 'NS_RULE_TAG' from fx where name = 'uuid-namespaces'),
  app_private.ns_rule_tag()::text, 'uuid-namespaces.json: NS_RULE_TAG equals the SQL constant');
select is(
  (select coalesce(jsonb_agg(c), '[]') from fx, jsonb_array_elements(body -> 'cases') c
   where name = 'uuid-namespaces'
     and app_private.uuid_v5((body -> 'namespaces' ->> (c ->> 'namespace'))::uuid, c ->> 'name')::text
         is distinct from c ->> 'uuid'),
  '[]'::jsonb, 'uuid-namespaces.json: every UUIDv5 case matches');
select is(
  (select coalesce(jsonb_agg(c || jsonb_build_object('got', app_private.tag_norm(c ->> 'input'))), '[]')
   from fx, jsonb_array_elements(body -> 'cases') c
   where name = 'tag-norm-cases' and app_private.tag_norm(c ->> 'input') is distinct from c ->> 'tag_norm'),
  '[]'::jsonb, 'tag-norm-cases.json: every case passes');
select is(
  (select coalesce(jsonb_agg(c || jsonb_build_object('got', app_private.norm_host(c ->> 'host'))), '[]')
   from fx, jsonb_array_elements(body -> 'host_cases') c
   where name = 'url-normalization' and app_private.norm_host(c ->> 'host') is distinct from c ->> 'normalized'),
  '[]'::jsonb, 'url-normalization.json: every host case passes');
select is(
  (select coalesce(jsonb_agg(c), '[]') from fx, jsonb_array_elements(body -> 'url_cases') c
   where name = 'url-normalization' and c ->> 'source_domain' is not null
     and app_private.norm_host(c ->> 'source_domain') is distinct from c ->> 'source_domain'),
  '[]'::jsonb, 'url-normalization.json: host normalization keeps every normalized source_domain');
select is(
  (select coalesce(jsonb_agg(e), '[]') from fx, jsonb_array_elements(body -> 'cases') c,
     jsonb_array_elements(c -> 'expect') e
   where name = 'tag-rule-cases'
     and app_private.rule_tag_id((body ->> 'item_id')::uuid, (body -> 'rules' -> (e ->> 'rule') ->> 'id')::uuid)::text
         is distinct from e ->> 'id'),
  '[]'::jsonb, 'tag-rule-cases.json: every expected id is uuid_v5(NS_RULE_TAG, item_id:rule_id)');

-- ---------------------------------------------------------------------------------------------
-- tag-rule-cases.json through sync_push: one new user per case, fresh ids for every fixture id
-- ---------------------------------------------------------------------------------------------

create function pg_temp.run_rule_case(p_fx jsonb, p_case jsonb, p_n int) returns jsonb
language plpgsql
as $$
declare
  v_uid uuid := tests.create_user('tr_case_' || p_n);
  v_dev uuid := gen_random_uuid();
  v_item uuid := gen_random_uuid();
  v_ids jsonb := '{}';
  v_key text;
  v_rule jsonb;
  v_rid uuid;
  v_tag uuid;
  v_setup jsonb := '[]';
  v_rules jsonb := '[]';
  v_removed jsonb := '[]';
  v_item_change jsonb;
  v_acks jsonb;
  v_got jsonb;
begin
  for v_key in select jsonb_object_keys(p_fx -> 'collections') loop
    v_ids := v_ids || jsonb_build_object(p_fx -> 'collections' ->> v_key, gen_random_uuid());
    v_setup := v_setup || tests.change('collections', (v_ids ->> (p_fx -> 'collections' ->> v_key))::uuid,
      jsonb_build_object('name', v_key, 'sort_key', 'a0'), tests.hlc(1, v_dev));
  end loop;
  for v_key in select jsonb_array_elements_text(p_case -> 'rules') loop
    v_rule := p_fx -> 'rules' -> v_key;
    v_rid := gen_random_uuid();
    v_ids := v_ids || jsonb_build_object(v_rule ->> 'id', v_rid);
    v_rules := v_rules || tests.change('tag_rules', v_rid, jsonb_build_object('match_kind', v_rule -> 'match_kind',
      'match_value', coalesce(v_ids -> (v_rule ->> 'match_value'), v_rule -> 'match_value'),
      'tag', v_rule -> 'tag', 'enabled', v_rule -> 'enabled'), tests.hlc(2, v_dev));
    if (v_rule ->> 'deleted')::boolean then
      v_rules := v_rules || tests.change('tag_rules', v_rid, null, tests.hlc(3, v_dev), 'delete');
    end if;
  end loop;
  v_item_change := tests.change('items', v_item, jsonb_build_object('type', p_case -> 'item' -> 'type',
    'source_domain', p_case -> 'item' -> 'source_domain', 'captured_by', 'extension'), tests.hlc(4, v_dev));
  -- removed: the rule tag was added and then removed before the event.
  for v_key in select jsonb_array_elements_text(coalesce(p_case -> 'removed', '[]')) loop
    v_rid := (v_ids ->> (p_fx -> 'rules' -> v_key ->> 'id'))::uuid;
    v_tag := app_private.rule_tag_id(v_item, v_rid);
    v_removed := v_removed
      || tests.change('item_tags', v_tag, jsonb_build_object('item_id', v_item, 'tag', p_fx -> 'rules' -> v_key -> 'tag',
           'source', 'rule', 'rule_id', v_rid, 'added_at', now()), tests.hlc(5, v_dev))
      || tests.change('item_tags', v_tag, null, tests.hlc(6, v_dev), 'delete');
  end loop;

  perform tests.act_as(v_uid);
  perform tests.register_device(v_dev);
  if p_case ->> 'event' = 'item_created' then
    v_acks := tests.push(v_dev, v_setup || v_rules || jsonb_build_array(v_item_change)) -> 'acks';
  else
    -- The item exists before its rules, so only the membership can add rule tags.
    v_acks := tests.push(v_dev, v_setup || jsonb_build_array(v_item_change) || v_rules || v_removed
      || jsonb_build_array(tests.change('item_collections', gen_random_uuid(), jsonb_build_object('item_id', v_item,
           'collection_id', v_ids -> (p_fx -> 'collections' ->> (p_case ->> 'collection')), 'added_at', now()),
           tests.hlc(7, v_dev)))) -> 'acks';
  end if;
  perform tests.act_as_postgres();

  select coalesce(jsonb_agg(jsonb_build_object('rule', coalesce(k.key, t.rule_id::text),
           'id_ok', t.id = app_private.rule_tag_id(v_item, t.rule_id), 'tag', t.tag, 'tag_norm', t.tag_norm)
           order by coalesce(k.key, t.rule_id::text)), '[]')
    into v_got
  from public.item_tags t
  left join lateral (select r.key from jsonb_each(p_fx -> 'rules') r
                     where v_ids ->> (r.value ->> 'id') = t.rule_id::text) k on true
  where t.user_id = v_uid and t.item_id = v_item and t.source = 'rule' and t.deleted_at is null;
  return jsonb_build_object('got', v_got,
    'failed_acks', (select coalesce(jsonb_agg(a), '[]') from jsonb_array_elements(v_acks) a
                    where a ->> 'status' <> 'applied'));
end;
$$;

select is(
  (select coalesce(jsonb_agg(jsonb_build_object('name', c ->> 'name', 'result', res)), '[]')
   from fx, jsonb_array_elements(body -> 'cases') with ordinality x(c, n),
        lateral pg_temp.run_rule_case(body, c, n::int) res
   where name = 'tag-rule-cases'
     and res is distinct from jsonb_build_object('failed_acks', '[]'::jsonb, 'got', (
       select coalesce(jsonb_agg(jsonb_build_object('rule', e ->> 'rule', 'id_ok', true, 'tag', e -> 'tag',
                'tag_norm', e -> 'tag_norm') order by e ->> 'rule'), '[]')
       from jsonb_array_elements(c -> 'expect') e))),
  '[]'::jsonb, 'tag-rule-cases.json: every case passes through sync_push');

-- ---------------------------------------------------------------------------------------------
-- Client and server application make one row
-- ---------------------------------------------------------------------------------------------

select tests.create_user('tr_a') as a \gset
select gen_random_uuid() as dev1, gen_random_uuid() as dev2 \gset
select gen_random_uuid() as r_dom, gen_random_uuid() as r_coll, gen_random_uuid() as r_off, gen_random_uuid() as c1,
       gen_random_uuid() as item1, gen_random_uuid() as item2, gen_random_uuid() as item3, gen_random_uuid() as item4,
       gen_random_uuid() as item5, gen_random_uuid() as item6, gen_random_uuid() as m1, gen_random_uuid() as m2 \gset
select app_private.rule_tag_id(:'item1', :'r_dom') as tag1, app_private.rule_tag_id(:'item2', :'r_dom') as tag2,
       app_private.rule_tag_id(:'item3', :'r_off') as tag3, app_private.rule_tag_id(:'item4', :'r_dom') as tag4,
       app_private.rule_tag_id(:'item5', :'r_coll') as tag5 \gset

select tests.act_as('tr_a');
select tests.register_device(:'dev1', 'firefox') as ignored \gset
select tests.register_device(:'dev2', 'mac') as ignored \gset
select tests.push(:'dev1', jsonb_build_array(
  tests.change('collections', :'c1', '{"name": "Apartment", "sort_key": "a0"}', tests.hlc(1, :'dev1')),
  tests.change('tag_rules', :'r_dom', '{"match_kind": "domain", "match_value": "example.com", "tag": "Example"}',
    tests.hlc(1, :'dev1')),
  tests.change('tag_rules', :'r_coll', jsonb_build_object('match_kind', 'collection', 'match_value', :'c1',
    'tag', 'Home'), tests.hlc(1, :'dev1')),
  tests.change('tag_rules', :'r_off', '{"match_kind": "type", "match_value": "image", "tag": "Pictures"}',
    tests.hlc(1, :'dev1')))) as ignored \gset
-- Another device disables r_off; dev1 has not pulled that yet.
select tests.push1(:'dev2', tests.change('tag_rules', :'r_off', '{"enabled": false}', tests.hlc(2, :'dev2')))
  as ignored \gset

-- The capturing client applies the rule and pushes the item and the rule row in one batch.
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'item1', '{"type": "link", "captured_by": "extension", "source_domain": "shop.example.com"}',
    tests.hlc(3, :'dev1')),
  tests.change('item_tags', :'tag1', jsonb_build_object('item_id', :'item1', 'tag', 'Example', 'source', 'rule',
    'rule_id', :'r_dom', 'added_at', now() - interval '1 second'), tests.hlc(3, :'dev1')))) as r \gset
select is(
  array(select a ->> 'status' from jsonb_array_elements(:'r'::jsonb -> 'acks') a), array['applied', 'applied'],
  'the item and the client''s rule row are applied');
select is(
  (select array_agg((id = :'tag1'::uuid, source, rule_id = :'r_dom'::uuid, tag_norm)::text)
   from public.item_tags where item_id = :'item1'),
  array['(t,rule,t,example)'], 'client and server application yield one row with source rule and its rule_id');
select is(
  array[(:'r'::jsonb -> 'acks' -> 1 ->> 'seq')::bigint, (select seq from public.item_tags where id = :'tag1')],
  array[(:'r'::jsonb -> 'acks' -> 0 ->> 'seq')::bigint + 1, (:'r'::jsonb -> 'acks' -> 0 ->> 'seq')::bigint + 1], 'sync_push added the row right after the item; the client''s copy changed nothing');

-- The client copy again, from a clock 60 s ahead with another added_at: still nothing changes.
select tests.push1(:'dev1', tests.change('item_tags', :'tag1', jsonb_build_object('item_id', :'item1', 'tag', 'Example',
  'source', 'rule', 'rule_id', :'r_dom', 'added_at', now() + interval '1 minute'), tests.hlc(1, :'dev1', 60000)))
  as r2 \gset
select ok(:'r2'::jsonb ->> 'status' = 'applied' and (:'r2'::jsonb ->> 'seq')::bigint = (:'r'::jsonb -> 'acks' -> 1 ->> 'seq')::bigint,
  'a newer client copy of a rule row is applied without a change');

-- A client that did not apply the rule: sync_push adds the row.
select tests.push1(:'dev2', tests.change('items', :'item2',
  '{"type": "image", "captured_by": "mac", "source_domain": "example.com"}', tests.hlc(4, :'dev2'))) as r \gset
select is(
  (select array_agg((id = :'tag2'::uuid, tag, tag_norm, source)::text) from public.item_tags where item_id = :'item2'),
  array['(t,Example,example,rule)'], 'sync_push adds the rule row when the client did not');

select tests.act_as_postgres();
select is(
  (select array_agg((l.seq - (:'r'::jsonb ->> 'seq')::bigint, l.actor)::text order by l.seq)
   from app_private.change_log l where l.user_id = :'a' and l.entity_id in (:'item2', :'tag2')),
  array['(0,device:' || :'dev2' || ')', '(1,system)'],
  'the rule row is logged by system with the seq after the item');
select tests.act_as('tr_a');
select is(
  (select array_agg(c ->> 'entity' order by (c ->> 'seq')::bigint)
   from jsonb_array_elements(public.sync_pull(jsonb_build_object('protocol_version', 1,
     'since', (:'r'::jsonb ->> 'seq')::bigint - 1)) -> 'changes') c),
  array['items', 'item_tags'], 'a pull delivers the item and its rule row');

-- dev1 still thinks r_off is enabled; the server does not apply it, so the client's row is the only one.
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'item3', '{"type": "image", "captured_by": "extension"}', tests.hlc(5, :'dev1')),
  tests.change('item_tags', :'tag3', jsonb_build_object('item_id', :'item3', 'tag', 'Pictures', 'source', 'rule',
    'rule_id', :'r_off', 'added_at', now()), tests.hlc(5, :'dev1')))) as ignored \gset
select is((select array_agg((id = :'tag3'::uuid, rule_id = :'r_off'::uuid)::text) from public.item_tags
           where item_id = :'item3'),
  array['(t,t)'], 'a rule only the client applied gives one row, from the client');

-- ---------------------------------------------------------------------------------------------
-- A removed rule tag stays removed
-- ---------------------------------------------------------------------------------------------

-- Removed on the capturing device before the first sync: create and delete travel with the item.
select tests.push(:'dev1', jsonb_build_array(
  tests.change('items', :'item4', '{"type": "link", "captured_by": "extension", "source_domain": "example.com"}',
    tests.hlc(6, :'dev1')),
  tests.change('item_tags', :'tag4', jsonb_build_object('item_id', :'item4', 'tag', 'Example', 'source', 'rule',
    'rule_id', :'r_dom', 'added_at', now()), tests.hlc(6, :'dev1')),
  tests.change('item_tags', :'tag4', null, tests.hlc(7, :'dev1'), 'delete'))) as ignored \gset
select is((select array_agg((deleted_at is not null)::text) from public.item_tags where item_id = :'item4'),
  array['true'], 'a rule tag removed before the first sync arrives removed');

-- Collection rule: add, remove the tag, leave the collection, join again.
select tests.push1(:'dev1', tests.change('items', :'item5', '{"type": "image", "captured_by": "extension"}',
  tests.hlc(8, :'dev1'))) as ignored \gset
select tests.push1(:'dev1', tests.change('item_collections', :'m1', jsonb_build_object('item_id', :'item5',
  'collection_id', :'c1', 'added_at', now()), tests.hlc(9, :'dev1'))) as ignored \gset
select is((select array_agg((id = :'tag5'::uuid, tag, deleted_at is null)::text) from public.item_tags
           where item_id = :'item5'),
  array['(t,Home,t)'], 'joining a collection adds the collection rule tag');
select tests.push1(:'dev2', tests.change('item_collections', gen_random_uuid(), jsonb_build_object('item_id', :'item5',
  'collection_id', :'c1', 'added_at', now()), tests.hlc(9, :'dev2'))) as ignored \gset
select is((select count(*) from public.item_tags where item_id = :'item5'), 1::bigint,
  'a second live add of the same pair adds no second rule row');
select tests.push(:'dev1', jsonb_build_array(
  tests.change('item_tags', :'tag5', null, tests.hlc(10, :'dev1'), 'delete'),
  tests.change('item_collections', :'m1', null, tests.hlc(10, :'dev1'), 'delete'),
  tests.change('item_collections', :'m2', jsonb_build_object('item_id', :'item5', 'collection_id', :'c1',
    'added_at', now()), tests.hlc(11, :'dev1')))) as ignored \gset
select is((select array_agg((deleted_at is null)::text) from public.item_tags where item_id = :'item5'),
  array['false'], 'joining the collection again does not bring the removed rule tag back');

-- A device that missed the removal replays its copy of the rule row.
select tests.push1(:'dev2', tests.change('item_tags', :'tag5', jsonb_build_object('item_id', :'item5', 'tag', 'Home',
  'source', 'rule', 'rule_id', :'r_coll', 'added_at', now()), tests.hlc(9, :'dev2'))) as r \gset
select ok(:'r'::jsonb ->> 'status' = 'applied'
          and (select deleted_at is not null from public.item_tags where id = :'tag5'),
  'a replayed rule row does not bring the removed tag back');

-- Rules are not applied to items that exist before the rule.
select tests.push1(:'dev1', tests.change('items', :'item6', '{"type": "note", "captured_by": "extension"}',
  tests.hlc(12, :'dev1'))) as ignored \gset
select tests.push1(:'dev1', tests.change('tag_rules', gen_random_uuid(),
  '{"match_kind": "type", "match_value": "note", "tag": "Notes"}', tests.hlc(13, :'dev1'))) as ignored \gset
select is((select count(*) from public.item_tags where item_id = :'item6'), 0::bigint,
  'a new rule does not tag existing items');

-- ---------------------------------------------------------------------------------------------
-- Invalid rule rows and rules
-- ---------------------------------------------------------------------------------------------

select is(
  tests.push1(:'dev1', tests.change('item_tags', gen_random_uuid(), jsonb_build_object('item_id', :'item6',
    'tag', 'Example', 'source', 'rule', 'rule_id', :'r_dom', 'added_at', now()), tests.hlc(14, :'dev1')))
    - 'client_change_id',
  '{"status": "invalid", "field": "id", "detail": "a rule tag id is uuid_v5(NS_RULE_TAG, item_id:rule_id)"}'::jsonb,
  'a rule row with another id is invalid');
select is(
  tests.push1(:'dev1', tests.change('item_tags', :'tag1', jsonb_build_object('item_id', :'item1', 'tag', 'Example',
    'source', 'rule', 'rule_id', :'r_coll', 'added_at', now()), tests.hlc(15, :'dev1'))) ->> 'field',
  'rule_id', 'a copy of a rule row with another rule_id is forbidden_field');
select is(
  tests.push1(:'dev1', tests.change('tag_rules', gen_random_uuid(),
    '{"match_kind": "type", "match_value": "image", "tag": "   "}', tests.hlc(16, :'dev1'))) ->> 'field',
  'tag', 'a rule with an empty tag is invalid');
select is(
  tests.push1(:'dev1', tests.change('tag_rules', :'r_dom', '{"tag": ""}', tests.hlc(17, :'dev1'))) ->> 'status',
  'invalid', 'a rule edit to an empty tag is invalid');

select * from finish();
rollback;
