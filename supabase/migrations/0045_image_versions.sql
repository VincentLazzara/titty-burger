-- Image versions and hosted cut-outs (WP-10.63, ADR-0021 §1 and §2; the user, 2026-11-15: "make it save the
-- original. and the cutout"). An item keeps several images of itself, and the user picks the one it shows.
--
-- assets:
--   role gains `cutout` (the raw transparent cut-out, at work size) and `effect` (a baked effect). Both live in
--     bucket derived (assets_bucket_role_check sends every role but the four originals there already).
--   acquisition gains `edit`: an image the browser baked from another asset.
--   source_asset_id: the asset it was made from, a live asset of the same item (apply_change checks this; refs
--     only check the owner). label: a name the user typed, 1 to 80 characters, else null. edit_params: a JSON
--     object; a cut-out's is {run, model}, an effect's is {effect, preset, params, v}. All three are create-only.
--     Shape: cutout and effect carry edit_params and a source; polished may carry a source (its cut-out); no other
--     role carries any of the three, and only cutout and effect carry a label.
--   Clients may delete an `effect` asset, and only that role (op delete). The item's shown version is refused:
--     the user shows another first. A deleted version keeps its bytes until the item is purged (storage GC keeps
--     every object an assets row names).
--   No foreign key for source_asset_id, as for items.cover_asset_id: assets are purged with their item in one
--     statement, and the checks below already hold the user's lock.
-- items.shown_asset_id: the version the item shows everywhere, client-written, last-writer-wins. Null is today's
--   rule (tools/fixtures/shown-image-cases.json). A non-null value must name a live, uploaded image/* asset of the
--   same item with role original, screenshot, preview, polished, cutout or effect (never thumbnail: status and the
--   Mac treat every thumbnail as required). A purge nulls it. Writing it never starts a polish job: job_input keys
--   on cover_asset_id and polish_params only, so jobs_ensure finds the same input_key and changes nothing.
--
-- Cut-outs (ADR-0021 §2): the browser still claims polish jobs, but fal.ai makes the mask (Edge Function cutout).
--   polish_claim_mine's reply gains the top-level key `cutout`: null, or the stored cut-out the claimer may reuse
--     instead of calling fal ({id, bucket, storage_path, sha256, mime, width, height}): the newest live, uploaded
--     `cutout` asset of the job's item whose source is the job's input asset and whose edit_params.run equals the
--     job's params.run (a missing run is 0). A padding or shadow change composes from it; Re-run bumps run and
--     misses.
--   polish_complete_mine takes an optional `cutout` object (validated as `asset` is). The outputs are the cut-out
--     first (role cutout, source the job's input asset, edit_params {run, model: fal-birefnet-v2}), then the
--     polished image (source the cut-out). Without a new cut-out, asset.source_cutout_id may name the one the claim
--     handed out; the polished image's source is then that. Sources come from the job row, never the payload.
--   polish_cutout_begin_mine({protocol_version, job_id, claim_token}) -> {status: ok, call_id, remaining} |
--     {status: cap_reached, retry_at} | {status: invalid | superseded | cancelled}: the Edge Function calls it
--     with the caller's JWT before each fal call. It needs the caller's running polish job with that claim, keeps
--     a per-user daily cap (UTC day, cutout_daily_cap, 300), and records the attempt before the call, so failed
--     calls count too.
--   polish_cutout_end_mine({protocol_version, call_id, outcome, ms, billable_units}) -> {status: ok | invalid}:
--     the function records how the call ended, once per call.
--   app_private.cutout_calls is not synced; prune_cutout_calls forgets rows after 90 days (nightly cron).

-- ---------------------------------------------------------------------------------------------
-- assets: roles, acquisition, provenance columns
-- ---------------------------------------------------------------------------------------------

alter table public.assets drop constraint assets_role_check;
alter table public.assets add constraint assets_role_check check (role in (
  'original', 'screenshot', 'thumbnail', 'polished', 'article_image', 'article_html', 'transcript', 'snapshot',
  'preview', 'icon', 'note_image', 'sketch', 'sketch_data', 'cutout', 'effect'));

alter table public.assets drop constraint assets_acquisition_check;
alter table public.assets add constraint assets_acquisition_check check (acquisition in (
  'page_local', 'page_local_reencoded', 'background_fetch', 'server_fetch', 'screenshot', 'share', 'import',
  'worker', 'edit'));

alter table public.assets add column source_asset_id uuid;
alter table public.assets add column label text
  constraint assets_label_check check (label is null or char_length(label) between 1 and 80);
alter table public.assets add column edit_params jsonb
  constraint assets_edit_params_check check (edit_params is null or jsonb_typeof(edit_params) = 'object');
alter table public.assets add constraint assets_version_shape_check check (
  (role in ('cutout', 'effect')) = (edit_params is not null)
  and (role in ('cutout', 'effect') or label is null)
  and (role not in ('cutout', 'effect') or source_asset_id is not null)
  and (role in ('polished', 'cutout', 'effect') or source_asset_id is null)
  and source_asset_id is distinct from id);

comment on column public.assets.source_asset_id is
  'The asset this one was made from (cutout, effect, polished); always an asset of the same item (ADR-0021).';
comment on column public.assets.label is 'A version name the user typed; null otherwise (ADR-0021).';
comment on column public.assets.edit_params is
  'How a version was made: cutout {run, model}; effect {effect, preset, params, v} (ADR-0021).';

alter table public.items add column shown_asset_id uuid; -- no foreign key, as for cover_asset_id
comment on column public.items.shown_asset_id is
  'The version the item shows; null is the default rule (tools/fixtures/shown-image-cases.json, ADR-0021).';

-- ---------------------------------------------------------------------------------------------
-- Entity catalog
-- ---------------------------------------------------------------------------------------------

alter function app_private.entity_spec(text) rename to entity_spec_0041;

create function app_private.entity_spec(p_entity text) returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_entity
    when 'items' then app_private.entity_spec_0041(p_entity) || jsonb_build_object(
      'write', (app_private.entity_spec_0041(p_entity) -> 'write') || '["shown_asset_id"]'::jsonb,
      'refs', (app_private.entity_spec_0041(p_entity) -> 'refs') || '{"shown_asset_id": "assets"}'::jsonb)
    -- delete is true in the catalog; apply_change below allows it for role effect only.
    when 'assets' then app_private.entity_spec_0041(p_entity) || jsonb_build_object(
      'create', (app_private.entity_spec_0041(p_entity) -> 'create')
        || '["source_asset_id", "label", "edit_params"]'::jsonb,
      'refs', (app_private.entity_spec_0041(p_entity) -> 'refs') || '{"source_asset_id": "assets"}'::jsonb,
      'delete', true)
    else app_private.entity_spec_0041(p_entity)
  end
$$;

-- ---------------------------------------------------------------------------------------------
-- apply_change: same-item checks, effect deletes
-- ---------------------------------------------------------------------------------------------

-- Before the 0032 version, under the user's lock (lock_user is re-entrant within the transaction):
--   assets delete: only role effect, and not while it is its item's shown_asset_id.
--   assets create with source_asset_id: the source is a live asset of the same item (any actor: job outputs too).
--   items write of a non-null shown_asset_id: a live, uploaded image of the same item with a version role. A
--     client write that loses last-writer-wins anyway (its version, clamped as 0005 clamps it, is not newer) is not
--     checked, so a stale write is dropped as any stale write is, not refused.
-- A purged item, a missing row or a malformed id is left to the 0032 version, which answers as before.
alter function app_private.apply_change(uuid, text, uuid, text, jsonb, text) rename to apply_change_0032;

create function app_private.apply_change(
  p_uid uuid, p_entity text, p_id uuid, p_op text, p_payload jsonb, p_actor text
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fields jsonb := case when jsonb_typeof(p_payload -> 'fields') = 'object' then p_payload -> 'fields' end;
  v_asset public.assets;
  v_item public.items;
  v_ref uuid;
  v_ver text;
begin
  if p_uid is null or p_id is null or p_entity is null or p_entity not in ('assets', 'items') then
    return app_private.apply_change_0032(p_uid, p_entity, p_id, p_op, p_payload, p_actor);
  end if;

  if p_entity = 'assets' and p_op = 'delete' then
    perform app_private.lock_user(p_uid);
    select * into v_asset from public.assets a where a.id = p_id and a.user_id = p_uid;
    if v_asset.id is not null
       and exists (select 1 from public.items i where i.id = v_asset.item_id and i.purged_at is null) then
      if v_asset.role <> 'effect' then
        return jsonb_build_object('status', 'invalid', 'detail', 'op delete is not supported for assets');
      end if;
      if exists (select 1 from public.items i where i.id = v_asset.item_id and i.shown_asset_id = p_id) then
        return jsonb_build_object('status', 'invalid', 'field', 'id',
          'detail', 'the item shows this version; show another one first');
      end if;
    end if;

  elsif p_entity = 'assets' and p_op = 'upsert' and jsonb_typeof(v_fields -> 'source_asset_id') = 'string' then
    v_ref := app_private.try_uuid(v_fields ->> 'source_asset_id');
    perform app_private.lock_user(p_uid);
    select * into v_item from public.items i
    where i.user_id = p_uid and i.id = app_private.try_uuid(v_fields ->> 'item_id');
    if v_ref is not null and v_item.purged_at is null
       and not exists (select 1 from public.assets a where a.id = p_id) then
      select * into v_asset from public.assets a where a.id = v_ref;
      if v_asset.id is null or v_asset.user_id <> p_uid then
        return jsonb_build_object('status', 'forbidden_reference', 'field', 'source_asset_id');
      end if;
      if v_asset.item_id is distinct from v_item.id or v_asset.deleted_at is not null then
        return jsonb_build_object('status', 'invalid', 'field', 'source_asset_id',
          'detail', 'source_asset_id must be a live asset of the same item');
      end if;
    end if;

  elsif p_entity = 'items' and p_op = 'upsert' and jsonb_typeof(v_fields -> 'shown_asset_id') = 'string' then
    v_ref := app_private.try_uuid(v_fields ->> 'shown_asset_id');
    perform app_private.lock_user(p_uid);
    select * into v_item from public.items i where i.id = p_id;
    v_ver := p_payload -> 'versions' ->> 'shown_asset_id';
    if v_ref is not null and v_item.purged_at is null
       and (v_item.id is null or v_item.user_id = p_uid)
       and not (p_actor ~ '^device:' and v_item.id is not null and app_private.hlc_valid(v_ver)
                and not app_private.hlc_newer(
                  app_private.hlc_clamp_over(v_ver, app_private.epoch_ms(now()), v_item.field_versions ->> 'shown_asset_id'),
                  v_item.field_versions ->> 'shown_asset_id')) then
      select * into v_asset from public.assets a where a.id = v_ref;
      if v_asset.id is null or v_asset.user_id <> p_uid then
        return jsonb_build_object('status', 'forbidden_reference', 'field', 'shown_asset_id');
      end if;
      if v_asset.item_id <> p_id or v_asset.deleted_at is not null or v_asset.state <> 'uploaded'
         or v_asset.mime not like 'image/%'
         or v_asset.role not in ('original', 'screenshot', 'preview', 'polished', 'cutout', 'effect') then
        return jsonb_build_object('status', 'invalid', 'field', 'shown_asset_id',
          'detail', 'shown_asset_id must be a live, uploaded image of the same item');
      end if;
    end if;
  end if;
  return app_private.apply_change_0032(p_uid, p_entity, p_id, p_op, p_payload, p_actor);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Purge
-- ---------------------------------------------------------------------------------------------

alter function app_private.purge_item(uuid, uuid, text) rename to purge_item_0039;

-- 02 §7: a purge nulls the content columns; purge_item_0039 writes the tombstone (its seq is the ack).
create function app_private.purge_item(p_uid uuid, p_item_id uuid, p_actor text) returns bigint
language plpgsql
set search_path = ''
as $$
begin
  update public.items i set shown_asset_id = null where i.user_id = p_uid and i.id = p_item_id;
  return app_private.purge_item_0039(p_uid, p_item_id, p_actor);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Job outputs: a polish job writes polished and cutout
-- ---------------------------------------------------------------------------------------------

-- 0033's job_output (0038 delegates every output but a null title to it), plus: a polish job may write role
-- cutout, and a cut-out's source is always the job's input asset, whoever completes the job.
create or replace function app_private.job_output_0033(p_job app_private.jobs, p_out jsonb) returns jsonb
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
    when 'polish' then array['polished', 'cutout'] when 'archive' then array['article_html', 'article_image']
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
    if v_fields ->> 'role' = 'cutout' then
      v_fields := v_fields || jsonb_build_object('source_asset_id', p_job.input_asset_id);
    end if;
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

-- ---------------------------------------------------------------------------------------------
-- The stored cut-out a polish job may reuse
-- ---------------------------------------------------------------------------------------------

-- The newest live, uploaded cut-out of the job's item made from the job's input asset with the job's run. The claim
-- hands it out, and polish_complete_mine accepts only it as asset.source_cutout_id.
create function app_private.polish_job_cutout(p_job app_private.jobs) returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object('id', a.id, 'bucket', a.bucket, 'storage_path', a.storage_path, 'sha256', a.sha256,
    'mime', a.mime, 'width', a.width, 'height', a.height)
  from public.assets a
  where p_job.kind = 'polish' and a.user_id = p_job.user_id and a.item_id = p_job.item_id and a.role = 'cutout'
    and a.state = 'uploaded' and a.deleted_at is null and a.source_asset_id = p_job.input_asset_id
    and coalesce(a.edit_params -> 'run', '0'::jsonb) = coalesce(p_job.params -> 'run', '0'::jsonb)
  order by a.created_at desc, a.id desc
  limit 1
$$;

-- One output image of polish_complete_mine (0026's checks): null when valid, else the error object. p_name is asset
-- or cutout; a cut-out's fields are reported as cutout.<field>. p_extra names keys the object may carry as well.
create function app_private.polish_output_invalid(p_obj jsonb, p_uid uuid, p_name text, p_role text, p_extra text[])
returns jsonb
language plpgsql
immutable
set search_path = ''
as $$
declare
  v_pre text := case when p_name = 'asset' then '' else p_name || '.' end;
  v_path text := p_uid || '/' || (p_obj ->> 'sha256');
  v_keys text[] := array['id', 'sha256', 'bytes', 'mime', 'width', 'height', 'role', 'bucket', 'storage_path']
    || p_extra;
begin
  if jsonb_typeof(p_obj) is distinct from 'object' then
    return jsonb_build_object('field', p_name, 'detail', p_name || ' must be an object');
  elsif exists (select 1 from jsonb_object_keys(p_obj) k where k <> all(v_keys)) then
    return jsonb_build_object('field', p_name,
      'detail', format('%s has only %s', p_name, array_to_string(v_keys, ', ')));
  elsif coalesce(p_obj ->> 'sha256', '') !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('field', v_pre || 'sha256', 'detail', 'sha256 must be 64 lower-case hex digits');
  elsif coalesce(p_obj ->> 'mime', '') not in ('image/webp', 'image/png') then
    return jsonb_build_object('field', v_pre || 'mime', 'detail', 'a cut-out is image/webp or image/png');
  elsif app_private.int_param(p_obj, 'bytes') is null or app_private.int_param(p_obj, 'bytes') <= 0 then
    return jsonb_build_object('field', v_pre || 'bytes', 'detail', 'bytes must be a positive integer');
  elsif coalesce(app_private.int_param(p_obj, 'width'), 0) not between 1 and 8192
        or coalesce(app_private.int_param(p_obj, 'height'), 0) not between 1 and 8192 then
    return jsonb_build_object('field', v_pre || 'width', 'detail', 'width and height must be 1 to 8192');
  elsif p_obj ? 'role' and p_obj -> 'role' is distinct from to_jsonb(p_role) then
    return jsonb_build_object('field', v_pre || 'role', 'detail', format('this image has role %s', p_role));
  elsif p_obj ? 'bucket' and p_obj -> 'bucket' is distinct from '"derived"'::jsonb then
    return jsonb_build_object('field', v_pre || 'bucket', 'detail', 'a cut-out is in bucket derived');
  elsif p_obj ? 'storage_path' and p_obj -> 'storage_path' is distinct from to_jsonb(v_path) then
    return jsonb_build_object('field', v_pre || 'storage_path', 'detail', 'a cut-out is at {user_id}/{sha256}');
  elsif p_obj ? 'id' and app_private.try_uuid(p_obj ->> 'id') is null then
    return jsonb_build_object('field', v_pre || 'id', 'detail', 'id must be a uuid');
  end if;
  return null;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- polish_claim_mine: the reply names the stored cut-out
-- ---------------------------------------------------------------------------------------------

-- 0026's polish_claim_mine, plus the top-level key cutout: polish_job_cutout of the claimed job, else null.
create or replace function public.polish_claim_mine(p jsonb) returns jsonb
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
  v_cutout jsonb;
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
    v_cutout := app_private.polish_job_cutout(v_job);
    exit;
  end loop;

  if v_failed then
    perform app_private.broadcast_latest(v_uid);
  end if;
  return jsonb_build_object('status', case when v_out is null then 'none' else 'claimed' end, 'job', v_out,
    'cutout', v_cutout, 'upgrade_required', false, 'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- polish_complete_mine: the raw cut-out as a second output
-- ---------------------------------------------------------------------------------------------

-- 0026's polish_complete_mine, plus the optional cutout object and asset.source_cutout_id (see the header). The
-- taken-id and stored cut-out checks run only for a call job_complete would apply (running, this claim, this
-- input_key), under the user's lock; any other call goes to job_complete, which answers superseded, cancelled or
-- done and writes nothing.
create or replace function public.polish_complete_mine(p jsonb) returns jsonb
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
  v_cutout jsonb := case when jsonb_typeof(p -> 'cutout') = 'null' then null else p -> 'cutout' end;
  v_job app_private.jobs;
  v_held boolean;
  v_id uuid;
  v_cut_id uuid;
  v_source uuid;
  v_reuse uuid;
  v_outputs jsonb := '[]'::jsonb;
  v_invalid jsonb;
begin
  perform app_private.require_object(p);
  v_gate := coalesce(app_private.protocol_check(p), app_private.polish_mine_gate(p, v_uid));
  if v_gate is not null then
    return v_gate;
  end if;
  v_invalid := app_private.polish_output_invalid(v_asset, v_uid, 'asset', 'polished', array['source_cutout_id']);
  if v_invalid is null and v_cutout is not null then
    v_invalid := app_private.polish_output_invalid(v_cutout, v_uid, 'cutout', 'cutout', '{}');
  end if;
  if v_invalid is null and v_asset ? 'source_cutout_id' then
    v_reuse := app_private.try_uuid(v_asset ->> 'source_cutout_id');
    if v_reuse is null then
      v_invalid := jsonb_build_object('field', 'source_cutout_id', 'detail', 'source_cutout_id must be a uuid');
    elsif v_cutout is not null then
      v_invalid := jsonb_build_object('field', 'source_cutout_id',
        'detail', 'a completion names a new cut-out or a stored one, not both');
    end if;
  end if;
  if v_invalid is null and v_cutout ? 'id' and v_asset ? 'id'
     and (v_cutout ->> 'id')::uuid = (v_asset ->> 'id')::uuid then
    v_invalid := jsonb_build_object('field', 'cutout.id', 'detail', 'the cut-out and the polished image need two ids');
  end if;
  if v_invalid is null then
    -- The user's lock first (0010 order: user, then the job row in job_gate), so no asset write races the checks.
    perform app_private.lock_user(v_uid);
    select * into v_job from app_private.jobs j where j.id = (p ->> 'job_id')::uuid;
    v_held := v_job.state = 'running' and v_job.claim_token = app_private.try_uuid(p ->> 'claim_token')
      and v_job.input_key is not distinct from p ->> 'input_key';
    if v_held and v_asset ? 'id'
       and exists (select 1 from public.assets a where a.id = (v_asset ->> 'id')::uuid) then
      v_invalid := jsonb_build_object('field', 'id', 'detail', 'id is an asset already');
    elsif v_held and v_cutout ? 'id'
       and exists (select 1 from public.assets a where a.id = (v_cutout ->> 'id')::uuid) then
      v_invalid := jsonb_build_object('field', 'cutout.id', 'detail', 'id is an asset already');
    elsif v_held and v_reuse is not null
       and v_reuse is distinct from app_private.try_uuid(app_private.polish_job_cutout(v_job) ->> 'id') then
      v_invalid := jsonb_build_object('field', 'source_cutout_id',
        'detail', 'source_cutout_id is not the stored cut-out of this job''s cover and run');
    end if;
  end if;
  if v_invalid is not null then
    return jsonb_build_object('status', 'invalid', 'error', v_invalid,
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;

  if v_cutout is not null then
    v_cut_id := coalesce(app_private.try_uuid(v_cutout ->> 'id'), app_private.uuid_v7());
    v_outputs := jsonb_build_array(jsonb_build_object('entity', 'assets', 'id', v_cut_id,
      'fields', jsonb_build_object('role', 'cutout', 'mime', v_cutout ->> 'mime',
        'bytes', app_private.int_param(v_cutout, 'bytes'), 'sha256', v_cutout ->> 'sha256',
        'width', app_private.int_param(v_cutout, 'width'), 'height', app_private.int_param(v_cutout, 'height'),
        'source_asset_id', v_job.input_asset_id,
        'edit_params', jsonb_build_object('run', coalesce(v_job.params -> 'run', '0'::jsonb),
          'model', 'fal-birefnet-v2'))));
    v_source := v_cut_id;
  elsif v_held then
    v_source := v_reuse;
  end if;
  v_id := coalesce(app_private.try_uuid(v_asset ->> 'id'), app_private.uuid_v7());
  v_outputs := v_outputs || jsonb_build_array(jsonb_build_object('entity', 'assets', 'id', v_id,
    'fields', jsonb_build_object('role', 'polished', 'mime', v_asset ->> 'mime',
      'bytes', app_private.int_param(v_asset, 'bytes'), 'sha256', v_asset ->> 'sha256',
      'width', app_private.int_param(v_asset, 'width'), 'height', app_private.int_param(v_asset, 'height'),
      'source_asset_id', v_source)));
  return public.job_complete(jsonb_build_object('job_id', p -> 'job_id', 'claim_token', p -> 'claim_token',
    'input_key', p -> 'input_key', 'outputs', v_outputs));
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- The fal call log and its daily cap
-- ---------------------------------------------------------------------------------------------

create table app_private.cutout_calls (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  job_id uuid not null, -- no foreign key: account deletion removes jobs before the user
  at timestamptz not null default now(),
  outcome text check (outcome in (
    'ok', 'unavailable', 'busy', 'unreadable', 'too_large', 'failed', 'timeout', 'bad_output')),
  ms int check (ms between 0 and 600000),
  billable_units numeric check (billable_units >= 0)
);
create index cutout_calls_user_at_idx on app_private.cutout_calls (user_id, at);
create index cutout_calls_at_idx on app_private.cutout_calls (at);
alter table app_private.cutout_calls enable row level security;
revoke all on table app_private.cutout_calls from public, anon, authenticated, service_role;

-- fal cut-outs a user gets per UTC day (ADR-0021: cost is bounded by this cap, job attempts and reuse).
create function app_private.cutout_daily_cap(p_uid uuid) returns int
language sql
stable
set search_path = ''
as $$
  select 300
$$;

create function public.polish_cutout_begin_mine(p jsonb) returns jsonb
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
  v_day timestamptz := date_trunc('day', now());
  v_cap int := app_private.cutout_daily_cap(v_uid);
  v_used int;
  v_id uuid := app_private.uuid_v7();
begin
  perform app_private.require_object(p);
  v_gate := coalesce(app_private.protocol_check(p), app_private.polish_mine_gate(p, v_uid));
  if v_gate is not null then
    return v_gate;
  end if;
  -- job_gate takes the user's lock, then the job row: one user's begins count one at a time.
  v_status := app_private.job_gate(jsonb_build_object('job_id', p -> 'job_id', 'claim_token', p -> 'claim_token'),
    true);
  if v_status is not null then
    return jsonb_build_object('status', v_status, 'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  select count(*) into v_used from app_private.cutout_calls c where c.user_id = v_uid and c.at >= v_day;
  if v_used >= v_cap then
    return jsonb_build_object('status', 'cap_reached', 'retry_at', app_private.iso_utc(v_day + interval '1 day'),
      'server_time', app_private.iso_utc(clock_timestamp()));
  end if;
  insert into app_private.cutout_calls (id, user_id, job_id) values (v_id, v_uid, (p ->> 'job_id')::uuid);
  return jsonb_build_object('status', 'ok', 'call_id', v_id, 'remaining', v_cap - v_used - 1,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

create function public.polish_cutout_end_mine(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = ''
set statement_timeout = '30s'
set timezone = 'UTC'
as $$
declare
  v_uid uuid := app_private.require_uid();
  v_gate jsonb;
  v_id uuid := app_private.try_uuid(p ->> 'call_id');
  v_units numeric;
begin
  perform app_private.require_object(p);
  v_gate := app_private.protocol_check(p);
  if v_gate is not null then
    return v_gate;
  end if;
  if jsonb_typeof(p -> 'billable_units') = 'number' then
    v_units := (p ->> 'billable_units')::numeric;
  elsif jsonb_typeof(p -> 'billable_units') is distinct from 'null' and p ? 'billable_units' then
    raise exception 'billable_units must be a number' using errcode = '22023';
  end if;
  update app_private.cutout_calls c
  set outcome = p ->> 'outcome', ms = least(app_private.int_param(p, 'ms'), 600000), billable_units = v_units
  where c.id = v_id and c.user_id = v_uid and c.outcome is null
    and p ->> 'outcome' in ('ok', 'unavailable', 'busy', 'unreadable', 'too_large', 'failed', 'timeout', 'bad_output')
    and coalesce(v_units, 0) >= 0;
  return jsonb_build_object('status', case when found then 'ok' else 'invalid' end,
    'server_time', app_private.iso_utc(clock_timestamp()));
end;
$$;

-- Retention (02 §9): the call log is kept 90 days.
create function app_private.prune_cutout_calls(p_now timestamptz default now()) returns int
language plpgsql
set search_path = ''
as $$
declare
  v_n int;
begin
  delete from app_private.cutout_calls c where c.at < p_now - interval '90 days';
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- cron.schedule with a job name replaces an entry of the same name, so a reset applies this file again cleanly.
select cron.schedule('saver-prune-cutout-calls', '20 3 * * *', 'select app_private.prune_cutout_calls(now())');

revoke all on function app_private.entity_spec_0041(text) from public, anon, authenticated, service_role;
revoke all on function app_private.entity_spec(text) from public, anon, authenticated, service_role;
revoke all on function app_private.apply_change_0032(uuid, text, uuid, text, jsonb, text)
  from public, anon, authenticated, service_role;
revoke all on function app_private.apply_change(uuid, text, uuid, text, jsonb, text)
  from public, anon, authenticated, service_role;
revoke all on function app_private.purge_item_0039(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.purge_item(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.job_output_0033(app_private.jobs, jsonb) from public, anon, authenticated, service_role;
revoke all on function app_private.polish_job_cutout(app_private.jobs) from public, anon, authenticated, service_role;
revoke all on function app_private.polish_output_invalid(jsonb, uuid, text, text, text[])
  from public, anon, authenticated, service_role;
revoke all on function app_private.cutout_daily_cap(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.prune_cutout_calls(timestamptz) from public, anon, authenticated, service_role;
revoke all on function public.polish_claim_mine(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.polish_complete_mine(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.polish_cutout_begin_mine(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.polish_cutout_end_mine(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.polish_claim_mine(jsonb) to authenticated;
grant execute on function public.polish_complete_mine(jsonb) to authenticated;
grant execute on function public.polish_cutout_begin_mine(jsonb) to authenticated;
grant execute on function public.polish_cutout_end_mine(jsonb) to authenticated;
