// The hosted cut-out (WP-10.63, ADR-0021 §2): the Segmenter that asks the `cutout` Edge Function,
// which forwards the picture to fal.ai's BiRefNet v2 and sends its mask back. It keeps the
// Segmenter interface (segmenter.ts), so the treatment, the queue's claims and heartbeats, size
// normalisation and recompose stay as they were with the in-browser model (ADR-0014).
//
// What goes out is the working image the pipeline already decoded: EXIF orientation applied,
// flattened on white, at most WORK_MAX_SIDE (2048 px), as a JPEG. Never the stored cover or a
// Storage URL: fal's PNG carries no orientation, so only the oriented pixels match 1:1, and no
// signed URL of the user's bucket leaves for a third party. Only the mask's alpha is used; the RGB
// is always the cover's own (SHOP-07), so it does not matter whether fal refines the foreground.
//
// The worker never holds the session: `ask` relays the JPEG to the library tab (workers/client.ts),
// which calls the function with the session's JWT (data/cutouts.ts) and maps its answer with
// cutoutReply below. The answers, as the queue acts on them (core/cutouts/queue.ts):
// - 200 {mask}: the PNG; the mask is its alpha, or its grey level when it has no transparency
//   (fal's mask_only output is a grey picture).
// - 409 superseded: the job is no longer this tab's; nothing is written.
// - 429 daily_cap / busy: the claim goes back (its attempt is kept) until retry_at / retry_after_s.
// - 503 cutout_unavailable (no key, fal refuses it): the claim goes back, the queue pauses.
// - 422 unreadable / too_large: the cover fails for good; the card keeps the original.
// - 502 / 504 and anything else: a passing failure (the job's backoff).
import type { EncodeMime, ImageBackend } from './pipeline';
import type { Segmenter } from './segmenter';
import {
  BAD_MASK_MESSAGE,
  CutoutError,
  READ_MESSAGE,
  resample,
  SERVICE_MESSAGE,
  TOO_LARGE_MESSAGE,
  type Rgba,
} from './treatment';

/** The segmenter's name: what made a stored cut-out (its edit_params.model, set by the server). */
export const REMOTE_MODEL = 'fal-birefnet-v2';
/** JPEG quality of the picture sent: high enough that the edges fal sees are the cover's. */
export const JPEG_QUALITY = 0.92;
/** A second, smaller try when the first JPEG is too large to send. */
const JPEG_QUALITY_SMALL = 0.8;
/**
 * The largest JPEG sent: its base64 data URI and the JSON around it stay under the function's
 * 12 MiB body limit (base64 is 4/3 of the bytes).
 */
export const MAX_JPEG_BYTES = 8.5 * 2 ** 20;
/** How long a busy service is left alone when it does not say. */
export const BUSY_DEFAULT_MS = 60_000;
/** How long a missing or refused key is left alone (the queue pauses at least this long). */
export const UNAVAILABLE_MS = 30 * 60_000;

/**
 * The subject's alpha (0 to 255) for each pixel of a width × height image, from a decoded mask or
 * cut-out: its alpha channel, or (with `auto`, for fal's grey mask) its red channel when every pixel
 * is opaque. A mask of another size with the same aspect (fal's operating resolution) is resized;
 * one of another shape is not this image's: null.
 */
export function alphaOf(
  img: Rgba,
  width: number,
  height: number,
  source: 'alpha' | 'auto',
): Uint8Array | null {
  const n = img.width * img.height;
  let opaque = true;
  for (let i = 0; i < n && opaque; i++) if (img.data[i * 4 + 3] !== 255) opaque = false;
  const channel = source === 'auto' && opaque ? 0 : 3;
  if (img.width === width && img.height === height) {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = img.data[i * 4 + channel];
    return out;
  }
  // The same shape, give or take the rounding of each side.
  const sameShape =
    Math.abs(Math.round((img.width * height) / width) - img.height) <= 1 &&
    Math.abs(Math.round((img.height * width) / height) - img.width) <= 1;
  if (!sameShape) return null;
  const plane = new Float32Array(n);
  for (let i = 0; i < n; i++) plane[i] = img.data[i * 4 + channel];
  const big = resample(plane, img.width, img.height, 1, width, height);
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = Math.min(255, Math.max(0, Math.round(big[i])));
  return out;
}

/** The working image as the JPEG the service gets, smaller when the first one is too large. */
export async function workJpeg(img: Rgba, backend: ImageBackend): Promise<Blob> {
  const mime: EncodeMime = 'image/jpeg';
  for (const quality of [JPEG_QUALITY, JPEG_QUALITY_SMALL]) {
    const jpeg = await backend.encode(img, mime, quality).catch(() => null);
    if (!jpeg || jpeg.size === 0) break;
    if (jpeg.size <= MAX_JPEG_BYTES) return jpeg;
  }
  throw new CutoutError(
    'encode_failed',
    'The picture could not be prepared for the cut-out.',
    true,
  );
}

/**
 * The hosted segmenter. `ask` sends the JPEG and resolves with the mask's PNG bytes (it throws the
 * service's CutoutError codes, which pass through unchanged).
 */
export function remoteSegmenter(
  ask: (jpeg: Blob) => Promise<Blob>,
  backend: ImageBackend,
  name = REMOTE_MODEL,
): Segmenter {
  return {
    name,
    async segment(img) {
      const png = await ask(await workJpeg(img, backend));
      let decoded: Rgba;
      try {
        decoded = (await backend.decode(png, Math.max(img.width, img.height))).img;
      } catch {
        throw new CutoutError('service_failed', BAD_MASK_MESSAGE, true);
      }
      const alpha = alphaOf(decoded, img.width, img.height, 'auto');
      if (!alpha) throw new CutoutError('service_failed', BAD_MASK_MESSAGE, true);
      return alpha;
    },
  };
}

// -- the function's answer ---------------------------------------------------------------------

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The bytes of a base64 `data:image/png` URI, or null when it is not one. */
export function pngFromDataUri(uri: unknown): Uint8Array | null {
  if (typeof uri !== 'string') return null;
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(uri);
  if (!m) return null;
  let bin: string;
  try {
    bin = atob(m[1].replace(/\s+/g, ''));
  } catch {
    return null;
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return PNG_SIGNATURE.every((b, i) => out[i] === b) ? out : null;
}

/** A blob as a base64 data URI of `mime` (chunked: a 2048 px JPEG is a few MB). */
export async function dataUri(blob: Blob, mime = blob.type || 'image/jpeg'): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:${mime};base64,${btoa(bin)}`;
}

const record = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

/**
 * The mask's PNG from the function's answer (`status` and its parsed JSON, or null when the body
 * was not JSON), or the CutoutError the queue acts on. `now` is for retry times.
 */
export function cutoutReply(status: number, json: unknown, now: number): Blob {
  const body = record(json);
  const error = typeof body.error === 'string' ? body.error : null;
  if (status === 200) {
    const png = pngFromDataUri(body.mask);
    if (!png) throw new CutoutError('service_failed', BAD_MASK_MESSAGE, true);
    return new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' });
  }
  if (status === 409 || error === 'superseded') {
    throw new CutoutError('superseded', 'The cut-out job is no longer this tab’s.', false);
  }
  if (status === 429 && error === 'daily_cap') {
    const at = Date.parse(String(body.retry_at ?? ''));
    // Without a time: the next UTC midnight, when the day's count starts again.
    const next = new Date(now);
    next.setUTCHours(24, 0, 0, 0);
    const retryAt = Number.isFinite(at) && at > now ? at : next.getTime();
    throw new CutoutError('daily_cap', 'Today’s cut-outs are used up.', true, retryAt);
  }
  if (status === 429) {
    const s = Number(body.retry_after_s);
    const ms = Number.isFinite(s) && s > 0 ? Math.min(s * 1000, UNAVAILABLE_MS) : BUSY_DEFAULT_MS;
    throw new CutoutError('busy', 'The cut-out service is busy.', true, now + ms);
  }
  if (status === 503 || error === 'cutout_unavailable') {
    throw new CutoutError(
      'service_unavailable',
      'The cut-out service is not available.',
      true,
      now + UNAVAILABLE_MS,
    );
  }
  if (status === 422 || body.retryable === false) {
    if (error === 'too_large') throw new CutoutError('too_large', TOO_LARGE_MESSAGE, false);
    throw new CutoutError('decode_failed', READ_MESSAGE, false);
  }
  const what = error ?? `HTTP ${status}`;
  throw new CutoutError('service_failed', `${SERVICE_MESSAGE} (${what})`.slice(0, 300), true);
}
