// Every collection's page style, live (WP-10.27, R-48): the sidebar's dots and washes, Home's
// collection cards and All collections read the look of every collection, not only the open
// page's. One live read of the page blocks serves every component in the tab (a shared store per
// account), and its result is kept by row identity (the WP-10.14 phase-7 lesson): a keystroke in
// a text block, a library write, or another page's change gives back the same map or the same
// style object, so nothing draws again. The library index is neither read nor rebuilt here.
import type { Account } from '@saver/extension/sync/engine';
import type { Row } from '@saver/extension/sync/merge';
import { liveQuery } from 'dexie';
import { useCallback, useSyncExternalStore } from 'react';
import { normalizePageStyle, type PageStyle } from '@/core/page/style';

export type PageStyles = ReadonlyMap<string, PageStyle>;

/** The last read: each collection's page row as read, and the style made from it. */
export interface PageStylesRead {
  styles: PageStyles;
  sources: ReadonlyMap<string, { props: string; style: PageStyle }>;
}

const EMPTY: PageStyles = new Map();

const propsKey = (raw: unknown) => (typeof raw === 'string' ? raw : JSON.stringify(raw ?? null));

/**
 * The styles of the live page blocks of kind `page` in `rows`, by collection. A collection whose
 * props did not change keeps its style object; when none changed, the map itself is kept.
 */
export function pageStylesFrom(rows: readonly Row[], prev: PageStylesRead | null): PageStylesRead {
  const sources = new Map<string, { props: string; style: PageStyle }>();
  let changed = false;
  for (const r of rows) {
    if (r.kind !== 'page' || r.deleted_at != null || typeof r.collection_id !== 'string') continue;
    const id = r.collection_id;
    const props = propsKey(r.block_props);
    const before = prev?.sources.get(id);
    if (before && before.props === props) {
      sources.set(id, before);
      continue;
    }
    changed = true;
    sources.set(id, { props, style: normalizePageStyle(r.block_props) });
  }
  if (prev && !changed && prev.sources.size === sources.size) return prev;
  const styles = new Map<string, PageStyle>();
  for (const [id, s] of sources) styles.set(id, s.style);
  return { styles, sources };
}

/** The page blocks of kind `page`. Dexie calls only (liveQuery). */
async function readPageRows(account: Account): Promise<Row[]> {
  const rows = await account.store.db.rows.where('entity').equals('page_blocks').toArray();
  return rows.map((r) => r.data).filter((r) => r.kind === 'page');
}

interface Store {
  read: PageStylesRead | null;
  listeners: Set<() => void>;
  stop: (() => void) | null;
}

const stores = new WeakMap<Account, Store>();

function storeFor(account: Account): Store {
  let store = stores.get(account);
  if (!store) {
    store = { read: null, listeners: new Set(), stop: null };
    stores.set(account, store);
  }
  return store;
}

function subscribe(account: Account, listener: () => void): () => void {
  const store = storeFor(account);
  store.listeners.add(listener);
  if (!store.stop) {
    const sub = liveQuery(() => readPageRows(account)).subscribe({
      next: (rows) => {
        const next = pageStylesFrom(rows, store.read);
        if (next === store.read) return;
        store.read = next;
        for (const l of store.listeners) l();
      },
      error: (e) => console.warn('liveQuery page styles', e),
    });
    store.stop = () => sub.unsubscribe();
  }
  return () => {
    store.listeners.delete(listener);
    if (store.listeners.size === 0) {
      store.stop?.();
      store.stop = null;
    }
  };
}

/** Every collection's page style, by collection id; empty until the first read. */
export function usePageStyles(account: Account): PageStyles {
  const sub = useCallback((listener: () => void) => subscribe(account, listener), [account]);
  const snapshot = useCallback(() => storeFor(account).read?.styles ?? EMPTY, [account]);
  return useSyncExternalStore(sub, snapshot, () => EMPTY);
}
