// Picker candidates from a page scan (docs/dev-plan/06 "Multi-image picker"): the URLs to try per
// image (largest srcset candidate first, as for a menu save), no 1×1 tracking pixels, nothing
// below the user's minimum size, and each normalized URL once. sha256 dedupe runs after the fetch
// (save.ts). An image of unknown size is kept: nothing shows that it is small.
import {
  candidateUrls,
  needsHostPermission,
  parseSrcset,
  permissionOrigins,
  urlKind,
} from '../acquire/plan';
import type { ScanEntry, ScanKind } from './scan';

export interface Tile {
  /** The normalized first URL: the dedupe key. */
  key: string;
  token: string;
  kind: ScanKind;
  srcUrl: string;
  /** URLs to try, best first. */
  urls: string[];
  width: number | null;
  height: number | null;
  alt: string;
  /** What the grid shows: the page's own (smaller) URL, or a data: copy; null for none. */
  preview: string | null;
  /** The element is on the page, so "Save a screenshot instead" can work. */
  onPage: boolean;
}

/** The URL without its fragment, in WHATWG form (case of scheme and host, default port). */
export function normalizeImageUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href;
  } catch {
    return url;
  }
}

/**
 * The size of the file that is saved. A larger srcset candidate than the shown one scales the
 * shown file's size by the descriptor ratio; without the shown size, the width descriptor is used.
 */
function savedSize(entry: ScanEntry, first: string): [number | null, number | null] {
  const { width, height } = entry;
  if (entry.kind !== 'img' || !entry.srcsets.length) return [width, height];
  const all = entry.srcsets.flatMap((s) => parseSrcset(s, entry.baseUrl));
  const best = all.find((c) => c.url === first);
  const shown = all.find((c) => c.url === entry.currentSrc);
  if (best && shown && best !== shown && width !== null && height !== null) {
    const scale = best.w !== null && shown.w !== null ? best.w / shown.w : best.x / shown.x;
    return [Math.round(width * scale), Math.round(height * scale)];
  }
  if (best?.w && (width === null || best.w > width)) {
    return [best.w, width && height ? Math.round((best.w * height) / width) : null];
  }
  return [width, height];
}

const SAVABLE = new Set(['http', 'data', 'blob']);

export function buildTiles(entries: ScanEntry[], minPx: number): Tile[] {
  const tiles = new Map<string, Tile>();
  for (const entry of entries) {
    const inspection =
      entry.kind === 'img'
        ? {
            srcsets: entry.srcsets,
            baseUrl: entry.baseUrl,
            currentSrc: entry.currentSrc,
            src: entry.src,
          }
        : null;
    const urls = candidateUrls(entry.srcUrl, inspection).filter((u) => SAVABLE.has(urlKind(u)));
    if (!urls.length) continue;
    const [width, height] = savedSize(entry, urls[0]);
    if (width !== null && height !== null) {
      if (width <= 1 || height <= 1) continue;
      if (Math.max(width, height) < minPx) continue;
    }
    const key = normalizeImageUrl(urls[0]);
    if (tiles.has(key)) continue;
    const shown = entry.srcUrl || urls[0];
    tiles.set(key, {
      key,
      token: entry.token,
      kind: entry.kind,
      srcUrl: shown,
      urls,
      width,
      height,
      alt: entry.alt,
      preview: entry.preview ?? (urlKind(shown) === 'blob' ? null : shown),
      onPage: entry.kind !== 'og',
    });
  }
  return [...tiles.values()];
}

/**
 * What the Save click requests for the selected images: for each cross-origin http(s) URL, its
 * origin and the page's (Referer, see plan.ts permissionOrigins). Empty when none is needed.
 */
export function requestOrigins(tiles: Tile[], documentUrl: string): string[] {
  const origins = new Set<string>();
  for (const tile of tiles) {
    for (const url of tile.urls) {
      if (needsHostPermission(url, documentUrl)) {
        for (const o of permissionOrigins(url, documentUrl)) origins.add(o);
      }
    }
  }
  return [...origins].sort();
}
