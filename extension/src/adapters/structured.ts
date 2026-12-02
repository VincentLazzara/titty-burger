// Structured data: JSON-LD, microdata and OpenGraph product tags. Each source yields `Fields`.
// A field left undefined means the source is silent. null means the source gives several different
// values (for example offers with different prices): no single value, and lower sources are not used.

import type { Money } from './listing';
import { currencyCode, moneyFrom } from './money';

export type Thing = { [key: string]: unknown };

export type Fields = {
  title?: string | null;
  images?: string[];
  price?: Money | null;
  seller?: string | null;
  condition?: string | null;
  variant?: string | null;
  category?: string | null;
  listingId?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
};

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  '#39': "'",
};

/** Decodes common HTML entities (some sites escape JSON-LD text twice) and collapses spaces. */
export function clean(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  if (typeof raw !== 'string') return null;
  const s = raw
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code =
          e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000
          ? String.fromCodePoint(code)
          : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[\s\u00a0\u202f]+/g, ' ')
    .trim();
  return s === '' ? null : s;
}

export function absoluteUrl(raw: unknown, base: string): string | null {
  const s = clean(raw);
  if (!s || /^(data|blob|javascript):/i.test(s)) return null;
  try {
    const u = new URL(s, base);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

function list(v: unknown): unknown[] {
  return v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];
}

function isThing(v: unknown): v is Thing {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function typesOf(node: Thing): string[] {
  return list(node['@type'])
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.replace(/^(?:https?:\/\/schema\.org\/|schema:)/i, ''));
}

const PRODUCT_TYPES = new Set([
  'Product',
  'ProductGroup',
  'ProductModel',
  'IndividualProduct',
  'SomeProducts',
  'Vehicle',
  'Car',
]);
const isProduct = (n: Thing) => typesOf(n).some((t) => PRODUCT_TYPES.has(t));

/** One distinct value, null when values differ, undefined when there are none. */
function agree<T>(
  values: (T | null | undefined)[],
  key: (v: T) => string = (v) => JSON.stringify(v),
): T | null | undefined {
  if (values.includes(null)) return null;
  const present = values.filter((v): v is T => v !== undefined);
  if (present.length === 0) return undefined;
  const distinct = new Set(present.map(key));
  return distinct.size === 1 ? present[0] : null;
}

function nameOf(v: unknown): string | null {
  if (isThing(v)) return clean(v.name);
  return clean(v);
}

function text(v: unknown): string | null | undefined {
  const first = list(v)[0];
  return first === undefined ? undefined : nameOf(first);
}

function conditionName(v: unknown): string | null | undefined {
  const s = text(v);
  if (!s) return s;
  const m = /(?:^|\/)(New|Used|Refurbished|Damaged)Condition$/i.exec(s);
  return m ? m[1].toLowerCase() : s;
}

function imagesOf(v: unknown, base: string): string[] {
  const out: string[] = [];
  for (const item of list(v)) {
    const raw = isThing(item) ? (item.contentUrl ?? item.url ?? item['@id']) : item;
    for (const r of list(raw)) {
      const u = absoluteUrl(r, base);
      if (u && !out.includes(u)) out.push(u);
    }
  }
  return out;
}

function offersOf(node: Thing): Thing[] {
  const out: Thing[] = [];
  for (const o of list(node.offers)) {
    if (!isThing(o)) continue;
    const nested = list(o.offers).filter(isThing);
    if (
      typesOf(o).includes('AggregateOffer') &&
      nested.length > 0 &&
      o.lowPrice === undefined &&
      o.price === undefined
    ) {
      out.push(...nested);
    } else out.push(o);
  }
  return out;
}

const LIST_PRICE = /ListPrice|StrikethroughPrice|MSRP|SRP|InvoicePrice/i;

function offerPrice(offer: Thing, hint: string | null): Money | null | undefined {
  const currency = currencyCode(offer.priceCurrency);
  if (typesOf(offer).includes('AggregateOffer')) {
    if (offer.price !== undefined) return moneyFrom(offer.price, currency, hint);
    const low =
      offer.lowPrice === undefined ? undefined : moneyFrom(offer.lowPrice, currency, hint);
    const high =
      offer.highPrice === undefined ? undefined : moneyFrom(offer.highPrice, currency, hint);
    if (low === undefined && high === undefined) return undefined;
    if (low && high && low.amount === high.amount) return low;
    if (low && high === undefined && Number(offer.offerCount) === 1) return low;
    return null; // a range is not one price
  }
  if (offer.price !== undefined && offer.price !== '')
    return moneyFrom(offer.price, currency, hint);
  const specs = list(offer.priceSpecification)
    .filter(isThing)
    .filter((s) => !LIST_PRICE.test(String(s.priceType ?? '')));
  return agree(
    specs.map((s) => moneyFrom(s.price, currencyCode(s.priceCurrency) ?? currency, hint)),
  );
}

/** Fields from a schema.org Product node (JSON-LD, or microdata mapped to the same shape). */
export function productFields(node: Thing, base: string, hint: string | null): Fields {
  let offers = offersOf(node);
  const variants = list(node.hasVariant).filter(isThing);
  if (offers.length === 0) offers = variants.flatMap(offersOf);
  let images = imagesOf(node.image, base);
  if (images.length === 0) images = [...new Set(variants.flatMap((v) => imagesOf(v.image, base)))];
  const variant = [text(node.color), text(node.size)].filter((v): v is string => !!v).join(' / ');
  const listingId = [node.sku, node.productID, node.mpn, ...offers.map((o) => o.sku)]
    .map((v) => text(v))
    .find((v) => v);
  return {
    title: text(node.name),
    images,
    price: offers.length ? agree(offers.map((o) => offerPrice(o, hint))) : undefined,
    seller: agree(offers.map((o) => (o.seller === undefined ? undefined : text(o.seller)))),
    condition:
      agree(offers.map((o) => conditionName(o.itemCondition))) ?? conditionName(node.itemCondition),
    variant: variant || undefined,
    category: text(node.category),
    listingId: listingId ?? undefined,
    startsAt: agree(offers.map((o) => text(o.availabilityStarts))),
    endsAt: agree(offers.map((o) => text(o.availabilityEnds))),
  };
}

// ---- JSON-LD

export type JsonLd = { roots: Thing[]; all: Thing[] };

export function readJsonLd(doc: Document): JsonLd {
  const roots: Thing[] = [];
  for (const s of Array.from(doc.querySelectorAll('script'))) {
    const type = (s.getAttribute('type') ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/ld+json') continue;
    const body = (s.textContent ?? '')
      .replace(/^\s*(?:<!--|<!\[CDATA\[)/, '')
      .replace(/(?:-->|\]\]>)\s*$/, '')
      .replace(/[\n\r\t\f\v]+/g, ' '); // raw newlines inside strings are invalid JSON
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      continue;
    }
    for (const n of list(data)) {
      if (!isThing(n)) continue;
      roots.push(n);
      roots.push(...list(n['@graph']).filter(isThing));
    }
  }
  const all: Thing[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 8) return;
    if (Array.isArray(v)) v.forEach((x) => walk(x, depth + 1));
    else if (isThing(v)) {
      if (!all.includes(v)) all.push(v);
      Object.values(v).forEach((x) => walk(x, depth + 1));
    }
  };
  roots.forEach((r) => walk(r, 0));
  return { roots, all };
}

function sameUrl(a: unknown, b: string): boolean {
  try {
    const x = new URL(String(a), b);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname.replace(/\/$/, '') === y.pathname.replace(/\/$/, '');
  } catch {
    return false;
  }
}

/**
 * The page's own product: a top-level node, or one reached from a top-level node through
 * mainEntity, about or itemOffered. Products listed inside an ItemList are other items.
 */
export function pickProduct(roots: Thing[], pageUrl: string): Thing | null {
  const reached: Thing[] = [];
  for (const r of roots) {
    if (isProduct(r)) reached.push(r);
    for (const key of ['mainEntity', 'about', 'itemOffered']) {
      for (const n of list(r[key])) if (isThing(n) && isProduct(n)) reached.push(n);
    }
    for (const o of list(r.offers))
      if (isThing(o) && isThing(o.itemOffered) && isProduct(o.itemOffered))
        reached.push(o.itemOffered);
  }
  return reached.find((n) => n.url !== undefined && sameUrl(n.url, pageUrl)) ?? reached[0] ?? null;
}

export function statedCurrencies(all: Thing[]): string[] {
  const out: string[] = [];
  for (const n of all) {
    const c = currencyCode(n.priceCurrency);
    if (c) out.push(c);
  }
  return out;
}

/** BreadcrumbList names joined with " > ", without "Home" and without the item's own title. */
export function breadcrumbCategory(all: Thing[], title: string | null): string | undefined {
  const bc = all.find((n) => typesOf(n).includes('BreadcrumbList'));
  if (!bc) return undefined;
  const items = list(bc.itemListElement)
    .filter(isThing)
    .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))
    .map((e) => nameOf(e.name ?? e.item));
  return joinCrumbs(items, title);
}

export function joinCrumbs(names: (string | null)[], title: string | null): string | undefined {
  const kept = names
    .map((n) => n?.replace(/^[\s/>›»|·•\\]+|[\s/>›»|·•\\]+$/g, '') ?? null) // separators drawn as text
    .filter((n): n is string => !!n && !/^home$/i.test(n));
  if (kept.length && title && kept[kept.length - 1] === title) kept.pop();
  return kept.length ? kept.join(' > ') : undefined;
}

// ---- Microdata

function itemValue(el: Element, base: string): unknown {
  if (el.hasAttribute('itemscope')) return microdataItem(el, base);
  const tag = el.tagName.toLowerCase();
  if (tag === 'meta') return el.getAttribute('content');
  if (['img', 'audio', 'video', 'source', 'embed', 'iframe', 'track'].includes(tag))
    return absoluteUrl(el.getAttribute('src'), base);
  if (['a', 'area', 'link'].includes(tag)) return absoluteUrl(el.getAttribute('href'), base);
  if (tag === 'object') return absoluteUrl(el.getAttribute('data'), base);
  if (tag === 'data' || tag === 'meter') return el.getAttribute('value');
  if (tag === 'time') return el.getAttribute('datetime') ?? el.textContent;
  return el.getAttribute('content') ?? el.textContent;
}

function microdataItem(scope: Element, base: string): Thing {
  const node: Thing = {
    '@type': (scope.getAttribute('itemtype') ?? '')
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => t.replace(/^.*\//, '')),
  };
  for (const el of Array.from(scope.querySelectorAll('[itemprop]'))) {
    if (el.parentElement?.closest('[itemscope]') !== scope) continue;
    const value = itemValue(el, base);
    for (const name of (el.getAttribute('itemprop') ?? '').split(/\s+/).filter(Boolean)) {
      const prev = node[name];
      node[name] = prev === undefined ? value : [...list(prev), value];
    }
  }
  return node;
}

/** The first microdata Product that is not inside another product or an ItemList. */
export function microdataProduct(doc: Document, base: string): Thing | null {
  for (const el of Array.from(doc.querySelectorAll('[itemscope][itemtype]'))) {
    const node = microdataItem(el, base);
    if (!isProduct(node)) continue;
    const outer = el.parentElement?.closest('[itemscope][itemtype]');
    if (outer && /ItemList|Product|Offer/i.test(outer.getAttribute('itemtype') ?? '')) continue;
    return node;
  }
  return null;
}

// ---- OpenGraph and other meta tags

export function metaMap(doc: Document): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of Array.from(doc.querySelectorAll('meta[content]'))) {
    const key = (m.getAttribute('property') ?? m.getAttribute('name') ?? '').trim().toLowerCase();
    const value = m.getAttribute('content') ?? '';
    if (!key || value.trim() === '') continue;
    out.set(key, [...(out.get(key) ?? []), value]);
  }
  return out;
}

export function ogFields(meta: Map<string, string[]>, base: string, hint: string | null): Fields {
  const one = (...keys: string[]) =>
    agree(keys.flatMap((k) => meta.get(k) ?? []).map((v) => clean(v) ?? undefined));
  const amounts = [
    ...(meta.get('product:price:amount') ?? []),
    ...(meta.get('og:price:amount') ?? []),
  ];
  const currency = one('product:price:currency', 'og:price:currency') ?? null;
  const images: string[] = [];
  for (const k of [
    'og:image',
    'og:image:url',
    'og:image:secure_url',
    'twitter:image',
    'twitter:image:src',
  ]) {
    for (const v of meta.get(k) ?? []) {
      const u = absoluteUrl(v, base);
      if (u && !images.includes(u)) images.push(u);
    }
  }
  const variant = [one('product:color'), one('product:size')]
    .filter((v): v is string => !!v)
    .join(' / ');
  return {
    title: one('og:title') ?? one('twitter:title'),
    images,
    price: amounts.length ? agree(amounts.map((a) => moneyFrom(a, currency, hint))) : undefined,
    condition: one('product:condition'),
    category: one('product:category'),
    listingId: one('product:retailer_item_id'),
    variant: variant || undefined,
  };
}

export function metaCurrencies(meta: Map<string, string[]>): string[] {
  return ['product:price:currency', 'og:price:currency']
    .flatMap((k) => meta.get(k) ?? [])
    .map(currencyCode)
    .filter((c): c is string => !!c);
}
