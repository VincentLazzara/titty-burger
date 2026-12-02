// Writes for image versions (WP-10.63, ADR-0021 §1): which version an item shows
// (`items.shown_asset_id`, last writer wins) and deleting an effect version. Both push at once, as
// the cut-out controls do, so the server checks them now (it refuses a shown id that is not a live,
// uploaded picture of the item, and deleting the version the item shows). A baked effect
// (WP-10.64) is saved as a new `effect` asset (addEffectVersion), and the editor shows it on the
// card only once the server has its bytes (waitUploaded).
import { assetRow, putAsset, type PreparedFile } from '@saver/extension/acquire/save';
import type { Account } from '@saver/extension/sync/engine';
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Row } from '@saver/extension/sync/merge';
import type { EffectSpec } from '@/core/effects/types';

type Json = Record<string, unknown>;

type Writer = Pick<Account, 'write' | 'delete'>;

/** Shows `assetId` on the item's card everywhere; null goes back to today's rule. */
export function setShownAsset(
  account: Writer,
  itemId: string,
  assetId: string | null,
): Promise<void> {
  return account.write('items', itemId, { shown_asset_id: assetId });
}

/**
 * Deletes an effect version. When the item shows it, the card goes back to today's rule first (the
 * server refuses to delete the shown version; the item's write is pushed before the delete).
 * Its bytes stay until the item is purged (storage GC keeps what an asset row names).
 */
export async function deleteVersion(account: Writer, item: Row, asset: Row): Promise<void> {
  if (asset.role !== 'effect') throw new Error('only an effect version can be deleted');
  if (item.shown_asset_id === asset.id) await setShownAsset(account, String(item.id), null);
  await account.delete('assets', String(asset.id));
}

/** A baked effect, as effects_client.bakeEffect hands it back (WP-10.64). */
export interface BakedVersion {
  blob: Blob;
  mime: string;
  width: number;
  height: number;
  sha256: string;
}

/**
 * Saves a baked effect as a new version of the item (WP-10.64, ADR-0021 §1 and §3): an `effect`
 * asset in bucket derived, acquisition `edit`, made from `sourceAssetId`, with the EffectSpec as
 * its `edit_params` and no label (its name comes from the spec through the catalog). It is written
 * the way every saved file is (acquire/save.ts assetRow and putAsset: the bytes, the upload queue
 * entry and the pending row in one transaction), so the sync loop uploads it and the server marks
 * it uploaded. Resolves with the new asset's id after the local commit.
 */
export async function addEffectVersion(
  account: Account,
  itemId: string,
  sourceAssetId: string,
  baked: BakedVersion,
  spec: EffectSpec,
): Promise<string> {
  // Read before the transaction: an await on anything but IndexedDB would end it.
  const bytes = new Uint8Array(await baked.blob.arrayBuffer());
  const file: PreparedFile = {
    bytes,
    mime: baked.mime,
    sha256: baked.sha256,
    width: baked.width,
    height: baked.height,
  };
  const id = uuid7();
  const row = {
    ...assetRow(account, itemId, 'effect', 'edit', file, null),
    source_asset_id: sourceAssetId,
    label: null,
    edit_params: spec as unknown as Json,
  };
  // An async function, not an arrow that returns putAsset's promise: Dexie keeps the transaction
  // across native awaits only for a scope it sees is async, else the bytes, the queue entry and
  // the row fail with PrematureCommitError in a real browser (the WP-10.64 review's e2e run).
  await account.store.transaction(async () => {
    await putAsset(account, id, file, row);
  });
  return id;
}

export type UploadOutcome = 'uploaded' | 'failed' | 'timeout';

/**
 * Waits until the server has marked the asset uploaded (asset_mark_uploaded, applied to the local
 * row by the sync loop's upload), running the loop meanwhile. items.shown_asset_id may name it only
 * then: the server refuses a pending one (migration 0045). `failed`: the row is failed or gone.
 * `timeout`: still pending after `timeoutMs` (offline, a slow link); the upload goes on.
 */
export async function waitUploaded(
  account: Pick<Account, 'store'>,
  sync: { sync(): Promise<void> },
  assetId: string,
  opts: { timeoutMs?: number; signal?: AbortSignal; now?: () => number } = {},
): Promise<UploadOutcome> {
  const now = opts.now ?? Date.now;
  const until = now() + (opts.timeoutMs ?? 90_000);
  for (let round = 0; ; round++) {
    if (opts.signal?.aborted) throw new DOMException('aborted', 'AbortError');
    await sync.sync().catch(() => undefined);
    const row = await account.store.row('assets', assetId);
    if (!row || row.deleted_at != null || row.state === 'failed') return 'failed';
    if (row.state === 'uploaded') return 'uploaded';
    if (now() >= until) return 'timeout';
    // 250 ms, then up to 2 s between runs: the first run usually uploads a small file at once.
    await pause(Math.min(2000, 250 * 2 ** round), opts.signal);
  }
}

function pause(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
