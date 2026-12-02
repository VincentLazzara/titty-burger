-- AI titles (WP-10.38, ADR-0019, feedback 2026-11-08 batch 3 B5): a short human title for each saved image,
-- snip, product and auction item, read from its picture and text by claude-haiku-5-5, with sizes and similar
-- facts moved into structured metadata. The original text is never changed or lost.
--
-- Data: item_attributes (one row per item, already synced since protocol 2) gains server-written columns
--   ai_title, ai_facts, ai_basis (items.title when it was named), ai_model, ai_named_at. They are not in the
--   entity spec, so clients cannot write them (forbidden_field); old clients ignore them. items.title is never
--   written. Undo is the user's own map key user_overrides.ai_title = false (LWW like every override). A title
--   the user typed wins because clients show ai_title only while items.title still equals ai_basis.
-- Jobs: kind title, queue title, input_key 'title:v1': one job, so one model call, per item. No apply_change side
--   effect opens them: the sweep enqueue_ai_titles (cron saver-ai-titles, every minute) opens a job for each live
--   item of those types saved since ai_title_settings.since and at least 30 s ago (its assets have time to
--   arrive), 200 per run, and reopens a cancelled job of an item restored from Trash. Trash cancels (jobs_cancel).
--   ai_titles_backfill opens jobs for older items, newest first, at most `limit` per call (resumable).
-- Claim: job_claim accepts queue title. A title job is deferred, with no attempt counted, while its item's image
--   asset is still uploading (2 min, for a day), while an image or snip has no image asset yet (1 min, for 10 min
--   after the save), and until the next UTC day when its user has had ai_title_daily_cap titles today or the
--   month's assistant spend has reached assistant_cap_usd. job_inputs hands over {item, product, image}: the
--   newest uploaded thumbnail (<= 512 px, 02 §assets), else an uploaded original or screenshot of at most 4 MiB.
-- Results: ai_title_complete logs the call (assistant_calls, mode title) and completes the job with one
--   item_attributes output; job_output lets a title job write only ai_title, ai_facts, ai_basis and ai_model (it
--   sets ai_named_at). ai_title_fail logs the call when it cost tokens and calls job_fail (retries with backoff).
-- Dispatch: ai_titles_tick runs the sweep and, when a title message is visible, POSTs {} to the Edge Function
--   assistant-title through pg_net with the shared-secret header; URL and secret come from Vault (ai_titles_url,
--   ai_titles_secret). Without them nothing is posted (the local stack).

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------

alter table public.item_attributes
  add column ai_title text check (char_length(ai_title) between 1 and 80),
  add column ai_facts jsonb check (jsonb_typeof(ai_facts) = 'object' and pg_column_size(ai_facts) <= 4096),
  add column ai_basis text check (char_length(ai_basis) <= 2000),
  add column ai_model text check (char_length(ai_model) <= 64),
  add column ai_named_at timestamptz;

-- Swapped NOT VALID, then validated: the check scans the table without blocking writes meanwhile.
alter table public.assistant_calls drop constraint assistant_calls_mode_check;
alter table public.assistant_calls add constraint assistant_calls_mode_check
  check (mode in ('tag', 'research', 'chat', 'title')) not valid;
alter table public.assistant_calls validate constraint assistant_calls_mode_check;

alter table app_private.jobs drop constraint jobs_kind_check;
alter table app_private.jobs add constraint jobs_kind_check check (kind in (
  'polish', 'archive', 'transcribe', 'purge_account', 'storage_gc', 'mirror', 'title')) not valid;
alter table app_private.jobs validate constraint jobs_kind_check;

-- since: items saved from then on are titled by the sweep; older ones by ai_titles_backfill.
create table app_private.ai_title_settings (
  id boolean primary key default true check (id),
  since timestamptz not null default now()
);
insert into app_private.ai_title_settings default values;
alter table app_private.ai_title_settings enable row level security;
revoke all on table app_private.ai_title_settings from public, anon, authenticated, service_role;

create index items_ai_title_idx on public.items (created_at desc)
  where type in ('image', 'snip', 'product', 'auction') and deleted_at is null;

select pgmq.create('title');

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------

create or replace function app_private.job_queue(p_kind text) returns text
language sql
immutable
set search_path = ''
as $$
  select case when p_kind in ('polish', 'archive', 'transcribe', 'title') then p_kind else 'maintenance' end
$$;

create function app_private.ai_title_types() returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['image', 'snip', 'product', 'auction']
$$;

-- Titles a user gets per UTC day.
create function app_private.ai_title_daily_cap(p_uid uuid) returns int
language sql
stable
set search_path = ''
as $$
  select 500
$$;

-- Titles have a monthly budget of their own (USD), apart from research and chat (assistant_cap_usd).
create function app_private.ai_title_cap_usd(p_uid uuid) returns numeric
language sql
stable
set search_path = ''
as $$
  select 5.00::numeric
$$;

-- This calendar month's (UTC) title spend.
create function app_private.ai_title_month_usd(p_uid uuid, p_now timestamptz) returns numeric
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(c.cost_usd), 0) from public.assistant_calls c
  where c.user_id = p_uid and c.mode = 'title'
    and c.at >= date_trunc('month', p_now at time zone 'UTC') at time zone 'UTC'
$$;

-- 0018's monthly assistant spend, without title calls: they have their own cap.
create or replace function app_private.assistant_month_usd(p_uid uuid, p_now timestamptz) returns numeric
language sql
stable
set search_path = ''
as $$
  select coalesce(sum(c.cost_usd), 0) from public.assistant_calls c
  where c.user_id = p_uid and c.mode <> 'title'
    and c.at >= date_trunc('month', p_now at time zone 'UTC') at time zone 'UTC'
$$;

-- The user has had the day's titles or the month's title budget: nothing more is named until the next UTC day.
create function app_private.ai_title_capped(p_uid uuid, p_now timestamptz) returns boolean
language sql
stable
set search_path = ''
as $$
  select (select count(*) from public.assistant_calls c
          where c.user_id = p_uid and c.mode = 'title'
            and c.at >= date_trunc('day', p_now at time zone 'UTC') at time zone 'UTC') >= app_private.ai_title_daily_cap(p_uid)
      or app_private.ai_title_month_usd(p_uid, p_now) >= app_private.ai_title_cap_usd(p_uid)
$$;

-- The title as the model sees it and as ai_basis keeps it: trimmed, at most 500 characters, trimmed again.
-- Clients compare titles the same way (web/src/core/ai_title.ts basisOf).
create function app_private.ai_title_basis(p_title text) returns text
language sql
immutable
set search_path = ''
as $$
  select nullif(btrim(left(btrim(p_title), 500)), '')
$$;

-- The image a title job sends: the newest uploaded thumbnail, else the newest uploaded original or screenshot of
-- at most 4 MiB. Null when there is none.
create function app_private.ai_title_image(p_item_id uuid) returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('asset_id', a.id, 'role', a.role, 'bucket', a.bucket, 'path', a.storage_path,
    'mime', a.mime, 'bytes', a.bytes)
  from public.assets a
  where a.item_id = p_item_id and a.deleted_at is null and a.state = 'uploaded'
    and a.mime in ('image/jpeg', 'image/png', 'image/webp', 'image/gif')
    and (a.role = 'thumbnail' or (a.role in ('original', 'screenshot') and a.bytes <= 4194304))
  order by a.role = 'thumbnail' desc, a.created_at desc, a.id desc
  limit 1
$$;

-- Seconds to hide a title job's message instead of claiming it (no attempt counts), or null to claim it.
create function app_private.ai_title_defer(p_job app_private.jobs, p_now timestamptz) returns int
language plpgsql
stable
set search_path = ''
as $$
declare
  v_item record;
  v_next_day timestamptz := date_trunc('day', p_now at time zone 'UTC') at time zone 'UTC' + interval '1 day';
begin
  if app_private.ai_title_capped(p_job.user_id, p_now) then
    return greatest(60, ceil(extract(epoch from v_next_day - p_now))::int + 60);
  end if;
  select i.type, i.created_at into v_item from public.items i where i.id = p_job.item_id;
  if p_job.created_at > p_now - interval '1 day' and exists (
      select 1 from public.assets a
      where a.item_id = p_job.item_id and a.deleted_at is null and a.state = 'pending_upload'
        and a.role in ('thumbnail', 'original', 'screenshot')) then
    return 120;
  end if;
  if v_item.type in ('image', 'snip') and v_item.created_at > p_now - interval '10 minutes' and not exists (
      select 1 from public.assets a
      where a.item_id = p_job.item_id and a.deleted_at is null and a.role in ('thumbnail', 'original', 'screenshot'))
  then
    return 60;
  end if;
  return null;
end;
$$;

-- Opens the item's title job: creates it, or reopens it when it was cancelled. Returns true when it opened one.
create function app_private.ai_title_ensure(p_uid uuid, p_item_id uuid) returns boolean
language plpgsql
set search_path = ''
as $$
declare
  v_job app_private.jobs;
begin
  insert into app_private.jobs (user_id, kind, item_id, input_key, params, state)
  values (p_uid, 'title', p_item_id, 'title:v1', '{}', 'waiting_for_input')
  on conflict (item_id, kind, input_key) do nothing
  returning * into v_job;
  if v_job.id is null then
    select * into v_job from app_private.jobs j
    where j.item_id = p_item_id and j.kind = 'title' and j.input_key = 'title:v1' for update;
    if v_job.state <> 'cancelled' then
      return false;
    end if;
  end if;
  perform app_private.job_open(v_job.id);
  return true;
end;
$$;

-- The sweep: opens title jobs for live items saved since ai_title_settings.since and at least 30 s before p_now
-- that have no live title job, newest first, at most p_limit. p_uid limits it to one user (tests).
create function app_private.enqueue_ai_titles(p_now timestamptz default now(), p_limit int default 200,
  p_uid uuid default null) returns int
language plpgsql
set search_path = ''
as $$
declare
  v_item record;
  v_count int := 0;
begin
  for v_item in
    select i.user_id, i.id from public.items i, app_private.ai_title_settings s
    where i.type = any(app_private.ai_title_types()) and i.deleted_at is null and i.purged_at is null
      and i.created_at >= s.since and i.created_at <= p_now - interval '30 seconds'
      and (p_uid is null or i.user_id = p_uid)
      and not exists (select 1 from app_private.jobs j
                      where j.item_id = i.id and j.kind = 'title' and j.state <> 'cancelled')
      and not exists (select 1 from app_private.account_deletions d where d.user_id = i.user_id)
      and not app_private.ai_title_capped(i.user_id, p_now)
    order by i.created_at desc, i.id
    limit greatest(p_limit, 0)
  loop
    if app_private.ai_title_ensure(v_item.user_id, v_item.id) then
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end;
$$;

-- The sweep for one user (test_run_cron's per-user form).
create function app_private.enqueue_ai_titles_user(p_uid uuid, p_now timestamptz) returns int
language sql
set search_path = ''
as $$
  select app_private.enqueue_ai_titles(p_now, 200, p_uid)
$$;

-- Every minute: the sweep, then one POST to assistant-title when a title message is visible. Returns the pg_net
-- request id, or null when nothing was posted (nothing due, or no URL or secret in Vault).
create function app_private.ai_titles_tick(p_now timestamptz default now()) returns bigint
language plpgsql
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  perform app_private.enqueue_ai_titles(p_now, 200);
  if not exists (select 1 from pgmq.q_title q where q.vt <= p_now) then
    return null;
  end if;
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'ai_titles_url';
  select s.decrypted_secret into v_secret from vault.decrypted_secrets s where s.name = 'ai_titles_secret';
  if v_url is null or v_secret is null then
    raise log 'ai_titles_tick: ai_titles_url or ai_titles_secret is not in Vault; nothing sent';
    return null;
  end if;
  return net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-ai-titles-secret', v_secret),
    timeout_milliseconds := 60000);
end;
$$;

-- One assistant_calls row for a title call (actor system). The caller holds the user's lock.
create function app_private.ai_title_log(p_job app_private.jobs, p jsonb) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_usage jsonb := coalesce(p -> 'usage', '{}');
  v_id uuid := app_private.uuid_v7();
  v_res jsonb;
begin
  if jsonb_typeof(v_usage) <> 'object' then
    raise exception 'usage must be an object' using errcode = '22023';
  end if;
  v_res := app_private.apply_change(p_job.user_id, 'assistant_calls', v_id, 'upsert', jsonb_build_object('fields',
    jsonb_build_object('mode', 'title', 'model', coalesce(p ->> 'model', 'claude-haiku-5-5'),
      'input_tokens', greatest(coalesce(app_private.int_param(v_usage, 'input_tokens'), 0), 0),
      'output_tokens', greatest(coalesce(app_private.int_param(v_usage, 'output_tokens'), 0), 0),
      'cost_usd', greatest(coalesce((v_usage ->> 'cost_usd')::numeric, 0), 0),
      'target_kind', 'item', 'target_id', p_job.item_id, 'at', to_jsonb(now()))), 'system');
  if v_res ->> 'status' <> 'applied' then
    raise exception 'ai_title_log: call not logged: %', v_res;
  end if;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Job functions of 0010, redefined with the title kind
-- ---------------------------------------------------------------------------------------------

create or replace function app_private.job_inputs(p_job app_private.jobs) returns jsonb
language sql
stable
set search_path = ''
as $$
  select case when p_job.kind = 'title' then (
    select jsonb_strip_nulls(jsonb_build_object(
      'item', jsonb_build_object('type', i.type, 'title', app_private.ai_title_basis(i.title),
        'source_title', app_private.ai_title_basis(i.source_title),
        'source_domain', i.source_domain, 'source_site_name', i.source_site_name,
        'source_description', left(i.source_description, 1000), 'note', left(i.body_md, 1000)),
      'product', (select jsonb_strip_nulls(jsonb_build_object('shop', d.shop, 'category', d.category,
                    'variant', d.variant, 'condition', d.condition))
                  from public.product_details d where d.id = i.id),
      'image', app_private.ai_title_image(i.id)))
    from public.items i where i.id = p_job.item_id)
  else jsonb_strip_nulls(jsonb_build_object(
    'assets', (select jsonb_agg(jsonb_build_object('asset_id', a.id, 'role', a.role, 'bucket', a.bucket,
                 'path', a.storage_path, 'mime', a.mime, 'bytes', a.bytes, 'sha256', a.sha256))
               from public.assets a where a.id = p_job.input_asset_id),
    'source_url', case when p_job.kind in ('archive', 'transcribe') then
      (select i.source_url from public.items i where i.id = p_job.item_id) end,
    'user_id', case when p_job.kind = 'purge_account' then p_job.user_id end))
  end
$$;

-- 0010's job_output, plus: a title job writes one item_attributes row (its item) with only ai_title, ai_facts,
-- ai_basis and ai_model; ai_named_at is set here. Never attributes or user_overrides (TEST-22).
create or replace function app_private.job_output(p_job app_private.jobs, p_out jsonb) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_entity text := p_out ->> 'entity';
  v_fields jsonb := coalesce(p_out -> 'fields', '{}');
  v_details text := case p_job.kind
    when 'polish' then 'product_details' when 'archive' then 'reading_content' when 'transcribe' then 'transcripts'
    when 'title' then 'item_attributes' end;
  v_roles text[] := case p_job.kind
    when 'polish' then array['polished'] when 'archive' then array['article_html', 'article_image']
    when 'transcribe' then array['transcript'] else '{}' end;
  v_id uuid := p_job.item_id;
  v_size text;
  v_key text;
begin
  if jsonb_typeof(v_fields) <> 'object' then
    return jsonb_build_object('status', 'invalid', 'detail', 'fields must be an object');
  end if;
  if p_job.kind = 'title' then
    if v_entity is distinct from 'item_attributes' or coalesce(app_private.try_uuid(p_out ->> 'id'), v_id) <> v_id then
      return jsonb_build_object('status', 'invalid', 'detail', 'a title job writes its item''s item_attributes');
    end if;
    for v_key in select jsonb_object_keys(v_fields) loop
      if v_key not in ('ai_title', 'ai_facts', 'ai_basis', 'ai_model') then
        return jsonb_build_object('status', 'invalid', 'field', v_key,
          'detail', 'a title job writes only ai_title, ai_facts, ai_basis and ai_model');
      end if;
    end loop;
    if jsonb_typeof(v_fields -> 'ai_title') is distinct from 'string'
       or char_length(btrim(v_fields ->> 'ai_title')) not between 1 and 80 then
      return jsonb_build_object('status', 'invalid', 'field', 'ai_title', 'detail', 'ai_title is 1 to 80 characters');
    end if;
    if v_fields ? 'ai_facts' and jsonb_typeof(v_fields -> 'ai_facts') not in ('object', 'null') then
      return jsonb_build_object('status', 'invalid', 'field', 'ai_facts', 'detail', 'ai_facts must be an object');
    end if;
    v_fields := v_fields || jsonb_build_object('ai_title', btrim(v_fields ->> 'ai_title'), 'ai_named_at', now());
    if v_fields ? 'ai_basis' then
      v_fields := v_fields || jsonb_build_object('ai_basis', app_private.ai_title_basis(v_fields ->> 'ai_basis'));
    end if;
    return app_private.apply_change(p_job.user_id, 'item_attributes', v_id, 'upsert',
      jsonb_build_object('fields', v_fields), 'worker');
  end if;
  if v_entity = 'assets' then
    if not coalesce(v_fields ->> 'role' = any(v_roles), false) then
      return jsonb_build_object('status', 'invalid', 'field', 'role',
        'detail', format('a %s job writes assets with role %s', p_job.kind, array_to_string(v_roles, ', ')));
    end if;
    v_id := coalesce(app_private.try_uuid(p_out ->> 'id'), app_private.uuid_v7());
    v_fields := v_fields || jsonb_build_object('item_id', p_job.item_id, 'acquisition', 'worker', 'state', 'uploaded',
      'job_id', p_job.id, 'bucket', 'derived', 'storage_path', p_job.user_id || '/' || (v_fields ->> 'sha256'),
      'origin_device_id', null);
    select o.metadata ->> 'size' into v_size from storage.objects o
    where o.bucket_id = 'derived' and o.name = v_fields ->> 'storage_path';
    if v_size is null or v_size is distinct from v_fields ->> 'bytes' then
      return jsonb_build_object('status', 'invalid', 'field', 'sha256',
        'detail', 'the object is missing or its size differs from bytes');
    end if;
  elsif v_entity is distinct from v_details then
    return jsonb_build_object('status', 'invalid', 'detail', format('a %s job cannot write %s', p_job.kind, v_entity));
  end if;
  return app_private.apply_change(p_job.user_id, v_entity, v_id, 'upsert', jsonb_build_object('fields', v_fields),
    'worker');
end;
$$;

-- 0010's job_claim, plus the title queue, its deferrals (ai_title_defer) and reading on past them.
create or replace function public.job_claim(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_queue text;
  v_vt int;
  v_max int;
  v_msg record;
  v_job_id uuid;
  v_job app_private.jobs;
  v_jobs jsonb := '[]';
  v_users uuid[] := '{}';
  v_user uuid;
  v_defer int;
  v_claimed int := 0;
  v_read int;
  v_round int := 0;
begin
  perform app_private.require_object(p);
  v_queue := p ->> 'queue';
  if v_queue is null or v_queue not in ('polish', 'archive', 'transcribe', 'maintenance', 'title') then
    raise exception 'queue is polish, archive, transcribe, maintenance or title' using errcode = '22023';
  end if;
  v_vt := least(greatest(coalesce(app_private.int_param(p, 'vt_seconds'), 600), 10), 43200);
  v_max := least(greatest(coalesce(app_private.int_param(p, 'max'), 1), 1), 50);

  -- The title queue defers messages (ai_title_defer) without claiming them. It reads on past them, at most 25
  -- reads, until v_max jobs are claimed or nothing more is visible, so deferred messages never block newer ready
  -- ones (pgmq reads in msg_id order). Every other queue reads once, as in 0010.
  loop
    v_round := v_round + 1;
    v_read := 0;
    for v_msg in select * from pgmq.read(v_queue, v_vt, v_max - v_claimed) loop
      v_read := v_read + 1;
      v_job_id := app_private.try_uuid(v_msg.message ->> 'job_id');
      select * into v_job from app_private.jobs j where j.id = v_job_id for update skip locked;
      if not found then
        if exists (select 1 from app_private.jobs j where j.id = v_job_id) then
          perform pgmq.set_vt(v_queue, v_msg.msg_id, 5);  -- busy: try again soon
        else
          perform pgmq.delete(v_queue, v_msg.msg_id);
        end if;
        continue;
      end if;
      if v_job.msg_id is distinct from v_msg.msg_id or v_job.state not in ('queued', 'running') then
        perform pgmq.delete(v_queue, v_msg.msg_id);
        continue;
      end if;
      if v_job.kind = 'title' then
        v_defer := app_private.ai_title_defer(v_job, now());
        if v_defer is not null then
          perform pgmq.set_vt(v_queue, v_msg.msg_id, v_defer);
          continue;
        end if;
      end if;
      if v_job.attempts >= v_job.max_attempts then
        if v_job.item_id is not null then
          perform 1 from app_private.sync_counters c where c.user_id = v_job.user_id for update skip locked;
          if not found then
            perform pgmq.set_vt(v_queue, v_msg.msg_id, 5);
            continue;
          end if;
        end if;
        update app_private.jobs j set state = 'failed', claim_token = null,
          last_error = 'The worker stopped before the job finished.', updated_at = now()
        where j.id = v_job.id returning * into v_job;
        perform pgmq.archive(v_queue, v_msg.msg_id);
        perform app_private.job_sync_item(v_job);
        v_users := v_users || v_job.user_id;
        continue;
      end if;
      update app_private.jobs j set state = 'running', claim_token = gen_random_uuid(), attempts = j.attempts + 1,
        claimed_at = now(), heartbeat_at = now(), next_attempt_at = null, updated_at = now()
      where j.id = v_job.id returning * into v_job;
      v_jobs := v_jobs || jsonb_build_object('job_id', v_job.id, 'claim_token', v_job.claim_token, 'kind', v_job.kind,
        'user_id', v_job.user_id, 'item_id', v_job.item_id, 'input_key', v_job.input_key, 'params', v_job.params,
        'attempts', v_job.attempts, 'inputs', app_private.job_inputs(v_job));
      v_claimed := v_claimed + 1;
    end loop;
    exit when v_queue <> 'title' or v_read = 0 or v_claimed >= v_max or v_round >= 25;
  end loop;

  foreach v_user in array array(select distinct u from unnest(v_users) u where u is not null) loop
    perform app_private.broadcast_latest(v_user);
  end loop;
  return jsonb_build_object('jobs', v_jobs, 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Worker RPCs for assistant-title (service_role). The user id comes from the job row.
-- ---------------------------------------------------------------------------------------------

-- The title job a call names, or null.
create function app_private.ai_title_job(p jsonb) returns app_private.jobs
language plpgsql
set search_path = ''
as $$
declare
  v_job app_private.jobs;
begin
  select * into v_job from app_private.jobs j where j.id = app_private.try_uuid(p ->> 'job_id') and j.kind = 'title';
  return v_job;
end;
$$;

-- ai_title_complete({job_id, claim_token, input_key, title, facts, basis, model, usage: {input_tokens,
--   output_tokens, cost_usd}}) -> job_complete's reply plus call_id.
-- Logs the call (also when the claim was lost: the tokens were spent), then completes the job with its one
-- item_attributes output. invalid when the job is not a title job.
create function public.ai_title_complete(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_job app_private.jobs;
  v_call uuid;
  v_res jsonb;
begin
  perform app_private.require_object(p);
  v_job := app_private.ai_title_job(p);
  if v_job.id is null then
    return jsonb_build_object('status', 'invalid', 'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  if p -> 'facts' is not null and jsonb_typeof(p -> 'facts') not in ('object', 'null') then
    raise exception 'facts must be an object' using errcode = '22023';
  end if;
  perform app_private.lock_user(v_job.user_id);
  if p -> 'usage' is not null then
    v_call := app_private.ai_title_log(v_job, p);
  end if;
  v_res := public.job_complete(jsonb_build_object('job_id', v_job.id, 'claim_token', p -> 'claim_token',
    'input_key', p -> 'input_key', 'outputs', jsonb_build_array(jsonb_build_object('entity', 'item_attributes',
      'id', v_job.item_id, 'fields', jsonb_build_object('ai_title', coalesce(p -> 'title', 'null'::jsonb))
        || jsonb_strip_nulls(jsonb_build_object('ai_facts', nullif(p -> 'facts', 'null'::jsonb),
             'ai_basis', p -> 'basis', 'ai_model', p -> 'model'))))));
  if v_call is not null then
    perform app_private.broadcast_latest(v_job.user_id);
  end if;
  return v_res || jsonb_strip_nulls(jsonb_build_object('call_id', v_call));
end;
$$;

-- ai_title_fail({job_id, claim_token, error, retryable, model, usage}) -> job_fail's reply.
-- Logs the call first when usage names tokens or a cost.
create function public.ai_title_fail(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_job app_private.jobs;
  v_logged boolean := false;
begin
  perform app_private.require_object(p);
  v_job := app_private.ai_title_job(p);
  if v_job.id is null then
    return jsonb_build_object('status', 'invalid', 'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  perform app_private.lock_user(v_job.user_id);
  if jsonb_typeof(p -> 'usage') = 'object' and (coalesce((p #>> '{usage,input_tokens}')::numeric, 0) > 0
      or coalesce((p #>> '{usage,cost_usd}')::numeric, 0) > 0) then
    perform app_private.ai_title_log(v_job, p);
    v_logged := true;
  end if;
  if v_logged then
    perform app_private.broadcast_latest(v_job.user_id);
  end if;
  return public.job_fail(jsonb_build_object('job_id', v_job.id, 'claim_token', p -> 'claim_token',
    'error', left(p ->> 'error', 500), 'retryable', coalesce(p -> 'retryable', 'false'::jsonb)));
end;
$$;

-- ai_titles_backfill({user_id, limit}) -> {status: ok, created, remaining, server_time}
-- Opens title jobs for live items of the titled types that have none (items saved before the sweep's start, or
-- missed), newest first, at most limit (1 to 1000, default 100), for one user or all. Run it again until
-- remaining is 0; the daily cap still bounds what is named each day.
create function public.ai_titles_backfill(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid;
  v_limit int;
  v_item record;
  v_created int := 0;
  v_remaining int;
begin
  perform app_private.require_object(p);
  v_uid := app_private.try_uuid(p ->> 'user_id');
  if p ->> 'user_id' is not null and v_uid is null then
    raise exception 'user_id must be a uuid' using errcode = '22023';
  end if;
  v_limit := least(greatest(coalesce(app_private.int_param(p, 'limit'), 100), 1), 1000);
  for v_item in
    select i.user_id, i.id from public.items i
    where i.type = any(app_private.ai_title_types()) and i.deleted_at is null and i.purged_at is null
      and (v_uid is null or i.user_id = v_uid)
      and not exists (select 1 from app_private.jobs j
                      where j.item_id = i.id and j.kind = 'title' and j.state <> 'cancelled')
      and not exists (select 1 from app_private.account_deletions d where d.user_id = i.user_id)
    order by i.created_at desc, i.id
    limit v_limit
  loop
    if app_private.ai_title_ensure(v_item.user_id, v_item.id) then
      v_created := v_created + 1;
    end if;
  end loop;
  select count(*) into v_remaining from public.items i
  where i.type = any(app_private.ai_title_types()) and i.deleted_at is null and i.purged_at is null
    and (v_uid is null or i.user_id = v_uid)
    and not exists (select 1 from app_private.jobs j
                    where j.item_id = i.id and j.kind = 'title' and j.state <> 'cancelled')
    and not exists (select 1 from app_private.account_deletions d where d.user_id = i.user_id);
  return jsonb_build_object('status', 'ok', 'created', v_created, 'remaining', v_remaining,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Grants and cron
-- ---------------------------------------------------------------------------------------------

revoke all on function app_private.ai_title_types() from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_daily_cap(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_cap_usd(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_month_usd(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_capped(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_basis(text) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_image(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_defer(app_private.jobs, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_ensure(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.enqueue_ai_titles(timestamptz, int, uuid)
  from public, anon, authenticated, service_role;
revoke all on function app_private.enqueue_ai_titles_user(uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function app_private.ai_titles_tick(timestamptz) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_log(app_private.jobs, jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_job(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.ai_title_complete(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.ai_title_fail(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.ai_titles_backfill(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.ai_title_complete(jsonb) to service_role;
grant execute on function public.ai_title_fail(jsonb) to service_role;
grant execute on function public.ai_titles_backfill(jsonb) to service_role;

-- cron.schedule with a job name replaces an entry of the same name.
select cron.schedule('saver-ai-titles', '* * * * *', 'select app_private.ai_titles_tick(now())');
