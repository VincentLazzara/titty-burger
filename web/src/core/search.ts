// A search on the web library (LIB-07): the scope, then the chips. Text matches word prefixes of
// the rows here; when online the server's `search` RPC adds items whose article or transcript
// text matched (that text is not in this browser). The caller says which happened, so results
// never claim more coverage than they have.
import type { Row } from '@saver/extension/sync/merge';
import type { Calendar } from './calendar';
import { passesCriteria, passesLocal, type Resolved } from './chips';
import { createdMs, sortForScope, type LibraryIndex, type Scope } from './scope';
import { matchesAllPrefixes } from './text';

export type Coverage = 'browser' | 'browser_and_server' | 'offline' | 'server_unavailable';

/** Items of the scope that pass every chip. `serverHits` are item ids the server matched. */
export function searchItems(
  index: LibraryIndex,
  scope: Scope,
  resolved: Resolved | null,
  now: number,
  cal: Calendar,
  serverHits?: ReadonlySet<string>,
): Row[] {
  const base = index.query(scope, {}, now, cal);
  if (!resolved) return base;
  const text = resolved.criteria.text.trim();
  const out = base.filter((item) => {
    const inCollection = resolved.criteria.collectionId
      ? index.inCollection(item.id, resolved.criteria.collectionId)
      : true;
    if (!passesCriteria(resolved.criteria, item, createdMs(item), inCollection)) return false;
    if (!passesLocal(resolved, item, index.tagNorms(item.id))) return false;
    if (!text) return true;
    return matchesAllPrefixes(text, index.haystack(item)) || Boolean(serverHits?.has(item.id));
  });
  return sortForScope(out, scope.kind === 'trash');
}

export interface ServerSearch {
  ids: Set<string>;
  truncated: boolean;
  /** Server hits whose item has not reached this browser yet. */
  notHereYet: number;
}

/** The `search` RPC (0014_search.sql): text plus the filters the server knows. */
export async function serverSearch(
  rpc: (
    p: Record<string, unknown>,
  ) => Promise<{ results?: { item_id: string }[]; truncated?: boolean }>,
  resolved: Resolved,
  trash: boolean,
  known: (id: string) => boolean,
): Promise<ServerSearch> {
  const c = resolved.criteria;
  const p: Record<string, unknown> = { protocol_version: 2, query: c.text, trash };
  if (c.types.length) p.types = c.types;
  if (c.collectionId) p.collection_id = c.collectionId;
  if (c.dates?.start != null) p.created_from = new Date(c.dates.start).toISOString();
  if (c.dates?.end != null) p.created_to = new Date(c.dates.end).toISOString();
  const res = await rpc(p);
  const ids = new Set<string>();
  let notHereYet = 0;
  for (const hit of res.results ?? []) {
    if (known(hit.item_id)) ids.add(hit.item_id);
    else notHereYet += 1;
  }
  return { ids, truncated: Boolean(res.truncated), notHereYet };
}
