// The website card (face `site`, Home face for links; user direction 2026-11-11: saved websites
// "need a massive improvement ... use the SEO / metadata"). Pure, like layout.ts: every part and
// height is known before an image loads.
//
// A page gets one of seven looks, chosen from what we know about it:
// - `screenshot` the page screenshot (LIB-15: it comes before the preview image): the top of the
//                page as it was saved, full bleed, the site on a chip ("screenshot cover",
//                approved 2026-11-14);
// - `video`    the thumbnail with a play mark and the running time;
// - `hero`     a wide preview image (og:image) on an inset panel;
// - `poster`   a tall or square image (film poster, album, book, logo) floating on a blur of itself;
// - `avatar`   a person or account: their picture in a circle on a blur of itself;
// - `tile`     no picture but the site's icon: the icon as an app tile on the site's color;
// - `cover`    nothing at all: a typeset cover in the site's color with the title set large.
//
// Titles are cleaned for display only (the stored title never changes): notification counts,
// the site's name repeated after a separator, "GitHub - ", "on X:" and the like. What the title
// carried besides the page's own name becomes its tagline when the page has no description.
import type { Row } from '@saver/extension/sync/merge';
import { kindFacesOff } from '@/core/ai_features';
import { aiNameOn } from '@/core/ai_title';
import { inkFor } from '@/lib/hue';
import { host } from '@/ui/library/format';
import { t } from '@/messages/t';
import { aspect, hexColor, previewAsset, siteIcon } from '@/ui/library/media';
import { personTitle } from '../../core/text';

// -- what kind of page ----------------------------------------------------------------------

export type PageKind =
  | 'article'
  | 'video'
  | 'profile'
  | 'post'
  | 'code'
  | 'movie'
  | 'music'
  | 'book'
  | 'product'
  | 'recipe'
  | 'paper'
  | 'place'
  | 'event'
  | 'app'
  | 'website';

export const PAGE_KINDS: readonly PageKind[] = [
  'article',
  'video',
  'profile',
  'post',
  'code',
  'movie',
  'music',
  'book',
  'product',
  'recipe',
  'paper',
  'place',
  'event',
  'app',
  'website',
];

const PROFILE_HOSTS = new Set([
  'instagram.com',
  'x.com',
  'twitter.com',
  'threads.net',
  'threads.com',
  'tiktok.com',
  'github.com',
  'dribbble.com',
  'behance.net',
  'linkedin.com',
  'bsky.app',
  'pinterest.com',
  'vsco.co',
  'are.na',
]);

const RESERVED_PATHS = new Set([
  'explore',
  'search',
  'home',
  'settings',
  'about',
  'login',
  'signup',
  'p',
  'reel',
  'reels',
  'stories',
  'i',
  'intent',
  'hashtag',
  'topics',
  'features',
  'pricing',
  'marketplace',
  'orgs',
  'sponsors',
  'trending',
  'collections',
]);

const bare = (h: string) => h.replace(/^(www|m|mobile)\./, '').toLowerCase();

function parsedUrl(item: Row): URL | null {
  try {
    return typeof item.source_url === 'string' ? new URL(item.source_url) : null;
  } catch {
    return null;
  }
}

/** The kind the address alone says, for saves that have no metadata yet. */
export function kindFromUrl(url: URL | null): PageKind | null {
  if (!url) return null;
  const h = bare(url.hostname);
  const parts = url.pathname.split('/').filter(Boolean);
  if (h === 'youtu.be' || h === 'youtube.com' || h === 'music.youtube.com') {
    if (h === 'youtu.be' || parts[0] === 'watch' || parts[0] === 'shorts' || parts[0] === 'live') {
      return 'video';
    }
    if (parts[0]?.startsWith('@') || parts[0] === 'channel' || parts[0] === 'c') return 'profile';
  }
  if (h === 'vimeo.com' && /^\d+$/.test(parts[0] ?? '')) return 'video';
  if (h === 'loom.com' && parts[0] === 'share') return 'video';
  if (h === 'twitch.tv' && parts[1] === 'videos') return 'video';
  if (h === 'tiktok.com' && parts[1] === 'video') return 'video';
  if ((h === 'x.com' || h === 'twitter.com') && parts[1] === 'status') return 'post';
  if (h === 'bsky.app' && parts[2] === 'post') return 'post';
  if ((h === 'threads.net' || h === 'threads.com') && parts[1] === 'post') return 'post';
  if (h === 'instagram.com' && (parts[0] === 'p' || parts[0] === 'reel')) return 'post';
  if (h === 'github.com' && parts.length >= 2 && !RESERVED_PATHS.has(parts[0])) return 'code';
  if (h === 'gitlab.com' && parts.length >= 2) return 'code';
  if (h === 'imdb.com' && parts[0] === 'title') return 'movie';
  if (h === 'letterboxd.com' && parts[0] === 'film') return 'movie';
  if (h === 'open.spotify.com' || h === 'music.apple.com' || h.endsWith('bandcamp.com')) {
    return 'music';
  }
  if (h === 'goodreads.com' && parts[0] === 'book') return 'book';
  if (h === 'arxiv.org' && (parts[0] === 'abs' || parts[0] === 'pdf')) return 'paper';
  if (h === 'apps.apple.com' || (h === 'play.google.com' && parts[0] === 'store')) return 'app';
  if (h.endsWith('wikipedia.org') && parts[0] === 'wiki') return 'article';
  if (h.endsWith('substack.com') && parts[0] === 'p') return 'article';
  if (h === 'medium.com' && parts.length >= 2) return 'article';
  if (h === 'maps.google.com' || (h === 'google.com' && parts[0] === 'maps')) return 'place';
  if (PROFILE_HOSTS.has(h) && parts.length === 1) {
    const seg = parts[0].replace(/^@/, '');
    if (!RESERVED_PATHS.has(seg.toLowerCase())) return 'profile';
  }
  return null;
}

/** The page's kind: what its metadata said, else what its address says, else from its type. */
export function pageKind(item: Row, url: URL | null = parsedUrl(item)): PageKind {
  // With faces by kind off (WP-10.55) the card is the website card as the address alone tells it.
  const stored = kindFacesOff(item) ? null : item.source_kind;
  if (typeof stored === 'string' && (PAGE_KINDS as readonly string[]).includes(stored)) {
    // A page that only says "website" may still be a known kind by its address.
    if (stored !== 'website') return stored as PageKind;
  }
  return (
    kindFromUrl(url) ??
    (item.type === 'video' ? 'video' : item.type === 'article' ? 'article' : 'website')
  );
}

// -- names and titles -----------------------------------------------------------------------

/** Brands whose host does not spell their name. */
const BRANDS: Record<string, string> = {
  'youtube.com': 'YouTube',
  'youtu.be': 'YouTube',
  'music.youtube.com': 'YouTube Music',
  'github.com': 'GitHub',
  'gitlab.com': 'GitLab',
  'x.com': 'X',
  'twitter.com': 'X',
  'instagram.com': 'Instagram',
  'facebook.com': 'Facebook',
  'threads.net': 'Threads',
  'threads.com': 'Threads',
  'bsky.app': 'Bluesky',
  'reddit.com': 'Reddit',
  'old.reddit.com': 'Reddit',
  'imdb.com': 'IMDb',
  'linkedin.com': 'LinkedIn',
  'tiktok.com': 'TikTok',
  'ebay.com': 'eBay',
  'arxiv.org': 'arXiv',
  'news.ycombinator.com': 'Hacker News',
  'producthunt.com': 'Product Hunt',
  'nytimes.com': 'The New York Times',
  'theverge.com': 'The Verge',
  'theguardian.com': 'The Guardian',
  'open.spotify.com': 'Spotify',
  'music.apple.com': 'Apple Music',
  'apps.apple.com': 'App Store',
  'play.google.com': 'Google Play',
  'docs.google.com': 'Google Docs',
  'maps.google.com': 'Google Maps',
  'en.wikipedia.org': 'Wikipedia',
  'wikipedia.org': 'Wikipedia',
  'figma.com': 'Figma',
  'vimeo.com': 'Vimeo',
  'dribbble.com': 'Dribbble',
  'behance.net': 'Behance',
  'pinterest.com': 'Pinterest',
  'medium.com': 'Medium',
  'letterboxd.com': 'Letterboxd',
  'goodreads.com': 'Goodreads',
  'are.na': 'Are.na',
};

/** Letters and digits only, lower case, accents folded: for comparing names. */
export function norm(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** The host without its public suffix's last label ("same.energy" → "same", "a.github.io" → "a"). */
function hostCore(h: string): string {
  const labels = bare(h).split('.');
  if (labels.length <= 1) return labels[0] ?? '';
  if (
    labels.length >= 3 &&
    /^(github|gitlab|netlify|vercel|pages|substack|tumblr|blogspot|wordpress)$/.test(
      labels[labels.length - 2],
    )
  ) {
    return labels[0];
  }
  return labels.slice(0, -1).join('.');
}

/** True when `a` holds every letter of `b` in order, starting on the same letter. */
function subsequence(a: string, b: string): boolean {
  if (!a || !b || a[0] !== b[0]) return false;
  let i = 0;
  for (const c of a) if (c === b[i]) i++;
  return i === b.length;
}

/** The segment names the site: equal to its name or host, or its host spelled out. */
function namesSite(segment: string, site: string | null, h: string | null): boolean {
  const s = norm(segment);
  if (s.length < 2) return false;
  if (site && norm(site) === s) return true;
  if (!h) return false;
  const full = norm(bare(h));
  const core = norm(hostCore(h));
  if (s === full || s === core) return true;
  // "Yağız Aksoy" on yaksoy.github.io, "Antique Lamp Supply" on antiquelampsupply.com.
  if (core.length >= 4 && (s.startsWith(core) || core.startsWith(s) || subsequence(s, core))) {
    return true;
  }
  const brand = BRANDS[bare(h)];
  return brand ? s === norm(brand) || s.startsWith(norm(brand)) : false;
}

const SEPARATORS = /\s+[|–—·•»~-]\s+|\s+[|•·]\s*|\s*[|•·]\s+/;

export interface CleanTitle {
  /** The page's own name. */
  title: string;
  /** What the title carried besides it: a homepage's tagline. */
  tagline: string | null;
  /** The site's name, when the title spelled it. */
  site: string | null;
  /** Who wrote it, when the title says (posts on X). */
  author: string | null;
}

/**
 * A title for display. `site` is the site's name when known; `h` is its host; `home` is true for
 * a homepage, whose title is the site's name with the rest as its tagline.
 */
export function cleanTitle(
  raw: string | null | undefined,
  site: string | null,
  h: string | null,
  home = false,
): CleanTitle {
  let text = (raw ?? '')
    .replace(/[\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  // Notification counts: "(5) Facebook", "[3] Inbox", "(12+) Home".
  text = text.replace(/^[([]\d+\+?[)\]]\s*/, '').trim();
  const out: CleanTitle = { title: text, tagline: null, site: null, author: null };
  if (!text) return out;
  const hb = h ? bare(h) : null;

  // X and Twitter: `Name on X: "text" / X`.
  const post = /^(.+?) on (?:X|Twitter): [“"](.+)[”"]\s*(?:\/\s*(?:X|Twitter))?$/s.exec(text);
  if (post) return { title: post[2].trim(), tagline: null, site: 'X', author: post[1].trim() };
  // GitHub: "GitHub - owner/repo: description".
  const gh = /^GitHub\s*-\s*([\w.-]+\/[\w.-]+)(?::\s*(.+))?$/.exec(text);
  if (gh) return { title: gh[1], tagline: gh[2]?.trim() || null, site: 'GitHub', author: null };
  if (hb === 'github.com') {
    const repo = /^([\w.-]+\/[\w.-]+)(?::\s*(.+?))?(?:\s*·\s*GitHub)?$/.exec(text);
    if (repo)
      return { title: repo[1], tagline: repo[2]?.trim() || null, site: 'GitHub', author: null };
  }
  // Instagram: "Name (@handle) • Instagram photos and videos".
  const ig = /^(.+?)\s*\((@[\w.]+)\)\s*•\s*Instagram.*$/.exec(text);
  if (ig) return { title: ig[1].trim(), tagline: ig[2], site: 'Instagram', author: null };

  const parts = text
    .split(SEPARATORS)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length < 2) {
    // A whole title names the site only when it spells it exactly ("Facebook", "Adam Fuhrer").
    const n = norm(text);
    if (h && (n === norm(bare(h)) || n === norm(hostCore(h)) || (site && n === norm(site))))
      out.site = text;
    return out;
  }
  const first = parts[0];
  const last = parts[parts.length - 1];
  if (namesSite(last, site, h)) {
    out.site = last;
    const rest = parts.slice(0, -1);
    if (home && rest.length) {
      out.title = last;
      out.tagline = rest.join(' – ');
    } else {
      out.title = rest.join(' – ');
    }
  } else if (namesSite(first, site, h)) {
    out.site = first;
    const rest = parts.slice(1);
    if (home || rest.every((p) => p.length < 4)) {
      out.title = first;
      out.tagline = rest.join(' – ') || null;
    } else {
      out.title = rest.join(' – ');
    }
  }
  if (!out.title) out.title = text;
  return out;
}

/** "adamfuhrer.com", "GitHub", "yaksoy.github.io": what the site row says. */
export function displayHost(item: Row): string | null {
  const h = host(item);
  return h ? bare(h) : null;
}

/**
 * A description worth showing: not a list of links (video descriptions often are), without the
 * page's title or site name repeated at its end.
 */
export function tidyDescription(raw: string, title: string, site: string): string | null {
  let d = raw.replace(/\s+/g, ' ').trim();
  if (!d) return null;
  const urls = d.match(/https?:\/\/\S+/g) ?? [];
  const urlChars = urls.reduce((n, u) => n + u.length, 0);
  if (/^https?:\/\//i.test(d) || urlChars > d.length * 0.3) return null;
  for (const tail of [title, site]) {
    if (!tail) continue;
    const parts = d.split(SEPARATORS);
    if (parts.length > 1 && norm(parts[parts.length - 1]) === norm(tail)) {
      d = d.slice(0, d.length - parts[parts.length - 1].length).replace(/[\s|–—·•»~-]+$/, '');
    }
  }
  return d || null;
}

// -- colors ---------------------------------------------------------------------------------

function rgb(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

function toHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b]
    .map((c) =>
      Math.round(Math.min(255, Math.max(0, c)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

/** Relative luminance, 0 (black) to 1 (white). */
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function hsl(hex: string): [number, number, number] {
  const [r, g, b] = rgb(hex).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === r
      ? ((g - b) / d + (g < b ? 6 : 0)) / 6
      : max === g
        ? ((b - r) / d + 2) / 6
        : ((r - g) / d + 4) / 6;
  return [h * 360, s, l];
}

function fromHsl(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return toHex([f(0) * 255, f(8) * 255, f(4) * 255]);
}

export interface Palette {
  /** The cover's base color. */
  base: string;
  /** A second color for the gradient, a step round the wheel. */
  glow: string;
  /** Text on the base: light or dark. */
  ink: 'light' | 'dark';
}

/**
 * The site's colors: its theme color, else the item's dominant color, else a steady color for
 * its host. A theme color that is nearly white, black or grey is a page background, not a brand:
 * the host's color is used instead.
 */
/** Brand colors of sites whose pages name none (or only white or black). */
const BRAND_COLORS: Record<string, string> = {
  'facebook.com': '#1877f2',
  'imdb.com': '#f5c518',
  'youtube.com': '#ff0033',
  'youtu.be': '#ff0033',
  'github.com': '#2f363d',
  'instagram.com': '#d62976',
  'x.com': '#1d1f23',
  'twitter.com': '#1d9bf0',
  'reddit.com': '#ff4500',
  'open.spotify.com': '#1db954',
  'linkedin.com': '#0a66c2',
  'pinterest.com': '#e60023',
  'vimeo.com': '#17d5ff',
  'tiktok.com': '#25f4ee',
  'dribbble.com': '#ea4c89',
  'behance.net': '#1769ff',
  'figma.com': '#a259ff',
  'medium.com': '#2b2b2b',
  'en.wikipedia.org': '#5b6670',
  'wikipedia.org': '#5b6670',
  'amazon.com': '#ff9900',
  'etsy.com': '#f1641e',
  'ebay.com': '#e53238',
  'letterboxd.com': '#ff8000',
  'goodreads.com': '#8b6a3e',
  'news.ycombinator.com': '#ff6600',
  'producthunt.com': '#da552f',
  'are.na': '#3a3a3a',
};

export function palette(item: Row): Palette {
  const h = host(item) ?? String(item.title ?? '');
  const candidates = [
    hexColor(item.source_theme_color),
    BRAND_COLORS[bare(h)] ?? null,
    hexColor(item.dominant_color),
  ];
  let base = inkFor(h);
  for (const c of candidates) {
    if (!c) continue;
    const [, s, l] = hsl(c);
    if ((s >= 0.18 && l > 0.12 && l < 0.9) || c === BRAND_COLORS[bare(h)]) {
      base = c;
      break;
    }
  }
  const [hue, sat, light] = hsl(base);
  const s = Math.min(0.85, Math.max(0.35, sat));
  const l = Math.min(0.62, Math.max(0.32, light));
  const main = fromHsl(hue, s, l);
  const glow = fromHsl((hue + 38) % 360, Math.min(0.95, s + 0.1), Math.min(0.72, l + 0.12));
  return { base: main, glow, ink: luminance(main) > 0.42 ? 'dark' : 'light' };
}

// -- layout ---------------------------------------------------------------------------------

export type SiteLook = 'screenshot' | 'video' | 'hero' | 'poster' | 'avatar' | 'tile' | 'cover';

/** Spacing of a web card, in px (the sizes its classes use). */
export const SITE = {
  inset: 8,
  textTop: 11,
  site: 16,
  titleGap: 5,
  titleLine: 19,
  descGap: 3,
  descLine: 17,
  bottom: 13,
  /** Centered captions (poster, avatar): title then site. */
  centerTop: 12,
  centerSite: 17,
  /** The typeset cover. */
  coverPad: 18,
  coverHead: 22,
  coverGap: 14,
  coverLine: 27,
  coverDescGap: 10,
  coverDescLine: 18,
  /** The cover's foot under its words: the address line, and the hover bar 8 px clear of both. */
  coverFoot: 32,
  /** The screenshot cover: the picture at 16:10, full bleed, then its words. */
  shotRatio: 10 / 16,
  shotPadX: 14,
  shotTop: 12,
  shotGap: 5,
  shotBottom: 14,
  /** The note snippet under the words. */
  noteGap: 8,
  /**
   * A panel's room for the corner controls (V1a, round 3): the select circle and the saved date
   * at its top (8 + 24 + 8), the hover bar at its foot (8 + 34 + 8). A floating picture or an
   * icon tile sits between them, so no control lies on its edge; a picture that fills its panel
   * is at least both tall.
   */
  panelTop: 40,
  panelFoot: 50,
  /** The icon tile's icon (marks.tsx SiteIcon lg). */
  tileIcon: 56,
} as const;

/** The least height of a panel the controls sit inside: its top room and its foot room. */
export const PANEL_MIN = SITE.panelTop + SITE.panelFoot - 8;

export interface SiteParts {
  look: SiteLook;
  /** The room under a cover's words for its address line, in px. */
  coverFoot: number;
  /** The floating picture's size in px (poster, avatar), else null. */
  float: { width: number; height: number } | null;
  /** The floating picture's (or the tile's icon's) top, px from the panel's top. */
  floatTop: number;
  kind: PageKind;
  preview: Row | null;
  icon: Row | null;
  /** The panel's height (0 for the cover, which is all panel). */
  panel: number;
  site: string;
  hostLabel: string | null;
  title: string;
  description: string | null;
  author: string | null;
  /** "Sarah Perez · 6 min read", from the author and the page's facts, else null. */
  byline: string | null;
  /** Seconds, for a video. */
  duration: number | null;
  published: string | null;
  titleLines: number;
  descLines: number;
  palette: Palette;
  height: number;
}

const lines = (chars: number, perLine: number) => Math.max(1, Math.ceil(chars / perLine));

function isHome(url: URL | null): boolean {
  return !!url && (url.pathname === '/' || url.pathname === '') && !url.search;
}

function seconds(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n) : null;
}

/** "4:05", "1:02:09". */
export function clock(total: number): string {
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}

/** items.source_facts as an object. */
export function factsOf(item: Row): Record<string, unknown> {
  const f = item.source_facts;
  return f && typeof f === 'object' && !Array.isArray(f) ? (f as Record<string, unknown>) : {};
}

export const whole = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : null;

/** Minutes to read: the page's, else its words at 230 a minute. */
export function readMinutes(item: Row): number | null {
  const f = factsOf(item);
  const words = whole(f.word_count);
  return whole(f.minutes) ?? (words ? Math.max(1, Math.round(words / 230)) : null);
}

/** "Sarah Perez · 6 min read", each part only when known; null when neither is. */
function bylineOf(item: Row, author: string | null): string | null {
  const minutes = readMinutes(item);
  const read = minutes ? t('face.kind.readMinutes', { count: minutes }) : null;
  return author && read ? t('face.kind.pair', { a: author, b: read }) : (author ?? read);
}

/** Which look a page gets from its picture's role and shape and its kind. */
export function chooseLook(kind: PageKind, preview: Row | null, icon: Row | null): SiteLook {
  if (!preview) return icon ? 'tile' : 'cover';
  if (preview.role === 'screenshot') return kind === 'video' ? 'video' : 'screenshot';
  const ar = aspect(preview) ?? 1.6;
  if (kind === 'video' && ar >= 1.2) return 'video';
  if (kind === 'profile' && ar < 1.4) return 'avatar';
  if (ar < 1.2) return 'poster';
  return 'hero';
}

/** The look a page's website card takes (siteParts' `look`), for sizing before its parts. */
export function siteLook(item: Row, assets: Row[] | undefined): SiteLook {
  return chooseLook(pageKind(item), previewAsset(item, assets), siteIcon(assets));
}

/**
 * A website card's parts and height for a width, before anything loads. `box` (a grid cell or a
 * justified row) keeps the words and gives the panel what is left.
 */
export function siteParts(
  item: Row,
  assets: Row[] | undefined,
  width: number,
  box?: number,
  /** The note snippet's height in px (its lines × 18), 0 for none. */
  note = 0,
): SiteParts {
  const L = SITE;
  const url = parsedUrl(item);
  const kind = pageKind(item, url);
  const preview = previewAsset(item, assets);
  const icon = siteIcon(assets);
  const look = chooseLook(kind, preview, icon);
  const h = host(item);
  const storedSite = typeof item.source_site_name === 'string' ? item.source_site_name.trim() : '';
  const rawTitle = (personTitle(item.title) || personTitle(item.source_title) || '').trim();
  const clean = cleanTitle(rawTitle, storedSite || null, h, isHome(url));
  // An AI name (WP-10.44) stands in item.title; the saved title still gives the tagline, and the
  // model's summary beats a description written for search engines.
  const ai = aiNameOn(item);
  const saved = ai?.original
    ? cleanTitle(personTitle(ai.original) || '', storedSite || null, h, isHome(url))
    : null;
  const summary = ai?.facts?.summary?.trim() || '';
  const brand = h ? BRANDS[bare(h)] : undefined;
  const site = storedSite || brand || clean.site || (h ? bare(h) : '') || '';
  const title = clean.title || site;
  const rawDesc = typeof item.source_description === 'string' ? item.source_description.trim() : '';
  let description =
    summary || tidyDescription(rawDesc, title, site) || clean.tagline || saved?.tagline || null;
  if (description && norm(description) === norm(title)) description = null;
  const author =
    (typeof item.source_author === 'string' && item.source_author.trim()) || clean.author || null;
  const published =
    typeof item.source_published_at === 'string' && item.source_published_at
      ? item.source_published_at
      : null;
  const duration = seconds(factsOf(item).duration);
  const pal = palette(item);
  const inner = Math.max(40, width - 2 * L.inset);
  const text = inner - 8;

  let panel = 0;
  let float: { width: number; height: number } | null = null;
  let coverFoot: number = L.coverFoot;
  let height: number;
  let titleLines: number;
  let descLines: number;
  if (look === 'cover') {
    // Display serif, about 22px: ~11.5px a character.
    const perLine = Math.max(8, Math.floor((width - 2 * L.coverPad) / 11.5));
    titleLines = Math.min(lines(title.length || 8, perLine), 5);
    descLines = description
      ? Math.min(
          lines(description.length, Math.max(12, Math.floor((width - 2 * L.coverPad) / 6.6))),
          3,
        )
      : 0;
    height =
      L.coverPad +
      L.coverHead +
      L.coverGap +
      titleLines * L.coverLine +
      (descLines ? L.coverDescGap + descLines * L.coverDescLine : 0) +
      L.coverFoot +
      L.coverPad;
    const min = Math.round(width * 0.78);
    if (height < min) {
      coverFoot += min - height;
      height = min;
    }
  } else if (look === 'poster' || look === 'avatar') {
    const ar = Math.min(Math.max(aspect(preview) ?? 1, 0.5), 1.4);
    const pad = Math.max(20, Math.round(inner * 0.1));
    if (look === 'avatar') {
      const d = Math.round(inner * 0.5);
      float = { width: d, height: d };
    } else {
      // Wide-ish pictures span 72% of the panel; tall ones stand at most 1.05× its width.
      let w = Math.round(inner * (ar >= 1 ? 0.72 : 0.62));
      let hh = Math.round(w / ar);
      const maxH = Math.round(inner * 1.05);
      if (hh > maxH) {
        hh = maxH;
        w = Math.round(hh * ar);
      }
      float = { width: w, height: hh };
    }
    // The float sits under the corner controls' room and over the bar's (V1a): no control on
    // its edge.
    panel = float.height + Math.max(pad, L.panelTop) + Math.max(pad, L.panelFoot);
    titleLines = Math.min(lines(title.length || 8, Math.max(8, Math.floor(text / 8))), 2);
    descLines = 0;
    height = L.inset + panel + L.centerTop + titleLines * L.titleLine + L.centerSite + L.bottom;
  } else if (look === 'screenshot') {
    // The top of the page at 16:10 across the card, then the byline, title and description.
    panel = Math.max(PANEL_MIN, Math.round(width * L.shotRatio));
    const words = Math.max(40, width - 2 * L.shotPadX);
    titleLines = Math.min(lines(title.length || 8, Math.max(8, Math.floor(words / 7.7))), 2);
    descLines = description
      ? Math.min(lines(description.length, Math.max(10, Math.floor(words / 6.4))), 2)
      : 0;
    height =
      panel +
      L.shotTop +
      L.site +
      L.shotGap +
      titleLines * L.titleLine +
      (descLines ? L.shotGap + descLines * L.descLine : 0) +
      L.shotBottom;
  } else {
    if (look === 'video') panel = Math.round((inner * 9) / 16);
    else if (look === 'hero') {
      const ar = Math.min(Math.max(aspect(preview) ?? 1.91, 1.33), 2.1);
      panel = Math.round(inner / ar);
    } else panel = Math.round(inner * 0.56); // tile
    // The select circle and the bar both inside the picture, 8 px from its edges and each other;
    // a tile's icon between the controls' rooms (V1a).
    panel = Math.max(panel, look === 'tile' ? L.panelTop + L.tileIcon + L.panelFoot : PANEL_MIN);
    titleLines = Math.min(lines(title.length || 8, Math.max(8, Math.floor(text / 7.7))), 2);
    descLines = description
      ? Math.min(lines(description.length, Math.max(10, Math.floor(text / 6.4))), 2)
      : 0;
    height =
      L.inset +
      panel +
      L.textTop +
      L.site +
      L.titleGap +
      titleLines * L.titleLine +
      (descLines ? L.descGap + descLines * L.descLine : 0) +
      L.bottom;
  }
  if (note) height += L.noteGap + note;
  if (box && look !== 'cover') {
    const next = Math.max(40, panel + (box - height));
    if (float && next < panel) {
      const k = Math.max(0.3, (next - (panel - float.height)) / float.height);
      float = { width: Math.round(float.width * k), height: Math.round(float.height * k) };
    }
    panel = next;
    height = box;
  } else if (box) {
    coverFoot = Math.max(0, coverFoot + (box - height));
    height = box;
  }
  // A float's top: in the middle of what the controls' rooms leave (the top room's height at
  // least, when the panel has the room), so it never sits under the select circle or the bar.
  const floatH = float?.height ?? (look === 'tile' ? L.tileIcon : 0);
  const free = panel - L.panelTop - L.panelFoot - floatH;
  const floatTop =
    free >= 0
      ? L.panelTop + Math.round(free / 2)
      : Math.max(0, Math.round((panel - L.panelFoot - floatH) / 2));
  return {
    look,
    kind,
    float,
    floatTop,
    coverFoot,
    preview,
    icon,
    panel,
    site,
    hostLabel: h ? bare(h) : null,
    title,
    description,
    author,
    byline: look === 'screenshot' ? bylineOf(item, author) : null,
    duration,
    published,
    titleLines,
    descLines,
    palette: pal,
    height,
  };
}
