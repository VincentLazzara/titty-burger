-- Collection pages, review fix (WP-10.14; ADR-0013 §3; review of 2026-11-07): a purged item keeps its places.
--
-- 0024 purged an item's collection_places rows with the item, and every purge is a change_log op that the pull
-- sends as op purge. A Mac build from before collection pages applies a purge of any entity with
-- DELETE FROM <entity>; it has no collection_places table, so SQLite throws, the pull's transaction fails and its
-- cursor never moves again. The Trash sweep (sweep_trash_user, 0009) purges items after 30 days in Trash, so no
-- user action is needed to get there.
--
-- A place carries no content (a collection, an item, a row block and a sort key), so it stays: clients ignore a
-- place whose item is gone (a purged item is no member of any collection, because its item_collections rows are
-- purged), apply_change refuses a write to it (target_deleted: its item is purged), and account deletion still
-- removes it (account_tables, 0024).
--
-- This corrects 0024's header. Old clients ignore page_blocks and collection_places upserts (an entity they do not
-- know loads as nothing), but not purges of them, so the server logs none in normal use:
-- - page_blocks are tombstoned (op delete), never hard-deleted; a deleted collection keeps its page rows;
-- - collection_places are never deleted, and after this migration an item purge leaves them;
-- - purge_account_rows deletes the rows together with the account's change_log, so no pull reports them purged.

-- 0023's purge, without 0024's places. Keeps the name, signature and grants of 0024's purge_item.
create or replace function app_private.purge_item(p_uid uuid, p_item_id uuid, p_actor text) returns bigint
language plpgsql
set search_path = ''
as $$
begin
  return app_private.purge_item_0023(p_uid, p_item_id, p_actor);
end;
$$;

revoke all on function app_private.purge_item(uuid, uuid, text) from public, anon, authenticated, service_role;
