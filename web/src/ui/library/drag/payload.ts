// What a card carries while it is dragged (R-28): the item ids as `application/x-saver-items`
// JSON, and the items' web addresses as `text/uri-list` for drops outside the app. A drop target
// can read the data only on drop, so the ids of the drag in progress are also kept here, for the
// targets that react while it hovers (the collection highlight, the stack hold).
import type { Row } from '@saver/extension/sync/merge';

export const ITEMS_MIME = 'application/x-saver-items';

export interface ItemsPayload {
  ids: string[];
}

let current: ItemsPayload | null = null;
const listeners = new Set<() => void>();

/** The cards being dragged in this tab, or null. */
export function activeDrag(): ItemsPayload | null {
  return current;
}

export function setActiveDrag(next: ItemsPayload | null): void {
  current = next;
  for (const l of listeners) l();
}

export function onActiveDrag(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The ids a drag of `item` carries: the selection when the item is in it, else the item alone. */
export function draggedIds(
  item: Row,
  selection: ReadonlySet<string> | readonly string[],
): string[] {
  const set = selection instanceof Set ? selection : new Set(selection as readonly string[]);
  if (!set.has(item.id) || set.size < 2) return [item.id];
  // The dragged card first, then the rest in selection order.
  return [item.id, ...[...set].filter((id) => id !== item.id)];
}

export function writePayload(dt: DataTransfer, ids: string[], urls: string[]): void {
  dt.setData(ITEMS_MIME, JSON.stringify({ ids } satisfies ItemsPayload));
  if (urls.length) {
    dt.setData('text/uri-list', urls.join('\r\n'));
    dt.setData('text/plain', urls.join('\n'));
  }
  dt.effectAllowed = 'copyMove';
}

/** The drag carries cards of this app (readable while it hovers: the types are). */
export function carriesItems(dt: DataTransfer | null): boolean {
  return Boolean(dt && Array.from(dt.types ?? []).includes(ITEMS_MIME));
}

/** The ids of a drop, or null when it is not one of ours. */
export function readPayload(dt: DataTransfer | null): string[] | null {
  if (!dt || !carriesItems(dt)) return null;
  try {
    const value = JSON.parse(dt.getData(ITEMS_MIME)) as Partial<ItemsPayload>;
    const ids = Array.isArray(value.ids) ? value.ids.filter((x) => typeof x === 'string') : [];
    return ids.length ? ids : (current?.ids ?? null);
  } catch {
    return current?.ids ?? null;
  }
}

/** Web addresses of the items, for a drop into another app. */
export function itemUrls(items: readonly (Row | undefined)[]): string[] {
  return items
    .map((i) => i?.source_url)
    .filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u));
}
