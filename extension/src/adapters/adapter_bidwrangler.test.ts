// vitest:adapter_bidwrangler (user 2026-11-07). Fixtures in fixtures/bidwrangler/ were fetched on
// 2026-11-07 from the user's houses: page.html is the server HTML of a lot page and item.json the
// public /api/items/<id> answer (other bidders' ids removed). Lots: one bid (Enlisted Auctions),
// no bids (Circle C), sold (Green Valley) and one on bid.wattsara.com.

import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { JSDOM } from 'jsdom';
import { describe, expect, it, vi } from 'vitest';
import { fromApi, hexColor, lotFromUrl } from './bidwrangler';
import { canRefresh, match, parse, refresh, type Fetcher } from './index';

const schema = JSON.parse(
  readFileSync(new URL('../../../tools/fixtures/listing-schema.json', import.meta.url), 'utf8'),
);
const ajv = new Ajv({ allErrors: true, allowUnionTypes: true }).compile(schema);

const ENLISTED = 'https://bid.enlistedauctions.com/ui/auctions/172903/26890142';
const CIRCLE = 'https://bid.circlecauction.com/ui/auctions/172562/26868172';
const GREEN = 'https://bid.greenvalleyauctionsandmoving.com/ui/auctions/170445/26645499';
const WATTS = 'https://bid.wattsara.com/ui/auctions/171964/26751467';
const NOW = new Date('2026-11-07T06:00:00Z');
const opts = { now: NOW, timeZone: 'America/New_York' };

const file = (name: string, part: string) =>
  readFileSync(new URL(`./fixtures/bidwrangler/${name}/${part}`, import.meta.url), 'utf8');
const doc = (name: string, url: string) =>
  new JSDOM(file(name, 'page.html'), { url }).window.document;
const api = (name: string) => JSON.parse(file(name, 'item.json')) as Record<string, unknown>;

describe('matching', () => {
  it('takes lot pages on bidwrangler.com, the known houses and any host with the lot path', () => {
    expect(match(ENLISTED)).toBe('bidwrangler');
    expect(match(WATTS)).toBe('bidwrangler');
    expect(match('https://markcraigauctions.bidwrangler.com/ui/auctions/171921/26722429')).toBe(
      'bidwrangler',
    );
    // A house that is not in the list yet.
    expect(match('https://bid.somehouse.com/ui/auctions/1/2')).toBe('bidwrangler');
    expect(canRefresh('https://bid.somehouse.com/ui/auctions/1/2')).toBe(true);
    // Auction pages and other paths are not lots.
    expect(match('https://bid.enlistedauctions.com/ui/auctions/172903')).toBeNull();
    expect(match('https://bid.enlistedauctions.com/')).toBeNull();
    expect(match('https://example.com/ui/auctions/x/y')).toBeNull();
    expect(lotFromUrl(new URL(ENLISTED))).toEqual({ auction: '172903', lot: '26890142' });
  });

  it('keeps other sites first: a HiBid URL is never BidWrangler', () => {
    expect(match('https://hibid.com/lot/323541439/acroprint-time-clock')).toBe('hibid');
  });

  it('normalizes brand colors', () => {
    expect(hexColor('#BE1E2E')).toBe('#be1e2e');
    expect(hexColor('be1e2e')).toBe('#be1e2e');
    expect(hexColor('#abc')).toBe('#aabbcc');
    expect(hexColor('red')).toBeNull();
    expect(hexColor(null)).toBeNull();
  });
});

describe('capture from the page', () => {
  it('reads the lot, the house and its brand color', () => {
    const r = parse(doc('open_one_bid', ENLISTED), ENLISTED, opts);
    expect(ajv(r)).toBe(true);
    expect(r).toMatchObject({
      site: 'bidwrangler',
      kind: 'auction',
      listing_id: '26890142',
      title: 'Jack Stands',
      source: 'adapter:bidwrangler',
    });
    expect(r.images).toHaveLength(1);
    expect(r.images[0]).toMatch(/^https:\/\/d37cbsn538t2ha\.cloudfront\.net\//);
    expect(r.auction).toEqual({
      kind: null,
      house: 'Enlisted Auctions',
      house_color: '#be1e2e',
      auction_title: 'Blue Ridge Gallery #1197',
      lot_number: null,
      starts_at: null,
      // offers.validThrough 2026-11-09T20:52:00-05:00
      ends_at: '2026-11-10T01:52:00Z',
      tz_assumed: false,
      current_bid: { amount: 5, currency: 'USD' },
      starting_bid: null,
      bid_count: null,
      estimate_low: null,
      estimate_high: null,
      buyers_premium_pct: null,
      pickup_location: null,
      status: 'open',
      parent_url: 'https://bid.enlistedauctions.com/ui/auctions/172903',
    });
  });

  it('reads each house its own color', () => {
    const watts = parse(doc('open_watts', WATTS), WATTS, opts);
    expect(watts.auction?.house).toBe('Watts Auctions Realty Appraisals');
    expect(watts.auction?.house_color).toBe('#c1262e');
    expect(watts.auction?.auction_title).toBe('Estate of Hickory Hill Farm Online Only Auction');
    const circle = parse(doc('open_no_bids', CIRCLE), CIRCLE, opts);
    expect(circle.auction?.house_color).toBe('#f12536');
    expect(circle.auction?.auction_title).toBe(
      'ESTATE OF MR. & MRS. HAROLD EDWARDS- LEXINGTON, VA',
    );
    const green = parse(doc('sold', GREEN), GREEN, opts);
    expect(green.auction?.house_color).toBe('#0b584f');
  });

  it('marks a sold lot closed', () => {
    const r = parse(doc('sold', GREEN), GREEN, opts);
    expect(ajv(r)).toBe(true);
    expect(r.auction).toMatchObject({
      status: 'closed',
      ends_at: null,
      current_bid: { amount: 67, currency: 'USD' },
    });
  });

  it('takes the shown gallery once per image, largest first', () => {
    const d = doc('open_one_bid', ENLISTED);
    const og = d.querySelector('meta[property="og:image"]')!.getAttribute('content')!;
    const key = (k: string, w: number) =>
      `https://d37cbsn538t2ha.cloudfront.net/${btoa(
        JSON.stringify({ bucket: 'b', key: k, edits: { resize: { w } } }),
      )}?signature=x`;
    for (const [src, w] of [
      [og, 1200],
      [key('item_images/assets/company_45/1/2.jpg', 300), 300],
      [key('item_images/assets/company_45/1/2.jpg', 1200), 1200],
      [key('brandings_v2/logos/logo.png', 48), 48],
    ] as const) {
      const img = d.createElement('img');
      img.setAttribute('src', src);
      Object.defineProperty(img, 'naturalWidth', { value: w });
      d.body.append(img);
    }
    const r = parse(d, ENLISTED, opts);
    expect(r.images).toEqual([og, key('item_images/assets/company_45/1/2.jpg', 1200)]);
  });

  it('keeps the largest copy of an image, in the place of its first copy (WP-10.11)', () => {
    // A resized copy named first (JSON-LD, og:image) must not win over a larger gallery copy.
    const cdn = (k: string, w: number) =>
      `https://d37cbsn538t2ha.cloudfront.net/${btoa(
        JSON.stringify({ bucket: 'b', key: k, edits: { resize: { w, h: Math.round(w * 0.63) } } }),
      )
        .replace(/\+/g, '-')
        .replace(/\//g, '_')}?signature=x`;
    const lot = 'item_images/assets/company_45/1/2.jpg';
    const other = 'item_images/assets/company_45/1/3.jpg';
    const ld = { '@context': 'https://schema.org', '@type': 'Product', name: 'Jack Stands' };
    const d = new JSDOM(
      '<!doctype html><title>Jack Stands | Blue Ridge Gallery #1197 | Enlisted Auctions</title>' +
        `<script type="application/ld+json">${JSON.stringify({ ...ld, image: cdn(lot, 300) })}</script>` +
        `<meta property="og:image" content="${cdn(lot, 800)}">`,
      { url: ENLISTED },
    ).window.document;
    for (const [src, w] of [
      [cdn(other, 1200), 1200],
      [cdn(lot, 1600), 1600],
      [cdn(lot, 600), 600],
    ] as const) {
      const img = d.createElement('img');
      img.setAttribute('src', src);
      Object.defineProperty(img, 'naturalWidth', { value: w });
      d.body.append(img);
    }
    expect(parse(d, ENLISTED, opts).images).toEqual([cdn(lot, 1600), cdn(other, 1200)]);
  });
});

describe('check from the API', () => {
  it('reads the high bid, bid count, times and every image', () => {
    const r = fromApi(api('open_one_bid'), ENLISTED, opts);
    expect(ajv(r)).toBe(true);
    expect(r.title).toBe('Jack Stands');
    expect(r.images).toHaveLength(4);
    expect(r.auction).toEqual({
      kind: 'timed',
      house: 'Enlisted Auctions',
      auction_title: 'Blue Ridge Gallery #1197',
      lot_number: '260',
      starts_at: '2026-10-29T04:00:00Z',
      ends_at: '2026-11-10T01:52:00Z',
      tz_assumed: false,
      current_bid: { amount: 5, currency: 'USD' },
      starting_bid: null,
      bid_count: 1,
      estimate_low: null,
      estimate_high: null,
      buyers_premium_pct: null,
      pickup_location: null,
      status: 'open',
      parent_url: 'https://bid.enlistedauctions.com/ui/auctions/172903',
    });
  });

  it('reports the start amount as the starting bid while nobody has bid', () => {
    const r = fromApi(api('open_no_bids'), CIRCLE, opts);
    expect(r.auction).toMatchObject({
      current_bid: null,
      starting_bid: { amount: 1, currency: 'USD' },
      bid_count: 0,
      lot_number: '560',
      status: 'open',
    });
  });

  it('keeps the high bid when the answer has no bid count (WP-10.11)', () => {
    const json = api('open_one_bid');
    const state = { ...(json.api_bidding_state as Record<string, unknown>) };
    delete state.accepted_bid_count;
    const r = fromApi({ ...json, api_bidding_state: state }, ENLISTED, opts);
    expect(ajv(r)).toBe(true);
    expect(r.auction).toMatchObject({
      current_bid: { amount: 5, currency: 'USD' },
      starting_bid: null,
      bid_count: null,
    });
  });

  it('keeps the start amount when the high bid has no readable amount', () => {
    const json = api('open_one_bid');
    const base = json.api_bidding_state as Record<string, unknown>;
    for (const amount of ['', 'n/a']) {
      const high = { ...(base.high as Record<string, unknown>), amount };
      const state = { ...base, high, accepted_bid_count: null };
      const r = fromApi({ ...json, api_bidding_state: state, start_amount: 3 }, ENLISTED, opts);
      expect(ajv(r)).toBe(true);
      expect(r.auction).toMatchObject({
        current_bid: null,
        starting_bid: { amount: 3, currency: 'USD' },
      });
    }
  });

  it('reports a sold lot closed with its final bid', () => {
    const r = fromApi(api('sold'), GREEN, opts);
    expect(r.auction).toMatchObject({
      status: 'closed',
      current_bid: { amount: 67, currency: 'USD' },
      bid_count: 21,
    });
  });

  it('calls /api/items/<lot id> on the lot host', async () => {
    const fetcher = vi.fn<Fetcher>(async () => ({
      ok: true,
      status: 200,
      url: '',
      text: async () => file('open_watts', 'item.json'),
    }));
    const r = await refresh(WATTS, fetcher, opts);
    expect(fetcher).toHaveBeenCalledWith('https://bid.wattsara.com/api/items/26751467', {
      headers: { Accept: 'application/json' },
    });
    expect(r.auction).toMatchObject({ lot_number: '121', bid_count: 1, status: 'open' });
  });

  it('treats an HTML answer as a bot check', async () => {
    const fetcher: Fetcher = async () => ({
      ok: true,
      status: 200,
      url: '',
      text: async () => '<!DOCTYPE html><html><body>Checking your browser</body></html>',
    });
    await expect(refresh(WATTS, fetcher, opts)).rejects.toMatchObject({ code: 'challenge' });
  });
});
