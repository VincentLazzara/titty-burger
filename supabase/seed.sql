-- Local stack only: `supabase start` and `supabase db reset` apply this file after the
-- migrations. The hosted project never runs it.

-- pgTAP stays installed. If `supabase test db` installs it, the CLI drops it at the end of the
-- run, which breaks other runs on the shared local stack.
create extension if not exists pgtap with schema extensions;

-- ---------------------------------------------------------------------------------------------
-- Test-only RPCs for the scenario drivers (WP-0.5e, docs/dev-plan/02 "Scenario fixtures").
-- Granted to service_role only. They follow 02 §1 like every other RPC.
-- ---------------------------------------------------------------------------------------------

-- p ->> 'now': an ISO 8601 timestamp, a relative time '[+-]<n>(s|m|h|d)' added to now(), or absent (now()).
create or replace function app_private.test_now(p jsonb) returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
declare
  v_raw text := p ->> 'now';
  v_m text[];
begin
  if v_raw is null then
    return now();
  end if;
  v_m := regexp_match(v_raw, '^([+-])([0-9]+)([smhd])$');
  if v_m is not null then
    return now() + (v_m[1] || v_m[2] || ' ' || case v_m[3] when 's' then 'seconds' when 'm' then 'minutes'
      when 'h' then 'hours' else 'days' end)::interval;
  end if;
  begin
    return v_raw::timestamptz;
  exception when others then
    raise exception 'now must be an ISO 8601 timestamp or [+-]<n>(s|m|h|d)' using errcode = '22023';
  end;
end;
$$;

-- test_run_cron({name, now, users}) -> {status: ok, name, now, job_id, server_time}
-- Runs one pg_cron function at time now inside the request's transaction (02 §1). With users (an array of
-- user ids), the sweeps sweep_trash, compact_change_log, prune_receipts and expire_waiting_jobs, and
-- dispatch_due_reminders (WP-3.4), archive_auctions and prune_archived_lots (WP-6.1) and enqueue_ai_titles (WP-10.38), run their per-user function for those users only, so a test does not touch
-- other users on the shared stack. Without
-- users, the procedure runs for every user with p_commit => false. schedule_storage_gc and schedule_mirror
-- have no user: job_id is the job they queued, null when today's job exists.
create or replace function public.test_run_cron(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_name text;
  v_now timestamptz;
  v_job uuid;
  v_user uuid;
begin
  perform app_private.require_object(p);
  v_name := p ->> 'name';
  v_now := app_private.test_now(p);
  if p -> 'users' is not null and p -> 'users' <> 'null'::jsonb then
    if jsonb_typeof(p -> 'users') <> 'array' then
      raise exception 'users must be an array of user ids' using errcode = '22023';
    end if;
    if v_name not in ('sweep_trash', 'compact_change_log', 'prune_receipts', 'expire_waiting_jobs',
                      'dispatch_due_reminders', 'archive_auctions', 'prune_archived_lots',
                      'enqueue_ai_titles') then
      raise exception '% has no per-user function', v_name using errcode = '22023';
    end if;
    for v_user in select app_private.try_uuid(u) from jsonb_array_elements_text(p -> 'users') u order by 1 loop
      if v_user is null then
        raise exception 'users must be an array of user ids' using errcode = '22023';
      end if;
      execute format('select app_private.%I($1, $2)', v_name || '_user') using v_user, v_now;
    end loop;
    return jsonb_build_object('status', 'ok', 'name', v_name, 'now', app_private.iso_utc(v_now), 'job_id', null,
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  case v_name
    when 'sweep_trash' then call app_private.sweep_trash(v_now, false);
    when 'compact_change_log' then call app_private.compact_change_log(v_now, false);
    when 'prune_receipts' then call app_private.prune_receipts(v_now, false);
    when 'expire_waiting_jobs' then call app_private.expire_waiting_jobs(v_now, false);
    when 'dispatch_due_reminders' then call app_private.dispatch_due_reminders(v_now, false);
    when 'archive_auctions' then call app_private.archive_auctions(v_now, false);  -- WP-6.1
    when 'prune_archived_lots' then call app_private.prune_archived_lots(v_now, false);
    when 'enqueue_ai_titles' then perform app_private.enqueue_ai_titles(v_now, 200);  -- WP-10.38
    when 'schedule_storage_gc' then v_job := app_private.schedule_storage_gc(v_now);
    when 'schedule_mirror' then v_job := app_private.schedule_mirror(v_now);
    else
      raise exception 'unknown cron function %', v_name using errcode = '22023';
  end case;
  return jsonb_build_object('status', 'ok', 'name', v_name, 'now', app_private.iso_utc(v_now), 'job_id', v_job,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- test_jobs({item_id, kind}) -> {jobs: [{job_id, kind, state, attempts, max_attempts, input_key, input_asset_id,
--   last_error, created_at}], server_time}
-- The jobs of one item (all kinds, or only kind), oldest first. app_private.jobs is not exposed through
-- PostgREST, so drivers read job states here.
create or replace function public.test_jobs(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_item uuid;
begin
  perform app_private.require_object(p);
  v_item := app_private.try_uuid(p ->> 'item_id');
  if v_item is null then
    raise exception 'item_id must be a uuid' using errcode = '22023';
  end if;
  return jsonb_build_object('jobs', (
    select coalesce(jsonb_agg(jsonb_build_object('job_id', j.id, 'kind', j.kind, 'state', j.state,
             'attempts', j.attempts, 'max_attempts', j.max_attempts, 'input_key', j.input_key,
             'input_asset_id', j.input_asset_id, 'last_error', j.last_error,
             'created_at', app_private.iso_utc(j.created_at)) order by j.created_at, j.id), '[]')
    from app_private.jobs j
    where j.item_id = v_item and (p ->> 'kind' is null or j.kind = p ->> 'kind')),
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- test_release_claim({job_id, claim_token}) -> {status: released | superseded, server_time}
-- Undoes a job_claim: the job is queued again with its attempts before the claim, and its message is
-- visible at once. A scenario driver claims from shared queues; it releases the jobs of users that are not
-- in its scenario, so other test runs on the shared stack keep their jobs.
create or replace function public.test_release_claim(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_job app_private.jobs;
begin
  perform app_private.require_object(p);
  update app_private.jobs j set state = 'queued', attempts = greatest(j.attempts - 1, 0), claim_token = null,
    claimed_at = null, heartbeat_at = null, updated_at = now()
  where j.id = app_private.try_uuid(p ->> 'job_id') and j.state = 'running'
    and j.claim_token = app_private.try_uuid(p ->> 'claim_token')
  returning * into v_job;
  if v_job.id is null then
    return jsonb_build_object('status', 'superseded', 'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  perform pgmq.set_vt(app_private.job_queue(v_job.kind), v_job.msg_id, 0);
  return jsonb_build_object('status', 'released', 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

revoke all on function app_private.test_now(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.test_run_cron(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.test_jobs(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.test_release_claim(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.test_run_cron(jsonb) to service_role;
grant execute on function public.test_jobs(jsonb) to service_role;
grant execute on function public.test_release_claim(jsonb) to service_role;
