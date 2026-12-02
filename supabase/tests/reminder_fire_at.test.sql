-- pgtap:reminder_fire_at (WP-3.4, docs/dev-plan/04 Server side; TEST-07): relative reminders move with the
-- effective end time (a report or a user override); absolute ones do not; live auctions anchor to the start;
-- occurrence_rev bumps only on moves over 60 s; an occurrence that has already passed is marked dispatched,
-- except one that a move of the item's end puts inside the 10-minute dispatch window, which still alerts;
-- reminder_schedule_state merges by maximum.
begin;
select plan(31);

select tests.create_user('rf_a') as a \gset
select gen_random_uuid() as dev, gen_random_uuid() as lot, gen_random_uuid() as live, gen_random_uuid() as bare,
       gen_random_uuid() as rel, gen_random_uuid() as abs, gen_random_uuid() as live_rel, gen_random_uuid() as live_any,
       gen_random_uuid() as bare_rel, gen_random_uuid() as passed, gen_random_uuid() as gone \gset
select date_trunc('second', now()) + interval '5 hours' as ends, date_trunc('second', now()) + interval '3 hours' as starts,
       date_trunc('second', now()) + interval '2 hours' as at \gset

create function pg_temp.report(p_dev uuid, p_id uuid, p_fields jsonb, p_minutes_ago int) returns jsonb
language sql
as $$
  select tests.push1(p_dev, jsonb_build_object('client_change_id', gen_random_uuid(),
    'entity', 'auction_details', 'id', p_id, 'op', 'report',
    'observation', jsonb_build_object('id', gen_random_uuid(), 'kind', 'refresh', 'status', 'ok',
      'observed_at', now() - make_interval(mins => p_minutes_ago), 'fields', p_fields)))
$$;
grant execute on function pg_temp.report(uuid, uuid, jsonb, int) to authenticated;

create function pg_temp.rem(p_id uuid) returns table (fire_at timestamptz, occurrence_rev int, dispatched_rev int)
language sql
as $$
  select r.fire_at, r.occurrence_rev, r.dispatched_rev from public.reminders r where r.id = p_id
$$;

select tests.act_as('rf_a');
select tests.register_device(:'dev', 'mac') as ignored \gset
select tests.push(:'dev', jsonb_build_array(
  tests.change('items', :'lot', '{"type": "auction", "captured_by": "mac"}', tests.hlc(1, :'dev')),
  tests.change('auction_details', :'lot', jsonb_build_object('kind', 'timed', 'observed_ends_at', :'ends',
    'observed_status', 'open', 'observed_at', now() - interval '1 hour', 'observed_by', 'capture'), tests.hlc(1, :'dev')),
  tests.change('items', :'live', '{"type": "auction", "captured_by": "mac"}', tests.hlc(1, :'dev')),
  tests.change('auction_details', :'live', jsonb_build_object('kind', 'live', 'observed_starts_at', :'starts',
    'observed_at', now() - interval '1 hour', 'observed_by', 'capture'), tests.hlc(1, :'dev')),
  tests.change('items', :'bare', '{"type": "auction", "captured_by": "mac"}', tests.hlc(1, :'dev')),
  tests.change('auction_details', :'bare', '{"kind": "timed"}', tests.hlc(1, :'dev')),
  tests.change('reminders', :'rel', jsonb_build_object('item_id', :'lot', 'kind', 'relative', 'lead_seconds', 1800,
    'anchor', 'ends_at'), tests.hlc(2, :'dev')),
  tests.change('reminders', :'abs', jsonb_build_object('item_id', :'lot', 'kind', 'absolute',
    'fire_at_requested', :'at'), tests.hlc(2, :'dev')),
  tests.change('reminders', :'live_rel', jsonb_build_object('item_id', :'live', 'kind', 'relative', 'lead_seconds', 3600,
    'anchor', 'starts_at'), tests.hlc(2, :'dev')),
  tests.change('reminders', :'live_any', jsonb_build_object('item_id', :'live', 'kind', 'relative', 'lead_seconds', 600),
    tests.hlc(2, :'dev')),
  tests.change('reminders', :'bare_rel', jsonb_build_object('item_id', :'bare', 'kind', 'relative', 'lead_seconds', 600,
    'anchor', 'ends_at'), tests.hlc(2, :'dev')),
  tests.change('reminders', :'passed', jsonb_build_object('item_id', :'lot', 'kind', 'absolute',
    'fire_at_requested', now() - interval '5 minutes'), tests.hlc(2, :'dev')),
  tests.change('reminders', :'gone', jsonb_build_object('item_id', :'lot', 'kind', 'relative', 'lead_seconds', 600,
    'anchor', 'ends_at'), tests.hlc(2, :'dev')))) as setup \gset

select tests.act_as_postgres();
select is(
  (select array_agg(distinct a ->> 'status') from jsonb_array_elements(:'setup'::jsonb -> 'acks') a),
  array['applied'], 'setup push applied');

-- ---------------------------------------------------------------------------------------------
-- First computation (6)
-- ---------------------------------------------------------------------------------------------

select results_eq(format('select * from pg_temp.rem(%L)', :'rel'),
  format('values (%L::timestamptz - interval ''30 minutes'', 1, null::int)', :'ends'),
  'relative: the effective end minus lead_seconds, occurrence_rev 1');
select results_eq(format('select * from pg_temp.rem(%L)', :'abs'),
  format('values (%L::timestamptz, 1, null::int)', :'at'), 'absolute: fire_at_requested, occurrence_rev 1');
select results_eq(format('select * from pg_temp.rem(%L)', :'live_rel'),
  format('values (%L::timestamptz - interval ''1 hour'', 1, null::int)', :'starts'),
  'live auction, anchor starts_at: the start minus lead_seconds');
select results_eq(format('select * from pg_temp.rem(%L)', :'live_any'),
  format('values (%L::timestamptz - interval ''10 minutes'', 1, null::int)', :'starts'),
  'live auction without an anchor: the start');
select results_eq(format('select * from pg_temp.rem(%L)', :'bare_rel'),
  'values (null::timestamptz, null::int, null::int)', 'no known end: no fire_at and no revision');
select results_eq(format('select * from pg_temp.rem(%L)', :'passed'),
  $$values (now() - interval '5 minutes', 1, 1)$$,
  'an occurrence that has already passed is marked dispatched (it never alerts)');

-- ---------------------------------------------------------------------------------------------
-- Reports move relative reminders (7)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('rf_a');
select tests.push1(:'dev', tests.change('reminders', :'gone', '{}', tests.hlc(3, :'dev'), 'delete')) ->> 'status'
  as gone_status \gset
select pg_temp.report(:'dev', :'lot', jsonb_build_object('ends_at', :'ends'::timestamptz + interval '30 seconds',
  'status', 'open'), 30) ->> 'status' as r1 \gset
select tests.act_as_postgres();
select is(:'r1'::text, 'applied', 'a report with an end 30 s later applied');
select results_eq(format('select * from pg_temp.rem(%L)', :'rel'),
  format('values (%L::timestamptz - interval ''30 minutes'', 1, null::int)', :'ends'),
  'an end that moved by 30 s does not move fire_at or bump the revision');

select tests.act_as('rf_a');
select pg_temp.report(:'dev', :'lot', jsonb_build_object('ends_at', :'ends'::timestamptz + interval '5 minutes',
  'status', 'closing'), 20) ->> 'status' as r2 \gset
select tests.act_as_postgres();
select is(:'r2'::text, 'applied', 'a soft-close report (end 5 min later) applied');
select results_eq(format('select * from pg_temp.rem(%L)', :'rel'),
  format('values (%L::timestamptz + interval ''5 minutes'' - interval ''30 minutes'', 2, null::int)', :'ends'),
  'the relative reminder follows the new end with occurrence_rev 2');
select results_eq(format('select * from pg_temp.rem(%L)', :'abs'),
  format('values (%L::timestamptz, 1, null::int)', :'at'), 'the absolute reminder does not move');
select ok((select fire_at from public.reminders where id = :'gone') = :'ends'::timestamptz - interval '10 minutes'
  and (select deleted_at from public.reminders where id = :'gone') is not null,
  'a deleted reminder is not recomputed');
select ok(exists (select 1 from app_private.change_log c where c.entity = 'reminders' and c.entity_id = :'rel'
    and c.actor = 'system' and c.seq = (select seq from public.reminders where id = :'rel')),
  'the recomputed reminder takes a seq and a change_log entry as actor system');

-- ---------------------------------------------------------------------------------------------
-- A user override moves relative reminders; live auctions follow the start (4)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('rf_a');
select tests.push1(:'dev', tests.change_v('auction_details', :'lot',
  jsonb_build_object('user_overrides', jsonb_build_object('ends_at', :'ends'::timestamptz + interval '1 hour')),
  jsonb_build_object('user_overrides.ends_at', tests.hlc(4, :'dev')))) ->> 'status' as o1 \gset
select pg_temp.report(:'dev', :'live', jsonb_build_object('starts_at', :'starts'::timestamptz + interval '2 hours'), 10)
  ->> 'status' as r3 \gset
select tests.act_as_postgres();
select results_eq(format('select * from pg_temp.rem(%L)', :'rel'),
  format('values (%L::timestamptz + interval ''1 hour'' - interval ''30 minutes'', 3, null::int)', :'ends'),
  'an end-time override moves the relative reminder (occurrence_rev 3)');
select results_eq(format('select * from pg_temp.rem(%L)', :'abs'),
  format('values (%L::timestamptz, 1, null::int)', :'at'), 'the override does not move the absolute reminder');
select results_eq(format('select fire_at, occurrence_rev from public.reminders where id in (%L, %L) order by fire_at',
    :'live_rel', :'live_any'),
  format('values (%L::timestamptz + interval ''1 hour'', 2), (%L::timestamptz + interval ''110 minutes'', 2)',
    :'starts', :'starts'),
  'a later start moves both reminders of the live auction');
select tests.act_as('rf_a');
select pg_temp.report(:'dev', :'bare', jsonb_build_object('ends_at', :'ends'), 5) ->> 'status' as r4 \gset
select tests.act_as_postgres();
select results_eq(format('select * from pg_temp.rem(%L)', :'bare_rel'),
  format('values (%L::timestamptz - interval ''10 minutes'', 1, null::int)', :'ends'),
  'the first known end gives the first fire_at and occurrence_rev 1');

-- ---------------------------------------------------------------------------------------------
-- Edits of the reminder (5)
-- ---------------------------------------------------------------------------------------------

select tests.act_as('rf_a');
select tests.push1(:'dev', tests.change('reminders', :'rel', '{"lead_seconds": 600}', tests.hlc(5, :'dev'))) ->> 'status'
  as e1 \gset
select tests.act_as_postgres();
select is(:'e1'::text, 'applied', 'the lead edit applied');
select results_eq(format('select * from pg_temp.rem(%L)', :'rel'),
  format('values (%L::timestamptz + interval ''1 hour'' - interval ''10 minutes'', 4, null::int)', :'ends'),
  'a new lead moves fire_at and bumps the revision');
select tests.act_as('rf_a');
select tests.push1(:'dev', tests.change('reminders', :'rel', '{"lead_seconds": 570}', tests.hlc(6, :'dev'))) ->> 'status'
  as e2 \gset
select tests.act_as_postgres();
select results_eq(format('select * from pg_temp.rem(%L)', :'rel'),
  format('values (%L::timestamptz + interval ''1 hour'' - interval ''570 seconds'', 4, null::int)', :'ends'),
  'an edit that moves fire_at by 30 s writes it and keeps the revision');
select tests.act_as('rf_a');
select tests.push1(:'dev', tests.change('reminders', :'abs',
  jsonb_build_object('fire_at_requested', :'at'::timestamptz + interval '2 minutes'), tests.hlc(7, :'dev'))) ->> 'status'
  as e3 \gset
select tests.act_as_postgres();
select results_eq(format('select * from pg_temp.rem(%L)', :'abs'),
  format('values (%L::timestamptz + interval ''2 minutes'', 2, null::int)', :'at'),
  'an absolute time moved by 2 min bumps the revision');
select tests.act_as('rf_a');
select tests.push1(:'dev', tests.change('reminders', :'abs',
  jsonb_build_object('fire_at_requested', now() - interval '1 hour'), tests.hlc(8, :'dev'))) ->> 'status' as e4 \gset
select tests.act_as_postgres();
select results_eq(format('select occurrence_rev, dispatched_rev from public.reminders where id = %L', :'abs'),
  'values (3, 3)', 'edited to a past time: a new revision that is already dispatched ("Reminder passed")');

-- ---------------------------------------------------------------------------------------------
-- reminder_schedule_state merges by maximum (2)
-- ---------------------------------------------------------------------------------------------

select gen_random_uuid() as rss \gset
select tests.act_as('rf_a');
select tests.push1(:'dev', tests.change('reminder_schedule_state', :'rss', jsonb_build_object('reminder_id', :'rel',
  'device_id', :'dev', 'scheduled_rev', 4, 'scheduled_at', now()), tests.hlc(9, :'dev'))) ->> 'status' as s1 \gset
select tests.push1(:'dev', tests.change('reminder_schedule_state', :'rss', jsonb_build_object('scheduled_rev', 2,
  'scheduled_at', now() - interval '1 day', 'presented_rev', 4), tests.hlc(10, :'dev'))) ->> 'status' as s2 \gset
select tests.act_as_postgres();
select is(array[:'s1'::text, :'s2'::text], array['applied', 'applied'], 'both schedule-state pushes applied');
select results_eq(format('select scheduled_rev, scheduled_at, presented_rev from public.reminder_schedule_state where id = %L',
    :'rss'), 'values (4, now(), 4)',
  'a lower scheduled_rev with a newer version keeps the higher one and its time; presented_rev is set');

-- ---------------------------------------------------------------------------------------------
-- A move of the end into the dispatch window still alerts; past the window it is dispatched (6)
-- ---------------------------------------------------------------------------------------------

select gen_random_uuid() as soon, gen_random_uuid() as soon_rel \gset
select tests.act_as('rf_a');
select tests.push(:'dev', jsonb_build_array(
  tests.change('items', :'soon', '{"type": "auction", "captured_by": "mac"}', tests.hlc(11, :'dev')),
  tests.change('auction_details', :'soon', jsonb_build_object('kind', 'timed', 'observed_ends_at', :'ends',
    'observed_status', 'open', 'observed_at', now() - interval '1 hour', 'observed_by', 'capture'), tests.hlc(11, :'dev')),
  tests.change('reminders', :'soon_rel', jsonb_build_object('item_id', :'soon', 'kind', 'relative', 'lead_seconds', 1800,
    'anchor', 'ends_at'), tests.hlc(12, :'dev')))) as setup2 \gset
select pg_temp.report(:'dev', :'soon', jsonb_build_object('ends_at', date_trunc('second', now()) + interval '27 minutes',
  'status', 'closing'), 5) ->> 'status' as m1 \gset
select tests.act_as_postgres();
select is(
  (select array_agg(distinct a ->> 'status') from jsonb_array_elements(:'setup2'::jsonb -> 'acks') a) || :'m1'::text,
  array['applied', 'applied'], 'second setup and the report applied');
select results_eq(format('select * from pg_temp.rem(%L)', :'soon_rel'),
  $$values (date_trunc('second', now()) - interval '3 minutes', 2, null::int)$$,
  'an earlier end puts fire_at 3 min ago: a new revision that is not marked dispatched');
select is(app_private.dispatch_due_reminders_user(:'a', now()) - 'sent' - 'requests',
  '{"wakes": 0, "alerts": 0, "local_expected": 0, "skipped": 1, "expired": 0}'::jsonb,
  'the dispatcher handles that revision (the tokenless Mac is recorded)');
select results_eq(format('select occurrence_rev, device_id, state from public.reminder_deliveries where reminder_id = %L',
    :'soon_rel'), format($$values (2, %L::uuid, 'skipped_no_token'::text)$$, :'dev'),
  'one delivery row for revision 2');
select tests.act_as('rf_a');
select pg_temp.report(:'dev', :'soon', jsonb_build_object('ends_at', date_trunc('second', now()) + interval '10 minutes',
  'status', 'closing'), 4) ->> 'status' as m2 \gset
select tests.act_as_postgres();
select is(:'m2'::text, 'applied', 'a report with an end 17 min earlier applied');
select results_eq(format('select * from pg_temp.rem(%L)', :'soon_rel'),
  $$values (date_trunc('second', now()) - interval '20 minutes', 3, 3)$$,
  'fire_at 20 min ago is past the window: the new revision is marked dispatched');

select * from finish();
rollback;
