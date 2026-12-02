-- Tombstones and retention (WP-0.5d, docs/dev-plan/02 §7, §9, 03 pg_cron): purge ("Delete now" and the Trash
-- sweep), compact_change_log, prune_receipts. apply_change (0005) runs ops restore and purge. Every function is
-- internal.
--
-- Sweeps: a per-user function does the work under the user's lock; a procedure iterates users and commits after
-- each one (02 §1). Procedures have no SET clause, because PostgreSQL refuses COMMIT in a procedure with one, so
-- every name in them is schema-qualified. Callers inside a transaction (pgTAP, test_run_cron) pass
-- p_commit => false.

create index change_log_at_idx on app_private.change_log (at);

-- ---------------------------------------------------------------------------------------------
-- Purge
-- ---------------------------------------------------------------------------------------------

-- Hard-deletes rows of one entity and logs op purge for each, with its own seq. Returns the count.
create function app_private.purge_rows(p_uid uuid, p_entity text, p_ids uuid[], p_actor text) returns int
language plpgsql
set search_path = ''
as $$
declare
  v_deleted uuid[];
  v_id uuid;
begin
  if coalesce(cardinality(p_ids), 0) = 0 then
    return 0;
  end if;
  execute format(
    'with d as (delete from public.%I where user_id = $1 and id = any($2) returning id)
     select coalesce(array_agg(id order by id), ''{}'') from d', p_entity)
    into v_deleted using p_uid, p_ids;
  foreach v_id in array v_deleted loop
    perform app_private.log_change(p_uid, app_private.next_seq(p_uid), p_entity, v_id, 'purge', p_actor);
  end loop;
  return cardinality(v_deleted);
end;
$$;

-- 02 §7 purge: children hard-deleted (change_log op purge each), content columns nulled, the item row kept as a
-- tombstone forever. Comparisons that point at the item go too. Called by apply_change under the user's lock.
-- Returns the seq of the item's tombstone, which is above every child's purge entry.
create function app_private.purge_item(p_uid uuid, p_item_id uuid, p_actor text) returns bigint
language plpgsql
set search_path = ''
as $$
declare
  v_reminders uuid[] := array(select r.id from public.reminders r where r.user_id = p_uid and r.item_id = p_item_id);
  v_seq bigint;
begin
  perform app_private.purge_rows(p_uid, 'reminder_deliveries', array(
    select d.id from public.reminder_deliveries d where d.user_id = p_uid and d.reminder_id = any(v_reminders)), p_actor);
  perform app_private.purge_rows(p_uid, 'reminder_schedule_state', array(
    select s.id from public.reminder_schedule_state s where s.user_id = p_uid and s.reminder_id = any(v_reminders)),
    p_actor);
  perform app_private.purge_rows(p_uid, 'reminders', v_reminders, p_actor);
  perform app_private.purge_rows(p_uid, 'reading_content', array[p_item_id], p_actor);
  perform app_private.purge_rows(p_uid, 'transcripts', array[p_item_id], p_actor);
  perform app_private.purge_rows(p_uid, 'product_details', array[p_item_id], p_actor);
  perform app_private.purge_rows(p_uid, 'auction_details', array[p_item_id], p_actor);
  perform app_private.purge_rows(p_uid, 'price_observations', array(
    select o.id from public.price_observations o where o.user_id = p_uid and o.item_id = p_item_id), p_actor);
  perform app_private.purge_rows(p_uid, 'item_links', array(
    select l.id from public.item_links l
    where l.user_id = p_uid and (l.item_id = p_item_id or l.related_item_id = p_item_id)), p_actor);
  perform app_private.purge_rows(p_uid, 'item_collections', array(
    select c.id from public.item_collections c where c.user_id = p_uid and c.item_id = p_item_id), p_actor);
  perform app_private.purge_rows(p_uid, 'item_tags', array(
    select t.id from public.item_tags t where t.user_id = p_uid and t.item_id = p_item_id), p_actor);
  perform app_private.purge_rows(p_uid, 'note_revisions', array(
    select r.id from public.note_revisions r where r.user_id = p_uid and r.item_id = p_item_id), p_actor);
  perform app_private.purge_rows(p_uid, 'assets', array(
    select a.id from public.assets a where a.user_id = p_uid and a.item_id = p_item_id), p_actor);
  delete from app_private.refresh_leases l where l.user_id = p_uid and l.item_id = p_item_id;

  v_seq := app_private.next_seq(p_uid);
  update public.items i set
    title = null, body_md = null, source_url = null, source_title = null, source_domain = null,
    dominant_color = null, cover_asset_id = null, conflict = false,
    purged_at = now(), deleted_at = coalesce(i.deleted_at, now()),
    field_versions = case when i.deleted_at is null
      then i.field_versions || jsonb_build_object('deleted_at',
        app_private.hlc_server_after(i.field_versions ->> 'deleted_at'))
      else i.field_versions end,
    seq = v_seq, updated_at = now()
  where i.user_id = p_uid and i.id = p_item_id;
  perform app_private.log_change(p_uid, v_seq, 'items', p_item_id, 'upsert', p_actor);
  return v_seq;
end;
$$;

-- Announces the user's last seq (once per RPC or per user in a sweep).
create function app_private.broadcast_latest(p_uid uuid) returns void
language plpgsql
set search_path = ''
as $$
declare
  v_seq bigint;
begin
  select c.next_seq - 1 into v_seq from app_private.sync_counters c where c.user_id = p_uid;
  if v_seq > 0 then
    perform app_private.broadcast(p_uid, v_seq);
  end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- sweep_trash (02 §9): items in Trash for more than 30 days are purged as actor cron.
-- ---------------------------------------------------------------------------------------------

create function app_private.sweep_trash_user(p_uid uuid, p_now timestamptz) returns int
language plpgsql
set search_path = ''
as $$
declare
  v_id uuid;
  v_res jsonb;
  v_count int := 0;
begin
  perform app_private.lock_user(p_uid);
  for v_id in
    select i.id from public.items i
    where i.user_id = p_uid and i.deleted_at < p_now - interval '30 days' and i.purged_at is null
    order by i.id
  loop
    v_res := app_private.apply_change(p_uid, 'items', v_id, 'purge', '{}', 'cron');
    if v_res ->> 'status' <> 'applied' then
      raise exception 'sweep_trash: item % not purged: %', v_id, v_res;
    end if;
    v_count := v_count + 1;
  end loop;
  if v_count > 0 then
    perform app_private.broadcast_latest(p_uid);
  end if;
  return v_count;
end;
$$;

create procedure app_private.sweep_trash(p_now timestamptz default now(), p_commit boolean default true)
language plpgsql
as $$
declare
  v_uid uuid;
begin
  for v_uid in
    select distinct i.user_id from public.items i
    where i.deleted_at < p_now - interval '30 days' and i.purged_at is null
  loop
    perform app_private.sweep_trash_user(v_uid, p_now);
    if p_commit then
      commit;
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- compact_change_log (02 §9): entries older than 30 days go; compaction_floor rises to the highest seq removed,
-- so a cursor below it gets full_resync_required. Every entry above the floor stays.
-- ---------------------------------------------------------------------------------------------

create function app_private.compact_change_log_user(p_uid uuid, p_now timestamptz) returns bigint
language plpgsql
set search_path = ''
as $$
declare
  v_floor bigint;
begin
  perform app_private.lock_user(p_uid);
  select max(l.seq) into v_floor from app_private.change_log l
  where l.user_id = p_uid and l.at < p_now - interval '30 days';
  if v_floor is null then
    return null;
  end if;
  delete from app_private.change_log l where l.user_id = p_uid and l.seq <= v_floor;
  update app_private.sync_counters c set compaction_floor = greatest(c.compaction_floor, v_floor)
  where c.user_id = p_uid;
  return v_floor;
end;
$$;

create procedure app_private.compact_change_log(p_now timestamptz default now(), p_commit boolean default true)
language plpgsql
as $$
declare
  v_uid uuid;
begin
  for v_uid in
    select distinct l.user_id from app_private.change_log l where l.at < p_now - interval '30 days'
  loop
    perform app_private.compact_change_log_user(v_uid, p_now);
    if p_commit then
      commit;
    end if;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- prune_receipts (02 §9): receipts are kept 2 years.
-- ---------------------------------------------------------------------------------------------

create function app_private.prune_receipts_user(p_uid uuid, p_now timestamptz) returns int
language plpgsql
set search_path = ''
as $$
declare
  v_count int;
begin
  perform app_private.lock_user(p_uid);
  delete from app_private.change_receipts r where r.user_id = p_uid and r.at < p_now - interval '2 years';
  get diagnostics v_count = row_count;
  return v_count;
end;
$$;

create procedure app_private.prune_receipts(p_now timestamptz default now(), p_commit boolean default true)
language plpgsql
as $$
declare
  v_uid uuid;
begin
  for v_uid in
    select distinct r.user_id from app_private.change_receipts r where r.at < p_now - interval '2 years'
  loop
    perform app_private.prune_receipts_user(v_uid, p_now);
    if p_commit then
      commit;
    end if;
  end loop;
end;
$$;

revoke all on function app_private.purge_rows(uuid, text, uuid[], text) from public, anon, authenticated, service_role;
revoke all on function app_private.purge_item(uuid, uuid, text) from public, anon, authenticated, service_role;
revoke all on function app_private.broadcast_latest(uuid) from public, anon, authenticated, service_role;
revoke all on function app_private.sweep_trash_user(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app_private.compact_change_log_user(uuid, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function app_private.prune_receipts_user(uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on procedure app_private.sweep_trash(timestamptz, boolean) from public, anon, authenticated, service_role;
revoke all on procedure app_private.compact_change_log(timestamptz, boolean)
  from public, anon, authenticated, service_role;
revoke all on procedure app_private.prune_receipts(timestamptz, boolean) from public, anon, authenticated, service_role;
