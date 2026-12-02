// The reading snapshot (WP-2.20, 03 "Archive output"): Readability runs on a clone of the page,
// so the page the user sees is not changed. DOMPurify removes scripts and event handlers. The
// result is one UTF-8 HTML document with <base href>, the title and <meta name="author">.
import { isProbablyReaderable, Readability } from '@mozilla/readability';
import DOMPurify, { type Config, type DOMPurify as Purifier } from 'dompurify';

/** The archive worker refuses a larger snapshot (03). */
export const SNAPSHOT_MAX_BYTES = 5 * 1024 * 1024;
const BYLINE_MAX = 200;

export type NoSnapshot = 'not_readerable' | 'no_article' | 'too_large';

export interface ReadingCapture {
  /** The snapshot document, or null: the server extracts the article from the URL. */
  html: string | null;
  /** Why there is no snapshot. */
  reason: NoSnapshot | null;
  /** UTF-8 length of the snapshot (also when it is over the limit). */
  bytes: number;
  title: string | null;
  byline: string | null;
}

const PURIFY: Config = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: [
    'style',
    'form',
    'input',
    'button',
    'select',
    'textarea',
    'iframe',
    'frame',
    'object',
    'embed',
    'link',
    'meta',
    'base',
    'template',
    'noscript',
  ],
  FORBID_ATTR: ['style'],
  ALLOW_DATA_ATTR: false,
};

const clean = (s: string | null | undefined) => s?.replace(/\s+/g, ' ').trim() || null;

/**
 * Images keep the file the page shows (lazy loading and srcset already chose it). The clone has
 * the same images in the same order as the live document.
 */
function keepShownImages(live: Document, copy: Document): void {
  const shown = live.images;
  const copies = copy.images;
  if (shown.length !== copies.length) return;
  for (let i = 0; i < shown.length; i++) {
    const src = shown[i].currentSrc;
    if (!/^https?:/i.test(src)) continue;
    copies[i].setAttribute('src', src);
    copies[i].removeAttribute('srcset');
  }
}

function snapshotDocument(
  live: Document,
  content: string,
  title: string | null,
  byline: string | null,
  lang: string | null,
): string {
  const out = live.implementation.createHTMLDocument('');
  if (lang) out.documentElement.setAttribute('lang', lang);
  const head = out.head;
  head.replaceChildren();
  const charset = out.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  const base = out.createElement('base');
  base.setAttribute('href', live.baseURI);
  head.append(charset, base);
  if (title) {
    const el = out.createElement('title');
    el.textContent = title;
    head.append(el);
  }
  if (byline) {
    const author = out.createElement('meta');
    author.setAttribute('name', 'author');
    author.setAttribute('content', byline);
    head.append(author);
  }
  out.body.innerHTML = content;
  return `<!DOCTYPE html>\n${out.documentElement.outerHTML}`;
}

export function captureReading(
  doc: Document,
  purifier: Purifier = DOMPurify,
  maxBytes = SNAPSHOT_MAX_BYTES,
): ReadingCapture {
  const pageTitle = clean(doc.title);
  if (!isProbablyReaderable(doc)) {
    return { html: null, reason: 'not_readerable', bytes: 0, title: pageTitle, byline: null };
  }
  const copy = doc.cloneNode(true) as Document;
  keepShownImages(doc, copy);
  const article = new Readability(copy).parse();
  const title = clean(article?.title) ?? pageTitle;
  const byline = clean(article?.byline)?.slice(0, BYLINE_MAX) ?? null;
  const content = article?.content ? purifier.sanitize(article.content, PURIFY) : '';
  if (!clean(content.replace(/<[^>]*>/g, ' '))) {
    return { html: null, reason: 'no_article', bytes: 0, title, byline };
  }
  const html = snapshotDocument(doc, content, title, byline, clean(article?.lang));
  const bytes = new TextEncoder().encode(html).length;
  if (bytes > maxBytes) return { html: null, reason: 'too_large', bytes, title, byline };
  return { html, reason: null, bytes, title, byline };
}
