-- WP-10.47: the note pass. Notes join the title job of 0033 (user direction 2026-11-12: "auto tag for notes
-- that come in. Tag + suggest location. Also auto formatting. For text, very quick new notes").
--
-- One model call per note (the title job, its queue, cron, caps and Edge Function) answers with:
-- - a name for an untitled note (ai_title, shown while items.title is still empty, as for the other types);
-- - up to three tags, written here as item_tags rows (actor system, source user since the source check allows
--   only user and rule) whose id is uuid_v5(NS_AI_TAG, item:tag_norm); ai_facts.tags lists them, so the library
--   marks them as added by the note pass. A tag the item has or had (live or removed) is never added again, so
--   removing an AI tag is final, like a rule tag (0007). This departs from TEST-22's "AI never writes tags" by
--   the user's direction; ADR-0019's amendment records it;
-- - a suggested collection (ai_facts.collection_id, one of the user's live collections), shown in the library
--   as a suggestion the user accepts; nothing here files the note;
-- - the note tidied (ai_facts.formatted, with ai_facts.formatted_from, the SHA-256 hex of the body it was made
--   from). The library writes it as a note revision only while the note's body is still that body
--   (web/src/core/note_pass.ts), so a note being typed is never overwritten and the old text stays in history.
--
-- The job hands the model the note (up to 4000 characters), the user's tags (the 100 most used) and collections
-- (up to 100, each with a few recent members' titles). A note is swept once it has words, and waits while it is
-- being written (a revision in the last two minutes). Additive only: new functions and index, functions
-- redefined.

-- ---------------------------------------------------------------------------------------------
-- AI tags
-- ---------------------------------------------------------------------------------------------

-- NS_AI_TAG in tools/fixtures/uuid-namespaces.json.
create function app_private.ns_ai_tag() returns uuid
language sql
immutable
set search_path = ''
as $$
  select '3fd5ca42-bd46-42b4-b912-41c4061d0839'::uuid
$$;

-- item_tags.id of an AI tag: uuid_v5(NS_AI_TAG, '<item_id>:<tag_norm>').
create function app_private.ai_tag_id(p_item_id uuid, p_tag_norm text) returns uuid
language sql
immutable
strict
set search_path = ''
as $$
  select app_private.uuid_v5(app_private.ns_ai_tag(), p_item_id::text || ':' || p_tag_norm)
$$;

-- The note pass's tags as they will be written: at most three, '#' dropped, each 1 to 40 characters, one per
-- normalized form, none the item has or had. The caller holds the user's lock.
create function app_private.ai_tags_new(p_uid uuid, p_item_id uuid, p_tags jsonb) returns text[]
language plpgsql
stable
set search_path = ''
as $$
declare
  v_tag text;
  v_norm text;
  v_norms text[] := '{}';
  v_out text[] := '{}';
begin
  if jsonb_typeof(p_tags) is distinct from 'array' then
    return v_out;
  end if;
  for v_tag in select btrim(regexp_replace(e.value, '^\s*#+', '')) from jsonb_array_elements_text(p_tags) e loop
    exit when cardinality(v_out) >= 3;
    v_norm := app_private.tag_norm(v_tag);
    continue when coalesce(v_norm, '') = '' or char_length(v_tag) > 40 or v_norm = any(v_norms);
    continue when exists (select 1 from public.item_tags t
                          where t.user_id = p_uid and t.item_id = p_item_id
                            and (t.tag_norm = v_norm or t.id = app_private.ai_tag_id(p_item_id, v_norm)));
    v_norms := v_norms || v_norm;
    v_out := v_out || v_tag;
  end loop;
  return v_out;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Notes are titled
-- ---------------------------------------------------------------------------------------------

create or replace function app_private.ai_title_types() returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['image', 'snip', 'product', 'auction', 'bookmark', 'link', 'article', 'video', 'note']
$$;

create index items_ai_title_note_idx on public.items (created_at desc)
  where type = 'note' and deleted_at is null;

-- The item has something to name: a note needs words (a note opened in the notebook starts empty).
create function app_private.ai_title_ready(p_type text, p_body text) returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_type <> 'note' or char_length(btrim(coalesce(p_body, ''))) >= 3
$$;

-- 0033's sweep, plus ai_title_ready.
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

-- 0035's deferrals, plus: a note with a revision in the last two minutes is still being written (one minute).
create or replace function app_private.ai_title_defer(p_job app_private.jobs, p_now timestamptz) returns int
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
  select i.type, i.created_at, i.preview_checked_at into v_item from public.items i where i.id = p_job.item_id;
  if p_job.created_at > p_now - interval '1 day' and exists (
      select 1 from public.assets a
      where a.item_id = p_job.item_id and a.deleted_at is null and a.state = 'pending_upload'
        and a.role in ('thumbnail', 'original', 'screenshot', 'preview')) then
    return 120;
  end if;
  if v_item.type in ('image', 'snip') and v_item.created_at > p_now - interval '10 minutes' and not exists (
      select 1 from public.assets a
      where a.item_id = p_job.item_id and a.deleted_at is null and a.role in ('thumbnail', 'original', 'screenshot'))
  then
    return 60;
  end if;
  if v_item.type in ('bookmark', 'link', 'article', 'video') and v_item.preview_checked_at is null
     and v_item.created_at > p_now - interval '30 minutes' then
    return 120;
  end if;
  if v_item.type = 'note' and exists (
      select 1 from public.note_revisions r
      where r.user_id = p_job.user_id and r.item_id = p_job.item_id and r.created_at > p_now - interval '2 minutes')
  then
    return 60;
  end if;
  return null;
end;
$$;

-- The user's collections as the note pass sees them: id, name (under its parent's), and up to three recent
-- members' titles or first words; at most 100, the fullest first.
create function app_private.ai_note_collections(p_uid uuid) returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(x.c order by x.n desc, x.name), '[]'::jsonb) from (
    select c.name,
      (select count(*) from public.item_collections ic
       where ic.user_id = p_uid and ic.collection_id = c.id and ic.deleted_at is null) as n,
      jsonb_strip_nulls(jsonb_build_object('id', c.id,
        'name', case when p.name is not null then p.name || ' / ' || c.name else c.name end,
        'examples', (select jsonb_agg(e.t) from (
          select left(coalesce(nullif(btrim(i.title), ''), nullif(btrim(i.body_md), ''), i.source_domain), 80) as t
          from public.item_collections ic join public.items i on i.id = ic.item_id
          where ic.user_id = p_uid and ic.collection_id = c.id and ic.deleted_at is null and i.deleted_at is null
            and coalesce(nullif(btrim(i.title), ''), nullif(btrim(i.body_md), ''), i.source_domain) is not null
          order by ic.added_at desc limit 3) e))) as c
    from public.collections c
    left join public.collections p on p.user_id = c.user_id and p.id = c.parent_id and p.deleted_at is null
    where c.user_id = p_uid and c.deleted_at is null
    order by 2 desc, c.name
    limit 100) x
$$;

-- The user's 100 most used tags, as they first wrote each.
create function app_private.ai_note_tags(p_uid uuid) returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(x.tag order by x.n desc, x.tag), '[]'::jsonb) from (
    select min(t.tag) as tag, count(*) as n from public.item_tags t
    where t.user_id = p_uid and t.deleted_at is null
    group by t.tag_norm order by count(*) desc, min(t.tag) limit 100) x
$$;

-- 0035's job_inputs; a note hands over up to 4000 characters, with the user's tags and collections.
create or replace function app_private.job_inputs(p_job app_private.jobs) returns jsonb
language sql
stable
set search_path = ''
as $$
  select case when p_job.kind = 'title' then (
    select jsonb_strip_nulls(jsonb_build_object(
      'item', jsonb_build_object('type', i.type, 'title', app_private.ai_title_basis(i.title),
        'source_title', app_private.ai_title_basis(i.source_title),
        'source_url', case when i.type in ('bookmark', 'link', 'article', 'video') then left(i.source_url, 500) end,
        'source_domain', i.source_domain, 'source_site_name', i.source_site_name,
        'source_description', left(i.source_description, 1000),
        'note', left(i.body_md, case when i.type = 'note' then 4000 else 1000 end),
        'note_length', case when i.type = 'note' then char_length(i.body_md) end),
      'product', (select jsonb_strip_nulls(jsonb_build_object('shop', d.shop, 'category', d.category,
                    'variant', d.variant, 'condition', d.condition))
                  from public.product_details d where d.id = i.id),
      'tags', case when i.type = 'note' then app_private.ai_note_tags(p_job.user_id) end,
      'collections', case when i.type = 'note' then app_private.ai_note_collections(p_job.user_id) end,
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

-- ---------------------------------------------------------------------------------------------
-- Completion
-- ---------------------------------------------------------------------------------------------

-- 0033's ai_title_complete, plus for a note: facts.collection_id is kept only when it names one of the user's
-- live collections; p.tags that are new to the item go into facts.tags and, once the job is done, onto the item
-- (ai_tag_id rows, actor system). Facts of other types never carry tags. The reply names tags_added.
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
  v_tags text[] := '{}';
  v_tag text;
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
    v_tags := app_private.ai_tags_new(v_job.user_id, v_job.item_id, p -> 'tags');
    if cardinality(v_tags) > 0 then
      v_facts := v_facts || jsonb_build_object('tags', to_jsonb(v_tags));
    end if;
  end if;
  if p -> 'usage' is not null then
    v_call := app_private.ai_title_log(v_job, p);
  end if;
  v_res := public.job_complete(jsonb_build_object('job_id', v_job.id, 'claim_token', p -> 'claim_token',
    'input_key', p -> 'input_key', 'outputs', jsonb_build_array(jsonb_build_object('entity', 'item_attributes',
      'id', v_job.item_id, 'fields', jsonb_build_object('ai_title', coalesce(p -> 'title', 'null'::jsonb))
        || jsonb_strip_nulls(jsonb_build_object('ai_facts', nullif(v_facts, '{}'::jsonb),
             'ai_basis', p -> 'basis', 'ai_model', p -> 'model'))))));
  if v_res ->> 'status' = 'done' then
    foreach v_tag in array v_tags loop
      perform app_private.apply_change(v_job.user_id, 'item_tags',
        app_private.ai_tag_id(v_job.item_id, app_private.tag_norm(v_tag)), 'upsert',
        jsonb_build_object('fields', jsonb_build_object('item_id', v_job.item_id, 'tag', v_tag, 'source', 'user',
          'rule_id', null, 'added_at', now())), 'system');
    end loop;
  else
    v_tags := '{}';
  end if;
  if v_call is not null or cardinality(v_tags) > 0 then
    perform app_private.broadcast_latest(v_job.user_id);
  end if;
  return v_res || jsonb_strip_nulls(jsonb_build_object('call_id', v_call,
    'tags_added', case when cardinality(v_tags) > 0 then to_jsonb(v_tags) end));
end;
$$;

-- 0033's backfill, plus ai_title_ready.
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
    and not exists (select 1 from app_private.account_deletions d where d.user_id = i.user_id);
  return jsonb_build_object('status', 'ok', 'created', v_created, 'remaining', v_remaining,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

revoke all on function app_private.ns_ai_tag() from public, anon, authenticated, service_role;
revoke all on function app_private.ai_tag_id(uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_tags_new(uuid, uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_types() from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_ready(text, text) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_defer(app_private.jobs, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function app_private.ai_note_collections(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_note_tags(uuid) from public, anon, authenticated, service_role;
revoke all on function public.ai_title_complete(jsonb) from public, anon, authenticated;
revoke all on function public.ai_titles_backfill(jsonb) from public, anon, authenticated;
grant execute on function public.ai_title_complete(jsonb) to service_role;
grant execute on function public.ai_titles_backfill(jsonb) to service_role;
