// The local commit of an image save (06 "Rules", 02 assets). Hashing and the thumbnail run first,
// because an await on anything but IndexedDB ends a Dexie transaction. Then one transaction
// writes the item, the original (or screenshot) and thumbnail asset rows, their bytes and upload
// queue entries, the cover, tag rules and the default collection. "Saved" follows its commit.
import { bucketForRole, type AssetRole } from '../blob/blobstore';
import { sha256Hex } from '../blob/sha256';
import {
  browserCanvas,
  makeThumbnail,
  type CanvasBackend,
  type DecodedImage,
} from '../blob/thumbnail';
import type { Account } from '../sync/engine';
import { uuid7 } from '../sync/hlc';
import { sourceDomain } from '../sync/tags';
import { postStackFor, postStackId, postStackKey } from './post_stack';
import type { PreparedVideo } from './video';

/** The Needs attention notice of an image item whose file could not be saved (local only). */
export const IMAGE_NOT_SAVED = 'image_not_saved';
/**
 * The notice of a video saved as a link because its file was not kept: over MAX_VIDEO_BYTES
 * (`reason: too_large`) or no route downloaded it (`not_downloaded`). Local only.
 */
export const VIDEO_NOT_SAVED = 'video_not_saved';

type Json = Record<string, unknown>;

export interface PreparedFile {
  bytes: Uint8Array;
  mime: string;
  sha256: string;
  width: number | null;
  height: number | null;
}

export interface PreparedImage extends PreparedFile {
  thumbnail: PreparedFile | null;
  dominantColor: string | null;
}

export interface ImageFile {
  prepared: PreparedImage;
  role: Extract<AssetRole, 'original' | 'screenshot'>;
  acquisition: string;
  sourceImageUrl: string | null;
}

export interface Source {
  pageUrl: string;
  pageTitle: string | null;
  /** The chosen collection (null: Inbox). Not given: the remembered collection. */
  collectionId?: string | null;
  /** The permalink of the post that holds the image, when the page shows one (post_stack.ts). */
  postUrl?: string | null;
}

/**
 * createImageBitmap, then an img element for formats it does not decode (SVG with a size). An
 * SVG drawn through an img runs no script; it is never loaded as a document (21, WP-0.10).
 */
export const eventPageCanvas: CanvasBackend = {
  async decode(blob): Promise<DecodedImage> {
    try {
      return await browserCanvas.decode(blob);
    } catch (error) {
      if (typeof Image === 'undefined') throw error;
      const url = URL.createObjectURL(blob);
      try {
        const img = new Image();
        img.src = url;
        await img.decode();
        const bitmap = await createImageBitmap(img);
        return {
          width: bitmap.width,
          height: bitmap.height,
          source: bitmap,
          close: () => bitmap.close(),
        };
      } finally {
        URL.revokeObjectURL(url);
      }
    }
  },
  surface: browserCanvas.surface,
};

/**
 * sha256, size, thumbnail and dominant color. A file the browser cannot decode is still saved,
 * without a thumbnail.
 */
export async function prepareImage(
  bytes: Uint8Array,
  mime: string,
  backend: CanvasBackend = eventPageCanvas,
): Promise<PreparedImage> {
  const sha256 = await sha256Hex(bytes);
  try {
    const thumb = await makeThumbnail(
      new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }),
      backend,
    );
    return {
      bytes,
      mime,
      sha256,
      width: thumb.source.width,
      height: thumb.source.height,
      dominantColor: thumb.dominantColor,
      thumbnail: {
        bytes: new Uint8Array(await thumb.blob.arrayBuffer()),
        mime: thumb.mime,
        sha256: thumb.sha256,
        width: thumb.width,
        height: thumb.height,
      },
    };
  } catch {
    return { bytes, mime, sha256, width: null, height: null, dominantColor: null, thumbnail: null };
  }
}

/** A file already in Storage (link-preview stored it): its fields without its bytes. */
export interface StoredFile {
  mime: string;
  sha256: string;
  width: number | null;
  height: number | null;
  /** Its length in bytes. */
  size: number;
}

const held = (file: PreparedFile | StoredFile): file is PreparedFile => 'bytes' in file;

/** The asset row of a file this device saves (02 assets): pending until its upload is verified. */
export function assetRow(
  account: Account,
  itemId: string,
  role: AssetRole,
  acquisition: string,
  file: PreparedFile | StoredFile,
  sourceImageUrl: string | null,
): Json {
  return {
    item_id: itemId,
    role,
    acquisition,
    source_image_url: sourceImageUrl,
    mime: file.mime,
    width: file.width,
    height: file.height,
    bytes: held(file) ? file.bytes.length : file.size,
    sha256: file.sha256,
    bucket: bucketForRole(role),
    storage_path: `${account.userId}/${file.sha256}`,
    state: 'pending_upload',
    origin_device_id: account.deviceId,
  };
}

/**
 * The bytes, the upload queue entry and the asset row. A file already in Storage keeps no local
 * copy: its upload finds no bytes and only verifies the object (BlobStore verifyWithoutBytes).
 * Runs inside the caller's transaction.
 */
export async function putAsset(
  account: Account,
  assetId: string,
  file: PreparedFile | StoredFile,
  row: Json,
): Promise<void> {
  if (held(file)) await account.store.putBytes(assetId, file.bytes);
  await account.store.queueUpload(assetId);
  await account.write('assets', assetId, row);
}

/**
 * The item's cover: the asset's thumbnail (the card image), then cover_asset_id and the dominant
 * color (02 §1: the asset first). Runs inside the caller's transaction.
 */
export async function writeCover(
  account: Account,
  itemId: string,
  coverId: string,
  image: Pick<PreparedImage, 'thumbnail' | 'dominantColor'> | null,
): Promise<void> {
  const thumb = image?.thumbnail;
  if (thumb) {
    await putAsset(
      account,
      uuid7(),
      thumb,
      assetRow(account, itemId, 'thumbnail', 'page_local_reencoded', thumb, null),
    );
  }
  const update: Json = { cover_asset_id: coverId };
  if (image?.dominantColor) update.dominant_color = image.dominantColor;
  await account.write('items', itemId, update);
}

/** Assets, then the cover (02 §1: the asset first). Runs inside the caller's transaction. */
export async function writeFile(
  account: Account,
  itemId: string,
  file: ImageFile,
): Promise<string> {
  const { prepared } = file;
  const mainId = uuid7();
  await putAsset(
    account,
    mainId,
    prepared,
    assetRow(account, itemId, file.role, file.acquisition, prepared, file.sourceImageUrl),
  );
  await writeCover(account, itemId, mainId, prepared);
  return mainId;
}

/**
 * The post stack of an image saved from an X, Instagram or Threads post (R-27, ADR-0016): the stack
 * row the first time this device sees the post, then the item's place at the end of it. A stack the
 * user unstacked or deleted stays so: the image shows on its own. Runs inside the caller's
 * transaction, before the item row.
 */
async function postStackFields(account: Account, source: Source): Promise<Json> {
  const post = postStackFor(source.postUrl, source.pageUrl);
  if (!post) return {};
  const id = postStackId(account.userId, post.url);
  const row = await account.store.row('stacks', id);
  if (row?.deleted_at) return {};
  if (!row) await account.write('stacks', id, { origin: 'post', source_url: post.url });
  return { stack_id: id, stack_key: postStackKey(account.env.now()) };
}

/**
 * The item row, tag rules and the chosen or remembered collection (Inbox when there is none).
 * `fields` replace the image item's defaults (a video's type and facts).
 */
async function writeItem(
  account: Account,
  itemId: string,
  source: Source,
  fields: Json = {},
): Promise<void> {
  const url = /^https?:\/\//i.test(source.pageUrl) ? source.pageUrl : null;
  await account.write('items', itemId, {
    type: 'image',
    title: null,
    source_url: url,
    source_title: source.pageTitle || null,
    source_domain: url ? sourceDomain(url) : null,
    ...(await postStackFields(account, source)),
    ...fields,
  });
  await account.applyTagRules(itemId, { kind: 'item_created' });
  const collectionId =
    source.collectionId !== undefined
      ? source.collectionId
      : (await account.store.row('user_settings', account.userId))?.default_collection_id;
  if (typeof collectionId === 'string') {
    const collection = await account.store.row('collections', collectionId);
    if (collection && !collection.deleted_at) {
      await account.addToCollection(itemId, collectionId);
      await account.applyTagRules(itemId, { kind: 'added_to_collection', collectionId });
    }
  }
}

/** A new image item with its file, in one transaction. Returns the original's asset id. */
export function saveNewImage(
  account: Account,
  itemId: string,
  source: Source,
  file: ImageFile,
): Promise<string> {
  return account.store.transaction(async () => {
    await writeItem(account, itemId, source);
    return writeFile(account, itemId, file);
  });
}

/**
 * The fields every video item has (stored or linked): its kind, set from the page, and its
 * duration in source_facts when known (merged into the facts the item has).
 */
export function videoItemFields(duration: number | null, existingFacts?: unknown): Json {
  const fields: Json = { type: 'video', source_kind: 'video', source_kind_by: 'page' };
  if (duration !== null) {
    const facts =
      existingFacts && typeof existingFacts === 'object' && !Array.isArray(existingFacts)
        ? (existingFacts as Json)
        : {};
    fields.source_facts = { ...facts, duration };
  }
  return fields;
}

/** A stored video's file (video.ts prepareVideo) and where it came from. */
export interface VideoFile {
  prepared: PreparedVideo;
  acquisition: string;
  /** The http(s) address of the file; null for a blob: or data: one. */
  sourceUrl: string | null;
  /**
   * The player's screenshot, used when there is no poster: kept as role screenshot (labeled as
   * one, bucket originals) and made the cover, never stored as the video's thumbnail.
   */
  screenshot?: PreparedImage | null;
}

/**
 * A new video item with its file, in one transaction (contract WP-10.60): the item (type video,
 * its duration), the original (bucket originals, the sniffed video type, the video's size), and
 * the poster as the thumbnail, which is the cover (never the video: the cover is read as an
 * image). Without a poster, the player's screenshot (role screenshot) is the cover when there is
 * one; else the item has no cover. Returns the asset ids.
 */
export function saveNewVideo(
  account: Account,
  itemId: string,
  source: Source,
  file: VideoFile,
): Promise<{ originalId: string; thumbnailId: string | null; screenshotId: string | null }> {
  const { prepared } = file;
  return account.store.transaction(async () => {
    await writeItem(account, itemId, source, videoItemFields(prepared.duration));
    const originalId = uuid7();
    await putAsset(
      account,
      originalId,
      prepared,
      assetRow(account, itemId, 'original', file.acquisition, prepared, file.sourceUrl),
    );
    const thumb = prepared.poster?.thumbnail ?? null;
    if (!thumb) {
      const shot = file.screenshot;
      if (!shot) return { originalId, thumbnailId: null, screenshotId: null };
      const screenshotId = uuid7();
      await putAsset(
        account,
        screenshotId,
        shot,
        assetRow(account, itemId, 'screenshot', 'screenshot', shot, null),
      );
      const cover: Json = { cover_asset_id: screenshotId };
      if (shot.dominantColor) cover.dominant_color = shot.dominantColor;
      await account.write('items', itemId, cover);
      return { originalId, thumbnailId: null, screenshotId };
    }
    const thumbnailId = uuid7();
    await putAsset(
      account,
      thumbnailId,
      thumb,
      assetRow(account, itemId, 'thumbnail', 'page_local_reencoded', thumb, null),
    );
    const cover: Json = { cover_asset_id: thumbnailId };
    if (prepared.poster?.dominantColor) cover.dominant_color = prepared.poster.dominantColor;
    await account.write('items', itemId, cover);
    return { originalId, thumbnailId, screenshotId: null };
  });
}

/**
 * The file could not be saved: the item still exists with its page, and a local Needs attention
 * notice keeps the click context for Retry and the screenshot (06 route 4).
 */
export function saveWithoutImage(
  account: Account,
  itemId: string,
  source: Source,
  detail: Json,
): Promise<void> {
  return account.store.transaction(async () => {
    await writeItem(account, itemId, source);
    await account.store.addNotice(IMAGE_NOT_SAVED, 'items', itemId, detail);
  });
}

/** The open notice of an item whose file was not saved, or null. */
export async function pendingImage(account: Account, itemId: string): Promise<Json | null> {
  const notice = (await account.store.notices()).find(
    (n) => n.kind === IMAGE_NOT_SAVED && n.rowId === itemId,
  );
  return notice ? notice.detail : null;
}

/** Retry or screenshot: the file joins the existing item and its notice closes, in one transaction. */
export function attachImage(account: Account, itemId: string, file: ImageFile): Promise<string> {
  return account.store.transaction(async () => {
    const id = await writeFile(account, itemId, file);
    await account.store.db.notices
      .where('kind')
      .equals(IMAGE_NOT_SAVED)
      .filter((n) => n.rowId === itemId)
      .delete();
    return id;
  });
}
