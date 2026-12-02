// What the library views read (WP-10.4), live from the account database: the rows behind scopes
// and cards, in one index; assets by item; and per-item reads for the overlay. A collection page
// reads its own rows in a query of its own (usePageRows, WP-10.14, phase-7 review cr #6), so a page
// edit (each keystroke, each whiteboard node) neither rebuilds the index nor gives every view a
// new library, and a library change does not regroup the page.
import { ALL_ON, aiFeaturesOf, withoutKindFaces, type AiFeatures } from '@/core/ai_features';
import type { Account } from '@saver/extension/sync/engine';
import type { Row } from '@saver/extension/sync/merge';
import type { ItemStatus } from '@saver/extension/status';
import { useMemo, useRef } from 'react';
import { compareCreated } from '@/core/instant';
import { LibraryIndex, type LibraryRows } from '@/core/scope';
import { StackIndex } from '@/core/stacks';
import { withAiNames } from '@/core/ai_title';
import { useLive } from './live';

const LIBRARY_ENTITIES = [
  'items',
  'collections',
  'item_collections',
  'item_tags',
  'reading_content',
  'transcripts',
  'assets',
  'tag_rules',
  'product_details',
  'auction_details',
  'devices',
  'user_settings',
  'stacks',
  // WP-10.38: AI titles show in place of the saved title (core/ai_title.ts).
  'item_attributes',
];
const PAGE_ENTITIES = ['page_blocks', 'collection_places'];

export interface Library {
  ready: boolean;
  index: LibraryIndex;
  /** Live assets by item, oldest first. */
  assets: Map<string, Row[]>;
  rules: Row[];
  products: Map<string, Row>;
  auctions: Map<string, Row>;
  devices: Map<string, Row>;
  /** Stacks and their live members (WP-10.24): collapseStacks(items, library.stacks, …). */
  stacks: StackIndex;
  /** The user's AI switches (WP-10.52, user_settings.ai_features). */
  ai: AiFeatures;
}

/**
 * The account database's rows of these entities, by entity. Dexie calls only (useLive). One
 * `equals` read per entity, not one `anyOf`: liveQuery watches an `anyOf` as the one key range
 * from its lowest to its highest value, so the library's read ('assets' … 'user_settings') also
 * ran again on every `page_blocks` write (phase-7 review cr #6).
 */
async function readEntities(account: Account, entities: string[]): Promise<Record<string, Row[]>> {
  const lists = await Promise.all(
    entities.map((e) => account.store.db.rows.where('entity').equals(e).toArray()),
  );
  const by: Record<string, Row[]> = {};
  entities.forEach((e, i) => (by[e] = lists[i].map((r) => r.data)));
  return by;
}

/** One collection's page rows: its blocks (tombstones included) and its places. */
export interface CollectionPageRows {
  blocks: Row[];
  places: Row[];
  /** The page rows of the collections below it (read down, featured links; ADR-0018). */
  below: { blocks: Row[]; places: Row[] };
}

const NO_PAGE_ROWS: CollectionPageRows = {
  blocks: [],
  places: [],
  below: { blocks: [], places: [] },
};

/** One collection's page blocks and places. Dexie calls only (usePageRows). */
export async function readCollectionPageRows(
  account: Account,
  collectionId: string,
  below: ReadonlySet<string> = new Set(),
): Promise<CollectionPageRows> {
  const rows = await readEntities(account, PAGE_ENTITIES);
  const mine = (r: Row) => r.collection_id === collectionId;
  const under = (r: Row) => below.has(r.collection_id as string);
  return {
    blocks: rows.page_blocks.filter(mine),
    places: rows.collection_places.filter(mine),
    below: { blocks: rows.page_blocks.filter(under), places: rows.collection_places.filter(under) },
  };
}

/** The same rows as before: same ids, same versions, same values. */
function sameRows(a: readonly Row[], b: readonly Row[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((r, i) => r === b[i] || JSON.stringify(r) === JSON.stringify(b[i]));
}

/**
 * A collection page's rows, live, in a query of their own (phase-7 review cr #6): an edit on the
 * page (a keystroke, a whiteboard node) changes neither the library index nor the `Library` every
 * other view reads, and an edit on another collection's page gives back the same object, so the
 * page does not draw again. Null while the first read runs; no rows for no collection.
 */
export function usePageRows(
  account: Account,
  collectionId: string | null,
  /** The ids of the collections below it, sorted and joined by ",". */
  belowKey = '',
): CollectionPageRows | null {
  // The rows last read for each collection asked, so an unchanged read gives back the same object.
  // Each read says which collection it is for: a slow read for the page left behind never stands
  // in for this one (it is dropped below), and only lets the next read build a new object.
  const last = useRef<{ id: string; rows: CollectionPageRows } | null>(null);
  const read = useLive(
    async () => {
      if (!collectionId) return null;
      const next = await readCollectionPageRows(
        account,
        collectionId,
        new Set(belowKey ? belowKey.split(',') : []),
      );
      const prev = last.current;
      const rows =
        prev &&
        prev.id === collectionId &&
        sameRows(prev.rows.blocks, next.blocks) &&
        sameRows(prev.rows.places, next.places) &&
        sameRows(prev.rows.below.blocks, next.below.blocks) &&
        sameRows(prev.rows.below.places, next.below.places)
          ? prev.rows
          : next;
      last.current = { id: collectionId, rows };
      return { id: collectionId, rows };
    },
    [account, collectionId, belowKey],
    null as { id: string; rows: CollectionPageRows } | null,
  );
  if (!collectionId) return NO_PAGE_ROWS;
  // A value read for another collection (the query has not run again yet) is not this page's.
  return read?.id === collectionId ? read.rows : null;
}

const EMPTY: LibraryRows = {
  items: [],
  collections: [],
  item_collections: [],
  item_tags: [],
  reading_content: [],
};

export function useLibrary(account: Account): Library {
  const rows = useLive(
    () => readEntities(account, LIBRARY_ENTITIES),
    [account],
    null as Record<string, Row[]> | null,
  );
  const base = useMemo((): Library => {
    if (!rows) {
      return {
        ready: false,
        index: new LibraryIndex(EMPTY),
        assets: new Map(),
        rules: [],
        products: new Map(),
        auctions: new Map(),
        devices: new Map(),
        stacks: new StackIndex([], []),
        ai: ALL_ON,
      };
    }
    const settings = rows.user_settings?.find((r) => r.deleted_at == null) ?? null;
    const ai = aiFeaturesOf(settings);
    // AI names turned off: the saved titles show again (the names stay stored, for turning back on).
    const named = ai.names ? withAiNames(rows.items, rows.item_attributes) : rows.items;
    // Faces by kind turned off (WP-10.55): pages wear their website card; their kinds stay stored.
    const items = ai.kind ? named : withoutKindFaces(named);
    const index = new LibraryIndex({
      items,
      collections: rows.collections,
      item_collections: rows.item_collections,
      item_tags: rows.item_tags,
      reading_content: rows.reading_content,
      transcripts: rows.transcripts,
    });
    const assets = new Map<string, Row[]>();
    for (const a of rows.assets.filter((x) => x.deleted_at == null)) {
      const list = assets.get(a.item_id as string) ?? [];
      list.push(a);
      assets.set(a.item_id as string, list);
    }
    for (const list of assets.values())
      list.sort((a, b) => compareCreated(a, b) || (a.id < b.id ? -1 : 1));
    const byId = (list: Row[]) => new Map(list.map((r) => [r.id, r]));
    return {
      ready: true,
      index,
      assets,
      rules: rows.tag_rules,
      products: byId(rows.product_details),
      auctions: byId(rows.auction_details),
      devices: byId(rows.devices),
      stacks: new StackIndex(rows.stacks ?? [], items),
      ai,
    };
  }, [rows]);
  return base;
}

/** The item's sync and content state (02 §12), as the engine derives it, live. */
export function useItemStatus(account: Account, itemId: string): ItemStatus | null {
  return useLive(() => account.itemStatus(itemId), [account, itemId], null);
}

/** Account state values (last sync, errors, session) the header shows. */
export function useAccountState(account: Account) {
  return useLive(
    async () => ({
      lastSyncAt: await account.store.get<string | null>('last_sync_at', null),
      lastError: await account.store.get<string | null>('last_sync_error', null),
      session: await account.sessionState(),
      stopped: await account.store.get<string | null>('stopped', null),
      cursor: await account.store.get<number | null>('cursor', null),
      snapshot: await account.store.get<unknown>('snapshot', null),
      outbox: await account.store.db.outbox.count(),
      attention: await account.attention(),
    }),
    [account],
    null,
  );
}

const ITEM_ENTITIES = [
  'note_revisions',
  'research_reports',
  'reminders',
  'price_observations',
  'item_links',
  'plan_entries',
];

/** Rows of one item for the overlay: details, notes, research, reminders, observations. */
export function useItemRows(account: Account, itemId: string | null) {
  return useLive(
    async () => {
      if (!itemId) return null;
      const recs = (
        await Promise.all(
          ITEM_ENTITIES.map((e) =>
            account.store.db.rows.where('[entity+itemId]').equals([e, itemId]).toArray(),
          ),
        )
      ).flat();
      const by: Record<string, Row[]> = {};
      for (const r of recs) (by[r.entity] ??= []).push(r.data);
      return by;
    },
    [account, itemId],
    null as Record<string, Row[]> | null,
  );
}
