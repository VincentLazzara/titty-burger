// The browser side of "Save video" (video.ts): the script that finds the <video> under the
// pointer and reads it, and the download routes. A video download has no total time cap: it
// fails when no bytes arrive for VIDEO_STALL_MS, and stops reading at MAX_VIDEO_BYTES (the
// Content-Length is checked first). A 206 or a Content-Range answer is a part of the file, never
// the file. Functions passed to executeScript are serialized: they must not use anything from
// this module.
import { leftPublic, type ClickContext } from './routes';
import type { Fetched } from './plan';
import {
  MAX_VIDEO_BYTES,
  VIDEO_PAGE_MAX_MS,
  VIDEO_STALL_MS,
  type VideoExecutors,
  type VideoInspection,
} from './video';

/** What locateVideo finds: the element's facts, keyed in the page under the token. */
export type LocatedVideo = VideoInspection;

/**
 * Runs in the page (scripting.executeScript `func`, the content-script world, which has
 * menus.getTargetElement). The element the menu opened on is the <video>, is inside one, or
 * covers one: a player's overlay (YouTube, X, Instagram). The overlay case looks at the stack of
 * elements at the overlay's center and takes a <video> that covers at least half of the overlay.
 * The video is kept under `token` (saverTargets, saverShown as routes.ts inspect keeps an image,
 * so the screenshot route works for it too). Null when there is no video.
 */
export function locateVideoInPage(targetId: number, token: string): LocatedVideo | null {
  const el = browser.menus.getTargetElement(targetId) as Element | null;
  if (!el) return null;
  let video: HTMLVideoElement | null =
    el.localName === 'video' ? (el as HTMLVideoElement) : el.closest('video');
  if (!video && el !== document.documentElement && el !== document.body) {
    const r = el.getBoundingClientRect();
    const covers = (v: Element) => {
      const o = v.getBoundingClientRect();
      const w = Math.min(r.right, o.right) - Math.max(r.left, o.left);
      const h = Math.min(r.bottom, o.bottom) - Math.max(r.top, o.top);
      return w > 0 && h > 0 && w * h >= 0.5 * r.width * r.height;
    };
    const x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
    const y = Math.min(Math.max(r.top + r.height / 2, 0), innerHeight - 1);
    const stack = r.width > 0 && r.height > 0 ? document.elementsFromPoint(x, y) : [];
    for (const hit of stack.slice(0, 16)) {
      if (hit.localName === 'video' && covers(hit)) {
        video = hit as HTMLVideoElement;
        break;
      }
    }
    if (!video) {
      const inside = Array.from(el.querySelectorAll('video')).filter(covers);
      if (inside.length === 1) video = inside[0];
    }
  }
  if (!video) return null;
  const scope = globalThis as unknown as {
    saverTargets?: Map<string, Element>;
    saverShown?: Map<string, string>;
  };
  // Same as shown() in routes.ts inspect() and screenshot(): a <video> is never in a <picture>.
  scope.saverTargets ??= new Map();
  scope.saverTargets.set(token, video);
  scope.saverShown ??= new Map();
  scope.saverShown.set(
    token,
    JSON.stringify([video.tagName, video.getAttribute('src'), video.getAttribute('srcset')]),
  );
  const resolve = (raw: string | null) => {
    if (!raw) return null;
    try {
      return new URL(raw, document.baseURI).href;
    } catch {
      return null;
    }
  };
  const sources: { src: string; type: string | null }[] = [];
  for (const s of Array.from(video.querySelectorAll<HTMLSourceElement>(':scope > source'))) {
    const src = resolve(s.getAttribute('src'));
    if (src) sources.push({ src, type: s.getAttribute('type')?.toLowerCase() ?? null });
  }
  const d = video.duration;
  return {
    currentSrc: video.currentSrc || null,
    src: resolve(video.getAttribute('src')),
    sources,
    poster: resolve(video.getAttribute('poster')),
    duration: Number.isFinite(d) && d > 0 ? d : null,
    live: d === Infinity,
    width: video.videoWidth || null,
    height: video.videoHeight || null,
    srcObject: video.srcObject != null,
    mediaKeys: video.mediaKeys != null,
  };
}

/**
 * The video the menu opened on, in the clicked frame; kept under `token` for the screenshot and
 * the post permalink. Null when there is none or the frame cannot be scripted.
 */
export async function locateVideo(
  ctx: Pick<ClickContext, 'tabId' | 'frameId'>,
  targetElementId: number | undefined,
  token: string,
): Promise<LocatedVideo | null> {
  if (targetElementId === undefined) return null;
  try {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId: ctx.tabId, frameIds: [ctx.frameId] },
      args: [targetElementId, token],
      func: locateVideoInPage,
    });
    return (injection?.result as LocatedVideo | null | undefined) ?? null;
  } catch {
    return null;
  }
}

/**
 * Runs in the page (the content-script world): the frame the clicked <video> shows now, as a JPEG
 * at most 1280 px wide. Null when the element is gone, has no frame yet, or the canvas is
 * cross-origin (a file without CORS headers that the extension may not read).
 */
export async function videoFrameInPage(token: string): Promise<ArrayBuffer | null> {
  const scope = globalThis as unknown as { saverTargets?: Map<string, Element> };
  const el = scope.saverTargets?.get(token);
  if (!el || el.localName !== 'video' || !el.isConnected) return null;
  const video = el as HTMLVideoElement;
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) return null;
  const scale = Math.min(1, 1280 / video.videoWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  try {
    canvas.getContext('2d')!.drawImage(video, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', 0.9),
    );
    return blob ? await blob.arrayBuffer() : null;
  } catch {
    return null;
  }
}

/** The frame the clicked video shows now (videoFrameInPage), or null. */
export async function videoFrame(ctx: ClickContext): Promise<Uint8Array | null> {
  try {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId: ctx.tabId, frameIds: [ctx.frameId] },
      args: [ctx.itemId],
      func: videoFrameInPage,
    });
    const buf = injection?.result as ArrayBuffer | null | undefined;
    return buf instanceof ArrayBuffer && buf.byteLength ? new Uint8Array(buf) : null;
  } catch {
    return null;
  }
}

/** A part of the file (an answer to a Range request), never the file. */
const partial = (res: Response) => res.status === 206 || res.headers.has('content-range');

/**
 * Reads a body as it streams, at most `max` bytes, calling `alive` on each chunk (it restarts
 * the stall timer). With a Content-Length (and no Content-Encoding) the buffer is made once at
 * that size, so the file is not held twice. `too_large` when the body is longer than `max` (or
 * than its Content-Length says); `truncated` when it ends before its Content-Length (a cut
 * connection: never saved as the file).
 */
export async function readVideoBody(
  res: Response,
  max: number,
  alive: () => void,
): Promise<Uint8Array | 'too_large' | 'truncated'> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (declared > max) {
    await res.body?.cancel().catch(() => undefined);
    return 'too_large';
  }
  if (!res.body) return new Uint8Array();
  const reader = res.body.getReader();
  // A compressed body's Content-Length is not the length of the bytes read.
  const encoded = !/^(identity)?$/i.test(res.headers.get('content-encoding')?.trim() ?? '');
  const known = !encoded && Number.isInteger(declared) && declared >= 0;
  const out = known ? new Uint8Array(declared) : null;
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      alive();
      if (total + value.byteLength > (known ? declared : max)) {
        await reader.cancel().catch(() => undefined);
        return 'too_large';
      }
      if (out) out.set(value, total);
      else chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  if (out) return total === declared ? out : 'truncated';
  const whole = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    whole.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return whole;
}

export interface VideoLimits {
  maxBytes: number;
  stallMs: number;
}

const DEFAULT_LIMITS: VideoLimits = { maxBytes: MAX_VIDEO_BYTES, stallMs: VIDEO_STALL_MS };

/**
 * Route 2 for a video: the event page's fetch with the click's host grant (cookies, no CORS
 * check) or without credentials. It fails when no bytes come for `stallMs`.
 */
async function backgroundVideoFetch(
  ctx: ClickContext,
  url: string,
  credentials: 'include' | 'omit',
  stayPublic: boolean,
  limits: VideoLimits,
): Promise<Fetched> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(new DOMException('download stalled', 'TimeoutError')),
      limits.stallMs,
    );
  };
  try {
    arm();
    const res = await fetch(url, {
      credentials,
      referrer: ctx.documentUrl,
      signal: controller.signal,
    });
    const left = stayPublic ? leftPublic(url, res) : null;
    if (left) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, error: `redirect_not_public ${left}` };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, error: `http_${res.status}` };
    }
    if (partial(res)) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, error: 'partial' };
    }
    const bytes = await readVideoBody(res, limits.maxBytes, arm);
    if (typeof bytes === 'string') return { ok: false, error: bytes };
    return { ok: true, bytes, contentType: res.headers.get('content-type') };
  } catch (error) {
    return { ok: false, error: `network ${String(error)}` };
  } finally {
    clearTimeout(timer);
  }
}

interface Injected {
  buf?: ArrayBuffer;
  type?: string | null;
  error?: string;
}

/**
 * Runs in the page's world (scripting.executeScript `func`): the page's own fetch of a
 * same-origin file or a blob: URL (a MediaSource URL fails here: it is not a file). Same rules
 * as readVideoBody, which it cannot call (it is serialized).
 */
export async function pageVideoFetchInPage(
  src: string,
  cap: number,
  stall: number,
): Promise<Injected> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new DOMException('stalled', 'TimeoutError')), stall);
  };
  try {
    arm();
    const res = await fetch(src, { signal: controller.signal });
    if (!res.ok) return { error: `http_${res.status}` };
    if (res.status === 206 || res.headers.has('content-range')) {
      await res.body?.cancel();
      return { error: 'partial' };
    }
    const type = res.headers.get('content-type');
    const declared = Number(res.headers.get('content-length') ?? NaN);
    if (declared > cap) {
      await res.body?.cancel();
      return { error: 'too_large' };
    }
    if (!res.body) return { buf: new ArrayBuffer(0), type };
    const encoded = !/^(identity)?$/i.test(res.headers.get('content-encoding')?.trim() ?? '');
    const known = !encoded && Number.isInteger(declared) && declared >= 0;
    const out = known ? new Uint8Array(declared) : null;
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      arm();
      if (total + value.byteLength > (known ? declared : cap)) {
        await reader.cancel();
        return { error: 'too_large' };
      }
      if (out) out.set(value, total);
      else chunks.push(value);
      total += value.byteLength;
    }
    if (out) return total === declared ? { buf: out.buffer, type } : { error: 'truncated' };
    const whole = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      whole.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { buf: whole.buffer, type };
  } catch (error) {
    return { error: `network ${String(error)}` };
  } finally {
    clearTimeout(timer);
  }
}

/** Settles with `fallback` when `promise` takes longer than `ms`. */
function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Route 1 for a video, in the clicked frame. The cap is checked here again (the page can lie). */
async function pageVideoFetch(
  ctx: ClickContext,
  url: string,
  limits: VideoLimits,
  maxWaitMs: number,
): Promise<Fetched> {
  try {
    const run = browser.scripting.executeScript({
      target: { tabId: ctx.tabId, frameIds: [ctx.frameId] },
      world: 'MAIN',
      args: [url, limits.maxBytes, limits.stallMs],
      func: pageVideoFetchInPage,
    });
    const answer = await within(run, maxWaitMs, null);
    if (!answer) return { ok: false, error: 'timeout' };
    const value = answer[0]?.result as Injected | undefined | null;
    if (!value) return { ok: false, error: 'no_result' };
    if (value.error || !(value.buf instanceof ArrayBuffer)) {
      return { ok: false, error: value.error ?? 'no_bytes' };
    }
    if (value.buf.byteLength > limits.maxBytes) return { ok: false, error: 'too_large' };
    return { ok: true, bytes: new Uint8Array(value.buf), contentType: value.type ?? null };
  } catch (error) {
    return { ok: false, error: `no_access ${String(error)}` };
  }
}

async function dataUrl(url: string, max: number): Promise<Fetched> {
  try {
    const res = await fetch(url);
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > max) return { ok: false, error: 'too_large' };
    return { ok: true, bytes, contentType: res.headers.get('content-type') };
  } catch (error) {
    return { ok: false, error: `data_url ${String(error)}` };
  }
}

/** The routes of one video click. */
export function videoExecutors(
  ctx: ClickContext,
  limits: VideoLimits = DEFAULT_LIMITS,
  pageMaxMs = VIDEO_PAGE_MAX_MS,
): VideoExecutors {
  return {
    dataUrl: (url) => dataUrl(url, limits.maxBytes),
    pageFetch: (url) => pageVideoFetch(ctx, url, limits, pageMaxMs),
    backgroundFetch: (url, credentials, options) =>
      backgroundVideoFetch(ctx, url, credentials, options.stayPublic, limits),
  };
}
