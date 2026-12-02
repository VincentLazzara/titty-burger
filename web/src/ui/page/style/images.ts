// The saved images the Style panel can put behind or atop a collection page (WP-10.15, ADR-0013
// §3: "an image backdrop names a library item"; the cover is an item too). Only items whose
// picture is in the library count, a site's icon never does; they show from the display cache.
import type { Row } from '@saver/extension/sync/merge';
import { compareCreated } from '@/core/instant';
import type { Page } from '@/core/page/model';
import type { LibraryIndex } from '@/core/scope';
import { cardAsset, fullAsset, hexColor } from '@/ui/library/media';

export interface ImageChoice {
  item: Row;
  /** The small picture for a grid or a preview. */
  thumb: Row;
  /** The picture the page shows. */
  full: Row;
  /** `items.dominant_color`, when the library knows it. */
  dominant: string | null;
  title: string;
}

const live = (item: Row | undefined): item is Row =>
  !!item && item.deleted_at == null && item.purged_at == null;

/** An item as a picture choice, or null when it has no picture of its own. */
export function imageChoice(item: Row, assets: Map<string, Row[]>): ImageChoice | null {
  if (!live(item)) return null;
  const list = assets.get(item.id);
  const full = fullAsset(item, list);
  const thumb = cardAsset(item, list) ?? full;
  if (!full || !thumb || full.role === 'icon' || thumb.role === 'icon') return null;
  return {
    item,
    thumb,
    full,
    dominant: hexColor(item.dominant_color)?.toLowerCase() ?? null,
    title: typeof item.title === 'string' ? item.title : '',
  };
}

/** The pictures of a collection, in the order its page shows them (rows first, then the rest). */
export function collectionImages(
  page: Page,
  index: LibraryIndex,
  assets: Map<string, Row[]>,
): ImageChoice[] {
  const seen = new Set<string>();
  const out: ImageChoice[] = [];
  const lists = [...page.rows.values(), page.rest];
  for (const list of lists) {
    for (const row of list) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      const choice = imageChoice(index.byId.get(row.id) ?? row, assets);
      if (choice) out.push(choice);
    }
  }
  return out;
}

/**
 * The library's pictures, newest first, at most `limit` of those that match `query`. A picture
 * just captured is among the newest (its id's time until the sync answers with its created_at).
 */
export function libraryImages(
  index: LibraryIndex,
  assets: Map<string, Row[]>,
  query: string,
  limit = 120,
): ImageChoice[] {
  const q = query.trim().toLowerCase();
  const items = index.items
    .filter(live)
    .filter((i) => !q || haystack(i).includes(q))
    .sort((a, b) => compareCreated(b, a));
  const out: ImageChoice[] = [];
  for (const item of items) {
    const choice = imageChoice(item, assets);
    if (choice) out.push(choice);
    if (out.length >= limit) break;
  }
  return out;
}

function haystack(item: Row): string {
  return [item.title, item.source_site_name, item.source_url, item.note]
    .filter((v) => typeof v === 'string')
    .join(' ')
    .toLowerCase();
}

/** The choices that match a search, by title, site or address. */
export function matchImages(list: ImageChoice[], query: string): ImageChoice[] {
  const q = query.trim().toLowerCase();
  return q ? list.filter((c) => haystack(c.item).includes(q)) : list;
}
