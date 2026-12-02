-- 0042: AI-title quality (the assistant-title evaluation on DeepSeek V4.1 Flash, 2026-11-13). Additive only.
--
-- assistant_calls: cost_usd numeric(10,4) -> numeric(12,6) (a ~$0.0002 call logged as 0.0000/0.0002; sums and cap
--   comparisons in assistant_month_usd, ai_title_month_usd, ai_title_capped are numeric and unchanged; no view depends
--   on the column); new nullable columns latency_ms, provider, prompt_version, picture_sent, reason, written by
--   ai_title_log from p.meta (a bad value is left out, never fatal: the call was paid for).
-- job_inputs (wraps 0038's, renamed job_inputs_0038), title jobs only:
--   I1 source_title loses an image viewer's suffix; null when only a hash file name is left (item.title untouched:
--      it is the ai_basis clients compare with items.title).
--   I2 boilerplate source_description dropped.  I3 Pinterest "Pin on <board>" -> board.
--   I5 note collections: examples from titles / ai_title / note text, never domains, never the note itself;
--      member_of.  H14 previous_error = jobs.last_error on attempt 2+.
-- input_key stays 'title:v1': it keys one job per item (ai_title_ensure), so a new key would rename the whole backlog.

alter table public.assistant_calls alter column cost_usd type numeric(12, 6);

alter table public.assistant_calls
  add column latency_ms int constraint assistant_calls_latency_ms_check check (latency_ms between 0 and 3600000),
  add column provider text constraint assistant_calls_provider_check check (char_length(provider) between 1 and 100),
  add column prompt_version text
    constraint assistant_calls_prompt_version_check check (char_length(prompt_version) between 1 and 64),
  add column picture_sent boolean,
  add column reason text constraint assistant_calls_reason_check check (char_length(reason) between 1 and 64);

create or replace function app_private.ai_title_log(p_job app_private.jobs, p jsonb) returns uuid
language plpgsql
set search_path = ''
as $$
declare
  v_usage jsonb := coalesce(p -> 'usage', '{}');
  v_meta jsonb := case when jsonb_typeof(p -> 'meta') = 'object' then p -> 'meta' else '{}'::jsonb end;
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
      'target_kind', 'item', 'target_id', p_job.item_id, 'at', to_jsonb(now()))
    || jsonb_strip_nulls(jsonb_build_object(
      'latency_ms', case when jsonb_typeof(v_meta -> 'latency_ms') = 'number'
                          and (v_meta ->> 'latency_ms')::numeric between 0 and 3600000
                         then round((v_meta ->> 'latency_ms')::numeric)::int end,
      'provider', case when jsonb_typeof(v_meta -> 'provider') = 'string'
                       then nullif(left(btrim(v_meta ->> 'provider'), 100), '') end,
      'prompt_version', case when jsonb_typeof(v_meta -> 'prompt_version') = 'string'
                             then nullif(left(btrim(v_meta ->> 'prompt_version'), 64), '') end,
      'picture_sent', case when jsonb_typeof(v_meta -> 'picture_sent') = 'boolean' then v_meta -> 'picture_sent' end,
      'reason', case when jsonb_typeof(v_meta -> 'reason') = 'string'
                     then nullif(left(btrim(v_meta ->> 'reason'), 64), '') end))), 'system');
  if v_res ->> 'status' <> 'applied' then
    raise exception 'ai_title_log: call not logged: %', v_res;
  end if;
  return v_id;
end;
$$;

create function app_private.ai_title_machine_name(p_text text) returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(btrim(p_text) ~* ('^((sha(1|256|512)[-_])?([0-9a-f]{32,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-'
    || '[0-9a-f]{4}-[0-9a-f]{12})(\.[a-z0-9]{1,5})?'
    || '|(img|dsc|dscn|pxl|photo|image)?[_-]?[0-9]{4,}([_-][0-9]+)*\.(jpe?g|png|gif|webp|heic|heif|avif))$'), false)
$$;

create function app_private.ai_title_page_title(p_text text) returns text
language sql immutable set search_path = ''
as $$
  select case when app_private.ai_title_machine_name(t.v) then null else t.v end
  from (select nullif(btrim(regexp_replace(p_text,
    '\s*\((JPEG|PNG|GIF|WebP|AVIF|SVG\+XML) Image, \d+\s*[×x]\s*\d+ pixels\)(\s*[—-]\s*Scaled \(\d+%\))?\s*$',
    '', 'i')), '') as v) t
$$;

create function app_private.ai_title_boilerplate_descriptions() returns text[]
language sql immutable set search_path = ''
as $$
  select array['discover recipes, home ideas, style inspiration and other ideas to try']
$$;

create function app_private.ai_title_description(p_text text) returns text
language sql immutable set search_path = ''
as $$
  select case when lower(regexp_replace(btrim(p_text), '[.\s]+$', '')) = any(app_private.ai_title_boilerplate_descriptions())
    then null else nullif(btrim(p_text), '') end
$$;

create function app_private.ai_title_board(p_domain text, p_site text, p_title text, p_source_title text)
returns text
language sql immutable set search_path = ''
as $$
  select case when coalesce(p_domain ~* '(^|\.)pinterest\.[a-z.]+$', false) or lower(btrim(p_site)) = 'pinterest'
    then left(coalesce((regexp_match(p_source_title, '^\s*pin on\s+(.+?)\s*$', 'i'))[1],
                       (regexp_match(p_title, '^\s*pin on\s+(.+?)\s*$', 'i'))[1]), 200) end
$$;

create function app_private.ai_note_collections_for(p_uid uuid, p_item_id uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(jsonb_agg(x.c order by x.n desc, x.name), '[]'::jsonb) from (
    select c.name,
      (select count(*) from public.item_collections ic
       where ic.user_id = p_uid and ic.collection_id = c.id and ic.deleted_at is null) as n,
      jsonb_strip_nulls(jsonb_build_object('id', c.id,
        'name', case when p.name is not null then p.name || ' / ' || c.name else c.name end,
        'examples', (select jsonb_agg(e.t) from (
          select left(m.t, 80) as t
          from public.item_collections ic
          join public.items i on i.id = ic.item_id
          left join public.item_attributes a on a.id = i.id and a.user_id = i.user_id
          cross join lateral (select coalesce(nullif(btrim(i.title), ''), nullif(btrim(a.ai_title), ''),
                                              nullif(btrim(i.body_md), '')) as t) m
          where ic.user_id = p_uid and ic.collection_id = c.id and ic.deleted_at is null and i.deleted_at is null
            and i.id <> p_item_id and m.t is not null
          order by ic.added_at desc limit 3) e))) as c
    from public.collections c
    left join public.collections p on p.user_id = c.user_id and p.id = c.parent_id and p.deleted_at is null
    where c.user_id = p_uid and c.deleted_at is null
    order by 2 desc, c.name
    limit 100) x
$$;

create function app_private.ai_note_member_of(p_uid uuid, p_item_id uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select coalesce(jsonb_agg(ic.collection_id order by ic.collection_id), '[]'::jsonb)
  from public.item_collections ic
  join public.collections c on c.id = ic.collection_id and c.user_id = ic.user_id and c.deleted_at is null
  where ic.user_id = p_uid and ic.item_id = p_item_id and ic.deleted_at is null
$$;

alter function app_private.job_inputs(app_private.jobs) rename to job_inputs_0038;

create function app_private.job_inputs(p_job app_private.jobs) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  v jsonb := app_private.job_inputs_0038(p_job);
  v_item jsonb;
  v_board text;
begin
  if p_job.kind <> 'title' or v is null or jsonb_typeof(v -> 'item') <> 'object' then
    return v;
  end if;
  v_item := v -> 'item';
  v_board := app_private.ai_title_board(v_item ->> 'source_domain', v_item ->> 'source_site_name',
    v_item ->> 'title', v_item ->> 'source_title');
  v_item := v_item - 'source_title' - 'source_description' || jsonb_strip_nulls(jsonb_build_object(
    'source_title', case when v_board is not null and v_item ->> 'source_title' ~* '^\s*pin on\s' then null
                         else app_private.ai_title_page_title(v_item ->> 'source_title') end,
    'source_description', app_private.ai_title_description(v_item ->> 'source_description'),
    'board', v_board));
  v := jsonb_set(v, '{item}', v_item);
  if v_item ->> 'type' = 'note' and v ? 'collections' then
    v := v || jsonb_build_object(
      'collections', app_private.ai_note_collections_for(p_job.user_id, p_job.item_id),
      'member_of', app_private.ai_note_member_of(p_job.user_id, p_job.item_id));
  end if;
  if p_job.attempts > 1 and nullif(btrim(p_job.last_error), '') is not null then
    v := v || jsonb_build_object('previous_error', left(btrim(p_job.last_error), 100));
  end if;
  return v;
end;
$$;

revoke all on function app_private.ai_title_log(app_private.jobs, jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_machine_name(text) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_page_title(text) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_boilerplate_descriptions() from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_description(text) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_board(text, text, text, text) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_note_collections_for(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_note_member_of(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.job_inputs_0038(app_private.jobs) from public, anon, authenticated, service_role;
revoke all on function app_private.job_inputs(app_private.jobs) from public, anon, authenticated, service_role;
