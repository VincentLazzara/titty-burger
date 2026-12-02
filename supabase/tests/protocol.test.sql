-- pgtap:protocol (WP-0.5a): protocol handshake (upgrade_required), hlc clamp and clock_skew_seconds,
-- server_time, full_resync_required, version validation and request limits.
begin;
select plan(30);

select tests.create_user('pr_a') as a \gset
select gen_random_uuid() as dev_a, gen_random_uuid() as dev_new, gen_random_uuid() as item1,
       gen_random_uuid() as item2, gen_random_uuid() as item3, gen_random_uuid() as item4 \gset
select floor(extract(epoch from now()) * 1000)::bigint as now_ms \gset

select tests.act_as('pr_a');
select tests.register_device(:'dev_a', 'mac') as ignored \gset

-- Handshake

select public.sync_push(jsonb_build_object('protocol_version', 0, 'device_id', :'dev_a', 'changes',
  jsonb_build_array(tests.change('items', :'item1', '{"type": "note", "captured_by": "mac"}', tests.hlc(1, :'dev_a'))))) as r \gset
select is((:'r'::jsonb ->> 'upgrade_required')::boolean, true, 'an old protocol gets upgrade_required on push');
select is(:'r'::jsonb -> 'acks', '[]'::jsonb, 'an outdated push applies nothing');
select is((select count(*) from public.items where id = :'item1'), 0::bigint, 'no row is written for an outdated push');
select is((:'r'::jsonb ->> 'min_protocol_version')::int, 1, 'upgrade_required names the minimum protocol');
select is(
  (public.sync_push(jsonb_build_object('device_id', :'dev_a', 'changes', '[]'::jsonb)) ->> 'upgrade_required')::boolean,
  true, 'a push without protocol_version gets upgrade_required');
select is((public.sync_pull('{"protocol_version": 0, "since": 0}') ->> 'upgrade_required')::boolean, true,
  'an old protocol gets upgrade_required on pull');
select is((public.sync_snapshot('{"protocol_version": 0}') ->> 'upgrade_required')::boolean, true,
  'an old protocol gets upgrade_required on snapshot');
select is(
  (public.register_device(jsonb_build_object('protocol_version', 0, 'device_id', :'dev_new', 'platform', 'mac'))
    ->> 'upgrade_required')::boolean,
  true, 'an old protocol gets upgrade_required on register_device');
select is((select count(*) from public.devices where id = :'dev_new'), 0::bigint, 'an outdated register_device writes nothing');
select throws_ok($$select public.sync_pull('{"protocol_version": 3}')$$, '22023', null,
  'a protocol newer than the server is a bad request');
select is((public.sync_pull('{"protocol_version": 2, "since": 0}') ->> 'upgrade_required')::boolean, false,
  'protocol 2 (tracker entities, WP-6.1) is accepted');
select is((public.sync_pull('{"protocol_version": 1, "since": 0}') ->> 'upgrade_required')::boolean, false,
  'the current protocol is accepted');

-- server_time, clamp and skew (02 §6)

-- One hour ahead: the version is clamped to server time and the skew is reported.
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'item1', '{"type": "note", "captured_by": "mac", "title": "Fast clock"}',
               tests.hlc(7, :'dev_a', 3600000))),
  jsonb_build_object('client_now', now() + interval '1 hour')) as r \gset
select matches(:'r'::jsonb ->> 'server_time', '^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$',
  'server_time is ISO 8601 UTC with milliseconds');
select is(:'r'::jsonb -> 'acks' -> 0 ->> 'status', 'applied', 'a far-future change is applied');
select is((select field_versions ->> 'title' from public.items where id = :'item1'),
  lpad(:'now_ms', 15, '0') || ':00007:' || :'dev_a', 'a far-future hlc is clamped to server time, keeping counter and device');
select is((:'r'::jsonb ->> 'clock_skew_seconds')::int, 3600, 'clock_skew_seconds reports the client clock offset');

-- Without client_now the skew comes from the clamped version.
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'item2', '{"type": "note", "captured_by": "mac"}', tests.hlc(1, :'dev_a', 7200000)))) as r \gset
select is((:'r'::jsonb ->> 'clock_skew_seconds')::int, 7200, 'a clamped version reports skew without client_now');

-- Within 300 s nothing is clamped or reported.
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'item3', '{"type": "note", "captured_by": "mac"}', tests.hlc(1, :'dev_a', 200000))),
  jsonb_build_object('client_now', now() + interval '200 seconds')) as r \gset
select is(:'r'::jsonb -> 'clock_skew_seconds', 'null'::jsonb, 'a clock within 300 s reports no skew');
select is((select field_versions ->> 'type' from public.items where id = :'item3'), tests.hlc(1, :'dev_a', 200000),
  'a version within 300 s is stored as sent');

-- Two far-future edits of one field in one push clamp to the same ms; the later edit still wins.
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'item4', '{"type": "note", "captured_by": "mac", "title": "First"}',
               tests.hlc(0, :'dev_a', 3600000)),
  tests.change('items', :'item4', '{"title": "Second"}', tests.hlc(0, :'dev_a', 3605000)))) as ignored \gset
select results_eq(
  format('select title, field_versions ->> %L from public.items where id = %L', 'title', :'item4'),
  format('values (%L::text, %L::text)', 'Second', lpad(:'now_ms', 15, '0') || ':00001:' || :'dev_a'),
  'a later far-future edit in the same push wins over the clamped earlier one');

-- A correct client_now wins over old far-future versions in the batch.
select is(
  tests.push(:'dev_a', jsonb_build_array(
    tests.change('items', :'item4', '{"title": "Third"}', tests.hlc(1, :'dev_a', 7200000))),
    jsonb_build_object('client_now', now())) -> 'clock_skew_seconds',
  'null'::jsonb, 'a correct client_now reports no skew, even with old far-future versions');

select is(
  (tests.push(:'dev_a', '[]'::jsonb, jsonb_build_object('client_now', now() - interval '10 minutes'))
    ->> 'clock_skew_seconds')::int,
  -600, 'a slow clock reports a negative skew');

-- Version validation and request limits

select is(
  tests.push1(:'dev_a', tests.change('items', :'item3', '{"title": "x"}', 'not-an-hlc')) - 'client_change_id' - 'detail',
  '{"status": "invalid", "field": "title"}'::jsonb, 'a malformed version is invalid and names the field');
select is(
  tests.push1(:'dev_a', jsonb_build_object('client_change_id', gen_random_uuid(), 'entity', 'items', 'id', :'item3',
    'op', 'upsert', 'fields', '{"title": "x"}'::jsonb, 'versions', '{}'::jsonb)) ->> 'status',
  'invalid', 'a field without a version is invalid');
select throws_ok(
  format($$select tests.push(%L, jsonb_build_array(jsonb_build_object('entity', 'items')))$$, :'dev_a'),
  '22023', null, 'a change without client_change_id is a bad request');
select throws_ok(
  format($$select tests.push(%L, '[]'::jsonb, jsonb_build_object('pad', repeat('x', 1100000)))$$, :'dev_a'),
  '22023', 'push batch is larger than 1 MB', 'a batch over 1 MB is rejected');

-- full_resync_required (cursor below compaction_floor)

select tests.act_as_postgres();
update app_private.sync_counters set compaction_floor = 3 where user_id = :'a';
select tests.act_as('pr_a');
select is((tests.push(:'dev_a', '[]'::jsonb, '{"cursor": 2}') ->> 'full_resync_required')::boolean, true,
  'a push with a cursor below the floor reports full_resync_required');
select is((tests.push(:'dev_a', '[]'::jsonb, '{"cursor": 3}') ->> 'full_resync_required')::boolean, false,
  'a push with a cursor at the floor does not');
select results_eq(
  $$select (r ->> 'full_resync_required')::boolean, r -> 'changes'
    from (select public.sync_pull('{"protocol_version": 1, "since": 2}') r) s$$,
  $$values (true, '[]'::jsonb)$$, 'a pull below the floor returns full_resync_required and no changes');
select is((public.sync_snapshot('{"protocol_version": 1, "snapshot_seq": 2}') ->> 'full_resync_required')::boolean, true,
  'a snapshot below the floor must restart');

select * from finish();
rollback;
