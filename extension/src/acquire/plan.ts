// Route selection and fallback for an image save (docs/dev-plan/06, "Firefox routes"). Pure code:
// the event page passes executors for the routes (routes.ts), tests pass fakes (acquire.test.ts).
//
// Route 1 (page-local) runs in the page: blob:, data: and same-origin images. Route 2 (background
// fetch) runs in the event page: with host permission it sends cookies and the page as Referer,
// without it one request with no credentials (CORS-enabled CDNs). Route 3 is the fetch-url Edge
// Function for public URLs. Route 4 (screenshot) is never automatic: the HUD offers it.

export type Acquisition =
  'page_local' | 'page_local_reencoded' | 'background_fetch' | 'server_fetch';

/** One way to get the bytes of one URL. */
export type Step =
  'data_url' | 'page_fetch' | 'page_canvas' | 'fetch_include' | 'fetch_omit' | 'server_fetch';

export const STEP_ROUTE: Record<Step, 1 | 2 | 3> = {
  data_url: 1,
  page_fetch: 1,
  page_canvas: 1,
  fetch_include: 2,
  fetch_omit: 2,
  server_fetch: 3,
};

const STEP_ACQUISITION: Record<Step, Acquisition> = {
  data_url: 'page_local',
  page_fetch: 'page_local',
  page_canvas: 'page_local_reencoded',
  fetch_include: 'background_fetch',
  fetch_omit: 'background_fetch',
  server_fetch: 'server_fetch',
};

export type Fetched =
  { ok: true; bytes: Uint8Array; contentType: string | null } | { ok: false; error: string };

export interface Executors {
  dataUrl(url: string): Promise<Fetched>;
  pageFetch(url: string): Promise<Fetched>;
  /** A canvas copy of the clicked element while it shows `url` (a revoked blob: URL). */
  pageCanvas(url: string): Promise<Fetched>;
  backgroundFetch(url: string, credentials: 'include' | 'omit'): Promise<Fetched>;
  serverFetch(url: string): Promise<Fetched>;
}

export interface Attempt {
  url: string;
  step: Step;
  error: string;
}

export type AcquireResult =
  | {
      ok: true;
      bytes: Uint8Array;
      mime: string;
      url: string;
      step: Step;
      acquisition: Acquisition;
      attempts: Attempt[];
    }
  | { ok: false; attempts: Attempt[] };

export type UrlKind = 'data' | 'blob' | 'http' | 'other';

export function urlKind(url: string): UrlKind {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();
  if (scheme === 'data') return 'data';
  if (scheme === 'blob') return 'blob';
  if (scheme === 'http' || scheme === 'https') return 'http';
  return 'other';
}

function origin(url: string): string | null {
  try {
    const u = new URL(url);
    return u.origin === 'null' ? null : u.origin;
  } catch {
    return null;
  }
}

/** Firefox match patterns have no port: `<scheme>://<host>/*`. */
export function originPattern(url: string): string {
  const u = new URL(url);
  return `${u.protocol}//${u.hostname}/*`;
}

/**
 * True for an http(s) image from another origin than its document: route 2 needs a grant. With no
 * document (null: a drop that came from no known page), an http(s) image always needs its own.
 */
export function needsHostPermission(srcUrl: string, documentUrl: string | null): boolean {
  if (urlKind(srcUrl) !== 'http') return false;
  return documentUrl === null || origin(srcUrl) !== origin(documentUrl);
}

/**
 * What the click requests for a cross-origin image: the image's origin and the page's. Firefox
 * sends the `referrer` of an event-page fetch only to an extension with host permission for the
 * referrer URL (WP-1.1 e2e), so a Referer hotlink check needs the page origin too.
 */
export function permissionOrigins(srcUrl: string, documentUrl: string): string[] {
  const origins = [originPattern(srcUrl)];
  if (urlKind(documentUrl) === 'http') origins.push(originPattern(documentUrl));
  return [...new Set(origins)];
}

export interface Candidate {
  url: string;
  /** Width descriptor (`800w`), or null. */
  w: number | null;
  /** Density descriptor (`2x`); 1 when the candidate has no descriptor. */
  x: number;
}

/** Parses a srcset attribute (HTML "parse a srcset attribute", without the sizes part). */
export function parseSrcset(srcset: string, base: string): Candidate[] {
  const out: Candidate[] = [];
  let i = 0;
  const n = srcset.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(srcset[i])) i++;
    if (i >= n) break;
    let start = i;
    while (i < n && !/\s/.test(srcset[i])) i++;
    let url = srcset.slice(start, i);
    let descriptors = '';
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      start = i;
      let parens = 0;
      while (i < n && (parens > 0 || srcset[i] !== ',')) {
        if (srcset[i] === '(') parens++;
        else if (srcset[i] === ')') parens = Math.max(0, parens - 1);
        i++;
      }
      descriptors = srcset.slice(start, i).trim();
      i++;
    }
    let resolved: string;
    try {
      resolved = new URL(url, base).href;
    } catch {
      continue;
    }
    let w: number | null = null;
    let x = 1;
    let valid = true;
    for (const d of descriptors.split(/\s+/).filter(Boolean)) {
      const m = /^(\d+(?:\.\d+)?)([wxh])$/i.exec(d);
      if (!m) {
        valid = false;
      } else if (m[2].toLowerCase() === 'w') {
        w = Number.parseInt(m[1], 10);
      } else if (m[2].toLowerCase() === 'x') {
        x = Number.parseFloat(m[1]);
      }
    }
    if (valid && (w === null || w > 0) && x > 0) out.push({ url: resolved, w, x });
  }
  return out;
}

/** The candidate with the most pixels: the largest width descriptor, else the largest density. */
export function largestCandidate(candidates: Candidate[]): Candidate | null {
  const widths = candidates.filter((c) => c.w !== null);
  const pool = widths.length ? widths : candidates;
  let best: Candidate | null = null;
  for (const c of pool) {
    const size = c.w ?? c.x;
    if (!best || size > (best.w ?? best.x)) best = c;
  }
  return best;
}

/** What the page tells about the clicked element (routes.ts `inspect`). */
export interface Inspection {
  /** srcsets in the browser's order: the matching `<source>` elements of a `<picture>`, then the img's. */
  srcsets: string[];
  baseUrl: string;
  currentSrc: string | null;
  /** The img src attribute, resolved. */
  src?: string | null;
}

/**
 * The srcset the browser shows from: the one that holds currentSrc, else the first (a lazy image
 * not loaded yet). The sources of a `<picture>` can be different crops (art direction), so their
 * candidates are never pooled.
 */
function shownSrcset(inspection: Inspection): Candidate[] {
  const sets = inspection.srcsets.map((s) => parseSrcset(s, inspection.baseUrl));
  const current = inspection.currentSrc;
  return (current && sets.find((set) => set.some((c) => c.url === current))) || sets[0] || [];
}

/** URLs to try, best first: the largest srcset candidate, then the URL the page shows. */
export function candidateUrls(srcUrl: string, inspection: Inspection | null): string[] {
  const urls: string[] = [];
  if (inspection) {
    const best = largestCandidate(shownSrcset(inspection));
    if (best) urls.push(best.url);
    if (inspection.currentSrc) urls.push(inspection.currentSrc);
  }
  urls.push(srcUrl);
  return [...new Set(urls.filter(Boolean))];
}

const PRIVATE_V4 = [
  /^0\./,
  /^10\./,
  /^127\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^192\.168\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
];
const LOCAL_SUFFIXES = [
  '.localhost',
  '.local',
  '.test',
  '.internal',
  '.invalid',
  '.example',
  '.lan',
];

/**
 * A first check before route 3: http(s) on the default ports and a host name that can be public.
 * fetch-url applies the full server fetch policy (03) itself.
 */
export function looksPublic(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  if (u.port && u.port !== '80' && u.port !== '443') return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[')) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return !PRIVATE_V4.some((re) => re.test(host));
  if (host === 'localhost' || !host.includes('.')) return false;
  return !LOCAL_SUFFIXES.some((s) => host.endsWith(s));
}

/**
 * The URL names a device on this computer or its network (a private or loopback IPv4 or IPv6
 * address, localhost, a name without a dot or with a local suffix), whatever its port. A URL that
 * is neither this nor looksPublic is a public host on another port or at an IPv6 address.
 */
export function localAddress(url: string): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return true;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return true;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[')) {
    const v6 = host.slice(1, -1);
    // Loopback and unspecified, unique-local (fc00::/7), link-local and the old site-local
    // (fe80::/9 and fec0::/10), IPv4-mapped, and the forms that carry an IPv4 address the
    // browser may route to it: IPv4-compatible (::a.b.c.d, written ::xxxx:xxxx) and NAT64.
    return (
      v6 === '::1' ||
      v6 === '::' ||
      /^f[cd]|^fe[89a-f]|^::ffff:|^::[0-9a-f]{1,4}:[0-9a-f]{1,4}$|^64:ff9b:/.test(v6)
    );
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return PRIVATE_V4.some((re) => re.test(host));
  if (host === 'localhost' || !host.includes('.')) return true;
  return LOCAL_SUFFIXES.some((s) => host.endsWith(s));
}

export interface PlanContext {
  documentUrl: string;
  granted: boolean;
  /**
   * The page's markup chose the URL (a preview image, an icon) and no click asked for it. The
   * event page then fetches it only at a public address and without cookies: with host
   * permission its request would carry the user's session to any site or local device the page
   * names (a GET to a router or an API), which an `<img>` on that page could not do.
   */
  fromPage?: boolean;
}

/** The steps for one URL, in order. */
export function planSteps(url: string, context: PlanContext): Step[] {
  const kind = urlKind(url);
  if (kind === 'data') return ['data_url'];
  if (kind === 'blob') return ['page_fetch', 'page_canvas'];
  if (kind === 'other') return ['page_fetch'];
  const server: Step[] = looksPublic(url) ? ['server_fetch'] : [];
  if (context.fromPage) {
    const background: Step[] = looksPublic(url) ? ['fetch_omit'] : [];
    return context.granted && needsHostPermission(url, context.documentUrl)
      ? [...background, 'page_fetch', ...server]
      : ['page_fetch', ...background, ...server];
  }
  const fetch: Step = context.granted ? 'fetch_include' : 'fetch_omit';
  if (!needsHostPermission(url, context.documentUrl)) return ['page_fetch', fetch, ...server];
  return context.granted
    ? ['fetch_include', 'page_fetch', ...server]
    : ['page_fetch', 'fetch_omit', ...server];
}

/** Image type from the first bytes; null when they are not a known image format. */
export function sniffImageMime(bytes: Uint8Array): string | null {
  const b = bytes;
  const ascii = (o: number, len: number) => String.fromCharCode(...b.subarray(o, o + len));
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 3) === 'PNG') return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && ascii(0, 4) === 'GIF8') return 'image/gif';
  if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return 'image/webp';
  if (b.length >= 12 && ascii(4, 4) === 'ftyp') {
    const brand = ascii(8, 4);
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
    if (['heic', 'heix', 'heim', 'heis', 'mif1', 'msf1'].includes(brand)) return 'image/heic';
  }
  if (b.length >= 2 && ascii(0, 2) === 'BM') return 'image/bmp';
  if (b.length >= 4 && b[0] === 0 && b[1] === 0 && b[2] === 1 && b[3] === 0) {
    return 'image/x-icon';
  }
  if (b.length >= 4 && (ascii(0, 4) === 'II*\0' || ascii(0, 4) === 'MM\0*')) return 'image/tiff';
  const head = new TextDecoder()
    .decode(b.subarray(0, 1024))
    .replace(/^\uFEFF/, '')
    .trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head)) {
    return 'image/svg+xml';
  }
  return null;
}

/** Types sniffImageMime knows: a declared one of these with other bytes is not that image. */
const SNIFFED = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/pjpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'image/heic',
  'image/heif',
  'image/bmp',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/tiff',
  'image/svg+xml',
]);

/** The stored type of fetched bytes; null when they are not an image (an HTML error page). */
export function imageMime(bytes: Uint8Array, contentType: string | null): string | null {
  if (bytes.length === 0) return null;
  const sniffed = sniffImageMime(bytes);
  if (sniffed) return sniffed;
  const declared = (contentType ?? '').split(';')[0].trim().toLowerCase();
  const head = new TextDecoder().decode(bytes.subarray(0, 256)).trimStart().toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html')) return null;
  return declared.startsWith('image/') && !SNIFFED.has(declared) ? declared : null;
}

async function runStep(step: Step, url: string, run: Executors): Promise<Fetched> {
  switch (step) {
    case 'data_url':
      return run.dataUrl(url);
    case 'page_fetch':
      return run.pageFetch(url);
    case 'page_canvas':
      return run.pageCanvas(url);
    case 'fetch_include':
      return run.backgroundFetch(url, 'include');
    case 'fetch_omit':
      return run.backgroundFetch(url, 'omit');
    case 'server_fetch':
      return run.serverFetch(url);
  }
}

/**
 * Tries each URL with its steps until one returns image bytes. Every failure is recorded; a
 * response that is not an image counts as a failure, never as the image.
 */
export async function acquire(
  urls: string[],
  context: PlanContext,
  run: Executors,
): Promise<AcquireResult> {
  const attempts: Attempt[] = [];
  for (const url of urls) {
    for (const step of planSteps(url, context)) {
      let fetched: Fetched;
      try {
        fetched = await runStep(step, url, run);
      } catch (error) {
        fetched = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      if (!fetched.ok) {
        attempts.push({ url, step, error: fetched.error });
        continue;
      }
      const mime = imageMime(fetched.bytes, fetched.contentType);
      if (!mime) {
        attempts.push({ url, step, error: `not_image ${fetched.contentType ?? 'none'}` });
        continue;
      }
      return {
        ok: true,
        bytes: fetched.bytes,
        mime,
        url,
        step,
        acquisition: STEP_ACQUISITION[step],
        attempts,
      };
    }
  }
  return { ok: false, attempts };
}
