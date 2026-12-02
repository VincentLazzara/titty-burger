// What a card knows about its cut-out (WP-10.18, for the catalog cards of WP-10.19). The rule is
// SaverCore's (SyncEngine+CardImages.swift shownPolishedSQL): a card shows the newest polished
// asset of a product or auction item whose polish_state is `ready` and whose
// polish_params.use_original is not true; the newest is taken among polished assets that are not
// deleted and did not fail, and it must be uploaded. Otherwise the card shows the original.
import type { Row } from '@saver/extension/sync/merge';
import { compareCreated } from '../instant';

export const CUTOUT_TYPES: ReadonlySet<string> = new Set(['product', 'auction']);

/**
 * - `original`: the user chose the original (polish_params.use_original).
 * - `none`: no cut-out is wanted (no cover yet, or turned off on the server).
 * - `waiting`: the cover has not finished uploading.
 * - `pending`: queued; `running` when this tab is cutting it out now.
 * - `ready`: `asset` is the cut-out to show.
 * - `failed`: the cut-out failed (Couldn't isolate the item, and so on): the card keeps the original.
 */
export type CutoutState =
  'original' | 'none' | 'waiting' | 'pending' | 'running' | 'ready' | 'failed';

export interface CardCutout {
  state: CutoutState;
  /** The polished asset when state is ready, else null. */
  asset: Row | null;
}

const live = (r: Row | null | undefined): r is Row => !!r && r.deleted_at == null;

// By the instant, not the text: the server's echo spells a time this browser wrote another way
// (core/instant.ts), and a cut-out just made here has no created_at yet (it is the newest).
function newer(a: Row, b: Row): boolean {
  const c = compareCreated(a, b);
  return c > 0 || (c === 0 && String(a.id) > String(b.id));
}

export function useOriginal(details: Row | null | undefined): boolean {
  const p = details?.polish_params;
  return !!p && typeof p === 'object' && (p as Record<string, unknown>).use_original === true;
}

/** The newest polished asset that did not fail, uploaded or not. */
export function newestPolished(assets: Row[] | undefined): Row | null {
  let best: Row | null = null;
  for (const a of assets ?? []) {
    if (!live(a) || a.role !== 'polished' || a.state === 'failed') continue;
    if (!best || newer(a, best)) best = a;
  }
  return best;
}

/** The cut-out a card shows, or null for the original. */
export function shownCutout(
  item: Row,
  details: Row | null | undefined,
  assets: Row[] | undefined,
): Row | null {
  if (!CUTOUT_TYPES.has(String(item.type)) || item.purged_at != null) return null;
  if (!live(details) || details.polish_state !== 'ready' || useOriginal(details)) return null;
  const a = newestPolished(assets);
  return a && a.state === 'uploaded' ? a : null;
}

/** The card's cut-out state; `runningItemId` is the item this tab cuts out now (queue status). */
export function cardCutout(
  item: Row,
  details: Row | null | undefined,
  assets: Row[] | undefined,
  runningItemId: string | null = null,
): CardCutout {
  if (!CUTOUT_TYPES.has(String(item.type))) return { state: 'none', asset: null };
  if (useOriginal(details)) return { state: 'original', asset: null };
  const asset = shownCutout(item, details, assets);
  if (asset) return { state: 'ready', asset };
  switch (details?.polish_state) {
    case 'waiting_for_input':
      return { state: 'waiting', asset: null };
    case 'pending':
      return { state: runningItemId === item.id ? 'running' : 'pending', asset: null };
    case 'failed':
      return { state: 'failed', asset: null };
    default:
      return { state: 'none', asset: null };
  }
}
