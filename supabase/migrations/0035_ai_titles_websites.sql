-- WP-10.44: AI titles for saved web pages (bookmarks, links, articles and videos), on top of 0033.
--
-- The title job of 0033 also names web pages now: the model (the function's, WP-10.45) gets
-- the page's address, its title, site name and description, and its share picture or screenshot,
-- and answers with the page's own name and a one-line summary (ai_facts.summary) that the website
-- card shows in place of a description stuffed for search engines. items.title is never changed
-- (TEST-22); the caps of 0033 (500 titles a day, $5 a month) are shared with the other types.
--
-- Only web pages saved from now on are named by the sweep (ai_title_settings.since is not moved);
-- older ones wait for ai_titles_backfill. Additive only: new index, redefined functions.

-- The titled types.
create or replace function app_private.ai_title_types() returns text[]
language sql
immutable
set search_path = ''
as $$
  select array['image', 'snip', 'product', 'auction', 'bookmark', 'link', 'article', 'video']
$$;

-- The sweep's index for the new types (0033's items_ai_title_idx keeps covering the others).
create index items_ai_title_web_idx on public.items (created_at desc)
  where type in ('bookmark', 'link', 'article', 'video') and deleted_at is null;

-- The picture: the newest uploaded thumbnail, else the newest uploaded preview (a web page's share picture),
-- original or screenshot of at most 4 MiB.
create or replace function app_private.ai_title_image(p_item_id uuid) returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('asset_id', a.id, 'role', a.role, 'bucket', a.bucket, 'path', a.storage_path,
    'mime', a.mime, 'bytes', a.bytes)
  from public.assets a
  where a.item_id = p_item_id and a.deleted_at is null and a.state = 'uploaded'
    and a.mime in ('image/jpeg', 'image/png', 'image/webp', 'image/gif')
    and (a.role = 'thumbnail' or (a.role in ('preview', 'original', 'screenshot') and a.bytes <= 4194304))
  order by a.role = 'thumbnail' desc, a.role = 'preview' desc, a.created_at desc, a.id desc
  limit 1
$$;

-- 0033's deferrals, plus: a web page saved in the last 30 minutes whose preview has not been looked up yet
-- (items.preview_checked_at, 0023) waits two minutes, so the model sees its description and picture.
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
  return null;
end;
$$;

-- 0033's job_inputs, plus a web page's address in the title job's item.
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

revoke all on function app_private.ai_title_types() from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_image(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.ai_title_defer(app_private.jobs, timestamptz)
  from public, anon, authenticated, service_role;
