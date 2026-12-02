// Hover-save rules shared by the content script and the event page (WP-2.16, CAP-07): which sites
// are on, which images are big enough, and the config the event page gives content scripts.
import { largestCandidate, parseSrcset } from '../../acquire/plan';

/** storage.local key of the hover config. The event page writes it; content scripts read it. */
export const HOVER_CONFIG_KEY = 'saver.hover';
export const DEFAULT_MIN_PX = 200;
/** The button needs this much of the image on screen, in CSS px. */
export const MIN_SHOWN_PX = 40;

export interface HoverConfig {
  /** Hosts (`hover_save_sites` keys) that are on and that Firefox gave access to. */
  sites: string[];
  minPx: number;
}

/**
 * The match patterns of a site key. Keys are hosts without `www.` (sync/tags normalizeHost), so
 * a site is its host and the `www.` host. The permission request and the content script
 * registration use the same patterns.
 */
export function sitePatterns(host: string): string[] {
  return [`*://${host}/*`, `*://www.${host}/*`];
}

/** The hosts that are on in a `hover_save_sites` value, sorted. */
export function enabledSites(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.entries(value as Record<string, unknown>)
    .filter(([host, on]) => on === true && host !== '')
    .map(([host]) => host)
    .sort();
}

export function minPx(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : DEFAULT_MIN_PX;
}

export function parseConfig(value: unknown): HoverConfig {
  const v = (value ?? {}) as Partial<HoverConfig>;
  const sites = Array.isArray(v.sites) ? v.sites.filter((s) => typeof s === 'string') : [];
  return { sites, minPx: minPx(v.minPx) };
}

/** The site key of a page URL: its host without `www.`; null for other schemes. */
export function siteOf(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const host = u.hostname.replace(/\.+$/, '').replace(/^www\./, '');
  return host || null;
}

export interface PixelSize {
  width: number;
  height: number;
}

/**
 * The size of the file hover-save would store for an img: the larger of the natural size and the
 * largest srcset candidate (a `w` candidate, or the natural size times the largest density),
 * with the natural aspect ratio. Null while the image has not loaded.
 */
export function imagePixelSize(img: {
  naturalWidth: number;
  naturalHeight: number;
  srcsets: string[];
  baseUrl: string;
}): PixelSize | null {
  const { naturalWidth: w, naturalHeight: h } = img;
  if (!w || !h) return null;
  let width = w;
  for (const set of img.srcsets) {
    const best = largestCandidate(parseSrcset(set, img.baseUrl));
    if (!best) continue;
    width = Math.max(width, best.w ?? w * best.x);
  }
  return { width, height: Math.round((width * h) / w) };
}

/**
 * An image is offered when its longer side is at least `min` px, as in the picker
 * (picker/candidates.ts). Images 1 px wide or high (tracking pixels) never are.
 */
export function meetsMinimum(size: PixelSize | null, min: number): boolean {
  return (
    !!size && Math.min(size.width, size.height) > 1 && Math.max(size.width, size.height) >= min
  );
}

/** The first `url()` of a computed `background-image`, resolved; null for none or a gradient. */
export function backgroundUrl(css: string, baseUrl: string): string | null {
  const m = /url\(\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^)\s]*))\s*\)/.exec(css);
  const raw = (m?.[1] ?? m?.[2] ?? m?.[3] ?? '').replace(/\\(.)/g, '$1');
  if (!raw) return null;
  try {
    return new URL(raw, baseUrl).href;
  } catch {
    return null;
  }
}
