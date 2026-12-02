-- pgtap:push_alerts (WP-10.26, docs/dev-plan/07 §5 "Due alerts", R-38 to R-41, R-54): a browser registers and
-- removes only its own push subscription; auction_alerts_due finds each lot's due threshold (24 h, 1 h, 10 min
-- before the effective end, inclusive), skips a window missed by 15 minutes, sends only the smallest of several
-- due thresholds and covers the others, never repeats a recorded alert, alerts again for a changed end time,
-- and leaves out trashed, archived, closed and ended lots and lots without an end; as_of says when the end was
-- read. auction_alerts_pending applies the Priority scope and keeps users apart; auction_alerts_record records
-- sent alerts for the subscription's own user only, disables a subscription the push service says is gone and
-- one that failed five times. The cron job posts to the Edge Function only with its Vault URL and secret.
begin;
select plan(46);

select tests.create_user('pa_a') as a \gset
select tests.create_user('pa_b') as b \gset
select gen_random_uuid() as dev_a, gen_random_uuid() as dev_b,
       gen_random_uuid() as l9, gen_random_uuid() as l50, gen_random_uuid() as l40, gen_random_uuid() as l24,
       gen_random_uuid() as lov, gen_random_uuid() as ltr, gen_random_uuid() as lcl, gen_random_uuid() as lend,
       gen_random_uuid() as lno, gen_random_uuid() as larch, gen_random_uuid() as lb9, gen_random_uuid() as entry \gset
select date_trunc('second', now()) as t0 \gset
select repeat('B', 87) as p256, repeat('x', 22) as au,
       'https://fcm.googleapis.com/fcm/send/pa-a' as ep_a, 'https://updates.push.services.mozilla.com/wpush/v2/pa-a2' as ep_a2,
       'https://web.push.apple.com/pa-b' as ep_b, 'https://fcm.googleapis.com/fcm/send/pa-dis' as ep_dis \gset

-- A subscription request as the signed-in user.
create function pg_temp.sub(p_endpoint text, p_scope text, p_extra jsonb default '{}') returns jsonb
language sql
as $$
  select public.push_subscribe(jsonb_build_object('protocol_version', 1, 'endpoint', p_endpoint,
    'p256dh', repeat('B', 87), 'auth', repeat('x', 22), 'scope', p_scope) || p_extra)
$$;
-- An auction lot ending at p_ends (null: no end), read p_read_ago before the transaction started.
create function pg_temp.lot(p_id uuid, p_dev uuid, p_ends timestamptz, p_details jsonb default '{}',
  p_read_ago interval default '5 minutes') returns jsonb
language sql
as $$
  select jsonb_build_array(
    tests.change('items', p_id, '{"type": "auction", "captured_by": "mac", "title": "Lot"}', tests.hlc(1, p_dev)),
    tests.change('auction_details', p_id, jsonb_build_object('kind', 'timed', 'currency', 'USD',
      'observed_status', 'open', 'observed_ends_at', p_ends, 'observed_at', now() - p_read_ago,
      'observed_by', 'capture') || p_details, tests.hlc(1, p_dev)))
$$;
-- The due alerts of one user: (item, threshold, covered).
create function pg_temp.due(p_uid uuid, p_now timestamptz) returns table (item_id uuid, threshold int, covered int[])
language sql
as $$
  select d.item_id, d.threshold, d.covered from app_private.auction_alerts_due(p_now) d where d.user_id = p_uid
$$;
-- The alert items a subscription gets from auction_alerts_pending.
create function pg_temp.pending_items(p_pending jsonb, p_endpoint text) returns text[]
language sql
as $$
  select coalesce(array_agg(a ->> 'item_id' order by a ->> 'item_id'), '{}')
  from jsonb_array_elements(p_pending -> 'subscriptions') s, jsonb_array_elements(s -> 'alerts') a
  where s ->> 'endpoint' = p_endpoint
$$;
grant execute on function pg_temp.sub(text, text, jsonb) to authenticated;
grant execute on function pg_temp.lot(uuid, uuid, timestamptz, jsonb, interval) to authenticated;
grant execute on function pg_temp.pending_items(jsonb, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Structure (4)
-- ---------------------------------------------------------------------------------------------

select has_table('app_private', 'push_subscriptions', 'push_subscriptions is server-only (app_private)');
select has_table('app_private', 'push_alerts_sent', 'push_alerts_sent is server-only (app_private)');
select is((select schedule || ' ' || command from cron.job where jobname = 'saver-auction-alerts'),
  '* * * * * select app_private.auction_alerts_dispatch(now())', 'the cron job runs the dispatcher every minute');
select is(
  array(select f || ':' || r from unnest(array['public.push_subscribe(jsonb)', 'public.push_unsubscribe(jsonb)',
          'public.auction_alerts_pending(jsonb)', 'public.auction_alerts_record(jsonb)']) f,
        unnest(array['anon', 'authenticated', 'service_role']) r
        where has_function_privilege(r, f, 'EXECUTE') order by 1),
  array['public.auction_alerts_pending(jsonb):service_role', 'public.auction_alerts_record(jsonb):service_role',
        'public.push_subscribe(jsonb):authenticated', 'public.push_unsubscribe(jsonb):authenticated'],
  'browsers call push_subscribe and push_unsubscribe; only the Edge Function reads and records alerts');

-- ---------------------------------------------------------------------------------------------
-- Subscriptions: own rows only (12)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pa_b');
select tests.register_device(:'dev_b', 'web') as ignored \gset
select tests.act_as('pa_a');
select tests.register_device(:'dev_a', 'web') as ignored \gset
select is(pg_temp.sub(:'ep_a', 'all', jsonb_build_object('device_id', :'dev_a')) ->> 'status', 'ok',
  'a browser subscribes');
select is(
  array[pg_temp.sub('http://fcm.googleapis.com/fcm/send/x', 'all') ->> 'status',
        pg_temp.sub('https://example.com/push', 'all') ->> 'status',
        pg_temp.sub('https://fcm.googleapis.com.example.com/x', 'all') ->> 'status',
        pg_temp.sub(:'ep_a', 'some') ->> 'status',
        (public.push_subscribe(jsonb_build_object('protocol_version', 1, 'endpoint', :'ep_a', 'p256dh', 'short',
          'auth', :'au'))) ->> 'status'],
  array['invalid', 'invalid', 'invalid', 'invalid', 'invalid'],
  'only https push service endpoints, good keys and scope all or priority');
select is((public.push_subscribe(jsonb_build_object('endpoint', :'ep_a', 'p256dh', :'p256', 'auth', :'au'))
  ->> 'upgrade_required')::boolean, true, 'push_subscribe checks the protocol version');
select is(pg_temp.sub(:'ep_a', 'priority', jsonb_build_object('device_id', :'dev_b')) ->> 'scope', 'priority',
  'subscribing again changes the scope');
select tests.act_as_postgres();
select results_eq(
  format($$select user_id, device_id, scope from app_private.push_subscriptions where endpoint = %L$$, :'ep_a'),
  format($$values (%L::uuid, null::uuid, 'priority'::text)$$, :'a'),
  'one row for the endpoint, the caller''s, without another user''s device');

select tests.act_as('pa_b');
select is(public.push_unsubscribe(jsonb_build_object('protocol_version', 1, 'endpoint', :'ep_a')) ->> 'removed',
  '0', 'push_unsubscribe leaves another account''s subscription alone');
select tests.act_as_postgres();
select is((select user_id from app_private.push_subscriptions where endpoint = :'ep_a'), :'a'::uuid,
  'A''s subscription is still A''s');
select tests.act_as('pa_b');
select is(pg_temp.sub(:'ep_a', 'all') ->> 'status', 'ok', 'the same browser signed in to B subscribes again');
select tests.act_as_postgres();
select results_eq(format($$select user_id from app_private.push_subscriptions where endpoint = %L$$, :'ep_a'),
  format($$values (%L::uuid)$$, :'b'), 'the endpoint moves to B: A no longer pushes to that browser');

select tests.act_as('pa_a');
select is(pg_temp.sub(:'ep_a', 'all', jsonb_build_object('device_id', :'dev_a')) ->> 'status', 'ok',
  'A takes it back');
select is(public.push_unsubscribe(jsonb_build_object('protocol_version', 1, 'endpoint', :'ep_a')) ->> 'removed',
  '1', 'push_unsubscribe removes the caller''s own subscription');
select is(pg_temp.sub(:'ep_a', 'all') ->> 'status', 'ok', 'and subscribing works again');

select pg_temp.sub(:'ep_a2', 'priority') as ignored \gset
select pg_temp.sub(:'ep_dis', 'all') as ignored \gset
select tests.act_as('pa_b');
select pg_temp.sub(:'ep_b', 'all') as ignored \gset

-- ---------------------------------------------------------------------------------------------
-- Due alerts (12)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('pa_a');
select tests.push(:'dev_a',
  pg_temp.lot(:'l9', :'dev_a', :'t0'::timestamptz + interval '9 minutes', '{}', interval '2 hours')
  || pg_temp.lot(:'l50', :'dev_a', :'t0'::timestamptz + interval '50 minutes')
  || pg_temp.lot(:'l40', :'dev_a', :'t0'::timestamptz + interval '40 minutes')
  || pg_temp.lot(:'l24', :'dev_a', :'t0'::timestamptz + interval '23 hours 55 minutes')
  || pg_temp.lot(:'lov', :'dev_a', :'t0'::timestamptz + interval '5 hours',
       jsonb_build_object('user_overrides', jsonb_build_object('ends_at', :'t0'::timestamptz + interval '8 minutes')))
  || pg_temp.lot(:'ltr', :'dev_a', :'t0'::timestamptz + interval '9 minutes')
  || pg_temp.lot(:'lcl', :'dev_a', :'t0'::timestamptz + interval '9 minutes', '{"observed_status": "closed"}')
  || pg_temp.lot(:'lend', :'dev_a', :'t0'::timestamptz - interval '1 minute')
  || pg_temp.lot(:'lno', :'dev_a', null)
  || pg_temp.lot(:'larch', :'dev_a', :'t0'::timestamptz + interval '9 minutes')
  || jsonb_build_array(
       tests.change('items', :'ltr', null, tests.hlc(2, :'dev_a'), 'delete'),
       tests.change('items', :'larch', '{"archived": true}', tests.hlc(2, :'dev_a')),
       tests.change('plan_entries', :'entry', jsonb_build_object('target_kind', 'item', 'item_id', :'l50',
         'tier', 'A', 'sort_key', 'a0', 'set_by', 'user'), tests.hlc(2, :'dev_a')))) -> 'acks' as acks_a \gset
select tests.act_as('pa_b');
select tests.push(:'dev_b', pg_temp.lot(:'lb9', :'dev_b', :'t0'::timestamptz + interval '9 minutes')) as ignored \gset
select tests.act_as_postgres();
select is(
  (select array_agg(distinct a ->> 'status') from jsonb_array_elements(:'acks_a'::jsonb) a), array['applied'],
  'the lots are saved');

select set_eq(format('select * from pg_temp.due(%L, %L)', :'a', :'t0'),
  format($$values (%L::uuid, 600, array[600]), (%L::uuid, 600, array[600]), (%L::uuid, 3600, array[3600]),
    (%L::uuid, 86400, array[86400])$$, :'l9', :'lov', :'l50', :'l24'),
  'due: 10 min, the user''s override of the end, 1 h and 24 h; never trashed, archived, closed, ended, missed or unknown');
select is((select as_of from app_private.auction_alerts_due(:'t0') where item_id = :'l9'),
  now() - interval '2 hours', 'as_of says when the end time was read');
select is((select ranked from app_private.auction_alerts_due(:'t0') where item_id = :'l50'), true,
  'ranked says the lot has a tier');
select set_eq(format('select item_id from app_private.auction_alerts_due(%L) where user_id = %L', :'t0', :'b'),
  format($$values (%L::uuid)$$, :'lb9'), 'each user''s lots are their own');

select results_eq(
  format($$select threshold, covered from app_private.auction_alerts_due_at(%L, '2 hours') where item_id = %L$$,
    :'t0', :'l9'),
  $$values (600, array[600, 3600])$$, 'several due thresholds: the smallest is sent, the others are covered');
select results_eq(
  format($$select threshold from pg_temp.due(%L, %L) where item_id = %L$$,
    :'a', :'t0'::timestamptz - interval '10 minutes', :'l50'),
  $$values (3600)$$, 'the threshold is inclusive: due at exactly ends_at - 1 h');
select is(
  (select count(*) from pg_temp.due(:'a', :'t0'::timestamptz - interval '10 minutes 1 second') where item_id = :'l50'),
  0::bigint, 'not before the threshold');
select is(
  (select count(*) from pg_temp.due(:'a', :'t0'::timestamptz + interval '4 minutes 59 seconds') where item_id = :'l50'),
  1::bigint, 'due until 15 minutes after the threshold');
select is(
  (select count(*) from pg_temp.due(:'a', :'t0'::timestamptz + interval '5 minutes') where item_id = :'l50'),
  0::bigint, 'a window missed by 15 minutes is skipped');
select is(
  (select count(*) from pg_temp.due(:'a', :'t0'::timestamptz + interval '9 minutes') where item_id = :'l9'),
  0::bigint, 'nothing is due at the end');

-- ---------------------------------------------------------------------------------------------
-- Pending, record and dedupe (12)
-- ---------------------------------------------------------------------------------------------

update app_private.push_subscriptions set disabled_at = now() where endpoint = :'ep_dis';
select (select id from app_private.push_subscriptions where endpoint = :'ep_a') as sid_a,
       (select id from app_private.push_subscriptions where endpoint = :'ep_a2') as sid_a2,
       (select id from app_private.push_subscriptions where endpoint = :'ep_b') as sid_b \gset
select tests.act_as_service_role();
select public.auction_alerts_pending(jsonb_build_object('now', :'t0')) as pend \gset
select is(pg_temp.pending_items(:'pend', :'ep_a'),
  (select array_agg(x::text order by x::text) from unnest(array[:'l9', :'lov', :'l50', :'l24']::uuid[]) x),
  'a subscription for all lots gets every due lot of its user');
select is(pg_temp.pending_items(:'pend', :'ep_a2'), array[:'l50'],
  'a Priority subscription gets only lots with a tier');
select is(pg_temp.pending_items(:'pend', :'ep_b'), array[:'lb9'], 'B''s subscription gets only B''s lots');
select is(pg_temp.pending_items(:'pend', :'ep_dis'), '{}'::text[], 'a disabled subscription gets nothing');
select is(
  (select s -> 'alerts' -> 0 ->> 'threshold' from jsonb_array_elements(:'pend'::jsonb -> 'subscriptions') s
   where s ->> 'endpoint' = :'ep_a2'), '3600', 'each alert says its threshold in seconds');

select is(public.auction_alerts_record(jsonb_build_object('results', jsonb_build_array(
  jsonb_build_object('subscription_id', :'sid_a', 'status', 'sent', 'alerts', jsonb_build_array(
    jsonb_build_object('item_id', :'l9', 'covered', jsonb_build_array(600, 3600),
      'ends_at', :'t0'::timestamptz + interval '9 minutes'),
    jsonb_build_object('item_id', :'l24', 'threshold', 86400,
      'ends_at', :'t0'::timestamptz + interval '23 hours 55 minutes')))))) -> 'recorded', '3'::jsonb,
  'sent alerts are recorded, covered thresholds with them');
select is(public.auction_alerts_record(jsonb_build_object('results', jsonb_build_array(
  jsonb_build_object('subscription_id', :'sid_b', 'status', 'sent', 'alerts', jsonb_build_array(
    jsonb_build_object('item_id', :'l50', 'threshold', 3600,
      'ends_at', :'t0'::timestamptz + interval '50 minutes')))))) -> 'recorded', '0'::jsonb,
  'B''s subscription cannot record A''s lot');
select tests.act_as_postgres();
select set_eq(format('select item_id from pg_temp.due(%L, %L)', :'a', :'t0'),
  format($$values (%L::uuid), (%L::uuid)$$, :'lov', :'l50'), 'a recorded alert is not due again');
select tests.act_as_service_role();
select is(public.auction_alerts_record(jsonb_build_object('results', jsonb_build_array(
  jsonb_build_object('subscription_id', :'sid_a', 'status', 'sent', 'alerts', jsonb_build_array(
    jsonb_build_object('item_id', :'l9', 'threshold', 600,
      'ends_at', :'t0'::timestamptz + interval '9 minutes')))))) -> 'recorded', '0'::jsonb,
  'each (lot, threshold, end time) is recorded once');

-- The house extended l9 and a device read the new end: a new alert time.
select tests.act_as('pa_a');
select tests.push1(:'dev_a', tests.change_v('auction_details', :'l9',
  jsonb_build_object('user_overrides', jsonb_build_object('ends_at', :'t0'::timestamptz + interval '8 minutes')),
  jsonb_build_object('user_overrides.ends_at', tests.hlc(3, :'dev_a')))) ->> 'status' as moved \gset
select tests.act_as_postgres();
select results_eq(format('select threshold from pg_temp.due(%L, %L) where item_id = %L', :'a', :'t0', :'l9'),
  $$values (600)$$, 'a changed end time alerts again');

select tests.act_as_service_role();
select is(public.auction_alerts_record(jsonb_build_object('results', jsonb_build_array(
  jsonb_build_object('subscription_id', :'sid_b', 'status', 'gone', 'error', '410 Gone'))))
  -> 'disabled', '1'::jsonb, 'a subscription the push service says is gone is disabled');
select is(pg_temp.pending_items(public.auction_alerts_pending(jsonb_build_object('now', :'t0')), :'ep_b'),
  '{}'::text[], 'and gets nothing');
select is(
  (select array_agg(public.auction_alerts_record(jsonb_build_object('results', jsonb_build_array(
     jsonb_build_object('subscription_id', :'sid_a2', 'status', 'failed', 'error', '500'))))
     ->> 'disabled') from generate_series(1, 5)),
  array['0', '0', '0', '0', '1'], 'other failures count up and disable it at the fifth');
select tests.act_as_postgres();
select results_eq(
  format($$select failures, disabled_at is not null, last_error from app_private.push_subscriptions
    where endpoint = %L$$, :'ep_a2'),
  $$values (5, true, '500'::text)$$, 'the failures and the last error are kept');

-- ---------------------------------------------------------------------------------------------
-- The cron job and pg_net (4)
-- ---------------------------------------------------------------------------------------------

delete from vault.secrets where name in ('auction_alerts_url', 'auction_alerts_secret');
select count(*) as queued0 from net.http_request_queue \gset
select is(app_private.auction_alerts_dispatch(:'t0'), null, 'without the Vault URL and secret nothing is posted');
select is((select count(*) from net.http_request_queue), :'queued0'::bigint, 'and no request is queued');

-- Vault rows exist only inside this test transaction.
select vault.create_secret('http://auction-alerts.mock/functions/v1/auction-alerts', 'auction_alerts_url') as ignored \gset
select vault.create_secret('mock-alerts-secret', 'auction_alerts_secret') as ignored \gset
insert into app_private.push_alerts_sent (user_id, item_id, threshold, ends_at)
values (:'a', :'lend', 600, :'t0'::timestamptz - interval '8 days');
select app_private.auction_alerts_dispatch(:'t0') as req \gset
select is(
  (select array[url, headers ->> 'x-auction-alerts-secret', convert_from(body, 'utf8')::jsonb::text]
   from net.http_request_queue where id = :'req'),
  array['http://auction-alerts.mock/functions/v1/auction-alerts', 'mock-alerts-secret', '{}'],
  'with them, due alerts post {} to auction-alerts with the shared secret');
select is((select count(*) from app_private.push_alerts_sent where item_id = :'lend'), 0::bigint,
  'sent alerts are forgotten a week after their end');

select is(
  array[app_private.push_endpoint_ok('https://attacker.example\.push.apple.com/x'),
        app_private.push_endpoint_ok('https://attacker.example%2f.push.apple.com/x'),
        app_private.push_endpoint_ok(E'https://web.push.apple.com/x\u0007'),
        app_private.push_endpoint_ok('https://user:pw@web.push.apple.com/x'),
        app_private.push_endpoint_ok('https://Web.Push.Apple.com/ok')],
  array[false, false, false, false, true],
  'push endpoints take only a plain host name: no backslash, escape, control character or user info');

select * from finish();
rollback;
