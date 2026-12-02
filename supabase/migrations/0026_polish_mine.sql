-- Cut-outs in the browser (WP-10.18, ADR-0014): the web library works the user's own polish jobs. The server
-- worker keeps working the same queue; one pipeline, two kinds of worker.
--
-- polish_claim_mine({protocol_version, vt_seconds}) -> {status: claimed | none, job, upgrade_required, server_time}
--   job: {job_id, claim_token, kind, item_id, input_key, params, attempts, inputs} (as job_claim hands it).
--   Takes one of the caller's polish jobs whose queue message is visible: queued (after its backoff), or running
--   with a lapsed lease (the worker or browser that held it stopped). Newest first, so what the user just saved is
--   cut out first. The message is hidden for vt_seconds (30 to 1800, default 300), so the server worker skips the
--   job while the browser holds it, and takes it back if the browser stops. A reclaim at max_attempts fails the
--   job (dead letter), as job_claim does.
-- polish_heartbeat_mine({protocol_version, job_id, claim_token, vt_seconds}) -> job_heartbeat's reply.
-- polish_complete_mine({protocol_version, job_id, claim_token, input_key, asset: {id, sha256, bytes, mime, width,
--   height}}) -> job_complete's reply. One polished asset: the caller names only these fields; job_output sets
--   item_id, acquisition worker, state uploaded, job_id, bucket derived and path '{user_id}/{sha256}', and needs
--   the object there with that size (the browser uploads it under its own prefix: 0003 saver_objects_insert_own).
--   role, bucket and storage_path may be sent only as polished, derived and '{user_id}/{sha256}'; any other field
--   is invalid. id is optional (the server mints one) and must not be an asset already: job_output upserts as
--   actor worker, which may write every column, so an existing id would rewrite that row (a cover's role, bucket
--   and path, orphaning its object, or another item's asset moved onto this item). The check holds the user's
--   lock, as every asset write does. A repeated completion after done still answers done (job_complete).
-- polish_fail_mine({protocol_version, job_id, claim_token, error, retryable, release}) -> job_fail's reply, or
--   with release true {status: released | superseded | cancelled | invalid, server_time}: the browser stopped
--   (the user paused cut-outs or left), so the holder hands the claim back. The job is queued again with its
--   message visible at once and the claim's attempt not counted, so stopping never brings a job nearer its dead
--   letter. error and retryable (still a boolean if sent) are ignored then. A crash sends nothing: the lease
--   lapses and the attempt counts.
--
-- The three take only the caller's own polish jobs: any other job_id answers {status: invalid}, the same as a job
-- that does not exist. The user id is auth.uid(); nothing reads it from the payload. Lock order as in 0010: user,
-- then job row, then its message (taken with SKIP LOCKED, so a server job_claim holding it is never waited on).
--
-- acquisition stays `worker` (ADR-0014): storage_gc_done fails and requeues lost `worker` outputs (0011), which is
-- right for a browser cut-out too, and no client has to learn a new value.

create function app_private.polish_mine_gate(p jsonb, p_uid uuid) returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_id uuid := app_private.try_uuid(p ->> 'job_id');
begin
  if v_id is null or not exists (
      select 1 from app_private.jobs j where j.id = v_id and j.user_id = p_uid and j.kind = 'polish') then
    return jsonb_build_object('status', 'invalid', 'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  return null;
end;
$$;

create function public.polish_claim_mine(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_gate jsonb;
  v_vt int;
  v_job app_private.jobs;
  v_failed boolean := false;
  v_out jsonb;
begin
  perform app_private.require_object(p);
  v_gate := app_private.protocol_check(p);
  if v_gate is not null then
    return v_gate;
  end if;
  v_vt := least(greatest(coalesce(app_private.int_param(p, 'vt_seconds'), 300), 30), 1800);
  perform app_private.lock_user(v_uid);

  for v_job in
    select j.* from app_private.jobs j
    where j.user_id = v_uid and j.kind = 'polish' and j.state in ('queued', 'running') and j.msg_id is not null
      and exists (select 1 from pgmq.q_polish m where m.msg_id = j.msg_id and m.vt <= clock_timestamp())
    order by j.created_at desc, j.id desc
    for update of j skip locked
  loop
    perform 1 from pgmq.q_polish m where m.msg_id = v_job.msg_id and m.vt <= clock_timestamp()
    for update skip locked;
    continue when not found;
    if v_job.attempts >= v_job.max_attempts then
      update app_private.jobs j set state = 'failed', claim_token = null,
        last_error = 'The worker stopped before the job finished.', updated_at = now()
      where j.id = v_job.id returning * into v_job;
      perform pgmq.archive('polish', v_job.msg_id);
      perform app_private.job_sync_item(v_job);
      v_failed := true;
      continue;
    end if;
    update app_private.jobs j set state = 'running', claim_token = gen_random_uuid(), attempts = j.attempts + 1,
      claimed_at = now(), heartbeat_at = now(), next_attempt_at = null, updated_at = now()
    where j.id = v_job.id returning * into v_job;
    perform pgmq.set_vt('polish', v_job.msg_id, v_vt);
    v_out := jsonb_build_object('job_id', v_job.id, 'claim_token', v_job.claim_token, 'kind', v_job.kind,
      'item_id', v_job.item_id, 'input_key', v_job.input_key, 'params', coalesce(v_job.params, '{}'::jsonb),
      'attempts', v_job.attempts, 'inputs', app_private.job_inputs(v_job));
    exit;
  end loop;

  if v_failed then
    perform app_private.broadcast_latest(v_uid);
  end if;
  return jsonb_build_object('status', case when v_out is null then 'none' else 'claimed' end, 'job', v_out,
    'upgrade_required', false, 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

create function public.polish_heartbeat_mine(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_gate jsonb;
begin
  perform app_private.require_object(p);
  v_gate := coalesce(app_private.protocol_check(p), app_private.polish_mine_gate(p, v_uid));
  if v_gate is not null then
    return v_gate;
  end if;
  return public.job_heartbeat(jsonb_build_object('job_id', p -> 'job_id', 'claim_token', p -> 'claim_token',
    'vt_seconds', least(greatest(coalesce(app_private.int_param(p, 'vt_seconds'), 300), 30), 1800)));
end;
$$;

create function public.polish_complete_mine(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_gate jsonb;
  v_asset jsonb := p -> 'asset';
  v_path text;
  v_id uuid;
  v_job app_private.jobs;
  v_fields jsonb;
  v_invalid jsonb;
begin
  perform app_private.require_object(p);
  v_gate := coalesce(app_private.protocol_check(p), app_private.polish_mine_gate(p, v_uid));
  if v_gate is not null then
    return v_gate;
  end if;
  v_path := v_uid || '/' || (v_asset ->> 'sha256');
  if jsonb_typeof(v_asset) is distinct from 'object' then
    v_invalid := jsonb_build_object('field', 'asset', 'detail', 'asset must be an object');
  elsif exists (select 1 from jsonb_object_keys(v_asset) k
                where k not in ('id', 'sha256', 'bytes', 'mime', 'width', 'height', 'role', 'bucket', 'storage_path')) then
    v_invalid := jsonb_build_object('field', 'asset',
      'detail', 'asset has only id, sha256, bytes, mime, width, height, role, bucket and storage_path');
  elsif coalesce(v_asset ->> 'sha256', '') !~ '^[0-9a-f]{64}$' then
    v_invalid := jsonb_build_object('field', 'sha256', 'detail', 'sha256 must be 64 lower-case hex digits');
  elsif coalesce(v_asset ->> 'mime', '') not in ('image/webp', 'image/png') then
    v_invalid := jsonb_build_object('field', 'mime', 'detail', 'a cut-out is image/webp or image/png');
  elsif app_private.int_param(v_asset, 'bytes') is null or app_private.int_param(v_asset, 'bytes') <= 0 then
    v_invalid := jsonb_build_object('field', 'bytes', 'detail', 'bytes must be a positive integer');
  elsif coalesce(app_private.int_param(v_asset, 'width'), 0) not between 1 and 8192
        or coalesce(app_private.int_param(v_asset, 'height'), 0) not between 1 and 8192 then
    v_invalid := jsonb_build_object('field', 'width', 'detail', 'width and height must be 1 to 8192');
  elsif v_asset ? 'role' and v_asset -> 'role' is distinct from '"polished"'::jsonb then
    v_invalid := jsonb_build_object('field', 'role', 'detail', 'a cut-out has role polished');
  elsif v_asset ? 'bucket' and v_asset -> 'bucket' is distinct from '"derived"'::jsonb then
    v_invalid := jsonb_build_object('field', 'bucket', 'detail', 'a cut-out is in bucket derived');
  elsif v_asset ? 'storage_path' and v_asset -> 'storage_path' is distinct from to_jsonb(v_path) then
    v_invalid := jsonb_build_object('field', 'storage_path', 'detail', 'a cut-out is at {user_id}/{sha256}');
  elsif v_asset ? 'id' and app_private.try_uuid(v_asset ->> 'id') is null then
    v_invalid := jsonb_build_object('field', 'id', 'detail', 'id must be a uuid');
  end if;
  if v_invalid is null and v_asset ? 'id' then
    -- The user's lock first (0010 order: user, then the job row in job_gate), so no asset write races the check.
    perform app_private.lock_user(v_uid);
    select * into v_job from app_private.jobs j where j.id = (p ->> 'job_id')::uuid;
    -- Only a call job_complete would apply is checked: a stale claim or another input_key stays superseded, a
    -- repeat after done stays done.
    if v_job.state = 'running' and v_job.claim_token = app_private.try_uuid(p ->> 'claim_token')
       and v_job.input_key is not distinct from p ->> 'input_key'
       and exists (select 1 from public.assets a where a.id = (v_asset ->> 'id')::uuid) then
      v_invalid := jsonb_build_object('field', 'id', 'detail', 'id is an asset already');
    end if;
  end if;
  if v_invalid is not null then
    return jsonb_build_object('status', 'invalid', 'error', v_invalid,
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  v_id := coalesce(app_private.try_uuid(v_asset ->> 'id'), app_private.uuid_v7());
  v_fields := jsonb_build_object('role', 'polished', 'mime', v_asset ->> 'mime',
    'bytes', app_private.int_param(v_asset, 'bytes'), 'sha256', v_asset ->> 'sha256',
    'width', app_private.int_param(v_asset, 'width'), 'height', app_private.int_param(v_asset, 'height'));
  return public.job_complete(jsonb_build_object('job_id', p -> 'job_id', 'claim_token', p -> 'claim_token',
    'input_key', p -> 'input_key',
    'outputs', jsonb_build_array(jsonb_build_object('entity', 'assets', 'id', v_id, 'fields', v_fields))));
end;
$$;

create function public.polish_fail_mine(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_gate jsonb;
  v_status text;
  v_job app_private.jobs;
begin
  perform app_private.require_object(p);
  if p ? 'outcome' then
    raise exception 'a polish job has no outcome' using errcode = '22023';
  end if;
  if p -> 'release' is not null and jsonb_typeof(p -> 'release') not in ('boolean', 'null') then
    raise exception 'release must be a boolean' using errcode = '22023';
  end if;
  if p -> 'retryable' is not null and jsonb_typeof(p -> 'retryable') not in ('boolean', 'null') then
    raise exception 'retryable must be a boolean' using errcode = '22023';
  end if;
  v_gate := coalesce(app_private.protocol_check(p), app_private.polish_mine_gate(p, v_uid));
  if v_gate is not null then
    return v_gate;
  end if;
  if coalesce((p ->> 'release')::boolean, false) then
    v_status := app_private.job_gate(jsonb_build_object('job_id', p -> 'job_id', 'claim_token', p -> 'claim_token'),
      true);
    if v_status is null then
      update app_private.jobs j set state = 'queued', claim_token = null, attempts = greatest(j.attempts - 1, 0),
        next_attempt_at = null, updated_at = now()
      where j.id = (p ->> 'job_id')::uuid returning * into v_job;
      perform pgmq.set_vt('polish', v_job.msg_id, 0);
    end if;
    return jsonb_build_object('status', coalesce(v_status, 'released'),
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  return public.job_fail(jsonb_build_object('job_id', p -> 'job_id', 'claim_token', p -> 'claim_token',
    'error', left(coalesce(p ->> 'error', 'The cut-out failed.'), 500),
    'retryable', coalesce(p -> 'retryable', 'false'::jsonb)));
end;
$$;

revoke all on function app_private.polish_mine_gate(jsonb, uuid) from public, anon, authenticated, service_role;
revoke all on function public.polish_claim_mine(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.polish_heartbeat_mine(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.polish_complete_mine(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.polish_fail_mine(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.polish_claim_mine(jsonb) to authenticated;
grant execute on function public.polish_heartbeat_mine(jsonb) to authenticated;
grant execute on function public.polish_complete_mine(jsonb) to authenticated;
grant execute on function public.polish_fail_mine(jsonb) to authenticated;
