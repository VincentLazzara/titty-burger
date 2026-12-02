// The page head reader of a page save (WP-10.12, LIB-15, CAP-03; ADR-0013 §2). `readPageHead`
// runs in the tab through scripting.executeScript, at the user's action (activeTab): it sends the
// head elements that describe the page, its live title and the viewport. The event page parses
// them with `parsePageMeta`, which also reads a homepage fetched for what the page lacks (it is
// given a DOMParser document there). One parser, so both paths agree.
import { absoluteUrl, clean, metaMap } from '../adapters/structured';

export interface PageImage {
  url: string;
  width: number | null;
  height: number | null;
  type: string | null;
  alt: string | null;
}

/** A direct video file the page names (og:video, twitter:player:stream), for a video save. */
export interface PageVideo {
  url: string;
  /** og:video:type or twitter:player:stream:content_type, lower case. */
  type: string | null;
  width: number | null;
  height: number | null;
}

export type IconRel = 'icon' | 'apple-touch-icon' | 'mask-icon' | 'manifest';

export interface PageIcon {
  url: string;
  rel: IconRel;
  /** Square sizes in px from `sizes` ("16x16 32x32"); [] when not given. */
  sizes: number[];
  /** `sizes="any"`: a scalable icon. */
  any: boolean;
  type: string | null;
  /** Manifest icons only: `purpose` tokens ("any" when not given). */
  purpose?: string[];
}

export interface PageMeta {
  url: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  /** The first `theme-color`, as #rrggbb. */
  themeColor: string | null;
  canonical: string | null;
  /** og:image (with its structured properties), then twitter:image, then image_src. */
  images: PageImage[];
  /**
   * og:video (with its structured properties, the https copy first), then twitter:player:stream:
   * candidate direct files for a video save. An embed player (a text/html type) is left out.
   */
  videos: PageVideo[];
  /** In document order. */
  icons: PageIcon[];
  manifest: string | null;
}

/** What `readPageHead` returns from the tab. */
export interface PageHead {
  /** The describing <meta>, <link> and <base> elements, serialized, at most HEAD_MAX chars. */
  html: string;
  url: string;
  /** document.title: the live title, also when a script changed it. */
  title: string;
  viewportWidth: number;
  dpr: number;
}

/**
 * Runs in the page (scripting.executeScript `func`): it is serialized, so it must not use
 * anything from this module. Only the elements parsePageMeta reads are sent, so a page with
 * thousands of microdata tags sends a few kilobytes.
 */
export function readPageHead(): PageHead {
  const max = 256 * 1024;
  const metaKeys = /^(description|theme-color|application-name|apple-mobile-web-app-title)$/;
  const relKeys =
    /(^|\s)(icon|apple-touch-icon|apple-touch-icon-precomposed|mask-icon|manifest|canonical|image_src)(\s|$)/i;
  const parts: string[] = [];
  let size = 0;
  const firstBase = document.querySelector('base[href]');
  for (const el of Array.from(document.querySelectorAll('base[href], meta, link[rel]'))) {
    // localName: tagName is lower case in an XHTML page.
    if (el.localName === 'meta') {
      const key = (el.getAttribute('property') ?? el.getAttribute('name') ?? '').toLowerCase();
      if (!metaKeys.test(key) && !key.startsWith('og:') && !key.startsWith('twitter:')) continue;
    } else if (el.localName === 'link' && !relKeys.test(el.getAttribute('rel') ?? '')) {
      continue;
    } else if (el.localName === 'base' && el !== firstBase) {
      continue;
    }
    const text = el.outerHTML;
    // One element over the cap (a large inline SVG icon) is skipped; the ones after it still go.
    if (size + text.length + 1 > max) continue;
    parts.push(text);
    size += text.length + 1;
  }
  return {
    html: parts.join('\n'),
    url: document.URL,
    title: document.title,
    viewportWidth: innerWidth,
    dpr: devicePixelRatio,
  };
}

const escapeText = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The head the tab sent, as a document for parsePageMeta (DOMParser runs no script). */
export function headDocument(
  head: PageHead,
  parse: (html: string) => Document = (html) => new DOMParser().parseFromString(html, 'text/html'),
): Document {
  return parse(
    `<!doctype html><html><head><title>${escapeText(head.title)}</title>${head.html}</head><body></body></html>`,
  );
}

const NAMED: Record<string, string> = {
  white: '#ffffff',
  black: '#000000',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  navy: '#000080',
  orange: '#ffa500',
  purple: '#800080',
  teal: '#008080',
  maroon: '#800000',
  yellow: '#ffff00',
};

/** A CSS color as #rrggbb (hex, rgb()/rgba(), common names); null when it is not one of these. */
export function normalizeColor(raw: string | null | undefined): string | null {
  const s = raw?.trim().toLowerCase();
  if (!s) return null;
  if (NAMED[s]) return NAMED[s];
  const hex = /^#([0-9a-f]{3,8})$/.exec(s)?.[1];
  if (hex) {
    if (hex.length === 3 || hex.length === 4) {
      return `#${[...hex.slice(0, 3)].map((c) => c + c).join('')}`;
    }
    if (hex.length === 6 || hex.length === 8) return `#${hex.slice(0, 6)}`;
    return null;
  }
  const rgb = /^rgba?\(\s*([^)]*)\)$/.exec(s)?.[1];
  if (!rgb) return null;
  const channels = rgb
    .split(/[\s,/]+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((part) => {
      const pct = part.endsWith('%');
      const n = Number(pct ? part.slice(0, -1) : part);
      if (!Number.isFinite(n)) return NaN;
      return pct ? (n / 100) * 255 : n;
    });
  if (channels.length !== 3 || channels.some((c) => !(c >= 0 && c <= 255))) return null;
  return `#${channels.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
}

/** A http(s) URL, or a data: image (inline SVG favicons are common). */
function iconUrl(raw: string | null, base: string): string | null {
  const s = raw?.trim();
  if (s && /^data:image\//i.test(s)) return s;
  return absoluteUrl(s, base);
}

function sizesOf(raw: string | null): { sizes: number[]; any: boolean } {
  const tokens = (raw ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const sizes: number[] = [];
  for (const token of tokens) {
    const m = /^(\d+)x(\d+)$/.exec(token);
    if (m) sizes.push(Math.max(Number(m[1]), Number(m[2])));
  }
  return { sizes, any: tokens.includes('any') };
}

function relOf(raw: string | null): IconRel | null {
  const tokens = new Set((raw ?? '').toLowerCase().split(/\s+/));
  if (tokens.has('apple-touch-icon') || tokens.has('apple-touch-icon-precomposed')) {
    return 'apple-touch-icon';
  }
  if (tokens.has('mask-icon')) return 'mask-icon';
  if (tokens.has('icon')) return 'icon';
  return null;
}

const positive = (raw: string | null | undefined): number | null => {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

type OgImage = Omit<PageImage, 'url'> & { url: string | null; secure: string | null };

/**
 * og:image with its structured properties, in order (ogp.me "Structured properties"): og:image
 * or og:image:url starts an image, the properties after it describe it. The https copy wins.
 */
function openGraphImages(doc: Document, base: string): PageImage[] {
  const out: OgImage[] = [];
  let current: OgImage | null = null;
  for (const m of Array.from(doc.querySelectorAll('meta[content]'))) {
    const key = (m.getAttribute('property') ?? m.getAttribute('name') ?? '').trim().toLowerCase();
    if (!key.startsWith('og:image')) continue;
    const value = m.getAttribute('content') ?? '';
    const starts = key === 'og:image' || key === 'og:image:url';
    if (starts || (key === 'og:image:secure_url' && !current)) {
      current = { url: null, secure: null, width: null, height: null, type: null, alt: null };
      out.push(current);
    }
    if (!current) continue;
    if (starts) current.url = absoluteUrl(value, base);
    else if (key === 'og:image:secure_url') current.secure = absoluteUrl(value, base);
    else if (key === 'og:image:width') current.width = positive(value);
    else if (key === 'og:image:height') current.height = positive(value);
    else if (key === 'og:image:type') current.type = clean(value)?.toLowerCase() ?? null;
    else if (key === 'og:image:alt') current.alt = clean(value);
  }
  const images: PageImage[] = [];
  for (const { secure, url, ...rest } of out) {
    const final = secure ?? url;
    if (final) images.push({ ...rest, url: final });
  }
  return images;
}

type OgVideo = Omit<PageVideo, 'url'> & { url: string | null; secure: string | null };

/** A type that names a web page (an embed player), not a video file. */
const PLAYER_TYPE = /^(text\/html|application\/x-shockwave-flash)\b/;

/**
 * og:video with its structured properties (as openGraphImages), then twitter:player:stream with
 * its content type. An embed player page (og:video:type text/html, YouTube's) is not a file.
 */
function pageVideos(doc: Document, base: string, meta: Map<string, string[]>): PageVideo[] {
  const out: OgVideo[] = [];
  let current: OgVideo | null = null;
  for (const m of Array.from(doc.querySelectorAll('meta[content]'))) {
    const key = (m.getAttribute('property') ?? m.getAttribute('name') ?? '').trim().toLowerCase();
    if (!key.startsWith('og:video')) continue;
    const value = m.getAttribute('content') ?? '';
    const starts = key === 'og:video' || key === 'og:video:url';
    if (starts || (key === 'og:video:secure_url' && !current)) {
      current = { url: null, secure: null, width: null, height: null, type: null };
      out.push(current);
    }
    if (!current) continue;
    if (starts) current.url = absoluteUrl(value, base);
    else if (key === 'og:video:secure_url') current.secure = absoluteUrl(value, base);
    else if (key === 'og:video:width') current.width = positive(value);
    else if (key === 'og:video:height') current.height = positive(value);
    else if (key === 'og:video:type') current.type = clean(value)?.toLowerCase() ?? null;
  }
  const videos: PageVideo[] = [];
  const add = (video: PageVideo) => {
    if (video.type && PLAYER_TYPE.test(video.type)) return;
    if (!videos.some((v) => v.url === video.url)) videos.push(video);
  };
  for (const { secure, url, ...rest } of out) {
    const final = secure ?? url;
    if (final) add({ ...rest, url: final });
  }
  const type = clean(meta.get('twitter:player:stream:content_type')?.[0])?.toLowerCase() ?? null;
  for (const value of meta.get('twitter:player:stream') ?? []) {
    const u = absoluteUrl(value, base);
    if (u) add({ url: u, type, width: null, height: null });
  }
  return videos;
}

/** Reads a page's head. `url` is the page address; a <base href> changes the base of its URLs. */
export function parsePageMeta(doc: Document, url: string): PageMeta {
  const base = absoluteUrl(doc.querySelector('base[href]')?.getAttribute('href'), url) ?? url;
  const meta = metaMap(doc);
  const first = (...keys: string[]): string | null => {
    for (const key of keys) {
      for (const value of meta.get(key) ?? []) {
        const v = clean(value);
        if (v) return v;
      }
    }
    return null;
  };
  const link = (rel: string) => {
    for (const el of Array.from(doc.querySelectorAll('link[rel][href]'))) {
      const tokens = (el.getAttribute('rel') ?? '').toLowerCase().split(/\s+/);
      if (!tokens.includes(rel)) continue;
      const href = absoluteUrl(el.getAttribute('href'), base);
      if (href) return href;
    }
    return null;
  };

  const images: PageImage[] = [];
  const add = (image: PageImage) => {
    if (!images.some((i) => i.url === image.url)) images.push(image);
  };
  for (const image of openGraphImages(doc, base)) add(image);
  for (const key of ['twitter:image', 'twitter:image:src']) {
    for (const value of meta.get(key) ?? []) {
      const u = absoluteUrl(value, base);
      if (u) add({ url: u, width: null, height: null, type: null, alt: null });
    }
  }
  const imageSrc = link('image_src');
  if (imageSrc) add({ url: imageSrc, width: null, height: null, type: null, alt: null });

  const icons: PageIcon[] = [];
  for (const el of Array.from(doc.querySelectorAll('link[rel][href]'))) {
    const rel = relOf(el.getAttribute('rel'));
    const href = rel ? iconUrl(el.getAttribute('href'), base) : null;
    if (!rel || !href || icons.some((i) => i.url === href && i.rel === rel)) continue;
    icons.push({
      url: href,
      rel,
      ...sizesOf(el.getAttribute('sizes')),
      type: clean(el.getAttribute('type'))?.toLowerCase() ?? null,
    });
  }

  const themeColor = (meta.get('theme-color') ?? []).map((c) => normalizeColor(c)).find(Boolean);
  return {
    url,
    title: first('og:title', 'twitter:title') ?? clean(doc.title),
    description: first('description', 'og:description', 'twitter:description'),
    siteName: first('og:site_name', 'application-name', 'apple-mobile-web-app-title'),
    themeColor: themeColor ?? null,
    canonical: link('canonical') ?? absoluteUrl(first('og:url'), base),
    images,
    videos: pageVideos(doc, base, meta),
    icons,
    manifest: link('manifest'),
  };
}

export interface Manifest {
  name: string | null;
  shortName: string | null;
  themeColor: string | null;
  icons: PageIcon[];
}

/** A web app manifest's name, theme color and icons; icon URLs resolve against the manifest. */
export function parseManifest(json: unknown, manifestUrl: string): Manifest {
  const m = (json && typeof json === 'object' && !Array.isArray(json) ? json : {}) as Record<
    string,
    unknown
  >;
  const icons: PageIcon[] = [];
  for (const entry of Array.isArray(m.icons) ? (m.icons as unknown[]) : []) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const url = typeof e.src === 'string' ? iconUrl(e.src, manifestUrl) : null;
    if (!url) continue;
    const purpose = (typeof e.purpose === 'string' ? e.purpose : 'any')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);
    icons.push({
      url,
      rel: 'manifest',
      ...sizesOf(typeof e.sizes === 'string' ? e.sizes : null),
      type: typeof e.type === 'string' ? (clean(e.type)?.toLowerCase() ?? null) : null,
      purpose: purpose.length ? purpose : ['any'],
    });
  }
  const text = (v: unknown) => (typeof v === 'string' ? clean(v) : null);
  return {
    name: text(m.name),
    shortName: text(m.short_name),
    themeColor: normalizeColor(typeof m.theme_color === 'string' ? m.theme_color : null),
    icons,
  };
}
