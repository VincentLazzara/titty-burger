-- pg_cron schedules (WP-0.5d, docs/dev-plan/03 pg_cron). Times are UTC. Each entry is its own cron job and a
-- top-level CALL or SELECT, because a procedure can COMMIT only when no transaction block surrounds the CALL.
-- dispatch_due_reminders is a stub until WP-3.4. schedule_mirror queues the nightly mirror job; its handler
-- arrives in WP-5.3.

-- WP-3.4 replaces the body (docs/dev-plan/04). Same shape as the sweeps in 0009: no SET clause.
create procedure app_private.dispatch_due_reminders(p_now timestamptz default now(), p_commit boolean default true)
language plpgsql
as $$
begin
  null;
end;
$$;

-- One mirror job per UTC day on queue maintenance. Returns the job id, or null when today's job exists.
create function app_private.schedule_mirror(p_now timestamptz default now()) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into app_private.jobs (kind, input_key, state)
  values ('mirror', 'mirror:' || to_char(p_now at time zone 'UTC', 'YYYY-MM-DD'), 'waiting_for_input')
  on conflict (kind, input_key) where item_id is null do nothing
  returning id into v_id;
  if v_id is not null then
    perform app_private.job_open(v_id);
  end if;
  return v_id;
end;
$$;

revoke all on procedure app_private.dispatch_due_reminders(timestamptz, boolean)
  from public, anon, authenticated, service_role;
revoke all on function app_private.schedule_mirror(timestamptz) from public, anon, authenticated, service_role;

-- cron.schedule with a job name replaces an entry of the same name, so a reset applies this file again cleanly.
select cron.schedule('saver-dispatch-due-reminders', '* * * * *',
  'call app_private.dispatch_due_reminders(now())');
select cron.schedule('saver-expire-waiting-jobs', '*/10 * * * *', 'call app_private.expire_waiting_jobs(now())');
select cron.schedule('saver-sweep-trash', '0 3 * * *', 'call app_private.sweep_trash(now())');
select cron.schedule('saver-compact-change-log', '0 3 * * *', 'call app_private.compact_change_log(now())');
select cron.schedule('saver-prune-receipts', '0 3 * * *', 'call app_private.prune_receipts(now())');
select cron.schedule('saver-storage-gc', '0 3 * * *', 'select app_private.schedule_storage_gc(now())');
select cron.schedule('saver-schedule-mirror', '0 3 * * *', 'select app_private.schedule_mirror(now())');
