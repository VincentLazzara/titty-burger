-- 0044 (WP-10.60, ADR-0020; the user, 2026-11-14: "we want to save videos like images"). A stored video is a video
-- item with an 'original' asset (the file, in bucket originals) and a 'thumbnail' (its poster, in derived). Its
-- transcript comes from the stored file, not from yt-dlp on the page URL:
--   job_input: transcribe for a video that has an original which has not failed, with a video/* or audio/* mime,
--     uses that asset ('asset:<id>', input_asset_id). The job waits in waiting_for_input until asset_mark_uploaded
--     opens it, as archive does for a snapshot. A video with no such original keeps 'url:<source_url>'.
--   after_change: creating an original on a video item ensures its transcribe job, which supersedes the URL job
--     that the item's own create started.
-- No table changes: items.type already allows video, and assets already take any mime in originals. Both functions
-- are redefined from their latest definitions (job_input: 0010; after_change: 0016).

-- Redefined from 0010 (the only definition). Only the transcribe branch changes.
--   transcribe: video. The newest original that has not failed and is not deleted, with a video/* or audio/* mime
--     ('asset:<id>'), else the source URL ('url:<source_url>').
create or replace function app_private.job_input(p_uid uuid, p_item_id uuid, p_kind text) returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v_item record;
  v_details record;
  v_params jsonb;
  v_asset uuid;
begin
  select i.type, i.source_url, i.cover_asset_id into v_item
  from public.items i where i.user_id = p_uid and i.id = p_item_id and i.deleted_at is null;
  if not found then
    return null;
  end if;
  if p_kind = 'polish' and v_item.type in ('product', 'auction') and v_item.cover_asset_id is not null then
    select d.polish_state, d.polish_params into v_details from public.product_details d
    where d.user_id = p_uid and d.id = p_item_id;
    if v_details.polish_state = 'disabled' or v_details.polish_params ->> 'use_original' = 'true' then
      return null;
    end if;
    v_params := coalesce(v_details.polish_params, '{}') - 'use_original';
    return jsonb_build_object(
      'input_key', 'asset:' || v_item.cover_asset_id || ':params:' || encode(extensions.digest(v_params::text, 'sha1'), 'hex'),
      'input_asset_id', v_item.cover_asset_id, 'params', v_params);
  elsif p_kind = 'archive' and (v_item.type = 'article' or exists (
      select 1 from public.reading_content r where r.user_id = p_uid and r.id = p_item_id)) then
    select a.id into v_asset from public.assets a
    where a.user_id = p_uid and a.item_id = p_item_id and a.role = 'snapshot' and a.state <> 'failed'
    order by a.created_at desc, a.id desc limit 1;
    if v_asset is not null then
      return jsonb_build_object('input_key', 'asset:' || v_asset, 'input_asset_id', v_asset, 'params', '{}'::jsonb);
    elsif v_item.source_url is not null then
      return jsonb_build_object('input_key', 'url:' || v_item.source_url, 'params', '{}'::jsonb);
    end if;
  elsif p_kind = 'transcribe' and v_item.type = 'video' then
    select a.id into v_asset from public.assets a
    where a.user_id = p_uid and a.item_id = p_item_id and a.role = 'original' and a.state <> 'failed'
      and a.deleted_at is null and (a.mime like 'video/%' or a.mime like 'audio/%')
    order by a.created_at desc, a.id desc limit 1;
    if v_asset is not null then
      return jsonb_build_object('input_key', 'asset:' || v_asset, 'input_asset_id', v_asset, 'params', '{}'::jsonb);
    elsif v_item.source_url is not null then
      return jsonb_build_object('input_key', 'url:' || v_item.source_url, 'params', '{}'::jsonb);
    end if;
  end if;
  return null;
end;
$$;

-- Redefined from 0016 (the latest definition). Only the assets branch changes: an original on a video item
-- ensures the transcribe job, as a snapshot ensures the archive job.
create or replace function app_private.after_change(p_uid uuid, p_entity text, p_id uuid, p_op text, p_actor text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  v_kind text;
  v_item uuid := p_id;
begin
  if p_entity = 'reminders' then
    if p_op = 'upsert' and p_actor ~ '^device:' then
      perform app_private.reminder_recompute(p_uid, p_id, true);
    end if;
    return;
  end if;
  if p_actor in ('system', 'worker') then
    return;
  end if;
  if p_entity = 'items' and p_op in ('delete', 'purge') then
    perform app_private.jobs_cancel(p_uid, p_id);
    return;
  end if;
  if p_entity = 'items' then
    select case i.type when 'product' then 'polish' when 'auction' then 'polish' when 'article' then 'archive'
             when 'video' then 'transcribe' else (
               select 'archive' from public.reading_content r where r.user_id = p_uid and r.id = i.id) end
      into v_kind from public.items i where i.id = p_id;
  elsif p_entity = 'product_details' then
    v_kind := 'polish';
  elsif p_entity = 'reading_content' then
    v_kind := 'archive';
  elsif p_entity = 'transcripts' then
    v_kind := 'transcribe';
  elsif p_entity = 'assets' then
    select case a.role when 'snapshot' then 'archive' else 'transcribe' end, a.item_id into v_kind, v_item
    from public.assets a join public.items i on i.id = a.item_id
    where a.id = p_id and (a.role = 'snapshot' or (a.role = 'original' and i.type = 'video'));
  end if;
  if v_kind is not null then
    perform app_private.jobs_ensure(p_uid, v_item, v_kind);
  end if;
end;
$$;

revoke all on function app_private.job_input(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.after_change(uuid, text, uuid, text, text) from public, anon, authenticated, service_role;
