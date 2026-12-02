import { readdirSync, readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { instantAt } from './datetime';
import { parse } from './generic';
import { missingFields, type ListingResult, type Money } from './listing';
import { moneyAt, parseAmount } from './money';

const schema = JSON.parse(
  readFileSync(new URL('../../../tools/fixtures/listing-schema.json', import.meta.url), 'utf8'),
);
const validate = new Ajv({ allErrors: true, allowUnionTypes: true }).compile(schema);
const MISSING_PATHS: string[] = schema.properties.missing.items.enum;
const FIXTURES = new URL('./fixtures/generic/', import.meta.url);

type Case = { description: string; url: string; time_zone: string; expected: ListingResult };

function dom(html: string, url = 'https://example.test/item'): Document {
  return new JSDOM(html, { url }).window.document;
}

function assertSchema(r: unknown): void {
  expect(validate(r), JSON.stringify(validate.errors)).toBe(true);
}

/** `missing` must list exactly the unknown values, computed here from the schema's path list. */
function assertMissingMatchesNulls(r: ListingResult): void {
  const expected = MISSING_PATHS.filter((path) => {
    const parts = path.split('.');
    let v: unknown = r;
    if (parts[0] === 'auction' && r.auction === null) return false;
    const currency = parts[parts.length - 1] === 'currency';
    for (const p of currency ? parts.slice(0, -1) : parts) v = (v as Record<string, unknown>)[p];
    if (currency) return v !== null && (v as Money).currency === null;
    return v === null || (Array.isArray(v) && v.length === 0);
  });
  expect(r.missing).toEqual(expected);
}

function numberForms(n: number): string[] {
  const two = n.toFixed(2);
  return [
    String(n),
    two,
    two.replace('.', ','),
    n.toLocaleString('en-US'),
    n.toLocaleString('en-US', { minimumFractionDigits: 2 }),
  ];
}

/** Every reported value can be found in the page: none is invented. */
function assertFromPage(r: ListingResult, html: string, doc: Document): void {
  const attrs = Array.from(doc.querySelectorAll('*')).flatMap((el) =>
    Array.from(el.attributes, (a) => a.value),
  );
  const hay = [html, doc.documentElement.textContent ?? '', ...attrs]
    .join('\n')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  const has = (s: string) => expect(hay, s).toContain(s.toLowerCase());
  for (const s of [r.title, r.shop, r.listing_id, r.condition]) if (s) has(s);
  r.variant?.split(' / ').forEach(has);
  r.category?.split(' > ').forEach(has);
  r.images.forEach((u) => has(new URL(u).pathname.split('/').pop()!));
  const money = [
    r.price,
    r.auction?.current_bid,
    r.auction?.starting_bid,
    r.auction?.estimate_low,
    r.auction?.estimate_high,
  ];
  for (const m of money)
    if (m)
      expect(
        numberForms(m.amount).some((f) => hay.includes(f)),
        `amount ${m.amount}`,
      ).toBe(true);
  if (r.auction) {
    const a = r.auction;
    for (const s of [a.house, a.auction_title, a.lot_number, a.pickup_location]) if (s) has(s);
    if (a.bid_count !== null)
      expect(a.bid_count === 0 ? /no bids/.test(hay) : hay.includes(String(a.bid_count))).toBe(
        true,
      );
    if (a.buyers_premium_pct !== null) has(`${a.buyers_premium_pct}%`);
  }
}

describe('listing-schema.json', () => {
  it('accepts the contract example from 05 and rejects invented shapes', () => {
    const example = {
      site: 'hibid',
      kind: 'auction',
      url: 'https://hibid.example/lot/1',
      listing_id: '1',
      title: 'Chair',
      images: ['https://hibid.example/1.jpg'],
      price: null,
      shop: 'House',
      condition: null,
      variant: null,
      category: null,
      auction: {
        kind: 'timed',
        house: 'House',
        auction_title: 'Fall sale',
        lot_number: '12',
        starts_at: null,
        ends_at: '2026-10-04T23:05:00Z',
        tz_assumed: false,
        current_bid: { amount: 100, currency: 'USD' },
        starting_bid: null,
        bid_count: 7,
        estimate_low: null,
        estimate_high: null,
        buyers_premium_pct: 18.0,
        pickup_location: 'Dock 2',
        status: 'open',
        parent_url: 'https://hibid.example/catalog/9',
      },
      missing: [
        'price',
        'condition',
        'variant',
        'category',
        'auction.starts_at',
        'auction.starting_bid',
        'auction.estimate_low',
        'auction.estimate_high',
      ],
      source: 'adapter:hibid',
    };
    assertSchema(example);
    assertMissingMatchesNulls(example as ListingResult);
    expect(validate({ ...example, kind: 'product' })).toBe(false); // a product has no auction block
    expect(validate({ ...example, missing: ['auction.parent_url'] })).toBe(false);
    expect(
      validate({ ...example, kind: 'product', auction: null, missing: ['auction.ends_at'] }),
    ).toBe(false);
    expect(validate({ ...example, price: { amount: 5, currency: 'usd' } })).toBe(false);
    expect(validate({ ...example, ai_summary: 'x' })).toBe(false);
  });
});

describe('listing_parser fixtures', () => {
  const cases = readdirSync(FIXTURES, { withFileTypes: true }).filter((d) => d.isDirectory());
  it('has complete and partial pages', () => expect(cases.length).toBeGreaterThanOrEqual(10));
  for (const dir of cases.map((d) => d.name)) {
    it(dir, () => {
      const c: Case = JSON.parse(readFileSync(new URL(`${dir}/case.json`, FIXTURES), 'utf8'));
      const html = readFileSync(new URL(`${dir}/page.html`, FIXTURES), 'utf8');
      const doc = dom(html, c.url);
      const r = parse(doc, c.url, { timeZone: c.time_zone, now: new Date('2026-10-01T12:00:00Z') });
      assertSchema(r);
      expect(r).toEqual(c.expected);
      assertMissingMatchesNulls(r);
      assertFromPage(r, html, doc);
    });
  }
});

describe('listing_parser rules', () => {
  const product = (ld: object, body = '') =>
    parse(
      dom(
        `<html><head><script type="application/ld+json">${JSON.stringify(ld)}</script></head><body>${body}</body></html>`,
      ),
      'https://example.test/item',
      {
        timeZone: 'UTC',
      },
    );

  it('resolves URLs against the page URL in a DOMParser document (event page)', () => {
    const host = new JSDOM('', { url: 'moz-extension://0d6e/_generated_background_page.html' })
      .window;
    const html =
      '<meta property="og:image" content="/m/a.jpg"><div class="gallery"><img src="b.jpg"></div>';
    const doc = new host.DOMParser().parseFromString(html, 'text/html');
    const r = parse(doc, 'https://shop.example/p/1', { timeZone: 'UTC' });
    expect(r.images).toEqual(['https://shop.example/p/b.jpg']);
    const ogOnly = parse(
      new host.DOMParser().parseFromString(html.split('<div')[0], 'text/html'),
      'https://shop.example/p/1',
    );
    expect(ogOnly.images).toEqual(['https://shop.example/m/a.jpg']);
  });

  it('reads schema: prefixes, @type arrays and ProductGroup variants', () => {
    const r = product({
      '@context': 'https://schema.org',
      '@type': ['schema:ProductGroup'],
      name: 'Tee',
      hasVariant: [
        {
          '@type': 'Product',
          image: 'https://example.test/s.jpg',
          offers: { '@type': 'Offer', price: 15, priceCurrency: 'USD' },
        },
        { '@type': 'Product', offers: { '@type': 'Offer', price: '15.00', priceCurrency: 'USD' } },
      ],
    });
    expect(r.title).toBe('Tee');
    expect(r.price).toEqual({ amount: 15, currency: 'USD' });
    expect(r.images).toEqual(['https://example.test/s.jpg']);
  });

  it('takes an AggregateOffer value only when it is one price', () => {
    const agg = (o: object) =>
      product({
        '@type': 'Product',
        name: 'X',
        offers: { '@type': 'AggregateOffer', priceCurrency: 'EUR', ...o },
      }).price;
    expect(agg({ lowPrice: 9, highPrice: 9 })).toEqual({ amount: 9, currency: 'EUR' });
    expect(agg({ lowPrice: 9, offerCount: 1 })).toEqual({ amount: 9, currency: 'EUR' });
    expect(agg({ lowPrice: 9 })).toBeNull();
    expect(agg({ lowPrice: 9, highPrice: 12 })).toBeNull();
  });

  it('gives no price when offers disagree, and skips list prices in a priceSpecification', () => {
    const offers = [
      { '@type': 'Offer', price: 10, priceCurrency: 'USD' },
      { '@type': 'Offer', price: 12, priceCurrency: 'USD' },
    ];
    expect(product({ '@type': 'Product', name: 'X', offers }).price).toBeNull();
    const spec = {
      '@type': 'Offer',
      priceSpecification: [
        {
          '@type': 'UnitPriceSpecification',
          price: 30,
          priceCurrency: 'USD',
          priceType: 'https://schema.org/ListPrice',
        },
        { '@type': 'UnitPriceSpecification', price: 24, priceCurrency: 'USD' },
      ],
    };
    expect(product({ '@type': 'Product', name: 'X', offers: spec }).price).toEqual({
      amount: 24,
      currency: 'USD',
    });
  });

  it('does not take a product from an ItemList on a category page', () => {
    const r = product({
      '@type': 'ItemList',
      itemListElement: [
        {
          '@type': 'ListItem',
          item: {
            '@type': 'Product',
            name: 'Other',
            offers: { '@type': 'Offer', price: 5, priceCurrency: 'USD' },
          },
        },
      ],
    });
    expect(r.price).toBeNull();
    expect(r.title).toBeNull();
    assertSchema(r);
  });

  it('keeps a bare $ amount but leaves its currency unknown unless the page states one', () => {
    const page = (extra: string) =>
      parse(dom(`<h1>Lot 4</h1><p>Current bid: $120</p>${extra}`), 'https://example.test/lot/4', {
        timeZone: 'UTC',
      }).auction?.current_bid;
    expect(page('')).toEqual({ amount: 120, currency: null });
    expect(page('<p>All bids in CAD.</p>')).toEqual({ amount: 120, currency: 'CAD' });
    expect(page('<p>CAD and USD accepted</p>')).toEqual({ amount: 120, currency: null });
    expect(page('<p>Shipping: C$15</p>')).toEqual({ amount: 120, currency: null });
  });

  it('leaves a field unknown when the page gives two different values', () => {
    const r = parse(
      dom('<p>Lot #12</p><p>Lot #13</p><p>Current bid: $10</p>'),
      'https://example.test/lot',
      { timeZone: 'UTC' },
    );
    expect(r.auction?.lot_number).toBeNull();
    expect(r.missing).toContain('auction.lot_number');
  });

  it('reads closed lots, data-* end times and single estimates honestly', () => {
    const r = parse(
      dom(
        '<main data-end-time="1791140700"><p>Sold for $410</p><p>Bidding closed</p><p>Winning bid: €410</p><p>Estimate: €300</p></main>',
      ),
      'https://example.test/lot',
      { timeZone: 'UTC' },
    );
    expect(r.kind).toBe('auction');
    expect(r.auction?.status).toBe('closed');
    expect(r.auction?.ends_at).toBe('2026-10-04T19:05:00Z');
    expect(r.auction?.tz_assumed).toBe(false);
    expect(r.auction?.current_bid).toEqual({ amount: 410, currency: 'EUR' });
    expect(r.auction?.estimate_low).toBeNull(); // one figure is not a range
  });

  it('never throws on empty or broken pages and still returns a schema-valid result', () => {
    for (const html of [
      '',
      '<html></html>',
      '<script type="application/ld+json">{</script>',
      '<div itemscope itemtype="https://schema.org/Product"></div>',
    ]) {
      const r = parse(dom(html), 'https://example.test/x', { timeZone: 'UTC' });
      assertSchema(r);
      assertMissingMatchesNulls(r);
    }
  });

  it('keeps one size of each picture and strips breadcrumb separators drawn as text', () => {
    const r = product(
      {
        '@type': 'Product',
        name: 'Runner',
        image: [
          'https://cdn.example.test/a.png?v=1&width=100',
          'https://cdn.example.test/a.png?v=1&width=900',
          'https://cdn.example.test/b.png?f=u',
        ],
      },
      '<nav aria-label="breadcrumbs"><ol><li><a>Home</a></li><li><span>/</span> <a>Mens</a></li><li><span>/</span> <a>Runner</a></li></ol></nav><div class="gallery"><img src="https://cdn.example.test/b.png?f=xl"></div>',
    );
    expect(r.images).toEqual([
      'https://cdn.example.test/a.png?v=1&width=900',
      'https://cdn.example.test/b.png?f=u',
    ]);
    expect(r.category).toBe('Mens');
  });

  it('keeps a shop page that mentions a live auction a product', () => {
    const r = parse(
      dom('<h1>Desk</h1><p class="price">€120,00</p><p>Join our live auction every Sunday.</p>'),
      'https://example.test/desk',
      { timeZone: 'UTC' },
    );
    expect(r.kind).toBe('product');
    expect(r.price).toEqual({ amount: 120, currency: 'EUR' });
  });

  it('uses only DOM and JavaScript built-ins, so the bundle runs in WKWebView and the event page', () => {
    for (const f of ['generic.ts', 'structured.ts', 'money.ts', 'datetime.ts', 'listing.ts']) {
      const src = readFileSync(new URL(f, import.meta.url), 'utf8');
      expect(src, f).not.toMatch(/\b(?:browser|chrome)\.|from 'node:|\bwindow\.|\bdocument\./);
    }
  });

  it('missingFields agrees with the schema path list', () => {
    const r = parse(dom('<h1>Lot 1</h1><p>Current bid: 5</p>'), 'https://example.test/lot/1', {
      timeZone: 'UTC',
    });
    assertMissingMatchesNulls(r);
    expect(missingFields(r).every((p) => MISSING_PATHS.includes(p))).toBe(true);
  });
});

describe('money and time parsing', () => {
  it('parses amounts in common notations', () => {
    const cases: [string, number | null][] = [
      ['45', 45],
      ['45.5', 45.5],
      ['1,234.56', 1234.56],
      ['1.234,56', 1234.56],
      ['1 234,56', 1234.56],
      ['1,234', 1234],
      ['1.234', 1234],
      ['0.125', 0.125],
      ['12,5', 12.5],
      ['1,23,456', null],
    ];
    for (const [s, n] of cases) expect(parseAmount(s), s).toBe(n);
  });

  it('maps currency markers without guessing shared symbols', () => {
    expect(moneyAt('€12,50', null)).toMatchObject({ amount: 12.5, currency: 'EUR' });
    expect(moneyAt('US $9.99', null)).toMatchObject({ amount: 9.99, currency: 'USD' });
    expect(moneyAt('CA$20', null)).toMatchObject({ amount: 20, currency: 'CAD' });
    expect(moneyAt('20 kr', null)).toMatchObject({ amount: 20, currency: null });
    expect(moneyAt('20 kr', 'SEK')).toMatchObject({ amount: 20, currency: 'SEK' });
    expect(moneyAt('¥3000', 'EUR')).toMatchObject({ amount: 3000, currency: null });
    expect(moneyAt('GBP 15', null)).toMatchObject({ amount: 15, currency: 'GBP' });
    expect(moneyAt('LOT 15', null)).toBeNull();
    expect(moneyAt('15 bids', null)).toMatchObject({ amount: 15, currency: null, marked: false });
  });

  it('converts page times to UTC and flags assumed zones', () => {
    expect(instantAt('Oct 4, 2026 7:05 PM EDT', 'UTC')).toEqual({
      iso: '2026-10-04T23:05:00Z',
      tzAssumed: false,
    });
    // "EST" in October means Eastern local time (daylight time), as pages use it.
    expect(instantAt('October 4, 2026 7:05 PM EST', 'UTC')).toEqual({
      iso: '2026-10-04T23:05:00Z',
      tzAssumed: false,
    });
    expect(instantAt('4 December 2026 19:05 GMT', 'UTC')).toEqual({
      iso: '2026-12-04T19:05:00Z',
      tzAssumed: false,
    });
    expect(instantAt('2026-10-04 19:05 +02:00', 'UTC')).toEqual({
      iso: '2026-10-04T17:05:00Z',
      tzAssumed: false,
    });
    expect(instantAt('Sat, Oct 4, 2026 at 7:05 pm', 'Europe/Berlin')).toEqual({
      iso: '2026-10-04T17:05:00Z',
      tzAssumed: true,
    });
    expect(instantAt('Oct 4, 2026 7:05 pm Mt. Vernon', 'UTC')).toEqual({
      iso: '2026-10-04T19:05:00Z',
      tzAssumed: true,
    });
    expect(instantAt('October 4, 2026', 'UTC')).toBeNull(); // a date without a time
    expect(instantAt('Oct 4 7:05 PM', 'UTC')).toBeNull(); // no year
    expect(instantAt('Feb 30, 2026 10:00', 'UTC')).toBeNull();
  });
});
