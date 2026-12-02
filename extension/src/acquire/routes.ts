// The browser side of the routes in plan.ts: scripts injected into the clicked frame, the event
// page fetch, the fetch-url call and the screenshot. The menu click granted activeTab, which
// lasts until the tab navigates (S2 B9, B12), so Retry and the screenshot work later too.
// Functions passed to executeScript are serialized: they must not use anything from this module.
import { sha256Hex } from '../blob/sha256';
import type { Account } from '../sync/engine';
import { UNASSIGNED } from '../sync/db';
import { localAddress, type Executors, type Fetched, type Inspection } from './plan';
import { enclosingPostUrl, onPostSite } from './post_stack';

/** Where the clicked image is. `itemId` also keys the element in the content-script scope. */
export interface ClickContext {
  itemId: string;
  tabId: number;
  windowId: number;
  frameId: number;
  pageUrl: string;
  /** The URL of the frame that holds the image. */
  documentUrl: string;
  pageTitle: string | null;
  srcUrl: string;
  /**
   * The in-page routes run only while the frame still shows this address (the fragment aside).
   * A preview job sets it: it runs after the save, when the tab may have moved on.
   */
  requireDocument?: string;
}

/** The time cap of every route that fetches: the event page, fetch-url and the in-page fetch. */
export const FETCH_TIMEOUT_MS = 30_000;
/** The event page's own wait for an in-page fetch: the page can stop its time cap working. */
const INJECTED_MARGIN_MS = 2_000;

interface Injected {
  buf?: ArrayBuffer;
  type?: string | null;
  error?: string;
}

function target(ctx: ClickContext): browser.scripting.InjectionTarget {
  return { tabId: ctx.tabId, frameIds: [ctx.frameId] };
}

/**
 * A page script's answer. The page can change what its own world returns, so the byte cap is
 * checked here again.
 */
function fromInjected(value: Injected | undefined | null, max?: number): Fetched {
  if (!value) return { ok: false, error: 'no_result' };
  if (value.error || !(value.buf instanceof ArrayBuffer)) {
    return { ok: false, error: value.error ?? 'no_bytes' };
  }
  if (max !== undefined && value.buf.byteLength > max) return { ok: false, error: 'too_large' };
  return { ok: true, bytes: new Uint8Array(value.buf), contentType: value.type ?? null };
}

/**
 * Reads the clicked element's srcset candidates and keeps the element in the content-script
 * scope under `itemId` for the canvas copy and the screenshot, with the attributes that pick
 * its image (`saverShown`). Null when the frame cannot be scripted.
 */
export async function inspect(
  ctx: ClickContext,
  targetElementId: number | undefined,
): Promise<Inspection | null> {
  if (targetElementId === undefined) return null;
  try {
    const [injection] = await browser.scripting.executeScript({
      target: target(ctx),
      args: [targetElementId, ctx.itemId],
      func: (targetId: number, token: string) => {
        const el = browser.menus.getTargetElement(targetId) as Element | null;
        if (!el) return null;
        const scope = globalThis as unknown as {
          saverTargets?: Map<string, Element>;
          saverShown?: Map<string, string>;
        };
        // Same as in screenshot(): a carousel that swaps the image changes these attributes.
        const shown = (e: Element) => {
          const parts = [e.tagName, e.getAttribute('src'), e.getAttribute('srcset')];
          if (e.parentElement?.tagName === 'PICTURE') {
            for (const s of e.parentElement.querySelectorAll(':scope > source')) {
              parts.push(s.getAttribute('srcset'), s.getAttribute('media'));
            }
          }
          return JSON.stringify(parts);
        };
        scope.saverTargets ??= new Map();
        scope.saverTargets.set(token, el);
        scope.saverShown ??= new Map();
        scope.saverShown.set(token, shown(el));
        const img = el.tagName === 'IMG' ? (el as HTMLImageElement) : null;
        // In the browser's order: the matching <source> elements of a <picture>, then the img.
        const srcsets: string[] = [];
        const picture = img?.parentElement;
        if (picture?.tagName === 'PICTURE') {
          for (const source of picture.querySelectorAll<HTMLSourceElement>(':scope > source')) {
            const media = source.getAttribute('media');
            const type = source.getAttribute('type');
            if (!source.srcset || (media && !matchMedia(media).matches)) continue;
            if (type && !/^image\/(jpeg|png|gif|webp|avif)$/i.test(type)) continue;
            srcsets.push(source.srcset);
          }
        }
        if (img?.srcset) srcsets.push(img.srcset);
        return {
          srcsets,
          baseUrl: document.baseURI,
          currentSrc: img?.currentSrc || null,
          src: img?.src || null,
        };
      },
    });
    return (injection?.result as Inspection | null | undefined) ?? null;
  } catch {
    return null;
  }
}

/**
 * The permalink of the post around the clicked image (R-27), on X, Instagram and Threads only.
 * Runs after inspect(), which keeps the element under `itemId`. Null when the frame cannot be
 * scripted or no single post holds the image: the save then uses the page URL.
 */
export async function enclosingPost(ctx: ClickContext): Promise<string | null> {
  if (!onPostSite(ctx.pageUrl)) return null;
  try {
    const [injection] = await browser.scripting.executeScript({
      target: target(ctx),
      args: [ctx.itemId],
      func: enclosingPostUrl,
    });
    return typeof injection?.result === 'string' ? injection.result : null;
  } catch {
    return null;
  }
}

/**
 * The address a fetch ended at, when it started at an address that is not local and a redirect
 * took it to a local one (localAddress: this computer or its network); null otherwise. Firefox gives an extension's `redirect: 'manual'` fetch an
 * opaque redirect without its Location, even with host permission (checked in Firefox 159), so
 * the hops cannot be checked one by one: the answer at the end is checked before its body is
 * read. A hop on the way gets a GET without cookies, as an `<img>` on the page could send. A start
 * on a local address (a LAN page the user saved) may go where it goes.
 */
export function leftPublic(start: string, res: Response): string | null {
  const end = res.url || start;
  // A public host on another port or at an IPv6 address is public at either end (localAddress).
  return !localAddress(start) && localAddress(end) ? end : null;
}

/** Settles with `fallback` when `promise` takes longer than `ms`. */
function within<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Reads at most `max` bytes of a response as it streams; null when it is longer. */
export async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  const declared = Number(res.headers.get('content-length') ?? NaN);
  if (declared > max || !res.body) {
    await res.body?.cancel();
    return declared > max ? null : new Uint8Array();
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Route 1 in the page's world. `max` (a preview job) stops reading a longer body. The fetch has
 * the time cap of the other routes, and the event page stops waiting a little later, since the
 * page's own scripts can replace fetch or AbortSignal in its world.
 */
async function pageFetch(ctx: ClickContext, url: string, max?: number): Promise<Fetched> {
  const args: [string, string | null, number | null, number] = [
    url,
    ctx.requireDocument ?? null,
    max ?? null,
    FETCH_TIMEOUT_MS,
  ];
  try {
    const run = browser.scripting.executeScript({
      target: target(ctx),
      world: 'MAIN',
      args,
      func: async (src: string, page?: string | null, cap?: number | null, wait?: number) => {
        if (typeof page === 'string' && location.href.split('#')[0] !== page.split('#')[0]) {
          return { error: 'page_changed' };
        }
        try {
          const signal = typeof wait === 'number' ? AbortSignal.timeout(wait) : undefined;
          const res = await fetch(src, { signal });
          if (!res.ok) return { error: `http_${res.status}` };
          const type = res.headers.get('content-type');
          if (typeof cap !== 'number') return { buf: await res.arrayBuffer(), type };
          // Same as readCapped in routes.ts (this function is serialized).
          if (Number(res.headers.get('content-length') ?? NaN) > cap) {
            await res.body?.cancel();
            return { error: 'too_large' };
          }
          if (!res.body) return { buf: new ArrayBuffer(0), type };
          const reader = res.body.getReader();
          const chunks: Uint8Array[] = [];
          let total = 0;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > cap) {
              await reader.cancel();
              return { error: 'too_large' };
            }
            chunks.push(value);
          }
          const out = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) {
            out.set(chunk, offset);
            offset += chunk.byteLength;
          }
          return { buf: out.buffer, type };
        } catch (error) {
          return { error: `network ${String(error)}` };
        }
      },
    });
    const answer = await within(run, FETCH_TIMEOUT_MS + INJECTED_MARGIN_MS, null);
    if (!answer) return { ok: false, error: 'timeout' };
    const [injection] = answer;
    return fromInjected(injection?.result as Injected | undefined, max);
  } catch (error) {
    return { ok: false, error: `no_access ${String(error)}` };
  }
}

/** A PNG copy of the clicked img as the page shows it (a revoked blob: URL, S2 D2e). */
async function pageCanvas(ctx: ClickContext, url: string, max?: number): Promise<Fetched> {
  try {
    const [injection] = await browser.scripting.executeScript({
      target: target(ctx),
      args:
        ctx.requireDocument === undefined
          ? [ctx.itemId, url]
          : [ctx.itemId, url, ctx.requireDocument],
      func: async (token: string, src: string, page?: string) => {
        if (page !== undefined && location.href.split('#')[0] !== page.split('#')[0]) {
          return { error: 'page_changed' };
        }
        const scope = globalThis as unknown as { saverTargets?: Map<string, Element> };
        const el = scope.saverTargets?.get(token);
        if (!el || el.tagName !== 'IMG') return { error: 'no_element' };
        const img = el as HTMLImageElement;
        if (img.currentSrc !== src && img.src !== src) return { error: 'not_displayed' };
        if (!img.complete || !img.naturalWidth) return { error: 'not_loaded' };
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext('2d')!.drawImage(img, 0, 0);
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/png'),
        );
        if (!blob) return { error: 'encode_failed' };
        return { buf: await blob.arrayBuffer(), type: 'image/png' };
      },
    });
    return fromInjected(injection?.result as Injected | undefined, max);
  } catch (error) {
    return { ok: false, error: `no_access ${String(error)}` };
  }
}

/**
 * Route 2. With host permission Firefox sends the image site's first-party cookies and skips the
 * CORS check. `referrer` sends the document origin for hotlink checks (S2 D6c) when the extension
 * has host permission for the document too. `limits` (a preview job): `maxBytes` stops reading a
 * longer body, `stayPublic` refuses an answer that a redirect brought to a local address
 * (leftPublic).
 */
async function backgroundFetch(
  ctx: ClickContext,
  url: string,
  credentials: 'include' | 'omit',
  limits: RouteLimits,
): Promise<Fetched> {
  const max = limits.maxBytes;
  try {
    const res = await fetch(url, {
      credentials,
      referrer: ctx.documentUrl,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const left = limits.stayPublic ? leftPublic(url, res) : null;
    if (left) {
      await res.body?.cancel();
      return { ok: false, error: `redirect_not_public ${left}` };
    }
    if (!res.ok) {
      await res.body?.cancel();
      return { ok: false, error: `http_${res.status}` };
    }
    const bytes =
      max === undefined ? new Uint8Array(await res.arrayBuffer()) : await readCapped(res, max);
    if (!bytes) return { ok: false, error: 'too_large' };
    return { ok: true, bytes, contentType: res.headers.get('content-type') };
  } catch (error) {
    return { ok: false, error: `network ${String(error)}` };
  }
}

async function dataUrl(url: string): Promise<Fetched> {
  try {
    const res = await fetch(url);
    return {
      ok: true,
      bytes: new Uint8Array(await res.arrayBuffer()),
      contentType: res.headers.get('content-type'),
    };
  } catch (error) {
    return { ok: false, error: `data_url ${String(error)}` };
  }
}

/**
 * Downloads a stored object through a signed URL, reading at most `max` bytes as it streams,
 * and checks its sha256 (BlobStore.download, with the cap). Null when it is longer.
 */
async function downloadCapped(
  account: Account,
  asset: { bucket: 'originals'; storage_path: string; sha256: string },
  max: number,
): Promise<Uint8Array | null> {
  for (const refresh of [false, true]) {
    const res = await fetch(await account.blobs.signedUrl(asset, refresh), {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.ok) {
      const bytes = await readCapped(res, max);
      if (bytes && (await sha256Hex(bytes)) !== asset.sha256) {
        throw new Error(`hash_mismatch ${asset.storage_path}: bytes differ from sha256`);
      }
      return bytes;
    }
    await res.body?.cancel();
    // An expired signed URL gets HTTP 400 InvalidJWT: sign again once.
    if (refresh || ![400, 401, 403].includes(res.status)) {
      throw new Error(`download ${asset.storage_path}: HTTP ${res.status}`);
    }
  }
  throw new Error('unreachable');
}

/**
 * Route 3: fetch-url stores the image under the user's prefix and returns its metadata. The
 * bytes are then downloaded (sha256 checked), so they are committed locally like the other
 * routes; the later upload finds the object and only verifies it. `maxBytes` (a preview job)
 * refuses an object fetch-url says is larger and stops reading the download at the cap.
 */
export async function serverFetch(
  account: Account,
  url: string,
  maxBytes?: number,
): Promise<Fetched> {
  if (!account.env.online()) return { ok: false, error: 'offline' };
  if (account.userId === UNASSIGNED || (await account.sessionState()) !== 'valid') {
    return { ok: false, error: 'no_session' };
  }
  const call = async (refresh: boolean) => {
    const token = await account.tokens.accessToken(account.userId, refresh ? { refresh } : {});
    if (!token) return null;
    return fetch(`${account.env.supabaseUrl}/functions/v1/fetch-url`, {
      method: 'POST',
      headers: {
        apikey: account.env.anonKey,
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ url }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  };
  try {
    let res = await call(false);
    if (res?.status === 401) res = await call(true);
    if (!res) return { ok: false, error: 'no_session' };
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) return { ok: false, error: `server_${res.status} ${String(body.error ?? '')}` };
    const asset = {
      bucket: body.bucket as 'originals',
      storage_path: String(body.storage_path),
      sha256: String(body.sha256),
    };
    const contentType = (body.mime as string | undefined) ?? null;
    if (maxBytes === undefined) {
      const blob = await account.blobs.download(asset);
      return { ok: true, bytes: new Uint8Array(await blob.arrayBuffer()), contentType };
    }
    if (Number(body.bytes) > maxBytes) return { ok: false, error: 'too_large' };
    const bytes = await downloadCapped(account, asset, maxBytes);
    if (!bytes) return { ok: false, error: 'too_large' };
    return { ok: true, bytes, contentType };
  } catch (error) {
    return { ok: false, error: `server ${String(error)}` };
  }
}

/** What a preview job adds to the routes (an image save has neither). */
export interface RouteLimits {
  /** Caps every body as it streams. The `server` function takes the cap itself. */
  maxBytes?: number;
  /** The event-page fetch refuses an answer a redirect brought to a non-public address. */
  stayPublic?: boolean;
}

/** The routes for one click, or for a preview job with `limits`. */
export function executors(
  ctx: ClickContext,
  server: (url: string) => Promise<Fetched>,
  limits: RouteLimits = {},
): Executors {
  return {
    dataUrl,
    pageFetch: (url) => pageFetch(ctx, url, limits.maxBytes),
    pageCanvas: (url) => pageCanvas(ctx, url, limits.maxBytes),
    backgroundFetch: (url, credentials) => backgroundFetch(ctx, url, credentials, limits),
    serverFetch: server,
  };
}

export interface ShotRect {
  x: number;
  y: number;
  width: number;
  height: number;
  dpr: number;
}

/**
 * Route 4: scrolls the element into view and captures the visible part of it. Firefox crops to
 * `rect` (page CSS px) at `scale` (S2 D7). Null when the element is gone or now shows another
 * image (06: never substitute a different image). `png` holds a JPEG when `format` is jpeg (a
 * video's poster, WP-10.60).
 */
export async function screenshot(
  ctx: ClickContext,
  format: 'png' | 'jpeg' = 'png',
): Promise<{ png: Uint8Array; rect: ShotRect } | null> {
  if (ctx.frameId !== 0) return null;
  const [injection] = await browser.scripting.executeScript({
    target: target(ctx),
    args: [ctx.itemId],
    func: async (token: string) => {
      const scope = globalThis as unknown as {
        saverTargets?: Map<string, Element>;
        saverShown?: Map<string, string>;
      };
      // Same as in inspect().
      const shown = (e: Element) => {
        const parts = [e.tagName, e.getAttribute('src'), e.getAttribute('srcset')];
        if (e.parentElement?.tagName === 'PICTURE') {
          for (const s of e.parentElement.querySelectorAll(':scope > source')) {
            parts.push(s.getAttribute('srcset'), s.getAttribute('media'));
          }
        }
        return JSON.stringify(parts);
      };
      const el = scope.saverTargets?.get(token);
      if (!el || !el.isConnected) return null;
      if (scope.saverShown?.get(token) !== shown(el)) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const r = el.getBoundingClientRect();
      const view = document.documentElement;
      // Whole CSS px: Firefox rounds a fractional rect outward (one extra row or column).
      const left = Math.round(Math.max(r.left, 0));
      const top = Math.round(Math.max(r.top, 0));
      const right = Math.round(Math.min(r.right, view.clientWidth));
      const bottom = Math.round(Math.min(r.bottom, view.clientHeight));
      if (right - left < 1 || bottom - top < 1) return null;
      return {
        x: left + Math.round(scrollX),
        y: top + Math.round(scrollY),
        width: right - left,
        height: bottom - top,
        dpr: devicePixelRatio,
      };
    },
  });
  const rect = injection?.result as ShotRect | null | undefined;
  if (!rect) return null;
  const url = await browser.tabs.captureVisibleTab(ctx.windowId, {
    format,
    ...(format === 'jpeg' ? { quality: 90 } : {}),
    rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    scale: rect.dpr,
  });
  const png = new Uint8Array(await (await fetch(url)).arrayBuffer());
  return { png, rect };
}
