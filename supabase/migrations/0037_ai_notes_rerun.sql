-- WP-10.47 follow-up, after the first hosted run: the note pass's own tags snowballed. Notes run in parallel, and
-- tags the pass had just added ("3d", "hologram") were handed to the next notes as the user's tags, so the model
-- reused them on unrelated notes. Now:
-- - the tags handed over are the ones the user added (AI tags, id uuid_v5(NS_AI_TAG, item:tag_norm), are left
--   out);
-- - a note's pass replaces the pass's own earlier tags: a live AI tag listed in the previous ai_facts.tags that the
--   new answer leaves out is removed (actor system); one it repeats is kept. The user's tags and tags the user
--   removed are never touched, and the note still has at most three AI tags. Additive only: functions redefined.

-- The user's 100 most used tags, as they first wrote each; the note pass's own tags are left out.
create or replace function app_private.ai_note_tags(p_uid uuid) returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(x.tag order by x.n desc, x.tag), '[]'::jsonb) from (
    select min(t.tag) as tag, count(*) as n from public.item_tags t
    where t.user_id = p_uid and t.deleted_at is null and t.id <> app_private.ai_tag_id(t.item_id, t.tag_norm)
    group by t.tag_norm order by count(*) desc, min(t.tag) limit 100) x
$$;

-- 0036's ai_tags_new with a cap: at most p_max new tags.
create function app_private.ai_tags_new(p_uid uuid, p_item_id uuid, p_tags jsonb, p_max int) returns text[]
language sql
stable
set search_path = ''
as $$
  select coalesce((app_private.ai_tags_new(p_uid, p_item_id, p_tags))[1:greatest(p_max, 0)], '{}')
$$;

-- 0036's ai_title_complete; for a note, the previous pass's tags that the answer leaves out are removed first.
create or replace function public.ai_title_complete(p jsonb) returns jsonb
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
  v_facts jsonb;
  v_type text;
  v_answer text[] := '{}';
  v_kept text[] := '{}';
  v_dropped uuid[] := '{}';
  v_tags text[] := '{}';
  v_tag text;
  v_id uuid;
  v_row record;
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
  select i.type into v_type from public.items i where i.id = v_job.item_id;
  v_facts := coalesce(nullif(p -> 'facts', 'null'::jsonb), '{}'::jsonb) - 'tags';
  if v_facts ? 'collection_id' and (v_type is distinct from 'note' or not exists (
      select 1 from public.collections c
      where c.user_id = v_job.user_id and c.deleted_at is null
        and c.id = app_private.try_uuid(v_facts ->> 'collection_id'))) then
    v_facts := v_facts - 'collection_id';
  end if;
  if v_type = 'note' then
    if jsonb_typeof(p -> 'tags') = 'array' then
      select coalesce(array_agg(app_private.tag_norm(btrim(regexp_replace(e.value, '^\s*#+', '')))), '{}')
      into v_answer from jsonb_array_elements_text(p -> 'tags') e;
    end if;
    -- The previous pass's tags still on the note: kept when the answer repeats them, else removed.
    for v_row in
      select t.id, t.tag, t.tag_norm from public.item_tags t, public.item_attributes a
      where a.user_id = v_job.user_id and a.id = v_job.item_id and jsonb_typeof(a.ai_facts -> 'tags') = 'array'
        and t.user_id = v_job.user_id and t.item_id = v_job.item_id and t.deleted_at is null
        and t.id = app_private.ai_tag_id(t.item_id, t.tag_norm)
        and t.tag_norm in (select app_private.tag_norm(x) from jsonb_array_elements_text(a.ai_facts -> 'tags') x)
      order by t.added_at, t.id
    loop
      if v_row.tag_norm = any(v_answer) then
        v_kept := v_kept || v_row.tag;
      else
        v_dropped := v_dropped || v_row.id;
      end if;
    end loop;
    v_tags := app_private.ai_tags_new(v_job.user_id, v_job.item_id, p -> 'tags', 3 - cardinality(v_kept));
    if cardinality(v_kept) + cardinality(v_tags) > 0 then
      v_facts := v_facts || jsonb_build_object('tags', to_jsonb(v_kept || v_tags));
    end if;
  end if;
  if p -> 'usage' is not null then
    v_call := app_private.ai_title_log(v_job, p);
  end if;
  v_res := public.job_complete(jsonb_build_object('job_id', v_job.id, 'claim_token', p -> 'claim_token',
    'input_key', p -> 'input_key', 'outputs', jsonb_build_array(jsonb_build_object('entity', 'item_attributes',
      'id', v_job.item_id, 'fields', jsonb_build_object('ai_title', coalesce(p -> 'title', 'null'::jsonb))
        || jsonb_build_object('ai_facts', nullif(v_facts, '{}'::jsonb))
        || jsonb_strip_nulls(jsonb_build_object('ai_basis', p -> 'basis', 'ai_model', p -> 'model'))))));
  if v_res ->> 'status' = 'done' then
    foreach v_id in array v_dropped loop
      perform app_private.apply_change(v_job.user_id, 'item_tags', v_id, 'delete', null, 'system');
    end loop;
    foreach v_tag in array v_tags loop
      perform app_private.apply_change(v_job.user_id, 'item_tags',
        app_private.ai_tag_id(v_job.item_id, app_private.tag_norm(v_tag)), 'upsert',
        jsonb_build_object('fields', jsonb_build_object('item_id', v_job.item_id, 'tag', v_tag, 'source', 'user',
          'rule_id', null, 'added_at', now())), 'system');
    end loop;
  else
    v_tags := '{}';
    v_dropped := '{}';
  end if;
  if v_call is not null or cardinality(v_tags) + cardinality(v_dropped) > 0 then
    perform app_private.broadcast_latest(v_job.user_id);
  end if;
  return v_res || jsonb_strip_nulls(jsonb_build_object('call_id', v_call,
    'tags_added', case when cardinality(v_tags) > 0 then to_jsonb(v_tags) end,
    'tags_removed', case when cardinality(v_dropped) > 0 then cardinality(v_dropped) end));
end;
$$;

revoke all on function app_private.ai_note_tags(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_tags_new(uuid, uuid, jsonb, int) from public, anon, authenticated, service_role;
revoke all on function public.ai_title_complete(jsonb) from public, anon, authenticated;
grant execute on function public.ai_title_complete(jsonb) to service_role;
