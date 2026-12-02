// Destinations of a save (CAP-02, LIB-02): Inbox, the remembered collection
// (`user_settings.default_collection_id`) or a collection the user picked. Recent collections
// follow the newest `item_collections` adds (21, WP-2.4): removed adds count, deleted collections
// do not. Every helper runs inside the caller's Dexie transaction when there is one.
import type { HudCollection, CollectionChoices } from '../content/hud/types';
import type { Account } from '../sync/engine';

export const RECENT_LIMIT = 5;

type Row = Record<string, unknown> & { id: string };

function named(row: Row): HudCollection {
  return { id: row.id, name: String(row.name ?? '') };
}

async function liveCollections(account: Account): Promise<Map<string, Row>> {
  const rows = (await account.store.rows('collections')) as Row[];
  return new Map(rows.filter((c) => !c.deleted_at).map((c) => [c.id, c]));
}

async function liveCollection(account: Account, id: unknown): Promise<Row | null> {
  if (typeof id !== 'string') return null;
  const row = (await account.store.row('collections', id)) as Row | null;
  return row && !row.deleted_at ? row : null;
}

/** The remembered collection when it is live; null means Inbox. */
export async function rememberedCollection(account: Account): Promise<HudCollection | null> {
  const settings = await account.store.row('user_settings', account.userId);
  const row = await liveCollection(account, settings?.default_collection_id);
  return row ? named(row) : null;
}

async function join(account: Account, itemId: string, collectionId: string): Promise<void> {
  await account.addToCollection(itemId, collectionId);
  await account.applyTagRules(itemId, { kind: 'added_to_collection', collectionId });
}

/**
 * Puts a new item in its destination. `undefined`: the remembered collection (Inbox when there is
 * none). `null`: Inbox. An id: that collection, or Inbox when it was deleted meanwhile.
 */
export async function addToDestination(
  account: Account,
  itemId: string,
  collectionId?: string | null,
): Promise<void> {
  const target =
    collectionId === undefined
      ? (await rememberedCollection(account))?.id
      : (await liveCollection(account, collectionId))?.id;
  if (target) await join(account, itemId, target);
}

/** The live collections of an item, newest add first. */
export async function collectionsOf(account: Account, itemId: string): Promise<HudCollection[]> {
  const adds = ((await account.store.rowsOfItem('item_collections', itemId)) as Row[])
    .filter((a) => a.deleted_at == null)
    .sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const out: HudCollection[] = [];
  for (const add of adds) {
    const row = await liveCollection(account, add.collection_id);
    if (row && !out.some((c) => c.id === row.id)) out.push(named(row));
  }
  return out;
}

/** Moves the item to one collection (null: Inbox): leaves the others, joins the new one. */
export async function moveToCollection(
  account: Account,
  itemId: string,
  collectionId: string | null,
): Promise<void> {
  await account.store.transaction(async () => {
    const target = collectionId === null ? null : await liveCollection(account, collectionId);
    if (collectionId !== null && !target) throw new Error('collection not found');
    const current = await collectionsOf(account, itemId);
    for (const c of current) {
      if (c.id !== collectionId) await account.removeFromCollection(itemId, c.id);
    }
    if (target && !current.some((c) => c.id === target.id)) await join(account, itemId, target.id);
  });
}

/**
 * The newest distinct live collections of the user's adds (UUIDv7 add ids sort by `added_at`),
 * without `exclude`.
 */
export async function recentCollections(
  account: Account,
  exclude: string | null = null,
  limit = RECENT_LIMIT,
): Promise<HudCollection[]> {
  const live = await liveCollections(account);
  const seen = new Set<string>();
  const rows = await account.store.latest('item_collections', limit, (add) => {
    const id = add.collection_id as string;
    if (id === exclude || seen.has(id) || !live.has(id)) return false;
    seen.add(id);
    return true;
  });
  return rows.map((add) => named(live.get(add.collection_id as string)!));
}

/** The HUD picker: remembered, recent, then every live collection by name. */
export async function collectionChoices(account: Account): Promise<CollectionChoices> {
  const remembered = await rememberedCollection(account);
  const recent = await recentCollections(account, remembered?.id ?? null);
  const all = [...(await liveCollections(account)).values()]
    .map(named)
    .sort((a, b) => a.name.localeCompare(b.name));
  return { remembered, recent, all };
}
