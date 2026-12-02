// Amazon product pages (WP-4.7, SHOP-01, SHOP-06). Capture only: the capability table in 05 gives
// Amazon no unattended check, so there is no `refresh`. Later prices come from visits and Keepa.
// Selectors checked 2026-10-12 on pages recorded in a hidden WKWebView (fixtures/amazon):
// - The buy box can be an accordion (new and used, one-time and Subscribe & Save). Each row repeats
//   the price, seller and offer blocks, also in the center column (`apex_desktop_<row id>`). Only
//   the active row counts.
// - Price: the "price to pay" of a core price block. Its `.a-offscreen` text is often blank; the
//   visible text then has the value. List prices and unit prices (`.a-text-price`) never count.
// - Images: the `colorImages.initial` gallery when it shows the selected variant, else the landing
//   image. Category: breadcrumbs. Variant: the twister's selected values, or a book's format.

import { missingFields, type ListingResult, type Money } from './listing';
import { moneyAt } from './money';
import { AdapterError, type SiteAdapter } from './site';
import { absoluteUrl, clean, joinCrumbs } from './structured';

const ID = 'amazon';
const MAX_IMAGES = 20;

/** Amazon stores and the currency of their bare symbols ("$", "¥", "kr"). */
export const STORES: Readonly<Record<string, string>> = {
  'amazon.com': 'USD',
  'amazon.ca': 'CAD',
  'amazon.com.mx': 'MXN',
  'amazon.com.br': 'BRL',
  'amazon.co.uk': 'GBP',
  'amazon.de': 'EUR',
  'amazon.fr': 'EUR',
  'amazon.it': 'EUR',
  'amazon.es': 'EUR',
  'amazon.nl': 'EUR',
  'amazon.com.be': 'EUR',
  'amazon.ie': 'EUR',
  'amazon.se': 'SEK',
  'amazon.pl': 'PLN',
  'amazon.com.tr': 'TRY',
  'amazon.ae': 'AED',
  'amazon.sa': 'SAR',
  'amazon.in': 'INR',
  'amazon.co.jp': 'JPY',
  'amazon.sg': 'SGD',
  'amazon.com.au': 'AUD',
};

const ASIN_PATH =
  /\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/asin|o\/asin)\/([a-z0-9]{10})(?=[/?#;]|$)/i;

/** The ASIN of a product URL (`/dp/<ASIN>`, `/<slug>/dp/<ASIN>`, `/gp/product/<ASIN>`), upper case. */
export function asinFromUrl(url: URL): string | null {
  return ASIN_PATH.exec(url.pathname)?.[1].toUpperCase() ?? null;
}

/** The Amazon store of a URL (`amazon.co.uk`), or null for other hosts. */
export function amazonStore(url: string): string | null {
  try {
    const host = new URL(url).hostname.replace(/\.$/, '');
    return Object.keys(STORES).find((d) => host === d || host.endsWith(`.${d}`)) ?? null;
  } catch {
    return null;
  }
}

const HIDDEN_TAGS = new Set(['script', 'style', 'noscript', 'template']);

function text(el: Element | null | undefined): string | null {
  if (!el) return null;
  let out = '';
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === 3) out += n.textContent;
    else if (n.nodeType === 1 && !HIDDEN_TAGS.has((n as Element).localName))
      out += text(n as Element) ?? '';
  }
  return clean(out);
}

// ---- bot check

const CAPTCHA_TEXT =
  /enter the characters you see below|type the characters you see in this image|to discuss automated access to amazon data|click the button below to continue shopping/i;

/** True for Amazon's robot check: a form to `/errors/validateCaptcha` instead of the product. */
export function captchaPage(doc: Document): boolean {
  if (doc.querySelector('form[action*="validateCaptcha" i], #captchacharacters')) return true;
  return !doc.getElementById('dp') && CAPTCHA_TEXT.test((text(doc.body) ?? '').slice(0, 4000));
}

// ---- the active offer

/** Ids of buy-box accordion rows that are not open: their blocks describe other offers. */
function inactiveRows(doc: Document): string[] {
  return Array.from(doc.querySelectorAll('#buyBoxAccordion > [id]'))
    .filter((row) => !row.classList.contains('a-accordion-active'))
    .map((row) => row.id);
}

function inactive(el: Element, rows: string[]): boolean {
  for (let a: Element | null = el; a; a = a.parentElement)
    if (a.id && rows.some((r) => a!.id === r || a!.id.endsWith(`_${r}`))) return true;
  return false;
}

function active(doc: Document, selector: string, rows: string[]): Element[] {
  return Array.from(doc.querySelectorAll(selector)).filter((el) => !inactive(el, rows));
}

const PRICE_BLOCKS = [
  '#corePriceDisplay_desktop_feature_div',
  '#corePrice_feature_div',
  '#corePrice_desktop',
  '#apex_desktop',
];

/** The value of one `.a-price` element: the screen-reader text, else the visible text. */
function priceValue(el: Element, hint: string | null): Money | null {
  const texts = [
    el.querySelector('.a-offscreen')?.textContent,
    el.querySelector('[aria-hidden="true"]')?.textContent,
  ];
  for (const raw of texts) {
    const t = clean(raw)?.replace(/\s+/g, '');
    if (!t) continue;
    const m = moneyAt(t, hint);
    // The whole text is the amount: "$18.81", "USD8.37", "19,99€".
    if (m && m.marked && m.length >= t.length - 1)
      return { amount: m.amount, currency: m.currency };
  }
  return null;
}

function toPay(block: Element): Element | null {
  const marked = block.querySelector('.priceToPay, .apex-pricetopay-value');
  if (marked) return marked;
  return (
    Array.from(block.querySelectorAll('.a-price:not(.a-text-price)')).find(
      (p) => !p.closest('.a-price-range, .pricePerUnit, .basisPrice'),
    ) ?? null
  );
}

function price(doc: Document, rows: string[], hint: string | null): Money | null {
  for (const selector of PRICE_BLOCKS)
    for (const block of active(doc, selector, rows)) {
      const el = toPay(block);
      const value = el && priceValue(el, hint);
      if (value) return value;
    }
  return null;
}

function shop(doc: Document, rows: string[]): string | null {
  for (const el of active(
    doc,
    '#merchantInfoFeature_feature_div .offer-display-feature-text-message, #sellerProfileTriggerId',
    rows,
  )) {
    const name = text(el);
    if (name) return name;
  }
  for (const el of active(doc, '#merchant-info', rows)) {
    const m = /sold by\s+(.+?)(?:\s+and\s+(?:fulfilled|ships)\b|\.\s|\.$|$)/i.exec(text(el) ?? '');
    if (m) return clean(m[1]);
  }
  return null;
}

// ---- images

function imageKey(url: string): string | null {
  return /\/images\/I\/([^./]+)/.exec(url)?.[1] ?? null;
}

/** Index after the JS string literal that opens at `start` (a quote character). */
function stringEnd(s: string, start: number): number {
  const quote = s[start];
  for (let i = start + 1; i < s.length; i++) {
    if (s[i] === '\\') i++;
    else if (s[i] === quote) return i + 1;
  }
  return -1;
}

const JS_ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };

function jsUnescape(s: string): string {
  return s.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_m, e: string) =>
    e.length > 1 ? String.fromCharCode(parseInt(e.slice(1), 16)) : (JS_ESCAPES[e] ?? e),
  );
}

/** The JSON array at `start` (a "["), with strings skipped while brackets are counted. */
function arrayAt(s: string, start: number): string | null {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      i = stringEnd(s, i) - 1;
      if (i < 0) return null;
    } else if (c === '[' || c === '{') depth++;
    else if (c === ']' || c === '}') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

type GalleryImage = { hiRes?: unknown; large?: unknown; main?: unknown };

/** `'colorImages': { 'initial': [...] }` or `{ 'initial': A.$.parseJSON('[...]') }`. */
function colorImages(doc: Document): GalleryImage[] {
  for (const script of Array.from(doc.querySelectorAll('script:not([src])'))) {
    const t = script.textContent ?? '';
    const at = t.indexOf("'colorImages'");
    if (at < 0) continue;
    const m = /^'colorImages'\s*:\s*\{\s*'initial'\s*:\s*(?:A\.\$\.parseJSON\(\s*(['"])|\[)/.exec(
      t.slice(at, at + 200),
    );
    if (!m) continue;
    let json: string | null;
    if (m[1]) {
      const open = at + m[0].length - 1;
      const end = stringEnd(t, open);
      json = end < 0 ? null : jsUnescape(t.slice(open + 1, end - 1));
    } else {
      json = arrayAt(t, at + m[0].length - 1);
    }
    try {
      const list: unknown = json ? JSON.parse(json) : null;
      if (Array.isArray(list)) return list.filter((v) => v && typeof v === 'object');
    } catch {
      // Not the shape these pages use: the landing image remains.
    }
  }
  return [];
}

function largest(map: unknown): string | null {
  if (!map || typeof map !== 'object') return null;
  let best: [string, number] | null = null;
  for (const [url, size] of Object.entries(map as Record<string, unknown>)) {
    const area = Array.isArray(size) ? Number(size[0]) * Number(size[1]) : 0;
    if (!best || area > best[1]) best = [url, area];
  }
  return best?.[0] ?? null;
}

function landingImage(doc: Document): string | null {
  const img = doc.querySelector('#landingImage, #imgBlkFront, #ebooksImgBlkFront');
  if (!img) return null;
  const hires = img.getAttribute('data-old-hires');
  if (clean(hires)) return hires;
  try {
    const sized = largest(JSON.parse(img.getAttribute('data-a-dynamic-image') ?? 'null'));
    if (sized) return sized;
  } catch {
    // An unreadable size map: the src remains.
  }
  return img.getAttribute('src');
}

function images(doc: Document, base: string): string[] {
  const landing = absoluteUrl(landingImage(doc), base);
  const listed = colorImages(doc);
  const gallery = listed.map((g) => g.hiRes ?? g.large ?? largest(g.main));
  const urls = gallery.map((u) => absoluteUrl(u, base)).filter((u): u is string => !!u);
  // After a variant change the script still lists the first variant's gallery: not this item.
  const key = landing && imageKey(landing);
  const sameItem =
    !key ||
    listed.some((g) =>
      [g.hiRes, g.large, ...Object.keys((g.main as object) ?? {})].some(
        (u) => typeof u === 'string' && imageKey(u) === key,
      ),
    );
  const out = sameItem && urls.length ? urls : landing ? [landing] : [];
  return [...new Set(out)].slice(0, MAX_IMAGES);
}

// ---- category and variant

function category(doc: Document): string | null {
  const crumbs = Array.from(
    doc.querySelectorAll(
      '#wayfinding-breadcrumbs_feature_div li a, #wayfinding-breadcrumbs_container li a',
    ),
  ).map((a) => text(a));
  return joinCrumbs(crumbs, null) ?? null;
}

function labeled(label: string | null | undefined, value: string | null): string | null {
  if (!value) return null;
  const name = clean(label)?.replace(/\s*:$/, '');
  return name ? `${name}: ${value}` : value;
}

function variant(doc: Document): string | null {
  const parts: string[] = [];
  for (const el of Array.from(
    doc.querySelectorAll('[id^="inline-twister-expanded-dimension-text-"]'),
  )) {
    const part = labeled(text(el.parentElement?.querySelector('.a-color-secondary')), text(el));
    if (part && !parts.includes(part)) parts.push(part);
  }
  if (!parts.length)
    for (const row of Array.from(doc.querySelectorAll('#twister [id^="variation_"]'))) {
      const part = labeled(
        text(row.querySelector('.a-form-label')),
        text(row.querySelector('.selection')),
      );
      if (part) parts.push(part);
    }
  if (!parts.length) {
    const format = text(doc.querySelector('#tmmSwatches .swatchElement.selected .slot-title'));
    if (format) parts.push(`Format: ${format}`);
  }
  return parts.length ? parts.join(' / ') : null;
}

// ---- adapter

function urlAsin(url: string): string | null {
  try {
    return asinFromUrl(new URL(url));
  } catch {
    return null;
  }
}

/** Capture needs no time: product pages give no times. */
export function parseAmazon(doc: Document, url: string): ListingResult {
  if (captchaPage(doc))
    throw new AdapterError('challenge', ID, `Amazon answered with a robot check: ${url}`);
  let asin = urlAsin(url);
  const input = doc.querySelector('input#ASIN, input[name="ASIN"]')?.getAttribute('value');
  asin ??= /^[A-Z0-9]{10}$/i.test(input ?? '') ? input!.toUpperCase() : null;
  const title = text(doc.querySelector('#productTitle, #ebooksProductTitle'));
  if (!asin && !title) throw new AdapterError('adapter', ID, `Not an Amazon product page: ${url}`);
  const rows = inactiveRows(doc);
  const s = amazonStore(url);
  const r: Omit<ListingResult, 'missing'> = {
    site: ID,
    kind: 'product',
    url,
    listing_id: asin,
    title,
    images: images(doc, url),
    price: price(doc, rows, s ? STORES[s] : null),
    shop: shop(doc, rows),
    condition: null,
    variant: variant(doc),
    category: category(doc),
    auction: null,
    source: `adapter:${ID}`,
  };
  return { ...r, missing: missingFields(r) };
}

export const amazon: SiteAdapter = {
  id: ID,
  domains: Object.keys(STORES),
  accepts: (url) => asinFromUrl(url) !== null,
  parse: parseAmazon,
};
