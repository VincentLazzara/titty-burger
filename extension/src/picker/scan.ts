// The picker's page scan (WP-2.17, docs/dev-plan/06 "Multi-image picker"). scanPage runs in the
// page's top frame through scripting.executeScript (content-script world): it is serialized, so
// it must not use anything from outside its body. It returns raw facts; candidates.ts picks the
// URLs, filters and dedupes. Each element is kept in the content-script scope under its token
// (saverTargets and saverShown, as routes.ts inspect() does) for the canvas copy and the screenshot.

export type ScanKind = 'img' | 'background' | 'og';

export interface ScanEntry {
  token: string;
  kind: ScanKind;
  /** What the page shows: the img's currentSrc or src, the CSS URL, or the meta URL. */
  srcUrl: string;
  /** img only: srcsets in the browser's order (the matching <picture> sources, then the img's). */
  srcsets: string[];
  baseUrl: string;
  currentSrc: string | null;
  src: string | null;
  /**
   * Pixel size of the file the page shows (img attributes while it is not loaded); else null.
   * A srcset image's naturalWidth is in CSS px, so its file is measured again (probe below).
   */
  width: number | null;
  height: number | null;
  alt: string;
  /**
   * A small data: copy for an image an extension page cannot show: a blob: URL of the page, or
   * an http: URL (Firefox upgrades insecure images in a secure page). Null when the image is
   * from another origin (the canvas is tainted): the grid then shows "No preview".
   */
  preview: string | null;
}

export interface ScanResult {
  url: string;
  title: string;
  entries: ScanEntry[];
}

export interface ScanLimits {
  /** Elements checked for a CSS background image. */
  maxElements: number;
  /** Wait for the size of a background or og:image, in ms. */
  probeMs: number;
  /** Longer side of a data: preview, in px. */
  previewPx: number;
}

export const SCAN_LIMITS: ScanLimits = { maxElements: 20_000, probeMs: 3_000, previewPx: 240 };

export async function scanPage(prefix: string, limits: ScanLimits): Promise<ScanResult> {
  const scope = globalThis as unknown as {
    saverTargets?: Map<string, Element>;
    saverShown?: Map<string, string>;
  };
  scope.saverTargets ??= new Map();
  scope.saverShown ??= new Map();
  // Same as routes.ts inspect(): a gallery that swaps the image changes these attributes.
  const shown = (e: Element) => {
    const parts = [e.tagName, e.getAttribute('src'), e.getAttribute('srcset')];
    if (e.parentElement?.tagName === 'PICTURE') {
      for (const s of e.parentElement.querySelectorAll(':scope > source')) {
        parts.push(s.getAttribute('srcset'), s.getAttribute('media'));
      }
    }
    return JSON.stringify(parts);
  };
  const entries: ScanEntry[] = [];
  const keep = (el: Element | null) => {
    const token = `${prefix}-${entries.length}`;
    if (el) {
      scope.saverTargets!.set(token, el);
      scope.saverShown!.set(token, shown(el));
    }
    return token;
  };
  const absolute = (url: string) => {
    try {
      return new URL(url, document.baseURI).href;
    } catch {
      return null;
    }
  };
  const base = { srcsets: [], currentSrc: null, src: null, alt: '', preview: null };
  const insecure = (url: string) => /^(blob|http):/i.test(url);
  const preview = (img: HTMLImageElement) => {
    try {
      const scale = Math.min(1, limits.previewPx / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/webp', 0.85);
    } catch {
      return null;
    }
  };

  for (const img of document.querySelectorAll('img')) {
    const srcsets: string[] = [];
    const picture = img.parentElement;
    if (picture?.tagName === 'PICTURE') {
      for (const source of picture.querySelectorAll<HTMLSourceElement>(':scope > source')) {
        const media = source.getAttribute('media');
        const type = source.getAttribute('type');
        if (!source.srcset || (media && !matchMedia(media).matches)) continue;
        if (type && !/^image\/(jpeg|png|gif|webp|avif)$/i.test(type)) continue;
        srcsets.push(source.srcset);
      }
    }
    if (img.srcset) srcsets.push(img.srcset);
    const currentSrc = img.currentSrc || null;
    const src = img.getAttribute('src') ? img.src : null;
    if (!currentSrc && !src && !srcsets.length) continue;
    const loaded = img.complete && img.naturalWidth > 0;
    let width: number | null = loaded ? img.naturalWidth : null;
    let height: number | null = loaded ? img.naturalHeight : null;
    if (!loaded) {
      const w = Number(img.getAttribute('width'));
      const h = Number(img.getAttribute('height'));
      if (w > 0 && h > 0) [width, height] = [w, h];
    }
    const shownUrl = currentSrc || src || '';
    entries.push({
      token: keep(img),
      kind: 'img',
      srcUrl: shownUrl,
      srcsets,
      baseUrl: document.baseURI,
      currentSrc,
      src,
      width,
      height,
      alt: img.alt,
      preview: loaded && insecure(shownUrl) ? preview(img) : null,
    });
  }

  let checked = 0;
  for (const el of document.querySelectorAll('body *')) {
    if (++checked > limits.maxElements) break;
    const value = getComputedStyle(el).backgroundImage;
    if (!value || value === 'none') continue;
    for (const m of value.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/g)) {
      const url = absolute(m[2]);
      if (!url) continue;
      entries.push({
        ...base,
        token: keep(el),
        kind: 'background',
        srcUrl: url,
        baseUrl: document.baseURI,
        width: null,
        height: null,
      });
    }
  }

  const metas = document.querySelectorAll<HTMLMetaElement>(
    'meta[property="og:image"], meta[property="og:image:url"], meta[property="og:image:secure_url"]',
  );
  for (const meta of metas) {
    const url = meta.content ? absolute(meta.content) : null;
    if (!url) continue;
    entries.push({
      ...base,
      token: keep(null),
      kind: 'og',
      srcUrl: url,
      baseUrl: document.baseURI,
      width: null,
      height: null,
    });
  }

  // The pixel size of CSS and meta images and of shown srcset files: the page loaded most of them.
  const probe = (url: string) =>
    new Promise<HTMLImageElement | null>((resolve) => {
      const image = new Image();
      const timer = setTimeout(() => resolve(null), limits.probeMs);
      image.onload = () => {
        clearTimeout(timer);
        resolve(image.naturalWidth ? image : null);
      };
      image.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
      image.src = url;
    });
  const sizes = new Map<string, Promise<HTMLImageElement | null>>();
  await Promise.all(
    entries
      .filter((e) => e.kind !== 'img' || (e.srcsets.length && e.currentSrc && e.width !== null))
      .map(async (e) => {
        if (!sizes.has(e.srcUrl)) sizes.set(e.srcUrl, probe(e.srcUrl));
        const image = await sizes.get(e.srcUrl)!;
        if (!image) return;
        [e.width, e.height] = [image.naturalWidth, image.naturalHeight];
        if (e.kind !== 'img' && insecure(e.srcUrl)) e.preview = preview(image);
      }),
  );
  return { url: location.href, title: document.title, entries };
}
