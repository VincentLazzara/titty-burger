-- 0038 (WP-10.52; the user, 2026-11-13: "add settings panel in app to turn any of these off at any time. we want it to
-- work right and smooth and help us rather than be useless or cause more work undoing it").
--
-- user_settings.ai_features is a map field (merged per key by HLC, like web_prefs) of the user's AI and automation
-- switches. A key that is absent or true is on; false is off. The keys:
--   names               AI names and web-page summaries (0033, 0035)
--   note_tags           the note pass's tags (0036, 0037)
--   note_tidy           the note pass's tidied text (applied by the web client)
--   collection_suggest  the note pass's suggested collection
--   kind, reader, smart_spaces   kind detection, reader view and smart spaces (later work; reserved here)
-- and `<key>_on_at` (an ISO time) that the client writes when the user turns a switch back on: the sweep then takes
-- only what was saved since, so turning a feature on never renames a backlog the user lived without.
--
-- The server honours the switches at three points: the sweep (an item whose features are all off gets no job), the
-- claim's inputs (the model is not handed the user's tags or collections for a feature that is off, and is told what
-- to leave out), and the completion (whatever a switched-off feature would write is dropped, so a job claimed before
-- the switch went off writes nothing it should not). Additive: functions are wrapped or redefined, nothing dropped.

alter table public.user_settings add column ai_features jsonb
  constraint user_settings_ai_features_check check (
    ai_features is null or (jsonb_typeof(ai_features) = 'object' and octet_length(ai_features::text) <= 4096));

comment on column public.user_settings.ai_features is
  'The user''s AI and automation switches (WP-10.52): a map merged per key; absent or true is on, false is off.';

-- ---------------------------------------------------------------------------------------------
-- Entity catalog and map fields
-- ---------------------------------------------------------------------------------------------

alter function app_private.entity_spec(text) rename to entity_spec_0032;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'user_settings' then jsonb_set(
      app_private.entity_spec_0032(p_entity), '{write}',
      (app_private.entity_spec_0032(p_entity) -> 'write') || '["ai_features"]'::jsonb)
    else app_private.entity_spec_0032(p_entity)
  end
$$;

alter function app_private.map_fields(text) rename to map_fields_0027;

create function app_private.map_fields(p_entity text) returns text[]
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'user_settings' then app_private.map_fields_0027(p_entity) || array['ai_features']
    else app_private.map_fields_0027(p_entity)
  end
$$;

-- ---------------------------------------------------------------------------------------------
-- Reading the switches
-- ---------------------------------------------------------------------------------------------

-- The user's switches (an empty object when they never set one).
create function app_private.ai_features(p_uid uuid) returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce((select s.ai_features from public.user_settings s where s.id = p_uid and s.user_id = p_uid),
                  '{}'::jsonb)
$$;

-- Whether a feature is on in a set of switches: absent or anything but false is on.
create function app_private.ai_on(p_features jsonb, p_key text) returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_features -> p_key, 'true'::jsonb) <> 'false'::jsonb
$$;

-- Whether a feature is on for an item saved at p_created: on, and saved since it was last turned on.
create function app_private.ai_on_for(p_features jsonb, p_key text, p_created timestamptz) returns boolean
language sql
stable
set search_path = ''
as $$
  select app_private.ai_on(p_features, p_key)
    and (p_features ->> (p_key || '_on_at') is null
         or p_created >= app_private.try_timestamptz(p_features ->> (p_key || '_on_at')))
$$;

-- Whether the title job has anything to do for an item: its name, or for a note any of the note pass's parts.
create function app_private.ai_title_wanted(p_uid uuid, p_type text, p_created timestamptz) returns boolean
language sql
stable
set search_path = ''
as $$
  select app_private.ai_on_for(f, 'names', p_created)
    or (p_type = 'note' and (app_private.ai_on_for(f, 'note_tags', p_created)
                             or app_private.ai_on_for(f, 'note_tidy', p_created)
                             or app_private.ai_on_for(f, 'collection_suggest', p_created)))
  from (select app_private.ai_features(p_uid) as f) x
$$;

-- ---------------------------------------------------------------------------------------------
-- The sweep and the backfill: no job for an item none of whose features is on
-- ---------------------------------------------------------------------------------------------

-- 0036's sweep, plus ai_title_wanted.
create or replace function app_private.enqueue_ai_titles(p_now timestamptz default now(), p_limit int default 200,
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
      and app_private.ai_title_ready(i.type, i.body_md)
      and i.created_at >= s.since and i.created_at <= p_now - interval '30 seconds'
      and (p_uid is null or i.user_id = p_uid)
      and not exists (select 1 from app_private.jobs j
                      where j.item_id = i.id and j.kind = 'title' and j.state <> 'cancelled')
      and not exists (select 1 from app_private.account_deletions d where d.user_id = i.user_id)
      and not app_private.ai_title_capped(i.user_id, p_now)
      and app_private.ai_title_wanted(i.user_id, i.type, i.created_at)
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

-- 0036's backfill, plus ai_title_wanted.
create or replace function public.ai_titles_backfill(p jsonb) returns jsonb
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
      and app_private.ai_title_ready(i.type, i.body_md)
      and (v_uid is null or i.user_id = v_uid)
      and not exists (select 1 from app_private.jobs j
                      where j.item_id = i.id and j.kind = 'title' and j.state <> 'cancelled')
      and not exists (select 1 from app_private.account_deletions d where d.user_id = i.user_id)
      and app_private.ai_title_wanted(i.user_id, i.type, i.created_at)
    order by i.created_at desc, i.id
    limit v_limit
  loop
    if app_private.ai_title_ensure(v_item.user_id, v_item.id) then
      v_created := v_created + 1;
    end if;
  end loop;
  select count(*) into v_remaining from public.items i
  where i.type = any(app_private.ai_title_types()) and i.deleted_at is null and i.purged_at is null
    and app_private.ai_title_ready(i.type, i.body_md)
    and (v_uid is null or i.user_id = v_uid)
    and not exists (select 1 from app_private.jobs j
                    where j.item_id = i.id and j.kind = 'title' and j.state <> 'cancelled')
    and not exists (select 1 from app_private.account_deletions d where d.user_id = i.user_id)
    and app_private.ai_title_wanted(i.user_id, i.type, i.created_at);
  return jsonb_build_object('status', 'ok', 'created', v_created, 'remaining', v_remaining,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The claim's inputs: what each switch wants
-- ---------------------------------------------------------------------------------------------

alter function app_private.job_inputs(app_private.jobs) rename to job_inputs_0036;

-- 0036's inputs; a title job also carries `want` (each part of the answer the user's switches ask for), and a note
-- hands over the user's tags and collections only for the parts that use them.
create function app_private.job_inputs(p_job app_private.jobs) returns jsonb
language sql
stable
set search_path = ''
as $$
  select case when p_job.kind = 'title' then (
    select x.inputs
      - case when x.want ->> 'tags' = 'false' then 'tags' else '' end
      - case when x.want ->> 'collection' = 'false' then 'collections' else '' end
      || jsonb_build_object('want', x.want)
    from (
      select app_private.job_inputs_0036(p_job) as inputs,
             jsonb_build_object(
               'title', app_private.ai_on_for(f, 'names', i.created_at),
               'tags', i.type = 'note' and app_private.ai_on_for(f, 'note_tags', i.created_at),
               'collection', i.type = 'note' and app_private.ai_on_for(f, 'collection_suggest', i.created_at),
               'formatted', i.type = 'note' and app_private.ai_on_for(f, 'note_tidy', i.created_at)) as want
      from public.items i, (select app_private.ai_features(p_job.user_id) as f) s
      where i.id = p_job.item_id) x)
  else app_private.job_inputs_0036(p_job)
  end
$$;

-- ---------------------------------------------------------------------------------------------
-- The completion: a switched-off part writes nothing
-- ---------------------------------------------------------------------------------------------

-- 0033's job_output takes a title job's ai_title as a string of 1 to 80 characters. A name the user's switch turned
-- off is written as none: the same checks on the other fields, then ai_title null (ai_named_at still set, so the
-- client knows the job ran).
alter function app_private.job_output(app_private.jobs, jsonb) rename to job_output_0033;

create function app_private.job_output(p_job app_private.jobs, p_out jsonb) returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_fields jsonb := coalesce(p_out -> 'fields', '{}');
  v_key text;
begin
  if p_job.kind <> 'title' or jsonb_typeof(v_fields) <> 'object' or v_fields -> 'ai_title' <> 'null'::jsonb then
    return app_private.job_output_0033(p_job, p_out);
  end if;
  if p_out ->> 'entity' is distinct from 'item_attributes'
     or coalesce(app_private.try_uuid(p_out ->> 'id'), p_job.item_id) <> p_job.item_id then
    return jsonb_build_object('status', 'invalid', 'detail', 'a title job writes its item''s item_attributes');
  end if;
  for v_key in select jsonb_object_keys(v_fields) loop
    if v_key not in ('ai_title', 'ai_facts', 'ai_basis', 'ai_model') then
      return jsonb_build_object('status', 'invalid', 'field', v_key,
        'detail', 'a title job writes only ai_title, ai_facts, ai_basis and ai_model');
    end if;
  end loop;
  if v_fields ? 'ai_facts' and jsonb_typeof(v_fields -> 'ai_facts') not in ('object', 'null') then
    return jsonb_build_object('status', 'invalid', 'field', 'ai_facts', 'detail', 'ai_facts must be an object');
  end if;
  v_fields := v_fields || jsonb_build_object('ai_named_at', now());
  if v_fields ? 'ai_basis' then
    v_fields := v_fields || jsonb_build_object('ai_basis', app_private.ai_title_basis(v_fields ->> 'ai_basis'));
  end if;
  return app_private.apply_change(p_job.user_id, 'item_attributes', p_job.item_id, 'upsert',
    jsonb_build_object('fields', v_fields), 'worker');
end;
$$;

alter function public.ai_title_complete(jsonb) rename to ai_title_complete_0037;
alter function public.ai_title_complete_0037(jsonb) set schema app_private;

-- 0037's completion, after the parts the user's switches turned off are taken out of the answer: the name (and a
-- web page's summary) when names are off; for a note, its tags when note tags are off (the pass's earlier tags are
-- handed back as the answer, so 0037 keeps them and adds none; the user's own are never touched either way), its
-- collection and its tidied text. The switches are read now, not at the claim: a switch turned off while the job
-- ran is honoured.
create function public.ai_title_complete(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_job app_private.jobs;
  v_item record;
  v_f jsonb;
  v_q jsonb := p;
  v_facts jsonb;
begin
  perform app_private.require_object(p);
  v_job := app_private.ai_title_job(p);
  if v_job.id is null then
    return app_private.ai_title_complete_0037(p);
  end if;
  select i.type, i.created_at into v_item from public.items i where i.id = v_job.item_id;
  v_f := app_private.ai_features(v_job.user_id);
  v_facts := case when jsonb_typeof(p -> 'facts') = 'object' then p -> 'facts' end;
  if not app_private.ai_on_for(v_f, 'names', v_item.created_at) then
    v_q := jsonb_set(v_q, '{title}', 'null'::jsonb);
    v_facts := v_facts - 'summary';
  end if;
  if v_item.type = 'note' then
    if not app_private.ai_on_for(v_f, 'note_tags', v_item.created_at) then
      v_q := jsonb_set(v_q, '{tags}', coalesce(
        (select a.ai_facts -> 'tags' from public.item_attributes a
         where a.id = v_job.item_id and a.user_id = v_job.user_id and jsonb_typeof(a.ai_facts -> 'tags') = 'array'),
        '[]'::jsonb));
    end if;
    if not app_private.ai_on_for(v_f, 'collection_suggest', v_item.created_at) then
      v_facts := v_facts - 'collection_id';
    end if;
    if not app_private.ai_on_for(v_f, 'note_tidy', v_item.created_at) then
      v_facts := v_facts - 'formatted' - 'formatted_from';
    end if;
  end if;
  if v_facts is not null then
    v_q := jsonb_set(v_q, '{facts}', v_facts);
  end if;
  return app_private.ai_title_complete_0037(v_q);
end;
$$;

revoke all on function app_private.entity_spec_0032(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
revoke all on function app_private.map_fields_0027(text) from public, anon, authenticated, service_role;
revoke all on function app_private.map_fields(text) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_features(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_on(jsonb, text) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_on_for(jsonb, text, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_wanted(uuid, text, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function app_private.job_inputs_0036(app_private.jobs) from public, anon, authenticated, service_role;
revoke all on function app_private.job_inputs(app_private.jobs) from public, anon, authenticated, service_role;
revoke all on function app_private.job_output_0033(app_private.jobs, jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.job_output(app_private.jobs, jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_complete_0037(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.ai_title_complete(jsonb) from public, anon, authenticated;
grant execute on function public.ai_title_complete(jsonb) to service_role;
revoke all on function public.ai_titles_backfill(jsonb) from public, anon, authenticated;
grant execute on function public.ai_titles_backfill(jsonb) to service_role;
