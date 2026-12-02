-- pgtap:refresh_report (WP-3.3, docs/dev-plan/05, 02 op report; TEST-07): the cadence fixture passes; a capture
-- sets next_refresh_at; newer observations update observed_*, older ones only append price_observations; a
-- failed check (or an ok one with no values) never moves last_refreshed_at or observed_*; a null value keeps the
-- last one; user overrides stay; an end-time change (a report or an override) sets ends_at_changed_at; reports
-- are idempotent; bad reports are invalid.
-- Needs tools/fixtures mounted: make test-db.
begin;
select plan(37);

\set cadence_cases `cat ../../tools/fixtures/refresh-cadence-cases.json 2>/dev/null`
create temp table fx (body jsonb) on commit drop;
insert into fx values (nullif(:'cadence_cases', '')::jsonb);

-- ---------------------------------------------------------------------------------------------
-- Cadence (2)
-- ---------------------------------------------------------------------------------------------

select cmp_ok((select jsonb_array_length(body -> 'cases') from fx), '>=', 20,
  'refresh-cadence-cases.json is readable (run make test-db so tools/fixtures is mounted)');
select is(
  (select coalesce(jsonb_agg(c || jsonb_build_object('got_interval', r.interval_seconds, 'got_next', r.next_refresh_at)), '[]')
   from fx, jsonb_array_elements(body -> 'cases') c,
     lateral app_private.refresh_cadence(c ->> 'kind', c ->> 'status', (c ->> 'starts_at')::timestamptz,
       (c ->> 'ends_at')::timestamptz, (c ->> 'now')::timestamptz) r
   where r.interval_seconds is distinct from (c ->> 'interval_seconds')::int
      or r.next_refresh_at is distinct from (c ->> 'next_refresh_at')::timestamptz),
  '[]'::jsonb, 'refresh-cadence-cases.json: every case passes');

-- ---------------------------------------------------------------------------------------------
-- Setup: one auction item captured an hour ago (bid 100, ends in 5 h), one product item
-- ---------------------------------------------------------------------------------------------

select tests.create_user('rr_a') as a \gset
select gen_random_uuid() as dev, gen_random_uuid() as lot, gen_random_uuid() as product, gen_random_uuid() as quiet \gset
select date_trunc('second', now()) + interval '5 hours' as ends \gset

create function pg_temp.report(p_dev uuid, p_entity text, p_id uuid, p_obs jsonb, p_ccid uuid default null)
returns jsonb
language sql
as $$
  select tests.push1(p_dev, jsonb_build_object('client_change_id', coalesce(p_ccid, gen_random_uuid()),
    'entity', p_entity, 'id', p_id, 'op', 'report',
    'observation', jsonb_build_object('id', gen_random_uuid(), 'kind', 'refresh', 'status', 'ok',
      'source', 'adapter:hibid') || p_obs))
$$;
grant execute on function pg_temp.report(uuid, text, uuid, jsonb, uuid) to authenticated;

select tests.act_as('rr_a');
select tests.register_device(:'dev', 'mac') as ignored \gset
select tests.push(:'dev', jsonb_build_array(
  tests.change('items', :'lot', '{"type": "auction", "captured_by": "mac", "source_url": "https://hibid.com/lot/1"}', tests.hlc(1, :'dev')),
  tests.change('product_details', :'lot', '{"site": "hibid"}', tests.hlc(1, :'dev')),
  tests.change('auction_details', :'lot', jsonb_build_object('kind', 'timed', 'currency', 'USD',
    'refresh_capability', 'unattended', 'observed_current_bid', 100, 'observed_bid_count', 7,
    'observed_ends_at', :'ends', 'observed_status', 'open', 'observed_at', now() - interval '1 hour',
    'observed_by', 'capture'), tests.hlc(1, :'dev')),
  tests.change('items', :'product', '{"type": "product", "captured_by": "mac", "source_url": "https://amazon.com/dp/B0"}', tests.hlc(1, :'dev')),
  tests.change('product_details', :'product', '{"site": "amazon", "price": 20, "currency": "USD"}', tests.hlc(1, :'dev')),
  tests.change('items', :'quiet', '{"type": "auction", "captured_by": "mac", "source_url": "https://hibid.com/lot/2"}', tests.hlc(1, :'dev')),
  tests.change('auction_details', :'quiet', jsonb_build_object('kind', 'timed', 'refresh_enabled', false,
    'refresh_capability', 'unattended', 'observed_ends_at', :'ends'), tests.hlc(1, :'dev')))) as setup \gset

select tests.act_as_postgres();
select is(
  (select array_agg(a ->> 'status') from jsonb_array_elements(:'setup'::jsonb -> 'acks') a),
  array['applied', 'applied', 'applied', 'applied', 'applied', 'applied', 'applied'], 'setup push applied');

-- ---------------------------------------------------------------------------------------------
-- Schedule at capture (2)
-- ---------------------------------------------------------------------------------------------

select is((select next_refresh_at from public.auction_details where id = :'lot'), now() + interval '1 hour',
  'a capture create sets next_refresh_at from the cadence (5 h left: hourly)');
select is((select next_refresh_at from public.auction_details where id = :'quiet'), null::timestamptz,
  'refresh_enabled false: no next_refresh_at');

-- ---------------------------------------------------------------------------------------------
-- A user override, then a newer successful check (9)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('rr_a');
select tests.push1(:'dev', tests.change_v('auction_details', :'lot', '{"user_overrides": {"house": "Mine"}}',
  jsonb_build_object('user_overrides.house', tests.hlc(2, :'dev')))) ->> 'status' as override_status \gset
select is(:'override_status'::text, 'applied', 'the user override applied');

select pg_temp.report(:'dev', 'auction_details', :'lot', jsonb_build_object(
  'observed_at', now() - interval '10 minutes',
  'fields', jsonb_build_object('current_bid', 120, 'bid_count', 8, 'ends_at', (:'ends'::timestamptz + interval '3 seconds'),
    'status', 'open', 'currency', 'USD'))) as ack1 \gset
select is(:'ack1'::jsonb ->> 'status', 'applied', 'a successful report applies');

select tests.act_as_postgres();
select results_eq(
  format($$select observed_current_bid, observed_bid_count, observed_by, observed_at, last_refreshed_at,
    last_refreshed_by, refresh_state, last_checked_at, last_check_error from public.auction_details where id = %L$$, :'lot'),
  format($$values (120::numeric, 8, 'refresh'::text, now() - interval '10 minutes', now() - interval '10 minutes',
    %L::uuid, 'ok'::text, now() - interval '10 minutes', null::text)$$, :'dev'),
  'a newer observation sets observed_*, last_refreshed_at and _by (this device), refresh_state ok, last_checked_at');
select is((select user_overrides from public.auction_details where id = :'lot'), '{"house": "Mine"}'::jsonb,
  'the report left user_overrides as they were');
select is((select ends_at_changed_at from public.auction_details where id = :'lot'), null::timestamptz,
  'an end that drifts by 3 s is not an end-time change');
select is((select observed_ends_at from public.auction_details where id = :'lot'), :'ends'::timestamptz + interval '3 seconds',
  'the newest observed end is stored');
select results_eq(
  format($$select amount, currency, kind, source, device_id, observed_at from public.price_observations
    where item_id = %L$$, :'lot'),
  format($$values (120::numeric, 'USD'::text, 'own_refresh'::text, 'adapter:hibid'::text, %L::uuid,
    now() - interval '10 minutes')$$, :'dev'),
  'the observation is appended as own_refresh with the device and the adapter');
select is((select next_refresh_at from public.auction_details where id = :'lot'), now() + interval '1 hour',
  'next_refresh_at follows the cadence after the report');
select ok((select seq from public.price_observations where item_id = :'lot') = (:'ack1'::jsonb ->> 'seq')::bigint,
  'the ack carries the last seq of the report (the observation row)');

-- ---------------------------------------------------------------------------------------------
-- An older successful check only appends (4)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('rr_a');
select pg_temp.report(:'dev', 'auction_details', :'lot', jsonb_build_object(
  'observed_at', now() - interval '30 minutes',
  'fields', jsonb_build_object('current_bid', 110, 'bid_count', 7, 'ends_at', :'ends', 'currency', 'USD'))) ->> 'status'
  as ack2 \gset
select is(:'ack2'::text, 'applied', 'an older report applies');
select tests.act_as_postgres();
select results_eq(
  format($$select observed_current_bid, observed_at, last_refreshed_at, last_checked_at from public.auction_details
    where id = %L$$, :'lot'),
  $$values (120::numeric, now() - interval '10 minutes', now() - interval '10 minutes', now() - interval '10 minutes')$$,
  'an older observation changes no observed_* value, last_refreshed_at or last_checked_at');
select is((select count(*) from public.price_observations where item_id = :'lot'), 2::bigint,
  'an older observation is appended');
select is(
  (select array_agg(amount order by observed_at) from public.price_observations where item_id = :'lot'),
  array[110, 120]::numeric[], 'both observations keep their own time and amount');

-- ---------------------------------------------------------------------------------------------
-- Failed checks and null values (6)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('rr_a');
select pg_temp.report(:'dev', 'auction_details', :'lot', jsonb_build_object(
  'observed_at', now() - interval '5 minutes', 'status', 'failed', 'error', 'http_503')) ->> 'status' as ack3 \gset
select tests.act_as_postgres();
select results_eq(
  format($$select refresh_state, last_check_error, last_checked_at, last_refreshed_at, observed_current_bid, observed_at
    from public.auction_details where id = %L$$, :'lot'),
  $$values ('failed'::text, 'http_503'::text, now() - interval '5 minutes', now() - interval '10 minutes', 120::numeric,
    now() - interval '10 minutes')$$,
  'a failed check sets refresh_state, last_check_error and last_checked_at, and never moves last_refreshed_at');
select is((select count(*) from public.price_observations where item_id = :'lot'), 2::bigint,
  'a failed check appends nothing');

select tests.act_as('rr_a');
select pg_temp.report(:'dev', 'auction_details', :'lot', jsonb_build_object(
  'observed_at', now() - interval '4 minutes', 'status', 'blocked', 'error', 'blocked',
  'fields', jsonb_build_object('current_bid', 999))) ->> 'status' as ack4 \gset
select tests.act_as_postgres();
select results_eq(
  format($$select refresh_state, observed_current_bid, last_refreshed_at from public.auction_details where id = %L$$, :'lot'),
  $$values ('blocked'::text, 120::numeric, now() - interval '10 minutes')$$,
  'a blocked check ignores its fields and keeps the last values with their time');
select is((select user_overrides from public.auction_details where id = :'lot'), '{"house": "Mine"}'::jsonb,
  'user overrides are still untouched');

select tests.act_as('rr_a');
select pg_temp.report(:'dev', 'auction_details', :'lot', jsonb_build_object(
  'observed_at', now() - interval '3 minutes',
  'fields', '{"currency": "USD", "tz_assumed": false, "current_bid": null}'::jsonb)) ->> 'status' as ack_empty \gset
select tests.act_as_postgres();
select results_eq(
  format($$select refresh_state, last_check_error, last_checked_at, last_refreshed_at, observed_at, observed_current_bid
    from public.auction_details where id = %L$$, :'lot'),
  $$values ('failed'::text, 'no_values'::text, now() - interval '3 minutes', now() - interval '10 minutes',
    now() - interval '10 minutes', 120::numeric)$$,
  'an ok report with no bid, time or status is a failed check (no_values): values and their time stay');

select tests.act_as('rr_a');
select pg_temp.report(:'dev', 'auction_details', :'lot', jsonb_build_object(
  'observed_at', now() - interval '2 minutes',
  'fields', '{"current_bid": null, "bid_count": 9, "currency": "USD"}'::jsonb)) ->> 'status' as ack_null \gset
select tests.act_as_postgres();
select results_eq(
  format($$select refresh_state, observed_current_bid, observed_bid_count, observed_at from public.auction_details
    where id = %L$$, :'lot'),
  $$values ('ok'::text, 120::numeric, 9, now() - interval '2 minutes')$$,
  'a null value in an ok report keeps the last value, like a missing key');

-- ---------------------------------------------------------------------------------------------
-- End-time changes (4)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('rr_a');
select pg_temp.report(:'dev', 'auction_details', :'lot', jsonb_build_object(
  'observed_at', now() - interval '1 minute',
  'fields', jsonb_build_object('current_bid', 130, 'ends_at', (:'ends'::timestamptz + interval '2 minutes'),
    'currency', 'USD'))) ->> 'status' as ack5 \gset
select tests.act_as_postgres();
select results_eq(
  format($$select ends_at_changed_at, observed_ends_at, refresh_state from public.auction_details where id = %L$$, :'lot'),
  format($$values (now(), %L::timestamptz + interval '2 minutes', 'ok'::text)$$, :'ends'),
  'a soft-close extension of 2 min sets ends_at_changed_at and the new end');

update public.auction_details set ends_at_changed_at = null where id = :'lot';
select tests.act_as('rr_a');
select tests.push1(:'dev', tests.change_v('auction_details', :'lot',
  jsonb_build_object('user_overrides', jsonb_build_object('ends_at', :'ends'::timestamptz + interval '1 day')),
  jsonb_build_object('user_overrides.ends_at', tests.hlc(3, :'dev')))) ->> 'status' as override_end \gset
select tests.act_as_postgres();
select results_eq(
  format($$select ends_at_changed_at, next_refresh_at from public.auction_details where id = %L$$, :'lot'),
  format($$values (now(), %L::timestamptz)$$, :'ends'),
  'an override of the end time sets ends_at_changed_at, and next_refresh_at follows the effective end (24 h before it)');

update public.auction_details set ends_at_changed_at = null where id = :'lot';
select tests.act_as('rr_a');
select pg_temp.report(:'dev', 'auction_details', :'lot', jsonb_build_object(
  'observed_at', now() - interval '30 seconds',
  'fields', jsonb_build_object('ends_at', (:'ends'::timestamptz + interval '10 minutes')))) ->> 'status' as ack6 \gset
select tests.act_as_postgres();
select results_eq(
  format($$select ends_at_changed_at, observed_ends_at from public.auction_details where id = %L$$, :'lot'),
  format($$values (null::timestamptz, %L::timestamptz + interval '10 minutes')$$, :'ends'),
  'a new observed end under an override is stored, but the effective end did not move');
select is((select user_overrides ->> 'ends_at' from public.auction_details where id = :'lot')::timestamptz,
  :'ends'::timestamptz + interval '1 day', 'the override of the end stays');

-- ---------------------------------------------------------------------------------------------
-- Idempotence, products, leases, invalid reports (9)
-- ---------------------------------------------------------------------------------------------

select gen_random_uuid() as ccid, gen_random_uuid() as obs \gset
select tests.act_as('rr_a');
select pg_temp.report(:'dev', 'auction_details', :'lot', jsonb_build_object('id', :'obs',
  'observed_at', now() - interval '20 seconds', 'fields', '{"current_bid": 140, "currency": "USD"}'::jsonb), :'ccid')
  ->> 'status' as first_push \gset
select pg_temp.report(:'dev', 'auction_details', :'lot', jsonb_build_object('id', :'obs',
  'observed_at', now() - interval '20 seconds', 'fields', '{"current_bid": 140, "currency": "USD"}'::jsonb), :'ccid')
  ->> 'status' as replay \gset
select pg_temp.report(:'dev', 'auction_details', :'lot', jsonb_build_object('id', :'obs',
  'observed_at', now() - interval '20 seconds', 'fields', '{"current_bid": 140, "currency": "USD"}'::jsonb))
  ->> 'status' as resent \gset
select is(array[:'first_push', :'replay', :'resent']::text[], array['applied', 'already_applied', 'applied'],
  'a replayed report is already_applied; the same observation in a new change applies');
select tests.act_as_postgres();
select is((select count(*) from public.price_observations where id = :'obs'), 1::bigint,
  'one observation id is one row');

select tests.act_as('rr_a');
select pg_temp.report(:'dev', 'product_details', :'product', jsonb_build_object('kind', 'visit',
  'observed_at', now() - interval '2 minutes', 'source', 'adapter:amazon',
  'fields', '{"price": 18.5, "currency": "usd"}'::jsonb)) ->> 'status' as visit \gset
select tests.act_as_postgres();
select results_eq(
  format($$select d.seen_price, d.seen_at, d.price, o.kind, o.currency from public.product_details d
    join public.price_observations o on o.item_id = d.id where d.id = %L$$, :'product'),
  $$values (18.50::numeric, now() - interval '2 minutes', 20::numeric, 'visit'::text, 'USD'::text)$$,
  'a product visit sets seen_price and seen_at and appends a visit observation; price stays');

insert into app_private.refresh_leases (item_id, user_id, device_id, token, until)
values (:'lot', :'a', :'dev', '00000000-0000-4000-8000-000000000001', now() + interval '2 minutes');
select tests.act_as('rr_a');
select pg_temp.report(:'dev', 'auction_details', :'lot', jsonb_build_object(
  'observed_at', now() - interval '10 seconds', 'status', 'challenge',
  'lease_token', '00000000-0000-4000-8000-000000000001')) ->> 'status' as challenge \gset
select tests.act_as_postgres();
select results_eq(
  format($$select refresh_state, (select count(*) from app_private.refresh_leases where item_id = %L)
    from public.auction_details where id = %L$$, :'lot', :'lot'),
  $$values ('challenge'::text, 0::bigint)$$,
  'a challenge sets refresh_state challenge and releases the matching lease');

select tests.act_as('rr_a');
select pg_temp.report(:'dev', 'auction_details', :'lot', jsonb_build_object(
  'observed_at', now() + interval '1 day', 'status', 'failed')) ->> 'status' as future \gset
select tests.act_as_postgres();
select is((select last_checked_at from public.auction_details where id = :'lot'), now(),
  'an observation time ahead of the server becomes the server time');

select tests.act_as('rr_a');
select is(
  array[
    pg_temp.report(:'dev', 'items', :'lot', '{"observed_at": "2026-01-01T00:00:00Z"}') ->> 'field',
    pg_temp.report(:'dev', 'auction_details', :'lot', '{"observed_at": "2026-01-01T00:00:00Z", "status": "fine"}')
      ->> 'field',
    pg_temp.report(:'dev', 'auction_details', :'lot', '{"observed_at": "soon"}') ->> 'field',
    pg_temp.report(:'dev', 'auction_details', :'lot', '{"observed_at": "2026-01-01T00:00:00Z", "kind": "guess"}')
      ->> 'field',
    pg_temp.report(:'dev', 'auction_details', gen_random_uuid(), '{"observed_at": "2026-01-01T00:00:00Z"}') ->> 'field'],
  array['entity', 'observation.status', 'observation.observed_at', 'observation.kind', 'id'],
  'reports with a bad entity, status, time, kind or a missing row are invalid and name the field');
select is(
  tests.push1(:'dev', jsonb_build_object('client_change_id', gen_random_uuid(), 'entity', 'auction_details',
    'id', :'lot', 'op', 'report')) ->> 'field', 'observation', 'a report without an observation is invalid');
select is(
  tests.push1(:'dev', tests.change('auction_details', :'lot', '{"observed_current_bid": 1}', tests.hlc(1, :'dev', 60000)))
    ->> 'status',
  'forbidden_field', 'observed_* stays create-only for clients: changes after the create go through report');
select tests.act_as_postgres();
select is((select observed_current_bid from public.auction_details where id = :'lot'), 140::numeric,
  'the refused changes left the observed bid as the last successful report set it');

select * from finish();
rollback;
