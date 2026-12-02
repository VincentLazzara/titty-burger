-- pgtap:reminder_dispatch (WP-3.4, docs/dev-plan/04 Dispatch, Wake, Results; TEST-25): devices with the current
-- revision get no push; others get one; denied and tokenless devices are skipped and recorded; a second run adds
-- nothing; the pg_net call to send-apns carries the queued ids and the shared secret; retries run while the
-- 10-minute window lasts and stop after it; a queued push of an older revision expires and is not sent again;
-- an occurrence bump sends wake pushes; apns_record_results and the provider token cache behave as send-apns
-- expects. The test plays send-apns (no APNs, no Edge Function).
begin;
select plan(33);

select tests.create_user('rd_a') as a \gset
select tests.create_user('rd_b') as b \gset
select gen_random_uuid() as mac1, gen_random_uuid() as ios1, gen_random_uuid() as denied, gen_random_uuid() as notoken,
       gen_random_uuid() as notoken_sched, gen_random_uuid() as fx, gen_random_uuid() as dev_b,
       gen_random_uuid() as lot, gen_random_uuid() as trashed, gen_random_uuid() as rel, gen_random_uuid() as only_ios,
       gen_random_uuid() as in_trash, gen_random_uuid() as lot_b, gen_random_uuid() as rem_b \gset
select date_trunc('second', now()) + interval '1 hour' as ends \gset
select :'ends'::timestamptz - interval '30 minutes' as fire \gset

create function pg_temp.dispatch(p_uid uuid, p_now timestamptz) returns jsonb
language sql
as $$
  select app_private.dispatch_due_reminders_user(p_uid, p_now)
$$;
create function pg_temp.deliveries(p_reminder uuid, p_rev int)
returns table (device_id uuid, channel text, state text, error text)
language sql
as $$
  select x.device_id, x.channel, x.state, x.error from public.reminder_deliveries x
  where x.reminder_id = p_reminder and x.occurrence_rev = p_rev order by x.device_id, x.channel
$$;
create function pg_temp.delivery(p_reminder uuid, p_rev int, p_device uuid, p_channel text) returns uuid
language sql
as $$
  select x.id from public.reminder_deliveries x
  where x.reminder_id = p_reminder and x.occurrence_rev = p_rev and x.device_id = p_device and x.channel = p_channel
$$;
grant execute on function pg_temp.delivery(uuid, int, uuid, text) to service_role;

-- Devices of A: a Mac that schedules locally, an iPhone that never pulled, an iPhone with notifications off, a
-- Mac build without a token, a tokenless Mac that scheduled, and Firefox (never a target).
select tests.act_as('rd_a');
select tests.register_device(:'mac1', 'mac', '{"apns_token": "tok-mac1", "apns_env": "development",
  "apns_topic": "com.saver.mac", "notifications": "allowed"}') as ignored \gset
select tests.register_device(:'ios1', 'ios', '{"apns_token": "tok-ios1", "apns_env": "production",
  "apns_topic": "com.saver.ios", "notifications": "allowed"}') as ignored \gset
select tests.register_device(:'denied', 'ios', '{"apns_token": "tok-denied", "apns_env": "production",
  "apns_topic": "com.saver.ios", "notifications": "denied"}') as ignored \gset
select tests.register_device(:'notoken', 'mac', '{"notifications": "allowed"}') as ignored \gset
select tests.register_device(:'notoken_sched', 'mac', '{"notifications": "allowed"}') as ignored \gset
select tests.register_device(:'fx', 'firefox') as ignored \gset
select tests.push(:'mac1', jsonb_build_array(
  tests.change('items', :'lot', '{"type": "auction", "captured_by": "mac", "title": "Lamp"}', tests.hlc(1, :'mac1')),
  tests.change('auction_details', :'lot', jsonb_build_object('kind', 'timed', 'observed_ends_at', :'ends',
    'observed_at', now() - interval '1 hour', 'observed_by', 'capture'), tests.hlc(1, :'mac1')),
  tests.change('reminders', :'rel', jsonb_build_object('item_id', :'lot', 'kind', 'relative', 'lead_seconds', 1800,
    'anchor', 'ends_at'), tests.hlc(2, :'mac1')),
  tests.change('reminders', :'only_ios', jsonb_build_object('item_id', :'lot', 'kind', 'absolute',
    'fire_at_requested', :'fire', 'devices', jsonb_build_array(:'ios1')), tests.hlc(2, :'mac1')),
  tests.change('items', :'trashed', '{"type": "auction", "captured_by": "mac"}', tests.hlc(1, :'mac1')),
  tests.change('reminders', :'in_trash', jsonb_build_object('item_id', :'trashed', 'kind', 'absolute',
    'fire_at_requested', :'fire'), tests.hlc(2, :'mac1')),
  tests.change('items', :'trashed', '{}', tests.hlc(3, :'mac1'), 'delete'))) as setup \gset
select tests.push1(:'mac1', tests.change('reminder_schedule_state', gen_random_uuid(), jsonb_build_object(
  'reminder_id', :'rel', 'device_id', :'mac1', 'scheduled_rev', 1, 'scheduled_at', now()), tests.hlc(4, :'mac1')))
  ->> 'status' as s_mac \gset
select tests.push1(:'notoken_sched', tests.change('reminder_schedule_state', gen_random_uuid(), jsonb_build_object(
  'reminder_id', :'rel', 'device_id', :'notoken_sched', 'scheduled_rev', 1), tests.hlc(1, :'notoken_sched')))
  ->> 'status' as s_nt \gset

select tests.act_as('rd_b');
select tests.register_device(:'dev_b', 'ios', '{"apns_token": "tok-b", "apns_env": "production",
  "apns_topic": "com.saver.ios", "notifications": "allowed"}') as ignored \gset
select tests.push(:'dev_b', jsonb_build_array(
  tests.change('items', :'lot_b', '{"type": "auction", "captured_by": "ios"}', tests.hlc(1, :'dev_b')),
  tests.change('reminders', :'rem_b', jsonb_build_object('item_id', :'lot_b', 'kind', 'absolute',
    'fire_at_requested', :'fire'), tests.hlc(2, :'dev_b')))) as setup_b \gset

select tests.act_as_postgres();
select is(
  (select array_agg(distinct a ->> 'status') from jsonb_array_elements(
     (:'setup'::jsonb -> 'acks') || (:'setup_b'::jsonb -> 'acks')) a) || array[:'s_mac'::text, :'s_nt'::text],
  array['applied', 'applied', 'applied'], 'setup applied');

-- ---------------------------------------------------------------------------------------------
-- Before the time; at the time (9)
-- ---------------------------------------------------------------------------------------------

select is(pg_temp.dispatch(:'a', now()) - 'sent' - 'requests',
  '{"wakes": 0, "alerts": 0, "local_expected": 0, "skipped": 0, "expired": 0}'::jsonb,
  'before fire_at: nothing (a first revision sends no wake)');

select pg_temp.dispatch(:'a', :'fire'::timestamptz + interval '1 minute') as run1 \gset
select is(:'run1'::jsonb - 'sent' - 'requests',
  '{"wakes": 0, "alerts": 2, "local_expected": 2, "skipped": 2, "expired": 0}'::jsonb,
  'at fire_at: two pushes, two local, two skipped');
select results_eq(format('select channel, state from pg_temp.deliveries(%L, 1) where device_id = %L', :'rel', :'mac1'),
  $$values ('local_expected'::text, 'accepted'::text)$$, 'the Mac that scheduled revision 1: local_expected, no push');
select results_eq(format('select channel, state from pg_temp.deliveries(%L, 1) where device_id = %L', :'rel', :'ios1'),
  $$values ('apns_alert'::text, 'queued'::text)$$, 'the iPhone that never pulled: one apns_alert, queued');
select results_eq(
  format('select device_id, channel, state from pg_temp.deliveries(%L, 1) where device_id in (%L, %L, %L) order by state',
    :'rel', :'denied', :'notoken', :'notoken_sched'),
  format($$values (%L::uuid, 'local_expected'::text, 'accepted'::text), (%L::uuid, 'apns_alert', 'skipped_denied'),
    (%L::uuid, 'apns_alert', 'skipped_no_token')$$, :'notoken_sched', :'denied', :'notoken'),
  'denied: skipped_denied; no token: skipped_no_token; no token but scheduled: local_expected');
select is((select count(*) from public.reminder_deliveries where reminder_id = :'rel' and device_id = :'fx'), 0::bigint,
  'Firefox is never a target');
select results_eq(format('select device_id, channel, state from pg_temp.deliveries(%L, 1)', :'only_ios'),
  format($$values (%L::uuid, 'apns_alert'::text, 'queued'::text)$$, :'ios1'),
  'a reminder for one device reaches only that device');
select is((select count(*) from public.reminder_deliveries where reminder_id in (:'in_trash', :'rem_b')), 0::bigint,
  'an item in Trash gets no alert, and another user is not touched');
select is((select array_agg(dispatched_rev order by id) from public.reminders where id in (:'rel', :'only_ios')),
  array[1, 1], 'dispatched_rev is set to the occurrence');

-- ---------------------------------------------------------------------------------------------
-- A second run; the send-apns call; retry and expiry (10)
-- ---------------------------------------------------------------------------------------------

select is(
  (select count(*) from public.reminder_deliveries where reminder_id in (:'rel', :'only_ios')), 6::bigint,
  'six delivery rows');
select is(pg_temp.dispatch(:'a', :'fire'::timestamptz + interval '1 minute') - 'sent' - 'requests',
  '{"wakes": 0, "alerts": 0, "local_expected": 0, "skipped": 0, "expired": 0}'::jsonb, 'a second run adds nothing');
select is((select count(*) from public.reminder_deliveries where reminder_id in (:'rel', :'only_ios')), 6::bigint,
  'still six rows');
select is(:'run1'::jsonb -> 'requests', '[]'::jsonb, 'without send_apns_url and send_apns_secret in Vault nothing is posted');

-- Vault rows exist only inside this test transaction.
delete from vault.secrets where name in ('send_apns_url', 'send_apns_secret');
select vault.create_secret('http://send-apns.mock/functions/v1/send-apns', 'send_apns_url') as ignored \gset
select vault.create_secret('mock-secret', 'send_apns_secret') as ignored \gset
select pg_temp.dispatch(:'a', :'fire'::timestamptz + interval '3 minutes') as run2 \gset
select is(jsonb_array_length(:'run2'::jsonb -> 'requests'), 1, 'queued rows not answered for 50 s are posted again');
select results_eq(
  format($$select url, headers ->> 'x-send-apns-secret', headers ->> 'Content-Type',
      (select array_agg(e order by e) from jsonb_array_elements_text(convert_from(body, 'utf8')::jsonb -> 'delivery_ids') e)
    from net.http_request_queue where id = %s$$, :'run2'::jsonb -> 'requests' -> 0),
  format($$values ('http://send-apns.mock/functions/v1/send-apns'::text, 'mock-secret'::text, 'application/json'::text,
    (select array_agg(i::text order by i::text) from unnest(array[%L::uuid, %L::uuid]) i))$$,
    pg_temp.delivery(:'rel', 1, :'ios1', 'apns_alert'), pg_temp.delivery(:'only_ios', 1, :'ios1', 'apns_alert')),
  'the pg_net POST goes to send_apns_url with the shared secret and the two queued ids');

-- send-apns answers: one retryable failure stays queued, one accepted.
select tests.act_as_service_role();
select public.apns_record_results(jsonb_build_object('results', jsonb_build_array(
  jsonb_build_object('delivery_id', pg_temp.delivery(:'rel', 1, :'ios1', 'apns_alert'), 'device_id', :'ios1',
    'state', 'queued', 'error', '503 ServiceUnavailable', 'clear_token', false, 'apns_token', 'tok-ios1'),
  jsonb_build_object('delivery_id', pg_temp.delivery(:'only_ios', 1, :'ios1', 'apns_alert'), 'device_id', :'ios1',
    'state', 'accepted', 'error', null, 'clear_token', false, 'apns_token', 'tok-ios1')))) as rec1 \gset
select tests.act_as_postgres();
select is(:'rec1'::jsonb, '{"updated": 2}'::jsonb, 'apns_record_results updates both queued rows');
select is(pg_temp.dispatch(:'a', :'fire'::timestamptz + interval '6 minutes') -> 'sent',
  to_jsonb(array[pg_temp.delivery(:'rel', 1, :'ios1', 'apns_alert')]),
  'inside the window the retryable row is sent again; the accepted one is not');
select is(pg_temp.dispatch(:'a', :'fire'::timestamptz + interval '10 minutes') - 'requests',
  '{"wakes": 0, "alerts": 0, "local_expected": 0, "skipped": 0, "expired": 1, "sent": []}'::jsonb,
  'at fire_at + 10 min the row expires and nothing is sent');
select results_eq(format('select state, error from pg_temp.deliveries(%L, 1) where device_id = %L', :'rel', :'ios1'),
  $$values ('expired'::text, '503 ServiceUnavailable'::text)$$, 'expired keeps the last APNs error');

-- ---------------------------------------------------------------------------------------------
-- Wake pushes after an end-time change (4)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('rd_a');
select tests.push1(:'mac1', jsonb_build_object('client_change_id', gen_random_uuid(), 'entity', 'auction_details',
  'id', :'lot', 'op', 'report', 'observation', jsonb_build_object('id', gen_random_uuid(), 'kind', 'refresh',
    'status', 'ok', 'observed_at', now(), 'fields', jsonb_build_object('ends_at', :'ends'::timestamptz + interval '20 minutes'))))
  ->> 'status' as moved \gset
select tests.act_as_postgres();
select is((select occurrence_rev from public.reminders where id = :'rel'), 2, 'the end moved 20 min: occurrence_rev 2');
select is(pg_temp.dispatch(:'a', now()) - 'sent' - 'requests',
  '{"wakes": 2, "alerts": 0, "local_expected": 0, "skipped": 0, "expired": 0}'::jsonb,
  'one wake per device with a token that allows notifications and has not scheduled revision 2');
select results_eq(format('select device_id, state from pg_temp.deliveries(%L, 2) where channel = %L', :'rel', 'apns_wake'),
  format($$values %s$$, (select string_agg(format('(%L::uuid, %L::text)', d, 'queued'), ', ' order by d)
    from unnest(array[:'mac1'::uuid, :'ios1'::uuid]) d)),
  'the wakes go to the Mac and the iPhone, queued');
select tests.act_as('rd_a');
select tests.push1(:'ios1', tests.change('reminder_schedule_state', gen_random_uuid(), jsonb_build_object(
  'reminder_id', :'rel', 'device_id', :'ios1', 'scheduled_rev', 2), tests.hlc(1, :'ios1'))) ->> 'status' as s_ios \gset
select tests.act_as_postgres();
select is(
  pg_temp.dispatch(:'a', :'ends'::timestamptz + interval '20 minutes' - interval '29 minutes') - 'sent' - 'requests',
  '{"wakes": 0, "alerts": 1, "local_expected": 1, "skipped": 3, "expired": 0}'::jsonb,
  'at the new time: the iPhone that reported revision 2 is local, the Mac that did not gets one push');

-- ---------------------------------------------------------------------------------------------
-- apns_record_results token rules; provider token cache (5)
-- ---------------------------------------------------------------------------------------------

select tests.act_as_service_role();
select public.apns_record_results(jsonb_build_object('results', jsonb_build_array(
  jsonb_build_object('delivery_id', pg_temp.delivery(:'rel', 2, :'mac1', 'apns_alert'), 'device_id', :'ios1',
    'state', 'failed', 'error', 'x', 'clear_token', true, 'apns_token', 'tok-ios1'),
  jsonb_build_object('delivery_id', pg_temp.delivery(:'rel', 2, :'mac1', 'apns_wake'), 'device_id', :'mac1',
    'state', 'failed', 'error', '400 BadDeviceToken', 'clear_token', true, 'apns_token', 'tok-old'),
  jsonb_build_object('delivery_id', pg_temp.delivery(:'rel', 2, :'mac1', 'apns_alert'), 'device_id', :'mac1',
    'state', 'failed', 'error', '410 Unregistered', 'clear_token', true, 'apns_token', 'tok-mac1'),
  jsonb_build_object('delivery_id', pg_temp.delivery(:'rel', 1, :'mac1', 'local_expected'), 'device_id', :'mac1',
    'state', 'failed', 'error', 'x', 'clear_token', false, 'apns_token', null)))) as rec2 \gset
select tests.act_as_postgres();
select is(:'rec2'::jsonb, '{"updated": 2}'::jsonb,
  'a result for the wrong device and a result for a row that is not queued change nothing');
select results_eq(
  format('select apns_token, apns_env from public.devices where id = %L', :'mac1'),
  $$values (null::text, null::text)$$, '410 with the current token clears the token (an old token did not)');

select 'test-key-' || gen_random_uuid() as key \gset
select tests.act_as_service_role();
select coalesce(public.apns_jwt_get(jsonb_build_object('id', :'key'))::text, 'null') as get0 \gset
select public.apns_jwt_put(jsonb_build_object('id', :'key', 'jwt', 'jwt-1', 'issued_at', now() - interval '2 hours',
  'replace_older_than_seconds', 3000)) ->> 'jwt' as put1 \gset
select public.apns_jwt_put(jsonb_build_object('id', :'key', 'jwt', 'jwt-2', 'issued_at', now(),
  'replace_older_than_seconds', 3000)) ->> 'jwt' as put2 \gset
select public.apns_jwt_put(jsonb_build_object('id', :'key', 'jwt', 'jwt-3', 'issued_at', now(),
  'replace_older_than_seconds', 1200)) ->> 'jwt' as put3 \gset
select public.apns_jwt_get(jsonb_build_object('id', :'key')) as get1 \gset
select tests.act_as_postgres();
select is(:'get0'::text, 'null', 'apns_jwt_get: no row gives null');
select is(array[:'put1', :'put2', :'put3'], array['jwt-1', 'jwt-2', 'jwt-2'],
  'apns_jwt_put replaces a token issued 2 h ago, not one issued now');
select is(:'get1'::jsonb, jsonb_build_object('jwt', 'jwt-2', 'issued_at', app_private.iso_utc(now())),
  'apns_jwt_get returns the cached token and its time');

-- ---------------------------------------------------------------------------------------------
-- A queued retry of an older revision expires; it is not sent in the new revision's window (4)
-- ---------------------------------------------------------------------------------------------

select gen_random_uuid() as moved_rem \gset
select tests.act_as('rd_a');
select tests.push1(:'mac1', tests.change('reminders', :'moved_rem', jsonb_build_object('item_id', :'lot',
  'kind', 'absolute', 'fire_at_requested', :'fire', 'devices', jsonb_build_array(:'ios1')), tests.hlc(10, :'mac1')))
  ->> 'status' as m_new \gset
select tests.act_as_postgres();
select is(pg_temp.dispatch(:'a', :'fire'::timestamptz + interval '1 minute') -> 'alerts', '1'::jsonb,
  'at fire_at the iPhone gets one push for revision 1');
select tests.act_as_service_role();
select public.apns_record_results(jsonb_build_object('results', jsonb_build_array(
  jsonb_build_object('delivery_id', pg_temp.delivery(:'moved_rem', 1, :'ios1', 'apns_alert'), 'device_id', :'ios1',
    'state', 'queued', 'error', '429 TooManyRequests', 'clear_token', false, 'apns_token', 'tok-ios1')))) as ignored \gset
select tests.act_as('rd_a');
select tests.push1(:'mac1', tests.change('reminders', :'moved_rem',
  jsonb_build_object('fire_at_requested', :'fire'::timestamptz + interval '1 hour'), tests.hlc(11, :'mac1')))
  ->> 'status' as m_edit \gset
select tests.act_as_postgres();
select is((select occurrence_rev from public.reminders where id = :'moved_rem'), 2,
  'the reminder moved 1 h later inside the window of revision 1: occurrence_rev 2');
select pg_temp.dispatch(:'a', :'fire'::timestamptz + interval '3 minutes') as run3 \gset
select ok(not (:'run3'::jsonb -> 'sent') @> to_jsonb(array[pg_temp.delivery(:'moved_rem', 1, :'ios1', 'apns_alert')])
    and (:'run3'::jsonb -> 'sent') @> to_jsonb(array[pg_temp.delivery(:'moved_rem', 2, :'ios1', 'apns_wake')]),
  'the queued push of revision 1 is not sent again; the wake of revision 2 is');
select results_eq(format('select occurrence_rev, channel, state, error from public.reminder_deliveries where reminder_id = %L
    order by occurrence_rev', :'moved_rem'),
  $$values (1, 'apns_alert'::text, 'expired'::text, '429 TooManyRequests'::text), (2, 'apns_wake', 'queued', null)$$,
  'revision 1 expired with its last APNs error; revision 2 has only its wake so far');

select * from finish();
rollback;
