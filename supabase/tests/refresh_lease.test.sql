-- pgtap:refresh_lease (WP-3.3, docs/dev-plan/05 Coordination): refresh_claim returns due items only (refresh on,
-- capability unattended, live item); two devices that claim get disjoint items; an expired lease is re-claimable;
-- item_ids narrows a claim; force ("Refresh now") skips the schedule but not another device's lease; the account
-- refresh switch stops automatic claims; bad requests raise 22023.
begin;
select plan(16);

select tests.create_user('rl_a') as a \gset
select gen_random_uuid() as mac, gen_random_uuid() as fox,
       gen_random_uuid() as lot1, gen_random_uuid() as lot2, gen_random_uuid() as lot3, gen_random_uuid() as later,
       gen_random_uuid() as amazon, gen_random_uuid() as off, gen_random_uuid() as trashed \gset

create function pg_temp.lot(p_dev uuid, p_id uuid, p_details jsonb) returns jsonb
language sql
as $$
  select jsonb_build_array(
    tests.change('items', p_id, jsonb_build_object('type', 'auction', 'captured_by', 'mac',
      'source_url', 'https://hibid.com/lot/' || p_id), tests.hlc(1, p_dev)),
    tests.change('product_details', p_id, '{"site": "hibid"}', tests.hlc(1, p_dev)),
    tests.change('auction_details', p_id, jsonb_build_object('kind', 'timed', 'refresh_capability', 'unattended',
      'observed_ends_at', now() + interval '3 days', 'observed_status', 'open', 'observed_at', now(),
      'observed_by', 'capture') || p_details, tests.hlc(1, p_dev)))
$$;
create function pg_temp.claim(p_dev uuid, p_extra jsonb default '{}') returns jsonb
language sql
as $$
  select public.refresh_claim(jsonb_build_object('protocol_version', 1, 'device_id', p_dev) || p_extra)
$$;
create function pg_temp.ids(p_claim jsonb) returns uuid[]
language sql
as $$
  select coalesce(array_agg((i ->> 'item_id')::uuid order by i ->> 'item_id'), '{}')
  from jsonb_array_elements(p_claim -> 'items') i
$$;
grant execute on function pg_temp.lot(uuid, uuid, jsonb) to authenticated;
grant execute on function pg_temp.claim(uuid, jsonb) to authenticated;
grant execute on function pg_temp.ids(jsonb) to authenticated;

select tests.act_as('rl_a');
select tests.register_device(:'mac', 'mac') as ignored \gset
select tests.register_device(:'fox', 'firefox') as ignored \gset
select tests.push(:'mac',
  pg_temp.lot(:'mac', :'lot1', '{}') || pg_temp.lot(:'mac', :'lot2', '{}') || pg_temp.lot(:'mac', :'lot3', '{}')
  || pg_temp.lot(:'mac', :'later', '{}')
  || pg_temp.lot(:'mac', :'amazon', '{"refresh_capability": "visit_only"}')
  || pg_temp.lot(:'mac', :'off', '{"refresh_enabled": false}')
  || pg_temp.lot(:'mac', :'trashed', '{}')
  || jsonb_build_array(tests.change('items', :'trashed', null, tests.hlc(2, :'mac'), 'delete'))) as setup \gset

-- Every item but "later" is due a minute ago; "later" is due in an hour.
select tests.act_as_postgres();
select is(
  (select count(*) from jsonb_array_elements(:'setup'::jsonb -> 'acks') a where a ->> 'status' <> 'applied'),
  0::bigint, 'setup push applied');
update public.auction_details set next_refresh_at = now() - interval '1 minute'
where user_id = :'a' and id <> :'later';
update public.auction_details set next_refresh_at = now() + interval '1 hour' where id = :'later';

-- ---------------------------------------------------------------------------------------------
-- Disjoint claims (6)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('rl_a');
select pg_temp.claim(:'mac', '{"limit": 2, "ttl_seconds": 120}') as mac1 \gset
select pg_temp.claim(:'fox', '{"ttl_seconds": 120}') as fox1 \gset
select is(jsonb_array_length(:'mac1'::jsonb -> 'items'), 2, 'the Mac claims 2 due items (limit 2)');
select is(jsonb_array_length(:'fox1'::jsonb -> 'items'), 1, 'Firefox gets the one due item left');
select is(
  (select count(*) from unnest(pg_temp.ids(:'mac1')) m where m = any(pg_temp.ids(:'fox1'))), 0::bigint,
  'the two claims are disjoint');
select is(
  (pg_temp.ids(:'mac1') || pg_temp.ids(:'fox1')) <@ array[:'lot1', :'lot2', :'lot3']::uuid[]
    and array[:'lot1', :'lot2', :'lot3']::uuid[] <@ (pg_temp.ids(:'mac1') || pg_temp.ids(:'fox1')),
  true, 'only due, enabled, unattended, live items: not the later, visit_only, disabled or trashed ones');
select ok(
  (select bool_and(i ->> 'lease_token' is not null and i ->> 'url' like 'https://hibid.com/lot/%' and i ->> 'site' = 'hibid'
     and abs(extract(epoch from (i ->> 'until')::timestamptz - (now() + interval '120 seconds'))) < 0.001)
   from jsonb_array_elements(:'mac1'::jsonb -> 'items') i),
  'each claimed item has a lease token, its URL, its site and the lease end');
select tests.act_as_postgres();
select results_eq(
  format($$select device_id, count(*) from app_private.refresh_leases where user_id = %L group by 1 order by 2 desc$$, :'a'),
  format($$values (%L::uuid, 2::bigint), (%L::uuid, 1::bigint)$$, :'mac', :'fox'),
  'refresh_leases records each lease with its device');

-- ---------------------------------------------------------------------------------------------
-- Leases held, expired, narrowed and forced (7)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('rl_a');
select is(jsonb_array_length(pg_temp.claim(:'fox') -> 'items'), 1,
  'while the Mac''s leases hold, Firefox gets only its own item again');

select tests.act_as_postgres();
update app_private.refresh_leases set until = now() - interval '1 second' where device_id = :'mac';
select tests.act_as('rl_a');
select pg_temp.claim(:'fox') as fox2 \gset
select is(pg_temp.ids(:'fox2'), (select array_agg(x order by x::text) from unnest(array[:'lot1', :'lot2', :'lot3']::uuid[]) x),
  'expired leases are re-claimable: Firefox now holds all three');

select is(pg_temp.ids(pg_temp.claim(:'mac', jsonb_build_object('item_ids', jsonb_build_array(:'later', :'amazon')))),
  '{}'::uuid[], 'item_ids narrows the claim, and an item that is not due or not unattended is not claimed');
select is(pg_temp.ids(pg_temp.claim(:'mac', jsonb_build_object('item_ids', jsonb_build_array(:'later', :'off'),
  'force', true))), (select array_agg(x order by x::text) from unnest(array[:'later', :'off']::uuid[]) x),
  'force claims the named items whatever their schedule and refresh setting');
select is(pg_temp.ids(pg_temp.claim(:'mac', jsonb_build_object('item_ids', jsonb_build_array(:'lot1', :'amazon'),
  'force', true))), '{}'::uuid[],
  'force does not take an item another device holds, or an item whose capability is not unattended');

select tests.push1(:'mac', tests.change('user_settings', :'a', '{"refresh_enabled": false}', tests.hlc(3, :'mac')))
  ->> 'status' as settings_off \gset
select tests.act_as_postgres();
update app_private.refresh_leases set until = now() - interval '1 second' where user_id = :'a';
select tests.act_as('rl_a');
select is(jsonb_array_length(pg_temp.claim(:'mac') -> 'items'), 0,
  'with refresh off for the account, automatic claims return nothing');
select is(pg_temp.ids(pg_temp.claim(:'mac', jsonb_build_object('item_ids', jsonb_build_array(:'lot1'), 'force', true))),
  array[:'lot1']::uuid[], 'Refresh now still works with refresh off for the account');

-- ---------------------------------------------------------------------------------------------
-- Bad requests (2)
-- ---------------------------------------------------------------------------------------------

select throws_ok(format($$select pg_temp.claim(%L, '{"force": true}')$$, :'mac'), '22023', 'force needs item_ids',
  'force without item_ids is a malformed request');
select throws_ok(format($$select pg_temp.claim(%L, '{"item_ids": ["x"]}')$$, :'mac'), '22023',
  'item_ids must be an array of uuids', 'item_ids that are not uuids are a malformed request');

select * from finish();
rollback;
