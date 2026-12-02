// Files dropped on the sidebar or the in-page drop shelf (WP-10.61), saved as the web library's
// capture saves them (web/src/data/capture.ts): an image file is an `image` item (its original and
// thumbnail), a video file a stored `video` (WP-10.60, up to MAX_VIDEO_BYTES), any other file a
// `file` item whose original is the file. Acquisition `import`: the bytes came from the user's
// disk, not a page. A file has no source page. Each save is one transaction (save.ts helpers);
// hashing, thumbnails and the video probe run before it.
import type { CanvasBackend } from '../blob/thumbnail';
import { sha256Hex } from '../blob/sha256';
import { addToDestination } from '../background/destination';
import type { Account } from '../sync/engine';
import { uuid7 } from '../sync/hlc';
import { imageMime } from './plan';
import {
  assetRow,
  eventPageCanvas,
  prepareImage,
  putAsset,
  saveNewImage,
  saveNewVideo,
} from './save';
import { captureVideoMime, personTitle } from './file_rules';
import { eventPageVideo, prepareVideo, type VideoProbe } from './video';
import { MAX_VIDEO_BYTES, type VideoMime } from './video_mime';

/** The storage limit of one object (supabase/config.toml file_size_limit), as on the web. */
export const MAX_FILE_BYTES = 50 * 2 ** 20;
const HEAD_BYTES = 64;
const UNKNOWN_MIME = 'application/octet-stream';

export type FileKind = 'image' | 'video' | 'file';

/**
 * What a file is, from its type and first bytes: a video by the shared rule (file_rules.ts
 * captureVideoMime: mp4, WebM, QuickTime or Ogg bytes, an Ogg only when the browser calls it
 * video/ogg, never a file it calls an image) and, here only, never a file the browser calls audio
 * (an .m4a is a file item, not a video); an image when the browser or its bytes say so; else a file.
 */
export function fileKind(type: string, head: Uint8Array): { kind: FileKind; mime: string } {
  const video = /^audio\//i.test(type) ? null : captureVideoMime(head, type);
  if (video) return { kind: 'video', mime: video };
  if (/^image\//i.test(type)) return { kind: 'image', mime: type };
  const sniffed = imageMime(head, null);
  if (sniffed && !type) return { kind: 'image', mime: sniffed };
  return { kind: 'file', mime: type || UNKNOWN_MIME };
}

/**
 * The file's name as a title, or null when it is empty or a machine name (file_rules.ts
 * personTitle, ADR-0018 §8); stored trimmed and at most 500 characters.
 */
export function fileTitle(name: string): string | null {
  return personTitle(name)?.trim().slice(0, 500) ?? null;
}

export type FileFailure = 'too_large' | 'video_too_large' | 'unreadable';

export interface SavedFile {
  itemId: string;
  kind: FileKind;
}

export interface FileDeps {
  canvas?: CanvasBackend;
  probe?: VideoProbe;
}

export class FileTooLarge extends Error {
  constructor(readonly reason: FileFailure) {
    super(reason);
  }
}

/**
 * Saves one dropped file into the remembered collection (Inbox when there is none). Throws
 * FileTooLarge for a video over 200 MiB or another file over 50 MiB, which saves nothing.
 */
export async function saveDroppedFile(
  account: Account,
  file: Blob,
  name: string,
  deps: FileDeps = {},
): Promise<SavedFile> {
  let head: Uint8Array;
  try {
    head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  } catch {
    throw new FileTooLarge('unreadable');
  }
  const { kind, mime } = fileKind(file.type, head);
  if (kind === 'video' ? file.size > MAX_VIDEO_BYTES : file.size > MAX_FILE_BYTES) {
    throw new FileTooLarge(kind === 'video' ? 'video_too_large' : 'too_large');
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new FileTooLarge('unreadable');
  }
  const canvas = deps.canvas ?? eventPageCanvas;
  const itemId = uuid7();
  const title = fileTitle(name);
  const source = { pageUrl: '', pageTitle: null };
  if (kind === 'image') {
    const prepared = await prepareImage(bytes, mime, canvas);
    await account.store.transaction(async () => {
      await saveNewImage(account, itemId, source, {
        prepared,
        role: 'original',
        acquisition: 'import',
        sourceImageUrl: null,
      });
    });
    return { itemId, kind };
  }
  if (kind === 'video') {
    const prepared = await prepareVideo(
      bytes,
      mime as VideoMime,
      deps.probe ?? eventPageVideo,
      canvas,
    );
    await account.store.transaction(async () => {
      await saveNewVideo(account, itemId, source, {
        prepared,
        acquisition: 'import',
        sourceUrl: null,
      });
      if (title) await account.write('items', itemId, { title });
    });
    return { itemId, kind };
  }
  const sha256 = await sha256Hex(bytes);
  const prepared = { bytes, mime, sha256, width: null, height: null };
  await account.store.transaction(async () => {
    await account.write('items', itemId, { type: 'file', title });
    const originalId = uuid7();
    await putAsset(
      account,
      originalId,
      prepared,
      assetRow(account, itemId, 'original', 'import', prepared, null),
    );
    await account.write('items', itemId, { cover_asset_id: originalId });
    await account.applyTagRules(itemId, { kind: 'item_created' });
    await addToDestination(account, itemId);
  });
  return { itemId, kind };
}
