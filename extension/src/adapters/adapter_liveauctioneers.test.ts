import { readdirSync, readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { JSDOM } from 'jsdom';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdapterError, createRegistry, match, type Fetcher } from './index';
import type { ListingResult, Money } from './listing';
import { liveauctioneers, pageState, readLiteral } from './liveauctioneers';

const schema = JSON.parse(
  readFileSync(new URL('../../../tools/fixtures/listing-schema.json', import.meta.url), 'utf8'),
);
const ajv = new Ajv({ allErrors: true, allowUnionTypes: true }).compile(schema);
const MISSING_PATHS: string[] = schema.properties.missing.items.enum;
const FIXTURES = new URL('./fixtures/liveauctioneers/', import.meta.url);
const NOW = new Date('2026-10-12T21:30:00Z');
const reg = createRegistry([liveauctioneers]);

type Case = { name: string; url: string; time_zone: string; html: string; expected: ListingResult };
const CASES: Case[] = readdirSync(FIXTURES, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => {
    const c = JSON.parse(readFileSync(new URL(`${d.name}/case.json`, FIXTURES), 'utf8'));
    const html = readFileSync(new URL(`${d.name}/page.html`, FIXTURES), 'utf8');
    return { name: d.name, url: c.url, time_zone: c.time_zone, html, expected: c.expected };
  });
const byName = (n: string) => CASES.find((c) => c.name === n)!;
const dom = (html: string, url: string) => new JSDOM(html, { url }).window.document;
const run = (c: Case) => reg.parse(dom(c.html, c.url), c.url, { timeZone: c.time_zone, now: NOW });

/** `missing` lists exactly the unknown values, computed from the schema's path list. */
function nullPaths(r: ListingResult): string[] {
  return MISSING_PATHS.filter((path) => {
    const parts = path.split('.');
    if (parts[0] === 'auction' && r.auction === null) return false;
    const currency = parts[parts.length - 1] === 'currency';
    let v: unknown = r;
    for (const p of currency ? parts.slice(0, -1) : parts) v = (v as Record<string, unknown>)[p];
    if (currency) return v !== null && (v as Money).currency === null;
    return v === null || (Array.isArray(v) && v.length === 0);
  });
}

/** Every reported value is in the recorded page: none is invented. */
function assertFromPage(r: ListingResult, html: string, zone: string): void {
  const has = (...forms: string[]) =>
    expect(
      forms.some((s) => html.includes(s)),
      forms.join(' | '),
    ).toBe(true);
  const a = r.auction!;
  // State form (fetched HTML) or rendered form (a hydrated page: `live_lot_hydrated`).
  const shown = (t: string) =>
    new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(t));
  for (const s of [r.title, a.house, a.auction_title]) if (s) has(JSON.stringify(s), `>${s}<`);
  has(JSON.stringify(r.listing_id), `/item/${r.listing_id}_`);
  if (a.lot_number) has(`"lotNumber":"${a.lot_number}"`, `Viewing Lot: ${a.lot_number}<`);
  if (a.pickup_location) {
    const city = a.pickup_location.split(', ')[0];
    has(`"city":${JSON.stringify(city)}`, `>${city}, `);
  }
  // Photo 1 is in every page; the price-result page shows only photo 1, and the others follow
  // its path with the photo numbers of the state (checked: photo 2 of the closed lot loads).
  const dir = (u: string) => new URL(u).pathname.replace(/_\d+_x\.jpg$/, '');
  if (r.images.length) has(new URL(r.images[0]).pathname.split('/').pop()!);
  for (const u of r.images) expect(dir(u)).toBe(dir(r.images[0]));
  if (r.images.length) expect(dir(r.images[0]).endsWith(`/${r.listing_id}`)).toBe(true);
  for (const m of [a.current_bid, a.starting_bid, a.estimate_low, a.estimate_high])
    if (m) has(`:${m.amount},`, `$${m.amount.toLocaleString('en-US')}<`);
  for (const t of [a.starts_at, a.ends_at]) if (t) has(String(Date.parse(t) / 1000), shown(t));
  if (a.buyers_premium_pct !== null)
    has(`"low":${a.buyers_premium_pct}`, `>${a.buyers_premium_pct}%<`);
}

describe('adapter_liveauctioneers: recorded lots', () => {
  it('has the recorded cases', () => {
    expect(CASES.map((c) => c.name).sort()).toEqual([
      'closed_live_lot',
      'live_lot',
      'live_lot_hydrated',
      'timed_lot',
      'timed_no_bids',
      'timed_plus_cad',
      'timed_plus_lot',
    ]);
  });

  for (const c of CASES)
    it(`${c.name}: expected result, valid schema, missing = unknown values, values from the page`, () => {
      const onFallback = vi.fn();
      const r = reg.parse(dom(c.html, c.url), c.url, { timeZone: c.time_zone, onFallback });
      expect(onFallback).not.toHaveBeenCalled();
      expect(r).toEqual(c.expected);
      expect(ajv(r), JSON.stringify(ajv.errors)).toBe(true);
      expect(r.missing).toEqual(nullPaths(r));
      assertFromPage(r, c.html, c.time_zone);
    });

  // Values read on the rendered page at recording time (case.json descriptions).
  const SEEN: Record<string, Partial<NonNullable<ListingResult['auction']>>> = {
    timed_lot: {
      kind: 'timed',
      lot_number: '0262',
      starts_at: '2026-10-14T22:00:00Z', // Oct 14, 2026, 6:00 PM EDT
      ends_at: null,
      current_bid: { amount: 30, currency: 'USD' },
      bid_count: 2,
      buyers_premium_pct: 20,
      house: 'Sphere Auctions LLC',
      pickup_location: 'Sun Prarie, WI 53590, US',
      status: 'open',
    },
    timed_no_bids: {
      kind: 'timed',
      lot_number: '0374',
      starts_at: '2026-10-13T15:00:00Z', // Oct 13, 2026, 11:00 AM EDT
      current_bid: null,
      starting_bid: { amount: 10, currency: 'USD' },
      bid_count: 0,
    },
    timed_plus_lot: {
      kind: 'timed',
      ends_at: '2026-10-13T01:01:00Z', // "Ends in 3hr 42min 33sec" at 21:18:24 UTC
      current_bid: { amount: 650, currency: 'USD' },
      estimate_low: null,
      estimate_high: null,
      pickup_location: 'Sparks, NV 89431, US',
    },
    timed_plus_cad: {
      kind: 'timed',
      ends_at: '2026-10-25T22:03:45Z', // Oct 25, 2026, 6:03 PM EDT
      current_bid: { amount: 1600, currency: 'CAD' },
      estimate_low: { amount: 1500, currency: 'CAD' },
      house: 'Miller & Miller Auctions Ltd.',
      pickup_location: 'New Hamburg, ON N3A1W8, CA',
    },
    live_lot: {
      kind: 'live',
      lot_number: '0205',
      starts_at: '2026-10-14T16:00:00Z', // Oct 14, 2026, 12:00 PM EDT
      ends_at: null,
      current_bid: { amount: 1700, currency: 'USD' },
      buyers_premium_pct: 28,
      house: 'South Bay Auctions',
      status: 'open',
    },
    closed_live_lot: {
      kind: 'live',
      lot_number: '0128',
      status: 'closed',
      current_bid: { amount: 3900, currency: 'USD' },
      bid_count: 26,
      buyers_premium_pct: null,
    },
    live_lot_hydrated: {
      kind: null,
      lot_number: '0009',
      starts_at: '2026-10-18T16:00:00Z', // Oct 18, 2026, 12:00 PM EDT
      ends_at: null,
      current_bid: { amount: 7000, currency: 'USD' },
      bid_count: 5,
      estimate_low: { amount: 8000, currency: 'USD' },
      estimate_high: { amount: 12000, currency: 'USD' },
      buyers_premium_pct: 28,
      house: 'ACES Gallery',
      auction_title: 'FALL ESTATES AUCTION',
      pickup_location: 'Stamford, CT, US',
      status: 'open',
    },
  };
  for (const [name, seen] of Object.entries(SEEN))
    it(`${name}: bid, currency, times, lot, kind, house and pickup match the rendered page`, () => {
      expect(run(byName(name)).auction).toMatchObject(seen);
    });

  it('reads times as UTC instants from Unix seconds, never with an assumed zone', () => {
    for (const c of CASES) {
      const r = reg.parse(dom(c.html, c.url), c.url, { timeZone: 'Asia/Tokyo' });
      expect(r.auction).toEqual(c.expected.auction);
      expect(r.auction!.tz_assumed).toBe(false);
    }
  });
});

describe('adapter_liveauctioneers: matching', () => {
  it('takes lot and price-result pages; catalog and other pages use the generic parser', () => {
    expect(match('https://www.liveauctioneers.com/item/241974840_tiffany-lamp')).toBe(
      'liveauctioneers',
    );
    for (const url of [
      'https://www.liveauctioneers.com/item/241974840_tiffany-lamp',
      'https://liveauctioneers.com/item/242402018_',
      'https://www.liveauctioneers.com/price-result/rookwood-pitcher/',
    ])
      expect(reg.match(url), url).toBe('liveauctioneers');
    for (const url of [
      'https://www.liveauctioneers.com/catalog/434302_auction-addicts-estate-auction/',
      'https://www.liveauctioneers.com/',
      'https://www.liveauctioneers.com/item/abc',
      'https://liveauctioneers.com.evil.test/item/1_x',
      'https://notliveauctioneers.com/item/1_x',
    ])
      expect(reg.match(url), url).toBeNull();
  });

  it('accepts a fixture-host alias for a loopback host', () => {
    const c = byName('live_lot');
    const url = 'http://127.0.0.1:8123/item/241974840_tiffany-studios-pine-needle-desk-lamp';
    const aliases = { '127.0.0.1:8123': 'liveauctioneers' };
    expect(reg.match(url, { aliases })).toBe('liveauctioneers');
    const r = reg.parse(dom(c.html, url), url, { aliases });
    expect(r.auction).toEqual({
      ...c.expected.auction,
      parent_url:
        'http://127.0.0.1:8123/catalog/433208_fine-art-antiques-modern-and-sporting-auction/',
    });
  });
});

function fetcherFor(html: string, status = 200, finalUrl?: string): Fetcher {
  return vi.fn(async (url: string) => ({
    ok: status >= 200 && status < 300,
    status,
    url: finalUrl ?? url,
    text: async () => html,
  }));
}

describe('adapter_liveauctioneers: refresh', () => {
  beforeAll(() => vi.stubGlobal('DOMParser', new JSDOM('').window.DOMParser));
  afterAll(() => vi.unstubAllGlobals());

  it('fetches the lot page once and parses it like a capture', async () => {
    for (const c of CASES) {
      const f = fetcherFor(c.html);
      await expect(reg.refresh(c.url, f, { now: NOW })).resolves.toEqual(c.expected);
      expect(f).toHaveBeenCalledTimes(1);
      expect(f).toHaveBeenCalledWith(c.url);
    }
  });

  it('keeps the saved item id when an ended lot redirects to its price-result page', async () => {
    const c = byName('closed_live_lot');
    const saved =
      'https://www.liveauctioneers.com/item/241113952_rookwood-standard-glaze-pitcher-native-american-by-artus-van-briggle-1889-cincinnati-oh';
    const r = await reg.refresh(saved, fetcherFor(c.html, 200, c.url));
    expect(r).toEqual({ ...c.expected, url: saved });
  });

  it('reports a refusal as blocked, other HTTP and network failures with their codes', async () => {
    const url = byName('live_lot').url;
    for (const status of [403, 429])
      await expect(reg.refresh(url, fetcherFor('<html></html>', status))).rejects.toMatchObject({
        code: 'blocked',
        status,
        adapter: 'liveauctioneers',
      });
    await expect(reg.refresh(url, fetcherFor('<html></html>', 500))).rejects.toMatchObject({
      code: 'http',
      status: 500,
    });
    const down: Fetcher = async () => {
      throw new TypeError('NetworkError');
    };
    await expect(reg.refresh(url, down)).rejects.toMatchObject({ code: 'network' });
  });

  const IMPERVA =
    '<html><head><script src="/_Incapsula_Resource?SWJIYLWA=1"></script></head><body>' +
    '<iframe id="main-iframe" src="/_Incapsula_Resource?CWUDNSAI=9&incident_id=1-2"></iframe>' +
    '</body></html>';

  it('names a bot check and a block page instead of returning empty values', async () => {
    const url = byName('live_lot').url;
    const e1 = await reg.refresh(url, fetcherFor(IMPERVA)).catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(AdapterError);
    expect(e1).toMatchObject({ code: 'challenge', status: 200 });
    await expect(reg.refresh(url, fetcherFor(IMPERVA, 403))).rejects.toMatchObject({
      code: 'challenge',
      status: 403,
    });
    const unsuccessful =
      '<html><body>Request unsuccessful. Incapsula incident ID: 1-2</body></html>';
    await expect(reg.refresh(url, fetcherFor(unsuccessful))).rejects.toMatchObject({
      code: 'challenge',
    });
    const denied = '<html><head><title>Access Denied</title></head><body></body></html>';
    await expect(reg.refresh(url, fetcherFor(denied))).rejects.toMatchObject({ code: 'blocked' });
    const plain = fetcherFor('<html><body>Hello</body></html>');
    await expect(reg.refresh(url, plain)).rejects.toMatchObject({ code: 'adapter' });
  });

  it('throws challenge on capture of a bot-check page', () => {
    const url = byName('live_lot').url;
    expect(() => liveauctioneers.parse(dom(IMPERVA, url), url, {})).toThrow(
      expect.objectContaining({ code: 'challenge' }),
    );
  });

  it('fails when the state has no entry for the saved item', async () => {
    const c = byName('live_lot');
    const other = 'https://www.liveauctioneers.com/item/1_other-lot';
    await expect(reg.refresh(other, fetcherFor(c.html))).rejects.toMatchObject({
      code: 'adapter',
      message: expect.stringMatching(/No itemSummary for item 1/),
    });
  });
});

/** The fetched page without its state script: what a hydrated page looks like. */
function hydrated(c: Case): Document {
  const doc = dom(c.html, c.url);
  for (const s of Array.from(doc.scripts)) if (s.text.includes('window.__data')) s.remove();
  return doc;
}

describe('adapter_liveauctioneers: rendered page without the state script', () => {
  // The page removes `window.__data` after hydration (lot 241963564 in the Mac WKWebView,
  // 2026-10-12). The rendered lot area then gives the same values, with these differences:
  // kind only for Timed+ ("Ends"), no starting bid once there are bids, no postal code,
  // photos at the gallery's quality, and the Timed+ end at the shown precision.
  const MARKUP_FIELDS = [
    'house',
    'auction_title',
    'lot_number',
    'starts_at',
    'current_bid',
    'bid_count',
    'estimate_low',
    'estimate_high',
    'buyers_premium_pct',
    'status',
    'parent_url',
  ] as const;
  const path = (u: string) => new URL(u).pathname;

  for (const name of ['live_lot', 'timed_lot', 'timed_no_bids', 'timed_plus_cad', 'timed_plus_lot'])
    it(`${name}: the markup gives the state's bid, count, estimate, times, house and premium`, () => {
      const c = byName(name);
      const fromState = run(c);
      const onFallback = vi.fn();
      // 21:18:19 UTC: the recording time, so the "Ends in" countdown lands on the state's end.
      const now = new Date('2026-10-12T21:18:19Z');
      const r = reg.parse(hydrated(c), c.url, { timeZone: c.time_zone, now, onFallback });
      expect(onFallback).not.toHaveBeenCalled();
      expect(r.source).toBe('adapter:liveauctioneers');
      expect(ajv(r), JSON.stringify(ajv.errors)).toBe(true);
      expect(r.missing).toEqual(nullPaths(r));
      const expected = Object.fromEntries(MARKUP_FIELDS.map((k) => [k, fromState.auction![k]]));
      if (name.startsWith('timed_plus')) expected.starts_at = null;
      expect(r.auction).toMatchObject(expected);
      expect(r.auction!.kind).toBe(name.startsWith('timed_plus') ? 'timed' : null);
      expect(r.auction!.ends_at).toBe(
        name === 'timed_plus_cad'
          ? '2026-10-25T22:03:00Z'
          : name === 'timed_plus_lot'
            ? '2026-10-13T01:01:00Z'
            : null,
      );
      expect(r.auction!.tz_assumed).toBe(false);
      expect(r.auction!.starting_bid).toEqual(
        fromState.auction!.bid_count ? null : fromState.auction!.starting_bid,
      );
      expect(r.auction!.pickup_location).toBe(
        fromState.auction!.pickup_location!.replace(/, ([A-Z]{2}) \S+, /, ', $1, '),
      );
      expect(r.images.map(path)).toEqual(fromState.images.map(path));
      for (const k of ['title', 'shop', 'condition', 'category', 'listing_id'] as const)
        expect(r[k], k).toEqual(fromState[k]);
    });

  it('uses the time zone of the shown label, not the host zone', () => {
    const c = byName('live_lot_hydrated');
    const r = reg.parse(dom(c.html, c.url), c.url, { timeZone: 'Asia/Tokyo' });
    expect(r.auction!.starts_at).toBe('2026-10-18T16:00:00Z');
    expect(r.auction!.tz_assumed).toBe(false);
  });

  it('falls back to the generic parser when neither the state nor the lot area is there', () => {
    const c = byName('timed_lot');
    const doc = hydrated(c);
    doc.querySelector('#item-page-main')!.remove();
    const onFallback = vi.fn();
    const r = reg.parse(doc, c.url, { onFallback });
    expect(onFallback).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'adapter', adapter: 'liveauctioneers' }),
    );
    expect(r.site).toBe('liveauctioneers');
    expect(r.source).toBe('adapter:generic');
  });
});

/** A page whose state is `obj`, written the way the site writes it. */
function statePage(obj: unknown): string {
  return `<html><head><script>window.__data=${JSON.stringify(obj)};window.__featureFlags={};</script></head><body></body></html>`;
}
const LOT_URL = 'https://www.liveauctioneers.com/item/5_test-lot';

describe('adapter_liveauctioneers: missing and edge values', () => {
  it('reports every value the state does not give as missing', () => {
    const html = statePage({ itemSummary: { byId: { 5: { title: 'Chair', lotNumber: '7' } } } });
    const r = reg.parse(dom(html, LOT_URL), LOT_URL);
    expect(r.auction).toEqual({
      kind: null,
      house: null,
      auction_title: null,
      lot_number: '7',
      starts_at: null,
      ends_at: null,
      tz_assumed: false,
      current_bid: null,
      starting_bid: null,
      bid_count: null,
      estimate_low: null,
      estimate_high: null,
      buyers_premium_pct: null,
      pickup_location: null,
      status: null,
      parent_url: null,
    });
    expect(r.missing).toEqual([
      'images',
      'price',
      'shop',
      'condition',
      'variant',
      'category',
      'auction.kind',
      'auction.house',
      'auction.auction_title',
      'auction.starts_at',
      'auction.ends_at',
      'auction.current_bid',
      'auction.starting_bid',
      'auction.bid_count',
      'auction.estimate_low',
      'auction.estimate_high',
      'auction.buyers_premium_pct',
      'auction.pickup_location',
      'auction.status',
    ]);
    expect(r.missing).toEqual(nullPaths(r));
  });

  const base = {
    title: 'Chair',
    lotNumber: '7',
    catalogId: 9,
    currency: 'USD',
    leadingBid: 120,
    bidCount: 3,
    saleStartTs: 1791547200,
    lotEndTimeEstimatedTs: 1791853260,
    isTimedPlusAuction: true,
    isTimedAuction: false,
    isLiveAuction: false,
    catalogStatus: 'live',
    isAvailable: true,
  };
  const lot = (patch: object, catalog: object = {}) =>
    reg.parse(
      dom(
        statePage({
          itemSummary: { byId: { 5: { ...base, ...patch } } },
          catalog: { byId: { 9: catalog } },
        }),
        LOT_URL,
      ),
      LOT_URL,
    ).auction!;

  it('reads status: extended bidding is closing; passed, sold and done are closed', () => {
    expect(lot({}).status).toBe('open');
    expect(lot({ isExtended: true }).status).toBe('closing');
    expect(lot({ isPassed: true })).toMatchObject({
      status: 'closed',
      current_bid: { amount: 120, currency: 'USD' },
    });
    expect(lot({ isSold: true, salePrice: 150 })).toMatchObject({
      status: 'closed',
      current_bid: { amount: 150, currency: 'USD' },
    });
    expect(lot({ catalogStatus: 'done' }).status).toBe('closed');
    expect(lot({ isAvailable: false }).status).toBeNull();
  });

  it('gives no kind when the flags disagree, and no end for a pre-sale placeholder', () => {
    expect(lot({ isLiveAuction: true }).kind).toBeNull();
    expect(lot({ lotEndTimeEstimatedTs: base.saleStartTs + 60 }).ends_at).toBeNull();
    expect(lot({ isTimedPlusAuction: false, isTimedAuction: true }).ends_at).toBeNull();
  });

  it('reads a single-rate premium only; a tiered premium is unknown', () => {
    expect(
      lot({}, { buyersPremium: { low: 25, middle: null, high: null } }).buyers_premium_pct,
    ).toBe(25);
    expect(
      lot({}, { buyersPremium: { low: 25, lowCutoff: 5000, middle: null, high: 20 } })
        .buyers_premium_pct,
    ).toBeNull();
  });

  it('keeps an amount with an unknown currency and lists the currency as missing', () => {
    const html = statePage({ itemSummary: { byId: { 5: { ...base, currency: '' } } } });
    const r = reg.parse(dom(html, LOT_URL), LOT_URL);
    expect(r.auction!.current_bid).toEqual({ amount: 120, currency: null });
    expect(r.missing).toContain('auction.current_bid.currency');
  });
});

describe('adapter_liveauctioneers: state literal', () => {
  it('reads JSON with undefined, unquoted keys, escapes and array-like objects', () => {
    const src =
      '{"a":undefined,b:1.5e2,"c":"x\\u002Fy","d":Array.prototype.slice.call({"0":"p","1":true,"length":2}),"e":[],"f":{}}';
    expect(readLiteral(src)).toEqual({ a: null, b: 150, c: 'x/y', d: ['p', true], e: [], f: {} });
    expect(readLiteral('"tab\there"')).toBe('tab\there');
    expect(readLiteral('[NaN,Infinity,-Infinity,-2]')).toEqual([null, null, null, -2]);
  });

  it('refuses code it does not know', () => {
    expect(() => readLiteral('{"a":new Date(1)}')).toThrow(/unsupported new/);
    expect(() => readLiteral('{"a":alert(1)}')).toThrow(/unsupported alert/);
    expect(() => readLiteral('{"a":1')).toThrow(/expected/);
  });

  it('stops at the end of the state object and ignores the scripts after it', () => {
    const doc = dom(
      '<script>window.__data = {"x":1};window.__amplitudeExperiments={"y":undefined};</script>',
      LOT_URL,
    );
    expect(pageState(doc)).toEqual({ x: 1 });
    expect(pageState(dom('<script>var a = 1;</script>', LOT_URL))).toBeNull();
  });
});
