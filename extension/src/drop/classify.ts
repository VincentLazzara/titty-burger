// What a drop saves (WP-10.61): the sidebar and the in-page drop shelf read the DataTransfer into
// a DragSnapshot, and this module decides one save per thing dropped. Pure: no DOM and no browser
// API, so tests pass plain snapshots.
//
// Firefox's drag data, as read in a drop handler:
// - files from the desktop or a file manager: DataTransfer.files;
// - a tab dragged from the tab strip: text/x-moz-text-internal only (tabbrowser drag-and-drop.mjs
//   sets no text/x-moz-url or text/plain, "otherwise ... an internet shortcut");
// - an image dragged in a page: application/x-moz-file-promise-url (the image), text/x-moz-url,
//   text/html (<img>, or <a><img></a> for an image in a link) and text/_moz_htmlcontext;
// - a link dragged in a page: text/x-moz-url (URL, newline, link text), text/html, text/plain and
//   text/_moz_htmlcontext;
// - the address bar's site icon or a bookmark: text/x-moz-url, text/uri-list and text/plain, with
//   no text/_moz_htmlcontext (it is not page content);
// - selected text: text/plain and text/html.
import type { Inspection } from '../acquire/plan';
import { videoSite } from '../content/reading/video';

/** The types a drop handler reads with getData (others are not needed). */
export const READ_TYPES = [
  'text/x-moz-url',
  'text/uri-list',
  'text/plain',
  'text/html',
  'text/x-moz-text-internal',
  'application/x-moz-file-promise-url',
] as const;

/** Present when the drag came from the content of a web page (not the browser's own UI). */
export const PAGE_CONTENT_TYPE = 'text/_moz_htmlcontext';

/** The element a drag in this page started on, when it is an image (the shelf reads it). */
export interface DragImage {
  url: string;
  inspection: Inspection | null;
}

export interface DragSnapshot {
  types: string[];
  /** getData() of READ_TYPES that were present. */
  data: Partial<Record<(typeof READ_TYPES)[number], string>>;
  /** The files, in DataTransfer order (the caller keeps the File objects at the same index). */
  files: { name: string; type: string; size: number }[];
  /** The drag started in this document (the shelf saw its dragstart). */
  fromThisPage: boolean;
  /** The dragged image, when the drag started on an <img> in this page. */
  image?: DragImage | null;
  /** The page's address, to resolve a relative <img src> in text/html. */
  baseUrl?: string | null;
}

export type DropEntry =
  /** A file; its kind (image, video or other) is read from its bytes by the event page. */
  | { kind: 'file'; index: number; name: string }
  | { kind: 'image'; url: string; inspection: Inspection | null }
  /** A YouTube or Vimeo video page: the linked-video save. */
  | { kind: 'video_link'; url: string; title: string | null }
  /** A link on a page: "Save link for later". */
  | { kind: 'link'; url: string; title: string | null }
  /** A tab or an address: a bookmark, as the toolbar popup saves one. */
  | { kind: 'page'; url: string; title: string | null }
  /** Selected or plain text: a text item, as "Save selection". */
  | { kind: 'text'; text: string };

export type DropKind = DropEntry['kind'];

const IMAGE_PATH = /\.(?:jpe?g|png|gif|webp|avif|bmp|svg|ico|heic|heif|tiff?)$/i;
/** Most URLs a single drop saves (a list of many links pasted as text stays text). */
export const MAX_URLS = 20;

const lines = (value: string | undefined): string[] =>
  (value ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

/** An http(s) URL, normalized; null for anything else. */
export function webUrl(value: string | null | undefined): string | null {
  const text = value?.trim();
  if (!text || /\s/.test(text) || !/^https?:\/\//i.test(text)) return null;
  try {
    return new URL(text).href;
  } catch {
    return null;
  }
}

/** An address an image can be read from: http(s), or a data:image URL. */
function imageAddress(value: string | null | undefined): string | null {
  const text = value?.trim();
  if (text && /^data:image\//i.test(text)) return text;
  return webUrl(text);
}

/** True when the URL's path names an image file (a direct image address). */
export function looksLikeImage(url: string): boolean {
  if (/^data:image\//i.test(url)) return true;
  try {
    return IMAGE_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** text/x-moz-url: URL and title lines, in pairs. */
function mozUrls(value: string | undefined): { url: string; title: string | null }[] {
  const out: { url: string; title: string | null }[] = [];
  const parts = (value ?? '').split(/\r?\n/);
  for (let i = 0; i < parts.length; i += 2) {
    const url = imageAddress(parts[i]);
    if (url) out.push({ url, title: parts[i + 1]?.trim() || null });
  }
  return out;
}

const decodeEntities = (s: string) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/**
 * The image of text/html that holds one <img> and no text (a dragged image, or an image inside a
 * link); null when the HTML has text around it (a selection) or no image.
 */
export function htmlImage(html: string | undefined, baseUrl?: string | null): string | null {
  if (!html) return null;
  const body = html.replace(/<!--[\s\S]*?-->/g, '');
  const images = [...body.matchAll(/<img\b[^>]*?\bsrc\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi)];
  if (images.length !== 1) return null;
  const text = decodeEntities(body.replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, '')
    .trim();
  if (text) return null;
  const m = images[0];
  const raw = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
  if (/^data:image\//i.test(raw)) return raw;
  try {
    return webUrl(new URL(raw, baseUrl ?? undefined).href);
  } catch {
    return null;
  }
}

/** The page of a tab or an address: a YouTube or Vimeo video is the linked-video save. */
function pageEntry(url: string, title: string | null): DropEntry {
  return videoSite(url) ? { kind: 'video_link', url, title } : { kind: 'page', url, title };
}

/** One save per thing dropped, in order. Empty when nothing in the drop can be saved. */
export function classifyDrop(s: DragSnapshot): DropEntry[] {
  if (s.files.length) {
    return s.files.map((f, index) => ({ kind: 'file', index, name: f.name }));
  }
  // A tab (or several) from the tab strip.
  const tabs = lines(s.data['text/x-moz-text-internal'])
    .map(webUrl)
    .filter((u): u is string => u !== null);
  if (tabs.length) return tabs.slice(0, MAX_URLS).map((url) => pageEntry(url, null));
  // An image dragged in this page: its element gave the address and its srcset.
  const dragged = s.image ? imageAddress(s.image.url) : null;
  if (dragged) return [{ kind: 'image', url: dragged, inspection: s.image!.inspection }];
  // Firefox's file promise is the dragged image's own address (also for an image in a link).
  const promised = imageAddress(s.data['application/x-moz-file-promise-url']);
  if (promised) return [{ kind: 'image', url: promised, inspection: null }];
  const shown = htmlImage(s.data['text/html'], s.baseUrl);
  if (shown) return [{ kind: 'image', url: shown, inspection: null }];

  let urls = mozUrls(s.data['text/x-moz-url']);
  if (!urls.length) {
    urls = lines(s.data['text/uri-list'])
      .filter((l) => !l.startsWith('#'))
      .map((l) => ({ url: imageAddress(l), title: null }))
      .filter((u): u is { url: string; title: null } => u.url !== null);
  }
  if (!urls.length) {
    const plain = imageAddress(s.data['text/plain']);
    if (plain) urls = [{ url: plain, title: null }];
  }
  if (urls.length) {
    // A link in page content is a link; an address from the browser's UI is a page to bookmark.
    const content = s.fromThisPage || s.types.includes(PAGE_CONTENT_TYPE);
    return urls.slice(0, MAX_URLS).map(({ url, title }): DropEntry => {
      if (looksLikeImage(url)) return { kind: 'image', url, inspection: null };
      if (videoSite(url)) return { kind: 'video_link', url, title };
      return content ? { kind: 'link', url, title } : { kind: 'page', url, title };
    });
  }
  const text = s.data['text/plain'];
  if (text && text.trim()) return [{ kind: 'text', text }];
  return [];
}

/** Reads a DataTransfer in a drop handler (DataTransfer is only readable during the event). */
export function snapshot(
  dt: DataTransfer,
  options: { fromThisPage: boolean; image?: DragImage | null; baseUrl?: string | null },
): { snapshot: DragSnapshot; files: File[] } {
  const types = [...dt.types];
  const data: DragSnapshot['data'] = {};
  for (const type of READ_TYPES) {
    if (!types.includes(type)) continue;
    try {
      data[type] = dt.getData(type);
    } catch {
      // A type the page may not read.
    }
  }
  const files = [...dt.files];
  return {
    snapshot: {
      types,
      data,
      files: files.map((f) => ({ name: f.name, type: f.type, size: f.size })),
      fromThisPage: options.fromThisPage,
      image: options.image ?? null,
      baseUrl: options.baseUrl ?? null,
    },
    files,
  };
}

/** True when the drag can hold something to save (dragenter and dragover cannot read data). */
export function carriesSomething(types: readonly string[]): boolean {
  return types.some(
    (t) =>
      t === 'Files' ||
      t === 'text/x-moz-text-internal' ||
      t === 'text/x-moz-url' ||
      t === 'text/uri-list' ||
      t === 'text/plain' ||
      t === 'text/html' ||
      t === 'application/x-moz-file-promise-url',
  );
}
