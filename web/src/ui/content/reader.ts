// Saved article HTML for the reader (WP-10.6, ADR-0007). The HTML came from a web page, and this
// origin holds the session, so it is sanitized again with DOMPurify AND shown in a sandboxed frame
// with no scripts and an opaque origin. Images are `saver-asset://<asset_id>`; each becomes a
// data: URL from the display cache, and any other image source is dropped, never replaced.
// WP-10.55 ("reader view (no ads, recipes from JSON-LD)"): the article sits under its own header
// (site · section, title, byline and minutes), in a ~66ch measure with a serif or sans choice,
// and the reader function's recipe block (ingredients, then steps) is drawn as a recipe card.
import type { Row } from '@saver/extension/sync/merge';
import DOMPurify from 'dompurify';
import { minutesFor } from '@/core/reading';
import { displayTitle } from '@/core/text';
import { t } from '@/messages/t';
import { pair, readMinutes } from '@/ui/faces/kind_layout';
import { siteName } from '@/ui/library/format';

/**
 * No allow-scripts, no allow-same-origin: the frame cannot run code or reach this origin. Popups that
 * escape the sandbox let the article's links (target=_blank, rel=noopener) open in a normal tab.
 */
export const READER_SANDBOX = 'allow-popups allow-popups-to-escape-sandbox';

const ALLOWED_TAGS = [
  'a',
  'abbr',
  'b',
  'blockquote',
  'br',
  'caption',
  'cite',
  'code',
  'dd',
  'del',
  'dfn',
  'div',
  'dl',
  'dt',
  'em',
  'figcaption',
  'figure',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'ins',
  'kbd',
  'li',
  'mark',
  'ol',
  'p',
  'pre',
  'q',
  's',
  'samp',
  'section',
  'small',
  'span',
  'strong',
  'sub',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'time',
  'tr',
  'u',
  'ul',
];
const ALLOWED_ATTR = [
  'alt',
  'title',
  'href',
  'src',
  'colspan',
  'rowspan',
  'datetime',
  'cite',
  'lang',
  'dir',
];

const ASSET = /^saver-asset:\/\/([0-9a-f-]{36})$/i;

/** The asset ids the article's images name. */
export function articleImageIds(html: string): string[] {
  return [...html.matchAll(/saver-asset:\/\/([0-9a-f-]{36})/gi)].map((m) => m[1].toLowerCase());
}

/** The reader's colors (the theme's, read from its tokens) and typeface. */
export interface ReaderStyle {
  ink: string;
  muted: string;
  bg: string;
  accent: string;
  /** The body's font stack (READER_FONTS). */
  font: string;
  /** The app's theme, so the frame's scrollbars match it rather than the OS. */
  scheme?: 'light' | 'dark';
  /** Hairlines (rules, table borders); a mix of ink and bg when not given. */
  line?: string;
  /** The recipe card's paper, ink, blue rules and red rule (faces.css --f-*). */
  paper?: string;
  paperInk?: string;
  recipeRule?: string;
  recipeMargin?: string;
}

/**
 * The frame cannot load the app's web fonts (an opaque origin under the app's `font-src 'self'`,
 * and no data: fonts: vite.config.ts), so the reader uses the system's book faces.
 */
export const READER_FONTS = {
  serif:
    "'Iowan Old Style', 'Charter', 'Palatino Linotype', Palatino, 'Book Antiqua', Georgia, serif",
  sans: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
} as const;
export type ReaderFont = keyof typeof READER_FONTS;

/** The words over the article: "site · section", the title, "By author · N min read". */
export interface ReaderHeader {
  kicker?: string | null;
  title?: string | null;
  meta?: string | null;
}

/** "site · section", the title, and "By author · N min read" (each part only when known). */
export function readerHeader(item: Row, reading: Row): ReaderHeader {
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
  const author = text(reading.byline) || text(item.source_author);
  const minutes = minutesFor(reading.word_count) ?? readMinutes(item);
  return {
    kicker: pair(siteName(item), text(item.source_section) || null),
    title: displayTitle(item) || text(item.source_title) || null,
    meta: pair(
      author ? t('face.kind.by', { author }) : null,
      minutes ? t('face.kind.readMinutes', { count: minutes }) : null,
    ),
  };
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const squash = (s: string | null | undefined) =>
  (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * The reader function's recipe block (supabase/functions/reader/article.ts recipeBlock): a
 * `section` first in the article, with an h2 over a list ("Ingredients", then "Steps").
 */
export function isRecipeBlock(el: Element | null): boolean {
  if (!el || el.tagName !== 'SECTION') return false;
  const kids = [...el.children];
  return kids.some(
    (k, i) =>
      k.tagName === 'H2' && (kids[i + 1]?.tagName === 'UL' || kids[i + 1]?.tagName === 'OL'),
  );
}

/**
 * The frame document: the header (escaped text), the sanitized article with images resolved
 * through `imageUrl` (null drops the image), links opened outside the frame, a recipe block drawn
 * as a recipe card, and the reader's typography (a ~66ch measure, the theme's colors).
 */
export function readerDocument(
  html: string,
  imageUrl: (assetId: string) => string | null,
  style: ReaderStyle,
  header: ReaderHeader = {},
): string {
  const purify = DOMPurify();
  purify.addHook('uponSanitizeElement', (node, data) => {
    if (data.tagName === 'img') {
      const el = node as Element;
      const m = ASSET.exec(el.getAttribute('src') ?? '');
      const url = m ? imageUrl(m[1].toLowerCase()) : null;
      if (url) el.setAttribute('src', url);
      else el.parentNode?.removeChild(el);
    }
  });
  purify.addHook('afterSanitizeAttributes', (node) => {
    const el = node as Element;
    if (el.tagName === 'A') {
      el.setAttribute('target', '_blank');
      el.setAttribute('rel', 'noreferrer noopener');
      const href = el.getAttribute('href') ?? '';
      if (!/^https?:\/\//i.test(href)) el.removeAttribute('href');
    }
    if (el.tagName === 'IMG' && !/^data:image\//.test(el.getAttribute('src') ?? '')) el.remove();
  });
  const fragment = purify.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP:
      /^(?:https?:|data:image\/(?:png|jpe?g|gif|webp|avif);base64,|saver-asset:)/i,
    RETURN_DOM_FRAGMENT: true,
  });
  // Classes are set here, after the sanitizer (which allows none), on elements it kept.
  const first = () => fragment.firstElementChild;
  const title = squash(header.title);
  if (title && first()?.tagName === 'H1' && squash(first()!.textContent) === title)
    first()!.remove();
  if (isRecipeBlock(first())) first()!.setAttribute('class', 'r-recipe');
  // Serialized in an inert document (no browsing context): the article's nodes and its data:
  // images are never adopted into, loaded or decoded by the app's own document.
  const holder = document.implementation.createHTMLDocument('').createElement('div');
  holder.appendChild(fragment);
  const body = holder.innerHTML;

  const head = [
    header.kicker ? `<p class="r-kicker">${escapeHtml(header.kicker)}</p>` : '',
    header.title ? `<h1 class="r-title">${escapeHtml(header.title)}</h1>` : '',
    header.meta ? `<p class="r-meta">${escapeHtml(header.meta)}</p>` : '',
  ].join('');
  const line = style.line || `color-mix(in srgb, ${style.ink} 14%, ${style.bg})`;
  const paper = style.paper || style.bg;
  const paperInk = style.paperInk || style.ink;
  const rule = style.recipeRule || line;
  const margin = style.recipeMargin || style.accent;
  const ui = READER_FONTS.sans;
  const css = `
    :root { color-scheme: ${style.scheme ?? 'light dark'}; }
    html { background: ${style.bg}; -webkit-text-size-adjust: 100%; }
    body { margin: 0; padding: 72px 24px 96px; color: ${style.ink};
      font: 19px/1.7 ${style.font}; font-kerning: normal; text-rendering: optimizeLegibility;
      overflow-wrap: break-word; }
    main { max-width: 66ch; margin: 0 auto; }
    ::selection { background: color-mix(in srgb, ${style.accent} 26%, transparent); }
    .r-head { margin: 0 0 2.2em; padding-bottom: 1.6em; border-bottom: 1px solid ${line}; }
    .r-kicker { margin: 0 0 14px; font: 600 12px/1.3 ${ui}; letter-spacing: .09em;
      text-transform: uppercase; color: ${style.accent}; }
    .r-title { margin: 0 0 .45em; font-size: 2.15em; line-height: 1.12; letter-spacing: -.015em;
      font-weight: 600; text-wrap: balance; }
    .r-meta { margin: 0; font: 14.5px/1.45 ${ui}; color: ${style.muted}; }
    h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.7em 0 .55em; font-weight: 600;
      text-wrap: balance; }
    h1 { font-size: 1.7em; } h2 { font-size: 1.38em; } h3 { font-size: 1.16em; }
    h4, h5, h6 { font-size: 1em; }
    p, ul, ol, dl, blockquote, pre, figure, table { margin: 0 0 1.15em; }
    p { text-wrap: pretty; }
    ul, ol { padding-left: 1.3em; } li { margin: .3em 0; }
    a { color: ${style.accent}; text-decoration-thickness: 1px; text-underline-offset: 3px; }
    img { display: block; max-width: 100%; height: auto; max-height: 80vh; margin: 1.6em auto;
      object-fit: contain; border-radius: 6px; }
    figure { margin: 1.8em 0; } figure img { margin: 0 auto; }
    figcaption, small { color: ${style.muted}; font: 13.5px/1.45 ${ui}; }
    figcaption { margin-top: .7em; text-align: center; }
    blockquote { margin: 1.5em 0; padding: 0 0 0 1.1em; border-left: 3px solid ${style.accent};
      font-style: italic; color: color-mix(in srgb, ${style.ink} 82%, ${style.bg}); }
    hr { border: 0; height: 1px; background: ${line}; margin: 2.2em 0; }
    pre, code, kbd, samp { font-family: ui-monospace, 'SF Mono', Menlo, Consolas, monospace;
      font-size: .84em; }
    pre { overflow: auto; padding: 14px 16px; border-radius: 8px;
      background: color-mix(in srgb, ${style.ink} 5%, ${style.bg}); }
    table { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse;
      font: 15px/1.5 ${ui}; }
    td, th { border-bottom: 1px solid ${line}; padding: 6px 10px; text-align: left;
      vertical-align: top; }
    .r-recipe { margin: 0 0 2.6em; padding: 24px 28px 18px; border-radius: 14px;
      background: ${paper}; color: ${paperInk}; font: 16px/1.55 ${ui};
      box-shadow: 0 1px 2px rgb(0 0 0 / .06), 0 18px 40px -26px rgb(0 0 0 / .4); }
    .r-recipe h2 { margin: 0 0 6px; padding-bottom: 9px; border-bottom: 2px solid ${margin};
      font: 650 12px/1.3 ${ui}; letter-spacing: .1em; text-transform: uppercase; color: ${margin}; }
    .r-recipe h3 { margin: 14px 0 4px; font: italic 600 15px/1.4 ${style.font}; }
    .r-recipe ul { list-style: none; padding: 0; margin: 0 0 22px; }
    .r-recipe ul > li { margin: 0; padding: 7px 0 6px; border-bottom: 1px solid ${rule};
      break-inside: avoid; }
    .r-recipe ol { list-style: none; padding: 0; margin: 10px 0 18px; counter-reset: step; }
    .r-recipe ol > li { position: relative; margin: 0 0 .85em; padding-left: 2.3em;
      counter-increment: step; }
    .r-recipe ol > li::before { content: counter(step); position: absolute; left: 0; top: .12em;
      width: 1.6em; height: 1.6em; border-radius: 50%; background: ${margin}; color: ${paperInk};
      font: 650 12px/1.6em ${ui}; text-align: center; }
    @media (min-width: 680px) { .r-recipe ul { columns: 2; column-gap: 32px; } }
    @media (max-width: 600px) {
      body { font-size: 17.5px; padding: 64px 18px 80px; }
      .r-title { font-size: 1.8em; }
      .r-recipe { padding: 20px 18px 14px; margin-left: -4px; margin-right: -4px; }
    }`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><style>${css}</style></head><body><main>${head ? `<header class="r-head">${head}</header>` : ''}<article>${body}</article></main></body></html>`;
}

/** A blob as a data: URL, for an image inside the opaque-origin frame. */
export function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
