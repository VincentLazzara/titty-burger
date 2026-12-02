// Saving an item's file to the computer (the overlay's Download, and a file's pane): the bytes
// come from the display cache (blobs/cache.ts), then a temporary link hands them to the browser.
// A video (WP-10.60) never goes through the cache, whose LRU pictures share: the browser
// downloads it from a signed URL that asks Storage for an attachment under the item's name.
import type { BlobStore, Bucket } from '@saver/extension/blob/blobstore';
import type { Row } from '@saver/extension/sync/merge';
import type { DisplayCache } from '@/blobs/cache';
import { isVideoMime } from '@/core/video';

/** The item's own file when it is uploaded and live: what Download saves. */
export function downloadableAsset(assets: Row[] | undefined): Row | null {
  return (
    (assets ?? []).find(
      (a) => a.role === 'original' && a.state === 'uploaded' && a.deleted_at == null,
    ) ?? null
  );
}

/** A signed URL that downloads (Storage's `download` parameter names the file). */
export async function downloadUrl(
  blobs: Pick<BlobStore, 'signedUrl'>,
  asset: Row,
  name: string,
): Promise<string> {
  const url = await blobs.signedUrl({
    bucket: asset.bucket as Bucket,
    storage_path: asset.storage_path as string,
  });
  return `${url}${url.includes('?') ? '&' : '?'}download=${encodeURIComponent(name)}`;
}

/**
 * Asks the browser to save `asset` as `name`; throws when its bytes cannot be read. A video
 * streams from a signed URL when `blobs` is given.
 */
export async function downloadAsset(
  cache: DisplayCache,
  asset: Row,
  name: string,
  blobs?: Pick<BlobStore, 'signedUrl'>,
): Promise<void> {
  if (blobs && isVideoMime(asset.mime)) {
    const a = document.createElement('a');
    a.href = await downloadUrl(blobs, asset, name);
    a.rel = 'noopener';
    a.click();
    return;
  }
  const url = await cache.url({
    sha256: asset.sha256 as string,
    bucket: asset.bucket as string,
    storage_path: asset.storage_path as string,
    mime: asset.mime as string,
  });
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
}

/**
 * Saves a picture as PNG (the version strip's "Download PNG", WP-10.63): a PNG as it is, anything
 * else drawn once on a canvas and encoded as PNG, transparency kept. Throws when the bytes cannot
 * be read or encoded.
 */
export async function downloadPng(cache: DisplayCache, asset: Row, name: string): Promise<void> {
  const url = await cache.url({
    sha256: asset.sha256 as string,
    bucket: asset.bucket as string,
    storage_path: asset.storage_path as string,
    mime: asset.mime as string,
  });
  const file = /\.png$/i.test(name) ? name : `${name}.png`;
  let href = url;
  let made: string | null = null;
  if (asset.mime !== 'image/png') {
    // An <img> (img-src allows blob:), not fetch: connect-src does not.
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context');
    ctx.drawImage(img, 0, 0);
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!png) throw new Error('the picture could not be encoded');
    made = URL.createObjectURL(png);
    href = made;
  }
  const a = document.createElement('a');
  a.href = href;
  a.download = file;
  a.click();
  if (made) setTimeout(() => URL.revokeObjectURL(made), 60_000);
}
