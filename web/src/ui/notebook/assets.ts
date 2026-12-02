// A note's pictures and sketches as assets of its item (WP-10.25, R-32, ADR-0017, migration 0030).
// A pasted or dropped picture is a `note_image` (bucket originals); a sketch is its 2x PNG
// (`sketch`) and its strokes as JSON (`sketch_data`), both in bucket derived. Each is written the
// way every other saved file is (acquire/save.ts assetRow and putAsset): the bytes and an upload
// queue entry in this browser's account database, then the asset row, in one transaction, so the
// BlobStore sends them when the browser is online. The notebook shows them from these local bytes
// until they are uploaded, then from the display cache.
import { assetRow, putAsset, type PreparedFile } from '@saver/extension/acquire/save';
import type { AssetRole } from '@saver/extension/blob/blobstore';
import { sha256Hex } from '@saver/extension/blob/sha256';
import type { Account } from '@saver/extension/sync/engine';
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Row } from '@saver/extension/sync/merge';
import type { DisplayCache } from '@/blobs/cache';
import { drawSketch, SKETCH_SCALE, sketchJson, type SketchData } from '@/core/notes/sketch';

/** The storage limit of one object (supabase/config.toml `file_size_limit`). */
export const MAX_NOTE_IMAGE_BYTES = 50 * 2 ** 20;

export class NoteAssetError extends Error {
  constructor(readonly reason: 'too_large' | 'unreadable' | 'not_image') {
    super(reason);
  }
}

/** The pixel size of an image, when this browser can decode it. */
async function imageSize(blob: Blob): Promise<{ width: number | null; height: number | null }> {
  try {
    const bitmap = await createImageBitmap(blob);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return { width: null, height: null };
  }
}

async function prepared(
  bytes: Uint8Array,
  mime: string,
  size: { width: number | null; height: number | null },
): Promise<PreparedFile> {
  return { bytes, mime, sha256: await sha256Hex(bytes), ...size };
}

/** Writes one asset of the item (bytes, upload queue entry, row) inside the caller's transaction. */
async function put(account: Account, itemId: string, role: AssetRole, file: PreparedFile) {
  const id = uuid7();
  await putAsset(account, id, file, assetRow(account, itemId, role, 'page_local', file, null));
  return id;
}

/**
 * Saves a picture pasted or dropped into the note as a `note_image` of the item. Resolves with its
 * asset id after the local commit; the Markdown line is the caller's.
 */
export async function saveNoteImage(account: Account, itemId: string, file: Blob): Promise<string> {
  if (!/^image\//i.test(file.type)) throw new NoteAssetError('not_image');
  if (file.size > MAX_NOTE_IMAGE_BYTES) throw new NoteAssetError('too_large');
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new NoteAssetError('unreadable');
  }
  // Hashing and decoding run before the transaction: an await on anything but IndexedDB ends it.
  const image = await prepared(bytes, file.type, await imageSize(file));
  let id = '';
  await account.store.transaction(async () => {
    id = await put(account, itemId, 'note_image', image);
  });
  return id;
}

/** The sketch drawn at twice its size as PNG bytes (the reader every other device shows). */
export async function sketchPng(data: SketchData): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(data.width * SKETCH_SCALE));
  canvas.height = Math.max(1, Math.round(data.height * SKETCH_SCALE));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new NoteAssetError('unreadable');
  drawSketch(ctx, data);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
  if (!blob) throw new NoteAssetError('unreadable');
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Saves a finished sketch as two new assets of the item: its PNG (`sketch`) and its strokes
 * (`sketch_data`). Editing a sketch saves new ones; the old ones stay until the item is purged.
 */
export async function saveSketch(
  account: Account,
  itemId: string,
  data: SketchData,
  png: (data: SketchData) => Promise<Uint8Array> = sketchPng,
): Promise<{ png: string; data: string }> {
  const image = await prepared(await png(data), 'image/png', {
    width: Math.round(data.width * SKETCH_SCALE),
    height: Math.round(data.height * SKETCH_SCALE),
  });
  const strokes = await prepared(new TextEncoder().encode(sketchJson(data)), 'application/json', {
    width: null,
    height: null,
  });
  const ids = { png: '', data: '' };
  await account.store.transaction(async () => {
    ids.png = await put(account, itemId, 'sketch', image);
    ids.data = await put(account, itemId, 'sketch_data', strokes);
  });
  return ids;
}

/**
 * The bytes of one of the item's assets: this browser's own copy while it waits to upload (or
 * keeps it), else the display cache. Null when the asset is not the item's or cannot be read.
 */
export async function noteAssetBlob(
  account: Account,
  cache: Pick<DisplayCache, 'blob'>,
  assets: readonly Row[] | undefined,
  id: string,
): Promise<Blob | null> {
  const row = assets?.find((a) => a.id === id && a.deleted_at == null);
  if (!row) return null;
  const mime = (row.mime as string) || 'application/octet-stream';
  try {
    const local = await account.store.getBytes(id);
    if (local) return new Blob([local as Uint8Array<ArrayBuffer>], { type: mime });
  } catch {
    // Fall through to the cache.
  }
  if (row.state !== 'uploaded') return null;
  try {
    return await cache.blob({
      sha256: row.sha256 as string,
      bucket: row.bucket as string,
      storage_path: row.storage_path as string,
      mime,
    });
  } catch {
    return null;
  }
}
