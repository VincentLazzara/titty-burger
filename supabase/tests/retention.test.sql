-- pgtap:retention (WP-0.5d, docs/dev-plan/02 §3, §5, §9): compact_change_log removes entries older than 30 days and
-- raises compaction_floor; a pull, push or snapshot below the floor answers full_resync_required; receipts older
-- than 2 years are pruned, and a replay after that merges instead of duplicating; pg_cron runs the 03 schedules.
begin;
select plan(21);

select tests.create_user('rt_a') as a \gset
select tests.create_user('rt_b') as b \gset
select gen_random_uuid() as dev_a, gen_random_uuid() as dev_b \gset
select gen_random_uuid() as item1, gen_random_uuid() as item2, gen_random_uuid() as item3, gen_random_uuid() as item4,
       gen_random_uuid() as item_b, gen_random_uuid() as ccid_old, gen_random_uuid() as ccid_new \gset

select tests.act_as('rt_a');
select tests.register_device(:'dev_a', 'mac') as ignored \gset
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'item1', '{"type": "note", "captured_by": "mac", "title": "One"}', tests.hlc(1, :'dev_a'),
    'upsert', :'ccid_old'),
  tests.change('items', :'item2', '{"type": "note", "captured_by": "mac", "title": "Two"}', tests.hlc(1, :'dev_a')))) as r \gset
select (:'r'::jsonb -> 'acks' -> 1 ->> 'seq')::bigint as mid \gset
select tests.push(:'dev_a', jsonb_build_array(
  tests.change('items', :'item3', '{"type": "note", "captured_by": "mac", "title": "Three"}', tests.hlc(1, :'dev_a'),
    'upsert', :'ccid_new'),
  tests.change('items', :'item1', '{"title": "One, edited"}', tests.hlc(2, :'dev_a')))) as ignored \gset

select tests.act_as('rt_b');
select tests.register_device(:'dev_b', 'mac') as ignored \gset
select tests.push1(:'dev_b', tests.change('items', :'item_b', '{"type": "note", "captured_by": "mac"}',
  tests.hlc(1, :'dev_b'))) as ignored \gset

-- ---------------------------------------------------------------------------------------------
-- compact_change_log
-- ---------------------------------------------------------------------------------------------

select tests.act_as_postgres();
update app_private.change_log set at = now() - interval '40 days' where user_id = :'a' and seq <= :'mid'::bigint;
update app_private.change_log set at = now() - interval '40 days' where user_id = :'b';
select count(*) as kept from app_private.change_log where user_id = :'a' and seq > :'mid'::bigint \gset

select is(app_private.compact_change_log_user(:'a', now()), :'mid'::bigint,
  'compaction removes entries older than 30 days and returns the new floor');
select is((select compaction_floor from app_private.sync_counters where user_id = :'a'), :'mid'::bigint,
  'compaction raises compaction_floor to the highest seq removed');
select is((select count(*) from app_private.change_log where user_id = :'a' and seq <= :'mid'::bigint), 0::bigint,
  'no entry at or below the floor remains');
select is((select count(*) from app_private.change_log where user_id = :'a'), :'kept'::bigint,
  'every entry above the floor stays');
select is(app_private.compact_change_log_user(:'a', now()), null::bigint, 'a second run finds nothing to remove');
select is(app_private.compact_change_log_user(:'a', now() - interval '1 year'), null::bigint,
  'an earlier p_now removes nothing');
select is((select compaction_floor from app_private.sync_counters where user_id = :'a'), :'mid'::bigint,
  'the floor never moves down');

select tests.act_as('rt_a');
select public.sync_pull(jsonb_build_object('protocol_version', 1, 'since', :'mid'::bigint - 1)) as pull \gset
select is((:'pull'::jsonb ->> 'full_resync_required')::boolean, true, 'a pull below the floor needs a full resync');
select is(jsonb_array_length(:'pull'::jsonb -> 'changes'), 0, 'that pull returns no changes');
select public.sync_pull(jsonb_build_object('protocol_version', 1, 'since', :'mid'::bigint)) as pull \gset
select is(
  array(select c ->> 'id' from jsonb_array_elements(:'pull'::jsonb -> 'changes') c order by c ->> 'id'),
  array(select unnest(array[:'item1', :'item3']) order by 1),
  'a pull at the floor gets every change above it');
select is(
  (tests.push(:'dev_a', '[]'::jsonb, jsonb_build_object('cursor', :'mid'::bigint - 1)) ->> 'full_resync_required')::boolean,
  true, 'a push with a cursor below the floor answers full_resync_required');
select public.sync_snapshot('{"protocol_version": 1, "limit": 1000}') as snap \gset
select ok(not (:'snap'::jsonb ->> 'full_resync_required')::boolean
  and (:'snap'::jsonb ->> 'snapshot_seq')::bigint >= :'mid'::bigint,
  'a new snapshot starts at or above the floor');

select tests.act_as_postgres();
call app_private.compact_change_log(now(), false);
select is((select compaction_floor from app_private.sync_counters where user_id = :'b'),
  (select next_seq - 1 from app_private.sync_counters where user_id = :'b'),
  'the compact_change_log procedure compacts every user');

-- ---------------------------------------------------------------------------------------------
-- prune_receipts
-- ---------------------------------------------------------------------------------------------

update app_private.change_receipts set at = now() - interval '2 years 1 day'
where user_id = :'a' and client_change_id = :'ccid_old';
update app_private.change_receipts set at = now() - interval '2 years' + interval '1 day'
where user_id = :'a' and client_change_id = :'ccid_new';
select count(*) as receipts_a from app_private.change_receipts where user_id = :'a' \gset

select is(app_private.prune_receipts_user(:'a', now()), 1, 'one receipt is older than 2 years');
select ok(not exists (select 1 from app_private.change_receipts where client_change_id = :'ccid_old'),
  'the receipt older than 2 years is pruned');
select is((select count(*) from app_private.change_receipts where user_id = :'a'), :'receipts_a'::bigint - 1,
  'younger receipts stay');

select tests.act_as('rt_a');
select seq as seq1 from public.items where id = :'item1' \gset
select tests.push1(:'dev_a', tests.change('items', :'item1', '{"type": "note", "captured_by": "mac", "title": "One"}',
  tests.hlc(1, :'dev_a'), 'upsert', :'ccid_old')) as r \gset
select is(:'r'::jsonb ->> 'status', 'applied', 'a replay after its receipt expired is evaluated again');
select ok((select count(*) = 1 and min(title) = 'One, edited' and min(seq) = :'seq1'::bigint
           from public.items where id = :'item1'),
  'the replayed create merges into the row: no duplicate, the newer title stays, no new seq');
select is(tests.push1(:'dev_a', tests.change('items', :'item3', '{"type": "note", "captured_by": "mac", "title": "Three"}',
  tests.hlc(1, :'dev_a'), 'upsert', :'ccid_new')) ->> 'status', 'already_applied',
  'a replay whose receipt is kept is already_applied');

select tests.act_as_postgres();
update app_private.change_receipts set at = now() - interval '3 years' where user_id = :'b';
call app_private.prune_receipts(now(), false);
select is((select count(*) from app_private.change_receipts where user_id = :'b'), 0::bigint,
  'the prune_receipts procedure prunes every user');

-- ---------------------------------------------------------------------------------------------
-- pg_cron schedules (03)
-- ---------------------------------------------------------------------------------------------

select results_eq(
  $$select jobname::text, schedule::text, command::text from cron.job where jobname like 'saver-%' order by jobname$$,
  $$values
    ('saver-ai-titles', '* * * * *', 'select app_private.ai_titles_tick(now())'),
    ('saver-archive-auctions', '5 * * * *', 'call app_private.archive_auctions(now())'),
    ('saver-auction-alerts', '* * * * *', 'select app_private.auction_alerts_dispatch(now())'),
    ('saver-compact-change-log', '0 3 * * *', 'call app_private.compact_change_log(now())'),
    ('saver-dispatch-due-reminders', '* * * * *', 'call app_private.dispatch_due_reminders(now())'),
    ('saver-expire-waiting-jobs', '*/10 * * * *', 'call app_private.expire_waiting_jobs(now())'),
    ('saver-prune-archived-lots', '30 3 * * *', 'call app_private.prune_archived_lots(now())'),
    ('saver-prune-cutout-calls', '20 3 * * *', 'select app_private.prune_cutout_calls(now())'),
    ('saver-prune-receipts', '0 3 * * *', 'call app_private.prune_receipts(now())'),
    ('saver-reader', '* * * * *', 'select app_private.reader_tick(now())'),
    ('saver-schedule-mirror', '0 3 * * *', 'select app_private.schedule_mirror(now())'),
    ('saver-storage-gc', '0 3 * * *', 'select app_private.schedule_storage_gc(now())'),
    ('saver-sweep-trash', '0 3 * * *', 'call app_private.sweep_trash(now())')$$,
  'pg_cron runs the dispatcher and the AI title tick every minute, expiry every 10 minutes, the auction archive hourly and the sweeps nightly');

select * from finish();
rollback;
