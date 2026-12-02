// vitest:adapter_bidsquare (user 2026-10-16). Fixtures in fixtures/bidsquare/ are server HTML
// fetched on 2026-10-16 (a Bidsquare page carries every value in its server HTML, so a fetched
// page and an open one parse the same): two open timed lots on bid.centralvaauctions.com (one bid
// widget each, one with a six-image gallery) and a closed live lot on bidsquare.com.

import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { JSDOM } from 'jsdom';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { lotIdFromUrl } from './bidsquare';
import { canRefresh, match, parse, refresh, type Fetcher } from './index';

const schema = JSON.parse(
  readFileSync(new URL('../../../tools/fixtures/listing-schema.json', import.meta.url), 'utf8'),
);
const ajv = new Ajv({ allErrors: true, allowUnionTypes: true }).compile(schema);

const CVA = 'https://bid.centralvaauctions.com/online-auctions/central-va-auctions/';
const SIGN = `${CVA}vintage-metal-sign-18-2-feet-square-9700689`;
const GLASS = `${CVA}lot-of-old-green-depression-glass-compote-centerpiece-bowl-with-marble-base-pitcher-etc-10006204`;
const OIL =
  'https://www.bidsquare.com/online-auctions/millea-bros/yumikasa-ida-large-oil-on-linen-2018-7059307';
const EVENT =
  'https://bid.centralvaauctions.com/auctions/central-va-auctions/online-weekly-auction-art-antiques-country-furniture-covesville-store-25349';
const NOW = new Date('2026-10-16T04:22:07Z');
const opts = { now: NOW, timeZone: 'America/New_York' };

const html = (name: string) =>
  readFileSync(new URL(`./fixtures/bidsquare/${name}/page.html`, import.meta.url), 'utf8');
const doc = (name: string, url: string) => new JSDOM(html(name), { url }).window.document;

describe('matching', () => {
  it('takes lot pages of bidsquare.com and the house sites, not auction or other pages', () => {
    expect(match(SIGN)).toBe('bidsquare');
    expect(match(OIL)).toBe('bidsquare');
    expect(match(EVENT)).toBeNull();
    expect(match('https://bid.centralvaauctions.com/')).toBeNull();
    expect(match('https://www.bidsquare.com/auction-house/millea-bros')).toBeNull();
    expect(lotIdFromUrl(new URL(GLASS))).toBe('10006204');
    expect(canRefresh(SIGN)).toBe(true);
  });
});

describe('open timed lot', () => {
  it('reads the bid widget, not the JSON-LD price, and the lot end from the lot timer', () => {
    const r = parse(doc('timed_current_bid', SIGN), SIGN, opts);
    expect(ajv(r)).toBe(true);
    expect(r).toMatchObject({
      site: 'bidsquare',
      kind: 'auction',
      listing_id: '9700689',
      title: 'Vintage Metal Sign "18" ~ 2 Feet Square',
      images: ['https://s1.img.bidsquare.com/item/xl/3977/39771966.jpeg?t=1Xfz4e'],
      source: 'adapter:bidsquare',
    });
    expect(r.auction).toEqual({
      kind: 'timed',
      house: 'Central VA Auctions',
      auction_title:
        'Online Weekly Auction ~ Art ~ Antiques ~ Country ~ Furniture ~ Covesville Store',
      lot_number: '18100',
      // countDownTimer(1791765000, 1792364980, …): the lot closes 4 min 40 s after the auction
      // end in the JSON-LD (2026-10-18T19:05:00-04:00).
      starts_at: '2026-10-12T00:30:00Z',
      ends_at: '2026-10-18T23:09:40Z',
      tz_assumed: false,
      // JSON-LD offers.price says 5; the widget says "Current Bid $10, 2 Bids".
      current_bid: { amount: 10, currency: 'USD' },
      starting_bid: null,
      bid_count: 2,
      estimate_low: null,
      estimate_high: null,
      buyers_premium_pct: null,
      pickup_location: null,
      status: 'open',
      parent_url: EVENT,
    });
  });

  it('takes every gallery image in page order', () => {
    const r = parse(doc('timed_gallery', GLASS), GLASS, opts);
    expect(ajv(r)).toBe(true);
    expect(r.images).toHaveLength(6);
    expect(r.images[0]).toBe('https://s1.img.bidsquare.com/item/xl/3977/39771955.jpeg?t=1XfyZS');
    expect(new Set(r.images).size).toBe(6);
    expect(r.auction).toMatchObject({
      lot_number: '18098',
      current_bid: { amount: 5, currency: 'USD' },
      bid_count: 1,
      ends_at: '2026-10-18T23:09:00Z',
    });
  });

  it('is closed once the lot end has passed', () => {
    const r = parse(doc('timed_current_bid', SIGN), SIGN, {
      ...opts,
      now: new Date('2026-10-18T23:09:40Z'),
    });
    expect(r.auction?.status).toBe('closed');
  });
});

describe('closed live lot on bidsquare.com', () => {
  it('reads the estimate, the lot number and the JSON-LD end; the price stays unknown', () => {
    const r = parse(doc('closed_estimate', OIL), OIL, opts);
    expect(ajv(r)).toBe(true);
    expect(r.title).toBe('Yukimasa Ida, large oil on linen, 2018');
    expect(r.images).toHaveLength(7);
    expect(r.auction).toMatchObject({
      kind: 'live',
      house: 'Millea Bros. Ltd.',
      auction_title: 'I ❤️ Art!',
      lot_number: '330',
      // "2025-02-14T10:00:00-05:00 EST": the zone name is dropped, the offset kept.
      ends_at: '2025-02-14T15:00:00Z',
      current_bid: null,
      bid_count: null,
      estimate_low: { amount: 6000, currency: 'USD' },
      estimate_high: { amount: 8000, currency: 'USD' },
      status: 'closed',
      parent_url: 'https://www.bidsquare.com/auctions/millea-bros/i-art-17851',
    });
    expect(r.missing).toContain('auction.current_bid');
  });
});

describe('refresh', () => {
  beforeAll(() => vi.stubGlobal('DOMParser', new JSDOM('').window.DOMParser));

  it('fetches the lot page and parses it', async () => {
    const fetcher: Fetcher = async (url) => ({
      ok: true,
      status: 200,
      url,
      text: async () => html('timed_current_bid'),
    });
    const r = await refresh(SIGN, fetcher, opts);
    expect(r.auction?.current_bid).toEqual({ amount: 10, currency: 'USD' });
    expect(r.auction?.ends_at).toBe('2026-10-18T23:09:40Z');
  });

  it('reports an HTTP failure', async () => {
    const fetcher: Fetcher = async (url) => ({ ok: false, status: 503, url, text: async () => '' });
    await expect(refresh(SIGN, fetcher, opts)).rejects.toMatchObject({
      code: 'http',
      adapter: 'bidsquare',
      status: 503,
    });
  });
});
